<?php
/**
 * NT Eleganz — Webhook Oficial de Notificações Mercado Pago
 * Recebe notificações instantâneas de pagamento (PIX / Cartão),
 * valida o status diretamente na API do Mercado Pago, atualiza o pedido para 'pago'
 * e dispara a confirmação de compra por e-mail e mensuração de conversão Meta CAPI.
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');

require_once __DIR__ . '/lib/live_data.php';

const MP_SETTINGS_FILE = __DIR__ . '/../data/mercadopago_settings.json';

function getMercadoPagoAccessToken(): string {
    $data = nte_live_read(MP_SETTINGS_FILE);
    if (is_array($data) && !empty($data['accessToken'])) {
        return (string)$data['accessToken'];
    }
    return 'APP_USR-4148777530483800-110522-7c2732adbccc669d7ba002abde4ccd4c-662355896';
}

function getMercadoPagoWebhookSecret(): string {
    $data = nte_live_read(MP_SETTINGS_FILE);
    if (is_array($data) && !empty($data['webhookSecret'])) {
        return (string)$data['webhookSecret'];
    }
    return '74640e6bb99781ef1584a29001c59d60d7a785fed72f309a92005e5ca5f5df0d';
}

function verifyMercadoPagoSignature(?string $dataId): bool {
    $secret = getMercadoPagoWebhookSecret();
    if (empty($secret)) return true;
    $xSignature = $_SERVER['HTTP_X_SIGNATURE'] ?? '';
    if (empty($xSignature)) return true;

    $parts = explode(',', $xSignature);
    $ts = null;
    $v1 = null;
    foreach ($parts as $p) {
        $kv = explode('=', trim($p), 2);
        if (count($kv) === 2) {
            if ($kv[0] === 'ts') $ts = $kv[1];
            if ($kv[0] === 'v1') $v1 = $kv[1];
        }
    }
    if (!$ts || !$v1) return true;

    $requestId = $_SERVER['HTTP_X_REQUEST_ID'] ?? '';
    $manifest = 'id:' . ($dataId ?? '') . ';request-id:' . $requestId . ';ts:' . $ts . ';';
    $calculated = hash_hmac('sha256', $manifest, $secret);
    return hash_equals($calculated, $v1);
}

$rawPayload = file_get_contents('php://input');
$payload = $rawPayload ? json_decode($rawPayload, true) : null;

// Log silencioso para auditoria e histórico
$logDir = __DIR__ . '/../data/logs';
if (!is_dir($logDir)) @mkdir($logDir, 0755, true);
$queryLog = !empty($_SERVER['QUERY_STRING']) ? ' [QUERY: ' . $_SERVER['QUERY_STRING'] . ']' : '';
@file_put_contents(
    $logDir . '/mercadopago_webhooks_' . date('Y-m') . '.log',
    "[" . date('c') . "]" . $queryLog . " " . ($rawPayload ?: 'EMPTY') . "\n",
    FILE_APPEND
);

// Responde OPTIONS se necessário
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit;
}

// Identifica o ID do pagamento enviado pelo Mercado Pago
$paymentId = null;

if (is_array($payload)) {
    if (isset($payload['data']['id'])) {
        $paymentId = (string)$payload['data']['id'];
    } elseif (isset($payload['id']) && (!isset($payload['type']) || $payload['type'] === 'payment')) {
        $paymentId = (string)$payload['id'];
    }
}

// Fallback por parâmetros GET (notificações IPN tradicionais)
if (!$paymentId) {
    if (isset($_GET['data_id'])) {
        $paymentId = trim((string)$_GET['data_id']);
    } elseif (isset($_GET['id']) && (isset($_GET['topic']) && $_GET['topic'] === 'payment' || isset($_GET['type']) && $_GET['type'] === 'payment')) {
        $paymentId = trim((string)$_GET['id']);
    }
}

// Se a notificação for de merchant_order, extrai pagamentos associados
if (!$paymentId && (isset($_GET['topic']) && $_GET['topic'] === 'merchant_order' || isset($payload['type']) && $payload['type'] === 'merchant_order')) {
    $orderId = trim((string)($_GET['id'] ?? ($payload['data']['id'] ?? ($payload['id'] ?? ''))));
    if ($orderId !== '') {
        $token = getMercadoPagoAccessToken();
        $chMo = curl_init("https://api.mercadopago.com/merchant_orders/{$orderId}");
        curl_setopt_array($chMo, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 6,
            CURLOPT_HTTPHEADER => [
                'Authorization: Bearer ' . $token,
                'Accept: application/json'
            ]
        ]);
        $resMo = curl_exec($chMo);
        curl_close($chMo);
        $moData = $resMo ? json_decode($resMo, true) : null;
        if (is_array($moData) && !empty($moData['payments'])) {
            foreach ($moData['payments'] as $p) {
                if (isset($p['status']) && $p['status'] === 'approved' && !empty($p['id'])) {
                    $paymentId = (string)$p['id'];
                    break;
                }
            }
        }
    }
}

if (!$paymentId) {
    http_response_code(200);
    echo json_encode(['status' => 'ignored', 'reason' => 'No payment ID found in notification']);
    exit;
}

// Consulta oficial do pagamento diretamente na API do Mercado Pago
$accessToken = getMercadoPagoAccessToken();
$chPay = curl_init("https://api.mercadopago.com/v1/payments/{$paymentId}");
curl_setopt_array($chPay, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 8,
    CURLOPT_HTTPHEADER => [
        'Authorization: Bearer ' . $accessToken,
        'Accept: application/json'
    ]
]);

$payResponse = curl_exec($chPay);
$payHttpCode = curl_getinfo($chPay, CURLINFO_HTTP_CODE);
curl_close($chPay);

$payment = $payResponse ? json_decode($payResponse, true) : null;

if (!is_array($payment) || $payHttpCode >= 400) {
    // Retorna 200 para evitar que o Mercado Pago fique reenviando eternamente erro de consulta
    http_response_code(200);
    echo json_encode(['status' => 'error_fetching_payment', 'http_code' => $payHttpCode]);
    exit;
}

$status = strtolower((string)($payment['status'] ?? ''));
$orderCode = trim((string)($payment['external_reference'] ?? ''));
$isApproved = ($status === 'approved');

// Tratamento de assinaturas da Área VIP
if ($orderCode !== '' && (stripos($orderCode, 'VIP-') === 0 || stripos($orderCode, '#VIP-') === 0)) {
    $cleanVipCode = strtoupper(ltrim($orderCode, '#'));
    // Membros ficam no arquivo vivo (fora do git): ver lib/vip_auth.php.
    require_once __DIR__ . '/lib/vip_auth.php';
    {
        $subs = nte_vip_subscriptions();
        $found = false;
        foreach ($subs as &$s) {
            $isRenewalMatch = (!empty($s['renewalCode']) && $s['renewalCode'] === $cleanVipCode) ||
                              (!empty($s['renewalPaymentId']) && (string)$s['renewalPaymentId'] === (string)$paymentId);

            if ($s['subCode'] === $cleanVipCode || (string)($s['mercadopagoPaymentId'] ?? '') === (string)$paymentId || $isRenewalMatch) {
                if ($isApproved) {
                    $s['status'] = 'active';
                    if (empty($s['vipToken'])) {
                        $s['vipToken'] = bin2hex(random_bytes(24));
                    }
                    if ($isRenewalMatch) {
                        $baseTimestamp = time();
                        if (!empty($s['expiresAt'])) {
                            $curExp = strtotime((string)$s['expiresAt']);
                            if ($curExp > $baseTimestamp) {
                                $baseTimestamp = $curExp;
                            }
                        }
                        $newExpires = date('c', strtotime('+30 days', $baseTimestamp));
                        $s['expiresAt'] = $newExpires;
                        if (!isset($s['renewals']) || !is_array($s['renewals'])) {
                            $s['renewals'] = [];
                        }
                        $s['renewals'][] = [
                            'paymentId' => (string)$paymentId,
                            'renewalCode' => $cleanVipCode,
                            'amount' => (float)($payment['transaction_amount'] ?? ($s['renewalAmount'] ?? 29.90)),
                            'paidAt' => $payment['date_approved'] ?? date('c'),
                            'newExpiresAt' => $newExpires
                        ];
                        unset($s['renewalCode'], $s['renewalPaymentId'], $s['renewalAmount']);
                    } else {
                        $s['startedAt'] = $payment['date_approved'] ?? date('c');
                        $s['expiresAt'] = ($s['plan'] === 'lifetime') ? null : date('c', strtotime('+30 days'));
                        $s['mercadopagoPaymentId'] = (string)$paymentId;
                    }
                    $s['updatedAt'] = date('c');
                } elseif (in_array($status, ['rejected', 'cancelled', 'refunded', 'charged_back'])) {
                    if (!$isRenewalMatch) {
                        $s['status'] = ($status === 'rejected' || $status === 'cancelled') ? 'cancelled' : $status;
                        $s['updatedAt'] = date('c');
                    }
                }
                $found = true;
                break;
            }
        }
        unset($s);
        if ($found) {
            nte_vip_save_subscriptions($subs);
        }
    }

    http_response_code(200);
    echo json_encode([
        'success' => true,
        'vip' => true,
        'payment_id' => $paymentId,
        'status' => $status,
        'order_code' => $cleanVipCode
    ]);
    exit;
}

if ($orderCode !== '') {
    $cleanCode = strtoupper(ltrim($orderCode, '#'));

    // Identifica corretamente a forma de pagamento pelo tipo do MP:
    // bank_transfer = Pix; credit_card/debit_card = Cartão (com nº de parcelas).
    // Antes gravava sempre 'mercadopago', e o painel admin exibia como Pix.
    $mpPayType = (string)($payment['payment_type_id'] ?? '');
    $mpMethodId = (string)($payment['payment_method_id'] ?? '');
    $mpInstallments = (int)($payment['installments'] ?? 1);
    if ($mpPayType === 'bank_transfer' || $mpMethodId === 'pix') {
        $ordPaymentMethod = 'pix';
        $ordPaymentMethodDetail = 'pix';
    } elseif ($mpPayType === 'credit_card' || $mpPayType === 'debit_card') {
        $ordPaymentMethod = 'credit_card';
        $ordPaymentMethodDetail = 'cartao_' . ($mpMethodId !== '' ? $mpMethodId : 'credito');
    } else {
        $ordPaymentMethod = 'mercadopago';
        $ordPaymentMethodDetail = 'mercadopago_' . ($mpMethodId !== '' ? $mpMethodId : 'outros');
    }

    require_once __DIR__ . '/orders_helper.php';

    if ($isApproved) {
        $dateApproved = $payment['date_approved'] ?? date('c');
        $baseAmt = (float)($payment['transaction_amount'] ?? 0);
        $totalPaidAmt = isset($payment['transaction_details']['total_paid_amount']) ? (float)$payment['transaction_details']['total_paid_amount'] : $baseAmt;
        $instAmt = isset($payment['transaction_details']['installment_amount']) ? (float)$payment['transaction_details']['installment_amount'] : ($totalPaidAmt / max(1, $mpInstallments));
        $interestAmt = max(0, round($totalPaidAmt - $baseAmt, 2));

        $updateData = [
            'status' => 'pago',
            'paymentStatus' => 'approved',
            'paidAt' => $dateApproved,
            'paymentMethod' => $ordPaymentMethod,
            'paymentMethodDetail' => $ordPaymentMethodDetail,
            'installments' => $mpInstallments,
            'mercadopagoPaymentId' => (string)$paymentId
        ];

        if ($totalPaidAmt > 0) {
            $updateData['totalPaidAmount'] = $totalPaidAmt;
            $updateData['formattedTotalPaid'] = 'R$ ' . number_format($totalPaidAmt, 2, ',', '.');
            $updateData['value'] = 'R$ ' . number_format($totalPaidAmt, 2, ',', '.');
        }
        if ($interestAmt > 0) {
            $updateData['interestAmount'] = $interestAmt;
            $updateData['formattedInterest'] = 'R$ ' . number_format($interestAmt, 2, ',', '.');
        }
        if ($instAmt > 0) {
            $updateData['installmentAmount'] = $instAmt;
            $updateData['formattedInstallment'] = 'R$ ' . number_format($instAmt, 2, ',', '.');
        }

        // Garante que o estoque dos itens seja deduzido se ainda não foi
        $existingOrder = findOrderByCode($cleanCode);
        if ($existingOrder && empty($existingOrder['stockDeducted']) && !empty($existingOrder['items']) && is_array($existingOrder['items'])) {
            $deducted = decrementOrderStock($existingOrder['items']);
            $updateData['stockDeducted'] = true;
            if (!empty($deducted)) {
                $updateData['deductedStockItems'] = $deducted;
            }
        }

        // Atualiza o pedido direto no armazenamento
        updateOrder($cleanCode, $updateData);

        // Busca dados completos do pedido para enviar e-mail e CAPI
        $orderData = findOrderByCode($cleanCode);

        if (is_array($orderData)) {
            // Dispara e-mail de confirmação ao cliente
            try {
                require_once __DIR__ . '/send_order_email.php';
                sendOrderConfirmationEmail($orderData);
            } catch (\Throwable $e) {
                // Silencioso
            }

            // Dispara evento Purchase para o Meta Ads CAPI
            try {
                require_once __DIR__ . '/tracking.php';
                sendMetaConversionsApiPurchase($orderData);
            } catch (\Throwable $e) {
                // Silencioso
            }
        }
    } elseif (in_array($status, ['rejected', 'cancelled', 'refunded', 'charged_back'])) {
        $statusDetail = (string)($payment['status_detail'] ?? $status);
        $updateData = [
            'status' => ($status === 'rejected' || $status === 'cancelled') ? 'cancelado' : $status,
            'paymentStatus' => $status,
            'statusDetail' => $statusDetail,
            'mercadopagoPaymentId' => (string)$paymentId
        ];
        updateOrder($cleanCode, $updateData);
    }
}

http_response_code(200);
echo json_encode([
    'success' => true,
    'payment_id' => $paymentId,
    'status' => $status,
    'order_code' => $orderCode
]);
