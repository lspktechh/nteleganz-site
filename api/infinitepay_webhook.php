<?php
/**
 * NT Eleganz — Webhook de Notificações de Pagamento InfinitePay
 * Atualiza automaticamente o status do pedido para 'pago', faz a baixa de peça única,
 * marca o Meio Caminho como recuperado, dispara e-mail completo de confirmação e Meta CAPI.
 */

declare(strict_types=1);

date_default_timezone_set('America/Sao_Paulo');

header('Content-Type: application/json; charset=utf-8');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit;
}

$rawPayload = file_get_contents('php://input');
$payload = $rawPayload ? json_decode($rawPayload, true) : null;

$logDir = __DIR__ . '/../data/logs';
if (!is_dir($logDir)) @mkdir($logDir, 0755, true);
@file_put_contents(
    $logDir . '/infinitepay_webhooks_' . date('Y-m') . '.log',
    '[' . date('c') . '] ' . ($rawPayload ?: 'EMPTY') . "\n",
    FILE_APPEND
);

if (!is_array($payload)) {
    http_response_code(200);
    echo json_encode(['status' => 'ignored']);
    exit;
}

$orderId = $payload['order_nsu']
    ?? $payload['order_id']
    ?? $payload['orderId']
    ?? ($payload['metadata']['order_id'] ?? null);

$status = strtolower(trim((string)($payload['status'] ?? ($payload['event'] ?? ''))));
$paidAmountCents = isset($payload['paid_amount']) ? (int)$payload['paid_amount'] : (isset($payload['amount']) ? (int)$payload['amount'] : 0);
$hasTransactionProof = !empty($payload['transaction_nsu']) || !empty($payload['capture_method']);

// InfinitePay pode enviar status explícito ou webhook de confirmação com paid_amount + transaction_nsu
$isApproved = in_array($status, ['approved', 'payment_approved', 'paid', 'completed'], true)
    || ($status === '' && $hasTransactionProof && $paidAmountCents > 0);

if ($orderId && $isApproved) {
    $cleanCode = strtoupper(ltrim((string)$orderId, '#'));

    require_once __DIR__ . '/orders_helper.php';
    require_once __DIR__ . '/lib/abandoned_store.php';

    $existingOrder = findOrderByCode($cleanCode);
    $alreadySentEmail = is_array($existingOrder) && !empty($existingOrder['confirmationEmailSentAt']);

    $captureMethod = strtolower(trim((string)($payload['capture_method'] ?? '')));
    $installments = max(1, (int)($payload['installments'] ?? 1));

    $ordPaymentMethod = 'infinitepay';
    $ordPaymentDetail = 'infinitepay';
    if ($captureMethod === 'pix') {
        $ordPaymentMethod = 'pix';
        $ordPaymentDetail = 'infinitepay_pix';
    } elseif ($captureMethod === 'credit_card' || $captureMethod === 'card') {
        $ordPaymentMethod = 'credit_card';
        $ordPaymentDetail = 'infinitepay_cartao';
    }

    $updateData = [
        'status' => 'pago',
        'paymentStatus' => 'approved',
        'paidAt' => date('c'),
        'paymentMethod' => $ordPaymentMethod,
        'paymentMethodDetail' => $ordPaymentDetail,
        'installments' => $installments,
    ];

    if (!empty($payload['transaction_nsu'])) {
        $updateData['infinitepayTransactionNsu'] = (string)$payload['transaction_nsu'];
    }
    if (!empty($payload['invoice_slug'])) {
        $updateData['infinitepayInvoiceSlug'] = (string)$payload['invoice_slug'];
    }
    if ($paidAmountCents > 0) {
        $paidFloat = $paidAmountCents / 100;
        $updateData['totalPaidAmount'] = $paidFloat;
        $updateData['formattedTotalPaid'] = 'R$ ' . number_format($paidFloat, 2, ',', '.');
        $updateData['value'] = 'R$ ' . number_format($paidFloat, 2, ',', '.');
        if ($installments > 1) {
            $instFloat = $paidFloat / $installments;
            $updateData['installmentAmount'] = $instFloat;
            $updateData['formattedInstallment'] = 'R$ ' . number_format($instFloat, 2, ',', '.');
        }
    }

    $orderData = updateOrder($cleanCode, $updateData);
    if (!$orderData) {
        $orderData = findOrderByCode($cleanCode);
    }

    if (is_array($orderData) && !empty($orderData['stockConflict'])) {
        updateOrder($cleanCode, [
            'status' => 'conflito_estoque',
            'paymentStatus' => 'stock_conflict_manual_refund',
            'statusDetail' => 'Peça única vendida simultaneamente; verificar estorno na InfinitePay.'
        ]);
        http_response_code(200);
        echo json_encode(['success' => true, 'status' => 'stock_conflict_flagged', 'order_code' => $cleanCode]);
        exit;
    }

    // Marca o registro correspondente do Meio Caminho como recuperado
    try {
        nte_abandoned_with_lock(static function () use ($cleanCode, $orderData): void {
            $list = nte_abandoned_read_strict();
            $prevCount = count($list);
            $changed = false;
            $custEmail = strtolower(trim((string)($orderData['email'] ?? ($orderData['customer']['email'] ?? ''))));
            $custPhone = preg_replace('/\D/', '', (string)($orderData['phone'] ?? ($orderData['customer']['phone'] ?? '')));

            foreach ($list as $idx => $mc) {
                $mcCode = strtoupper(ltrim((string)($mc['orderCode'] ?? ''), '#'));
                $mcEmail = strtolower(trim((string)($mc['email'] ?? '')));
                $mcPhone = preg_replace('/\D/', '', (string)($mc['phone'] ?? ''));

                $matchCode = ($mcCode !== '' && $mcCode === $cleanCode);
                $matchContact = ($mcEmail !== '' && $mcEmail === $custEmail) || ($custPhone !== '' && strlen($custPhone) >= 10 && substr($mcPhone, -8) === substr($custPhone, -8));

                if (($matchCode || $matchContact) && (($mc['status'] ?? '') !== 'recuperado')) {
                    $list[$idx]['status'] = 'recuperado';
                    $list[$idx]['recovered'] = true;
                    $list[$idx]['finalizado'] = true;
                    $list[$idx]['orderCode'] = '#' . $cleanCode;
                    $list[$idx]['finalizedAt'] = date('c');
                    $list[$idx]['updatedAt'] = date('c');
                    $changed = true;
                    break;
                }
            }

            if ($changed) {
                nte_abandoned_write_atomic($list, false, $prevCount);
            }
        });
    } catch (\Throwable $e) {
        // Silencioso para não bloquear resposta 200 ao webhook
    }

    if (is_array($orderData) && !$alreadySentEmail) {
        try {
            require_once __DIR__ . '/send_order_email.php';
            if (sendOrderConfirmationEmail($orderData)) {
                updateOrder($cleanCode, ['confirmationEmailSentAt' => date('c')]);
            }
        } catch (\Throwable $e) {
            // Log silencioso
        }

        try {
            require_once __DIR__ . '/tracking.php';
            sendMetaConversionsApiPurchase($orderData);
        } catch (\Throwable $e) {
            // Log silencioso
        }
    }
}

http_response_code(200);
echo json_encode(['success' => true]);
