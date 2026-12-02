<?php
/**
 * NT Eleganz — Integração de Checkout Oficial Mercado Pago (Checkout Transparente)
 * Processa PIX (QR Code + Copia e Cola) e Cartão de Crédito (até 12x) diretamente no site,
 * sem redirecionamento para fora do checkout.
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With');
header('Cache-Control: no-cache, no-store, must-revalidate');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit;
}

require_once __DIR__ . '/lib/live_data.php';
require_once __DIR__ . '/lib/admin_guard.php';
require_once __DIR__ . '/lib/checkout_mode.php';
require_once __DIR__ . '/lib/vip_auth.php';

const MP_SETTINGS_FILE = __DIR__ . '/../data/mercadopago_settings.json';
const MP_PAYMENTS_URL = 'https://api.mercadopago.com/v1/payments';
const MP_PREFERENCES_URL = 'https://api.mercadopago.com/checkout/preferences';
const MP_CARD_TOKENS_URL = 'https://api.mercadopago.com/v1/card_tokens';
const MP_INSTALLMENTS_URL = 'https://api.mercadopago.com/v1/payment_methods/installments';

function defaultMercadoPagoSettings(): array {
    return [
        'publicKey' => 'APP_USR-c8d843d2-e8c4-4509-93a5-6c7a38be819e',
        'accessToken' => 'APP_USR-4148777530483800-110522-7c2732adbccc669d7ba002abde4ccd4c-662355896',
        'webhookSecret' => '74640e6bb99781ef1584a29001c59d60d7a785fed72f309a92005e5ca5f5df0d',
        'webhookUrl' => 'https://nteleganz.com.br/api/mercadopago_webhook.php',
        'statementDescriptor' => 'NT ELEGANZ',
        'autoReturn' => 'approved',
        'binaryMode' => false,
        'applePay' => [
            'enabled' => false,
            'merchantIdentifier' => 'merchant.com.nteleganz',
            'certificatePublicHash' => '',
            'domainName' => 'nteleganz.com.br',
            'displayName' => 'NT Eleganz'
        ],
        'updatedAt' => date('c')
    ];
}

function readMercadoPagoSettings(): array {
    $data = nte_live_read(MP_SETTINGS_FILE);
    if ($data === null || !is_array($data)) {
        $defaults = defaultMercadoPagoSettings();
        if (!nte_live_exists(MP_SETTINGS_FILE)) {
            nte_live_write(MP_SETTINGS_FILE, json_encode($defaults, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
        }
        return $defaults;
    }
    return array_merge(defaultMercadoPagoSettings(), $data);
}

function saveMercadoPagoSettings(array $settings): bool {
    return nte_live_write(
        MP_SETTINGS_FILE,
        json_encode($settings, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)
    );
}

function parsePriceToFloat($price): float {
    if (is_numeric($price)) {
        return round((float)$price, 2);
    }
    $cleaned = preg_replace('/[^\d,.]/', '', (string)$price);
    if (strpos($cleaned, ',') !== false) {
        $cleaned = str_replace('.', '', $cleaned);
        $cleaned = str_replace(',', '.', $cleaned);
    }
    return round((float)$cleaned, 2);
}

function getCatalogProductsMap(): array {
    $productsFile = __DIR__ . '/../data/products.json';
    if (!file_exists($productsFile)) return [];
    $raw = @file_get_contents($productsFile);
    if (!$raw) return [];
    $data = @json_decode($raw, true);
    if (!is_array($data) || empty($data['products']) || !is_array($data['products'])) return [];

    $map = [];
    foreach ($data['products'] as $p) {
        if (!empty($p['id'])) {
            $map[(string)$p['id']] = $p;
        }
        if (!empty($p['slug'])) {
            $map[(string)$p['slug']] = $p;
        }
    }
    return $map;
}

function getOfficialShippingMethods(): array {
    $liveFile = __DIR__ . '/../data/shipping_methods.live.json';
    if (file_exists($liveFile)) {
        $raw = @file_get_contents($liveFile);
        $data = $raw ? @json_decode($raw, true) : null;
        if (is_array($data) && !empty($data)) return $data;
    }
    $shippingMethodsFile = __DIR__ . '/../data/shipping_methods.json';
    if (!file_exists($shippingMethodsFile)) return [];
    $raw = @file_get_contents($shippingMethodsFile);
    if (!$raw) return [];
    $data = @json_decode($raw, true);
    return is_array($data) ? $data : [];
}

/**
 * É membro VIP ativo? Só o token prova (ver lib/vip_auth.php). Telefone, e-mail e @ continuam na
 * assinatura por compatibilidade com os chamadores, mas não são mais aceitos como prova.
 */
function isCustomerVip(?string $token, ?string $phone = null, ?string $email = null, ?string $instagram = null): bool {
    return nte_vip_token_is_valid($token);
}

function callMercadoPagoApi(string $url, string $method, ?array $body, string $accessToken, ?string $idempotencyKey = null, array $extraHeaders = []): array {
    $ch = curl_init($url);
    $headers = [
        'Content-Type: application/json',
        'Authorization: Bearer ' . $accessToken
    ];
    if ($idempotencyKey) {
        $headers[] = 'X-Idempotency-Key: ' . $idempotencyKey;
    }
    foreach ($extraHeaders as $k => $v) {
        $headers[] = "{$k}: {$v}";
    }

    $opts = [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 6,
        CURLOPT_TIMEOUT => 20,
        CURLOPT_HTTPHEADER => $headers
    ];

    if ($method === 'POST') {
        $opts[CURLOPT_POST] = true;
        $opts[CURLOPT_POSTFIELDS] = json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    } elseif ($method === 'GET') {
        $opts[CURLOPT_HTTPGET] = true;
    }

    curl_setopt_array($ch, $opts);
    $response = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $curlError = curl_error($ch);
    curl_close($ch);

    $decoded = $response ? json_decode($response, true) : null;
    return [
        'httpCode' => $httpCode,
        'data' => is_array($decoded) ? $decoded : null,
        'raw' => $response,
        'error' => $curlError
    ];
}

require_once __DIR__ . '/orders_helper.php';

function registerOrderInDatabase(array $orderRecord): ?array {
    try {
        return persistOrder($orderRecord);
    } catch (\Throwable $e) {
        error_log("Erro ao persistir pedido via registerOrderInDatabase: " . $e->getMessage());
        return null;
    }
}

function updateOrderStatusInDatabase(string $orderCode, array $updateData): ?array {
    try {
        return updateOrder($orderCode, $updateData);
    } catch (\Throwable $e) {
        error_log("Erro ao atualizar status do pedido via updateOrderStatusInDatabase: " . $e->getMessage());
        return null;
    }
}

/**
 * Consulta o status real de um pagamento no Mercado Pago, atualiza o pedido para pago
 * quando aprovado (disparando baixa atômica / estorno por conflito) e informa caso a peça
 * tenha esgotado enquanto aguardava pagamento.
 */
function resolveCheckedMercadoPagoPayment(string $paymentId, string $orderCode, string $accessToken): array {
    $res = callMercadoPagoApi(MP_PAYMENTS_URL . '/' . urlencode($paymentId), 'GET', null, $accessToken);
    $paymentData = $res['data'] ?? [];
    $status = strtolower((string)($paymentData['status'] ?? 'pending'));
    $statusDetail = (string)($paymentData['status_detail'] ?? '');
    $resolvedId = (string)($paymentData['id'] ?? $paymentId);
    $effectiveCode = $orderCode !== '' ? $orderCode : trim((string)($paymentData['external_reference'] ?? ''));

    if ($status === 'approved' && $effectiveCode !== '') {
        $updatedOrder = updateOrderStatusInDatabase($effectiveCode, [
            'status' => 'pago',
            'paymentStatus' => 'approved',
            'paidAt' => $paymentData['date_approved'] ?? date('c'),
            'mercadopagoPaymentId' => $resolvedId
        ]);

        if ($updatedOrder && !empty($updatedOrder['stockConflict'])) {
            handlePaidOrderStockConflict($updatedOrder, $resolvedId, $accessToken);
            return [
                'success' => false,
                'paymentId' => $resolvedId,
                'status' => 'refunded',
                'statusDetail' => 'out_of_stock_auto_refund',
                'isApproved' => false,
                'stockConflict' => true,
                'refunded' => true,
                'error' => 'Esta peça única acabou de ser adquirida por outro cliente segundos antes da confirmação. O pagamento foi estornado automaticamente no Mercado Pago.'
            ];
        }
    }

    $stockUnavailable = false;
    $stockMessage = '';
    if ($status !== 'approved' && $effectiveCode !== '') {
        $existingOrder = findOrderByCode($effectiveCode);
        if ($existingOrder && !empty($existingOrder['items']) && is_array($existingOrder['items'])) {
            $stockCheck = validateOrderStockAvailability($existingOrder['items']);
            if (empty($stockCheck['ok'])) {
                $stockUnavailable = true;
                $stockMessage = (string)($stockCheck['message'] ?? '');
            }
        }
    }

    return [
        'success' => true,
        'paymentId' => $resolvedId,
        'status' => $status,
        'statusDetail' => $statusDetail,
        'isApproved' => ($status === 'approved'),
        'stockUnavailable' => $stockUnavailable,
        'stockMessage' => $stockMessage
    ];
}

$method = $_SERVER['REQUEST_METHOD'];
$action = $_GET['action'] ?? '';

// ── GET REQUESTS ──
if ($method === 'GET') {
    $settings = readMercadoPagoSettings();
    $accessToken = trim((string)($settings['accessToken'] ?? ''));
    $publicKey = trim((string)($settings['publicKey'] ?? ''));

    // 1. Consulta de Status de Pagamento (Polling para aprovação do Pix ou Cartão)
    if ($action === 'check_payment') {
        $paymentId = trim((string)($_GET['id'] ?? ''));
        $orderCode = trim((string)($_GET['code'] ?? ''));

        if ($paymentId === '') {
            http_response_code(400);
            echo json_encode(['error' => 'Parâmetro "id" do pagamento é obrigatório.']);
            exit;
        }

        echo json_encode(resolveCheckedMercadoPagoPayment($paymentId, $orderCode, $accessToken), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        exit;
    }

    // 2. Consulta de Parcelas do Cartão
    if ($action === 'installments') {
        $amount = parsePriceToFloat($_GET['amount'] ?? 0);
        $bin = preg_replace('/\D/', '', (string)($_GET['bin'] ?? ''));
        $paymentMethodId = strtolower(trim((string)($_GET['payment_method_id'] ?? '')));
        if ($paymentMethodId === '' || $paymentMethodId === 'unknown') {
            $paymentMethodId = 'visa';
        }

        if ($amount <= 0) $amount = 100.00;

        $url = MP_INSTALLMENTS_URL . "?amount={$amount}";
        if ($publicKey !== '') {
            $url .= "&public_key=" . urlencode($publicKey);
        }
        if ($bin !== '' && strlen($bin) >= 6) {
            $url .= "&bin=" . substr($bin, 0, 6);
        }
        if ($paymentMethodId !== '') {
            $url .= "&payment_method_id={$paymentMethodId}";
        }

        // Consulta Mercado Pago oficial com token e public_key
        $res = callMercadoPagoApi($url, 'GET', null, $accessToken);
        $livePayerCosts = ($res['httpCode'] === 200 && is_array($res['data']) && !empty($res['data'][0]['payer_costs']))
            ? $res['data'][0]['payer_costs']
            : null;

        // Se falhou com o BIN específico, tenta sem BIN com o método genérico
        if (!$livePayerCosts && $bin !== '') {
            $fallbackUrl = MP_INSTALLMENTS_URL . "?amount={$amount}&public_key=" . urlencode($publicKey) . "&payment_method_id={$paymentMethodId}";
            $resFallback = callMercadoPagoApi($fallbackUrl, 'GET', null, $accessToken);
            if ($resFallback['httpCode'] === 200 && is_array($resFallback['data']) && !empty($resFallback['data'][0]['payer_costs'])) {
                $livePayerCosts = $resFallback['data'][0]['payer_costs'];
            }
        }

        // Tabela oficial do Mercado Pago para fallback
        $officialFallbackRates = [
            1 => 0.0,
            2 => 9.64,
            3 => 11.23,
            4 => 11.36,
            5 => 14.31,
            6 => 14.32,
            7 => 16.72,
            8 => 16.73,
            9 => 19.69,
            10 => 20.65,
            11 => 20.66,
            12 => 22.11
        ];

        $costs = [];
        if (!empty($livePayerCosts)) {
            foreach ($livePayerCosts as $lpc) {
                $n = (int)($lpc['installments'] ?? 0);
                if ($n < 1 || $n > 12) continue;
                $rate = (float)($lpc['installment_rate'] ?? 0.0);
                $instAmount = (float)($lpc['installment_amount'] ?? round($amount / $n, 2));
                $totalAmount = (float)($lpc['total_amount'] ?? ($instAmount * $n));
                $msg = ($rate == 0)
                    ? "{$n}x de R$ " . number_format($instAmount, 2, ',', '.') . " sem juros"
                    : "{$n}x de R$ " . number_format($instAmount, 2, ',', '.') . " (Total: R$ " . number_format($totalAmount, 2, ',', '.') . ")";
                $costs[] = [
                    'installments' => $n,
                    'installment_rate' => $rate,
                    'installment_amount' => round($instAmount, 2),
                    'total_amount' => round($totalAmount, 2),
                    'recommended_message' => $msg
                ];
            }
        } else {
            for ($i = 1; $i <= 12; $i++) {
                $rate = $officialFallbackRates[$i] ?? 0.0;
                $total = round($amount * (1 + ($rate / 100)), 2);
                $instAmount = round($total / $i, 2);
                $msg = ($rate == 0)
                    ? "{$i}x de R$ " . number_format($instAmount, 2, ',', '.') . " sem juros"
                    : "{$i}x de R$ " . number_format($instAmount, 2, ',', '.') . " (Total: R$ " . number_format($total, 2, ',', '.') . ")";
                $costs[] = [
                    'installments' => $i,
                    'installment_rate' => $rate,
                    'installment_amount' => $instAmount,
                    'total_amount' => $total,
                    'recommended_message' => $msg
                ];
            }
        }

        echo json_encode([
            'success' => true,
            'payerCosts' => $costs
        ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }

    // 3. Consulta de Configurações
    // As credenciais completas (access token e segredo do webhook) só saem para o painel. Antes bastava
    // acrescentar ?admin na URL, sem nenhum login.
    $isAdmin = isset($_GET['admin']) || isset($_GET['full']);
    if ($isAdmin) {
        nte_require_admin();
        echo json_encode([
            'success' => true,
            'settings' => [
                'publicKey' => $settings['publicKey'] ?? '',
                'accessToken' => $settings['accessToken'] ?? '',
                'webhookSecret' => $settings['webhookSecret'] ?? '',
                'webhookUrl' => $settings['webhookUrl'] ?? 'https://nteleganz.com.br/api/mercadopago_webhook.php',
                'statementDescriptor' => $settings['statementDescriptor'] ?? 'NT ELEGANZ',
                'applePay' => $settings['applePay'] ?? [
                    'enabled' => false,
                    'merchantIdentifier' => 'merchant.com.nteleganz',
                    'certificatePublicHash' => '',
                    'domainName' => 'nteleganz.com.br',
                    'displayName' => 'NT Eleganz'
                ],
                'updatedAt' => $settings['updatedAt'] ?? null
            ]
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    } else {
        $apConfig = $settings['applePay'] ?? [];
        echo json_encode([
            'success' => true,
            'publicKey' => $settings['publicKey'] ?? '',
            'webhookUrl' => $settings['webhookUrl'] ?? 'https://nteleganz.com.br/api/mercadopago_webhook.php',
            'applePay' => [
                'enabled' => !empty($apConfig['enabled']) && !empty($apConfig['certificatePublicHash']),
                'merchantIdentifier' => $apConfig['merchantIdentifier'] ?? 'merchant.com.nteleganz',
                'certificatePublicHash' => $apConfig['certificatePublicHash'] ?? '',
                'domainName' => $apConfig['domainName'] ?? 'nteleganz.com.br',
                'displayName' => $apConfig['displayName'] ?? 'NT Eleganz'
            ]
        ]);
    }
    exit;
}

// ── POST REQUESTS ──
$rawInput = file_get_contents('php://input');
$data = $rawInput ? json_decode($rawInput, true) : null;

if (!is_array($data)) {
    http_response_code(400);
    echo json_encode(['error' => 'Corpo da requisição deve ser um JSON válido.']);
    exit;
}

// Ação de Admin: Salvar Configurações
if (isset($data['action']) && $data['action'] === 'save_settings') {
    nte_require_admin();
    $current = readMercadoPagoSettings();
    $pub = trim((string)($data['publicKey'] ?? $current['publicKey']));
    $sec = trim((string)($data['accessToken'] ?? $current['accessToken']));
    $desc = trim((string)($data['statementDescriptor'] ?? $current['statementDescriptor']));
    // Campo do segredo vazio não apaga o que já está salvo (o HTML do painel não vem mais pré-preenchido)
    $webhookSecret = trim((string)($data['webhookSecret'] ?? ''));
    if ($webhookSecret === '') {
        $webhookSecret = trim((string)($current['webhookSecret'] ?? ''));
    }

    if ($pub === '' || $sec === '') {
        http_response_code(400);
        echo json_encode(['error' => 'Public Key e Access Token são obrigatórios.']);
        exit;
    }

    $updated = array_merge($current, [
        'publicKey' => $pub,
        'accessToken' => $sec,
        'webhookSecret' => $webhookSecret,
        'statementDescriptor' => !empty($desc) ? mb_substr($desc, 0, 16) : 'NT ELEGANZ',
        'updatedAt' => date('c')
    ]);

    if (isset($data['applePay']) && is_array($data['applePay'])) {
        $updated['applePay'] = array_merge($current['applePay'] ?? [], $data['applePay']);
    }

    if (saveMercadoPagoSettings($updated)) {
        echo json_encode(['success' => true, 'message' => 'Credenciais do Mercado Pago salvas com sucesso.', 'settings' => $updated]);
    } else {
        http_response_code(500);
        echo json_encode(['error' => 'Falha ao gravar configurações do Mercado Pago no servidor.']);
    }
    exit;
}

// ── UTILITÁRIO 1: GERAR CSR APPLE PAY NO MERCADO PAGO ──
if (isset($data['action']) && $data['action'] === 'apple_pay_csr_generate') {
    nte_require_admin();
    $merchantId = trim((string)($data['merchantIdentifier'] ?? ($settings['applePay']['merchantIdentifier'] ?? 'merchant.com.nteleganz')));
    $org = trim((string)($data['organization'] ?? 'NT Eleganz'));

    $csrPayload = [
        'type' => 'merchant',
        'flow' => 'apple_pay',
        'merchantIdentifier' => $merchantId,
        'organization' => $org,
        'country' => 'BR'
    ];

    $res = callMercadoPagoApi('https://api.mercadopago.com/certificates/csr/generate', 'POST', $csrPayload, $accessToken);
    if ($res['httpCode'] >= 400 || empty($res['data'])) {
        http_response_code(400);
        echo json_encode([
            'success' => false,
            'error' => 'Falha ao gerar CSR na API do Mercado Pago.',
            'details' => $res['data'] ?? []
        ]);
        exit;
    }

    echo json_encode([
        'success' => true,
        'message' => 'CSR gerado com sucesso pelo Mercado Pago. Salve o arquivo .pem e faça o upload no portal Apple Developer.',
        'data' => $res['data']
    ]);
    exit;
}

// ── UTILITÁRIO 2: UPLOAD DO CERTIFICADO ASSINADO DA APPLE NO MERCADO PAGO ──
if (isset($data['action']) && $data['action'] === 'apple_pay_cert_upload') {
    nte_require_admin();
    $certificateBase64 = trim((string)($data['certificate'] ?? ''));
    $certificateId = trim((string)($data['certificateId'] ?? ''));

    if ($certificateBase64 === '') {
        http_response_code(400);
        echo json_encode(['error' => 'Certificado assinado (Base64) é obrigatório.']);
        exit;
    }

    $uploadPayload = [
        'certificate' => $certificateBase64
    ];
    if ($certificateId !== '') {
        $uploadPayload['certificate_id'] = $certificateId;
    }

    $res = callMercadoPagoApi('https://api.mercadopago.com/certificates/certificate/upload', 'POST', $uploadPayload, $accessToken);
    if ($res['httpCode'] >= 400 || empty($res['data'])) {
        http_response_code(400);
        echo json_encode([
            'success' => false,
            'error' => 'Falha ao fazer upload do certificado assinado no Mercado Pago.',
            'details' => $res['data'] ?? []
        ]);
        exit;
    }

    $publicHash = $res['data']['public_hash'] ?? $res['data']['id'] ?? '';
    if (!empty($publicHash)) {
        $settings['applePay']['certificatePublicHash'] = $publicHash;
        $settings['applePay']['enabled'] = true;
        $settings['updatedAt'] = date('c');
        saveMercadoPagoSettings($settings);
    }

    echo json_encode([
        'success' => true,
        'message' => 'Certificado Apple Pay vinculado com sucesso no Mercado Pago!',
        'publicHash' => $publicHash,
        'data' => $res['data']
    ]);
    exit;
}

// Ação: Gerar Token de Cartão via API Mercado Pago (Proxy seguro)
if (isset($data['action']) && $data['action'] === 'create_card_token') {
    nte_require_online_checkout(); // chave de checkout em "Só WhatsApp": sem pagamento online
    $settings = readMercadoPagoSettings();
    $pub = $settings['publicKey'];
    $url = MP_CARD_TOKENS_URL . '?public_key=' . urlencode($pub);

    $cardPayload = [
        'card_number' => preg_replace('/\D/', '', (string)($data['cardNumber'] ?? '')),
        'cardholder' => [
            'name' => trim((string)($data['cardholderName'] ?? '')),
            'identification' => [
                'type' => 'CPF',
                'number' => preg_replace('/\D/', '', (string)($data['cpf'] ?? ''))
            ]
        ],
        'expiration_month' => (int)($data['expirationMonth'] ?? 0),
        'expiration_year' => (int)($data['expirationYear'] ?? 0),
        'security_code' => preg_replace('/\D/', '', (string)($data['securityCode'] ?? ''))
    ];

    $chToken = curl_init($url);
    curl_setopt_array($chToken, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => json_encode($cardPayload),
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 10,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json']
    ]);
    $resToken = curl_exec($chToken);
    $codeToken = curl_getinfo($chToken, CURLINFO_HTTP_CODE);
    curl_close($chToken);

    $tokenData = $resToken ? json_decode($resToken, true) : null;
    if ($codeToken === 201 && !empty($tokenData['id'])) {
        echo json_encode(['success' => true, 'token' => $tokenData['id'], 'data' => $tokenData]);
    } else {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => $tokenData['message'] ?? 'Dados do cartão inválidos.', 'details' => $tokenData]);
    }
    exit;
}

// Ação: Consultar o status de um pagamento (usada após o desafio 3-D Secure)
if (isset($data['action']) && $data['action'] === 'check_payment') {
    $settings = readMercadoPagoSettings();
    $accessToken = (string)($settings['accessToken'] ?? '');
    $pid = preg_replace('/\D/', '', (string)($data['paymentId'] ?? ''));
    $pCode = trim((string)($data['orderCode'] ?? ''));
    if ($pid === '' || $accessToken === '') {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'paymentId obrigatório.']);
        exit;
    }
    $checked = resolveCheckedMercadoPagoPayment($pid, $pCode, $accessToken);
    $checked['success'] = !empty($checked['isApproved']);
    echo json_encode($checked, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

// Daqui para baixo tudo cria pagamento novo (Pix, cartão, Apple Pay). Com a chave de checkout em
// "Só WhatsApp" o servidor recusa; webhooks, check_payment e parcelas seguem funcionando.
nte_require_online_checkout();

$settings = readMercadoPagoSettings();
$accessToken = trim((string)($settings['accessToken'] ?? ''));

if ($accessToken === '') {
    http_response_code(500);
    echo json_encode(['error' => 'Access Token do Mercado Pago não configurado.']);
    exit;
}

$customer = $data['customer'] ?? [];
$items = $data['items'] ?? [];
$shipping = $data['shipping'] ?? null;
$action = $data['action'] ?? 'process_pix'; // 'process_pix' | 'process_card' | 'create_preference'

// Código do pedido
$orderCode = !empty($data['code']) ? strtoupper(ltrim((string)$data['code'], '#')) : 'NTE-' . rand(1000, 9999);
$displayCode = '#' . $orderCode;

// Calcula Total no Backend com Validação Estrita contra o Catálogo Oficial da Loja
$catalogMap = getCatalogProductsMap();
$itemsSubtotal = 0.0;
$validatedItems = [];

// Membro VIP (token válido) paga o preço com o desconto VIP de cada produto.
// Decidido aqui no servidor: o frontend só exibe, nunca define o valor cobrado.
$buyerVipToken = trim((string)($data['vipToken'] ?? ($customer['vipToken'] ?? '')));
$buyerIsVip = nte_vip_token_is_valid($buyerVipToken);

foreach ($items as $item) {
    $qty = max(1, (int)($item['qty'] ?? $item['quantity'] ?? 1));
    $itemId = (string)($item['id'] ?? $item['productId'] ?? '');

    // Blindagem de segurança: o preço oficial cadastrado no sistema SEMPRE prevalece sobre o frontend
    $unitPrice = 0.0;
    if ($itemId !== '' && isset($catalogMap[$itemId])) {
        $catProduct = $catalogMap[$itemId];

        // Verificação de Acesso Antecipado VIP
        $isVipExclusive = !empty($catProduct['isVipExclusive']) || !empty($catProduct['vipExclusive']);
        if ($isVipExclusive) {
            $duration = (string)($catProduct['vipReleaseDuration'] ?? '48');
            $isStillVip = false;
            if ($duration === 'forever') {
                $isStillVip = true;
            } elseif (!empty($catProduct['vipEarlyAccessUntil'])) {
                $untilTs = strtotime((string)$catProduct['vipEarlyAccessUntil']);
                if ($untilTs > time()) {
                    $isStillVip = true;
                }
            }
            if ($isStillVip) {
                $clientVipToken = trim((string)($data['vipToken'] ?? ($customer['vipToken'] ?? '')));
                $clientPhone = (string)($customer['phone'] ?? ($customer['whatsapp'] ?? ''));
                $clientEmail = (string)($customer['email'] ?? '');
                $clientInsta = (string)($customer['instagram'] ?? ($data['vipInstagram'] ?? ''));
                if (!isCustomerVip($clientVipToken, $clientPhone, $clientEmail, $clientInsta)) {
                    http_response_code(403);
                    echo json_encode([
                        'success' => false,
                        'error' => 'O produto "' . ($catProduct['name'] ?? 'exclusivo') . '" está em período de acesso exclusivo para membros NT VIP.',
                        'vipRequired' => true
                    ]);
                    exit;
                }
            }
        }

        $unitPrice = !empty($catProduct['priceNum']) ? (float)$catProduct['priceNum'] : parsePriceToFloat($catProduct['price'] ?? 0);
        // Desconto VIP só no item que veio da Coleção VIP (vipPricing) E com token válido.
        if ($buyerIsVip && !empty($item['vipPricing']) && nte_vip_discount_percent($catProduct) > 0) {
            $item['vipDiscountPercent'] = nte_vip_discount_percent($catProduct);
            $unitPrice = nte_vip_apply_discount($unitPrice, $catProduct);
        }
        $item['price'] = 'R$ ' . number_format($unitPrice, 2, ',', '.');
        $item['name'] = $catProduct['name'] ?? ($item['name'] ?? 'Produto NT Eleganz');
        if (!empty($catProduct['brand'])) {
            $item['brand'] = $catProduct['brand'];
        }
    } else {
        // Fallback apenas se o produto não for localizado pelo ID
        $unitPrice = parsePriceToFloat($item['price'] ?? 0);
    }

    if ($unitPrice <= 0) $unitPrice = 1.00;
    $itemsSubtotal += ($unitPrice * $qty);
    $validatedItems[] = $item;
}
$items = $validatedItems;

// Validação de frete contra a tabela oficial de métodos de envio
$effectiveShipping = 0.0;
if (is_array($shipping)) {
    $officialMethods = getOfficialShippingMethods();
    $shipId = strtolower(trim((string)($shipping['id'] ?? '')));
    $shipName = strtolower(trim((string)($shipping['name'] ?? '')));
    $matchedMethod = null;

    // 1. Procura método que case ID e Nome simultaneamente
    foreach ($officialMethods as $m) {
        if (empty($m['active'])) continue;
        $mId = strtolower(trim((string)($m['id'] ?? '')));
        $mName = strtolower(trim((string)($m['name'] ?? '')));
        if ($shipId !== '' && $mId === $shipId && ($shipName === '' || $mName === $shipName || strpos($shipName, $mName) !== false || strpos($mName, $shipName) !== false)) {
            $matchedMethod = $m;
            break;
        }
    }

    // 2. Se não casou ID+Nome, prioriza busca pelo Nome do método exibido no checkout
    if (!$matchedMethod && $shipName !== '') {
        foreach ($officialMethods as $m) {
            if (empty($m['active'])) continue;
            $mName = strtolower(trim((string)($m['name'] ?? '')));
            if ($mName === $shipName || strpos($shipName, $mName) !== false || strpos($mName, $shipName) !== false) {
                $matchedMethod = $m;
                break;
            }
        }
    }

    // 3. Fallback de busca por ID
    if (!$matchedMethod && $shipId !== '') {
        foreach ($officialMethods as $m) {
            if (empty($m['active'])) continue;
            $mId = strtolower(trim((string)($m['id'] ?? '')));
            if ($mId === $shipId) {
                $matchedMethod = $m;
                break;
            }
        }
    }

    if ($matchedMethod) {
        $isFree = !empty($matchedMethod['freeAbove']) && $itemsSubtotal >= (float)$matchedMethod['freeAbove'];
        $effectiveShipping = $isFree ? 0.0 : (float)($matchedMethod['price'] ?? 0);
        $shipping['price'] = $matchedMethod['price'];
        $shipping['name'] = $matchedMethod['name'];
        $shipping['effectivePrice'] = $effectiveShipping;
    } else {
        $isFree = !empty($shipping['freeAbove']) && $itemsSubtotal >= (float)$shipping['freeAbove'];
        if (!$isFree && (float)($shipping['price'] ?? 0) > 0) {
            $effectiveShipping = parsePriceToFloat($shipping['price']);
        }
    }
}

$totalAmount = round($itemsSubtotal + $effectiveShipping, 2);
if ($totalAmount <= 0) $totalAmount = 1.00;
$formattedTotal = 'R$ ' . number_format($totalAmount, 2, ',', '.');

// Captura device ID para anti-fraude Mercado Pago
$deviceId = trim((string)($data['deviceId'] ?? ''));

// Captura IP real do cliente
$clientIp = $_SERVER['HTTP_CF_CONNECTING_IP']
    ?? $_SERVER['HTTP_X_FORWARDED_FOR']
    ?? $_SERVER['HTTP_CLIENT_IP']
    ?? $_SERVER['REMOTE_ADDR']
    ?? '';
if (strpos($clientIp, ',') !== false) {
    $clientIp = trim(explode(',', $clientIp)[0]);
}

// Dados do Pagador
$custName = trim((string)($customer['name'] ?? ''));
if ($custName === '') {
    $custName = 'Cliente NT Eleganz';
}
$nameParts = explode(' ', $custName, 2);
$firstName = trim($nameParts[0]) ?: 'Cliente';
$lastName = trim($nameParts[1] ?? '') ?: 'NT Eleganz';

$cleanCpf = preg_replace('/\D/', '', (string)($customer['cpf'] ?? ($customer['cardholderCpf'] ?? '')));
$cleanPhone = preg_replace('/\D/', '', (string)($customer['phone'] ?? ''));
$areaCode = strlen($cleanPhone) >= 10 ? substr($cleanPhone, 0, 2) : '11';
$phoneNum = strlen($cleanPhone) >= 10 ? substr($cleanPhone, 2) : $cleanPhone;

$custEmail = trim((string)($customer['email'] ?? ''));
if ($custEmail === '' || !filter_var($custEmail, FILTER_VALIDATE_EMAIL)) {
    $custEmail = 'sac@nteleganz.com.br';
}

$addr = is_array($customer['address'] ?? null) ? $customer['address'] : [];
$cleanCep = preg_replace('/\D/', '', (string)($addr['cep'] ?? ''));
$streetNumber = (int)preg_replace('/\D/', '', (string)($addr['number'] ?? '0')) ?: 1;
$streetName = trim((string)($addr['street'] ?? 'Endereço'));
$neighborhood = trim((string)($addr['neighborhood'] ?? 'Bairro'));
$city = trim((string)($addr['city'] ?? 'São Paulo'));
$state = trim((string)($addr['state'] ?? 'SP'));

// Objeto payer raiz do Mercado Pago
$payer = [
    'email' => $custEmail
];
if (strlen($cleanCpf) === 11) {
    $payer['identification'] = [
        'type' => 'CPF',
        'number' => $cleanCpf
    ];
}

// Constrói additional_info estritamente alinhado às diretrizes anti-fraude do Mercado Pago
$additionalItems = [];
if (!empty($items) && is_array($items)) {
    foreach ($items as $idx => $it) {
        $pQty = max(1, (int)($it['qty'] ?? $it['quantity'] ?? 1));
        $pPrice = parsePriceToFloat($it['price'] ?? 0);
        $pTitle = trim((string)($it['name'] ?? $it['title'] ?? ('Produto ' . ($idx + 1))));
        $additionalItems[] = [
            'id' => (string)($it['id'] ?? ('item_' . ($idx + 1))),
            'title' => mb_substr($pTitle, 0, 128),
            'description' => mb_substr($pTitle, 0, 256),
            'category_id' => 'fashion',
            'quantity' => $pQty,
            'unit_price' => $pPrice > 0 ? $pPrice : round($totalAmount / max(1, count($items)), 2)
        ];
    }
}
if (empty($additionalItems)) {
    $additionalItems[] = [
        'id' => 'pedido_' . $orderCode,
        'title' => 'Pedido NT Eleganz ' . $displayCode,
        'description' => 'Produtos de Moda e Acessórios NT Eleganz',
        'category_id' => 'fashion',
        'quantity' => 1,
        'unit_price' => $totalAmount
    ];
}

$additionalPayer = [
    'first_name' => mb_substr($firstName, 0, 30),
    'last_name' => mb_substr($lastName, 0, 30),
    'phone' => [
        'area_code' => $areaCode,
        'number' => $phoneNum
    ],
    'address' => [
        'zip_code' => $cleanCep,
        'street_name' => mb_substr($streetName, 0, 60),
        'street_number' => $streetNumber
    ]
];

$additionalInfo = [
    'items' => $additionalItems,
    'payer' => $additionalPayer
];

if (!empty($cleanCep) && !empty($streetName)) {
    $additionalInfo['shipments'] = [
        'receiver_address' => [
            'zip_code' => $cleanCep,
            'street_name' => mb_substr($streetName, 0, 60),
            'street_number' => $streetNumber
        ]
    ];
}

if (!empty($clientIp)) {
    $additionalInfo['ip_address'] = $clientIp;
}

$webhookUrl = 'https://nteleganz.com.br/api/mercadopago_webhook.php';

/**
 * Garante que todos os itens possuam saldo em estoque antes de criar cobrança.
 * Em caso de indisponibilidade, libera eventual lock síncrono e responde HTTP 409.
 */
function enforceOrderStockOrExit(array $items, $stockLock = null): void {
    $stockCheck = validateOrderStockAvailability($items);
    if (empty($stockCheck['ok'])) {
        if ($stockLock !== null) {
            releaseCheckoutStockLock($stockLock);
        }
        http_response_code(409);
        echo json_encode([
            'success' => false,
            'outOfStock' => true,
            'unavailableItems' => $stockCheck['unavailable'] ?? [],
            'error' => $stockCheck['message'] ?? 'Um ou mais itens do carrinho não estão mais disponíveis em estoque.'
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        exit;
    }
}

// ── FLUXO 1: PROCESSAR PIX TRANSPARENTE ──
if ($action === 'process_pix') {
    enforceOrderStockOrExit($items);

    $pixPayload = [
        'transaction_amount' => $totalAmount,
        'description' => "Pedido NT Eleganz {$displayCode}",
        'payment_method_id' => 'pix',
        'payer' => $payer,
        'additional_info' => $additionalInfo,
        'external_reference' => $orderCode,
        'notification_url' => $webhookUrl,
        'statement_descriptor' => !empty($settings['statementDescriptor']) ? $settings['statementDescriptor'] : 'NT ELEGANZ'
    ];

    $extraHeaders = [];
    if ($deviceId !== '') {
        $extraHeaders['X-Meli-Session-Id'] = $deviceId;
    }

    $idempotencyKey = 'pix-' . $orderCode . '-' . time();
    $res = callMercadoPagoApi(MP_PAYMENTS_URL, 'POST', $pixPayload, $accessToken, $idempotencyKey, $extraHeaders);
    $payData = $res['data'] ?? [];

    if ($res['httpCode'] >= 400 || empty($payData['id'])) {
        $msg = $payData['message'] ?? 'Erro ao processar Pix com o Mercado Pago.';
        $cause = $payData['cause'][0]['description'] ?? $payData['cause'][0]['code'] ?? '';

        // Detecta conta sem chave Pix cadastrada
        if (strpos($msg, 'key enabled for QR') !== false || strpos($cause, 'Financial Identity') !== false) {
            http_response_code(400);
            echo json_encode([
                'success' => false,
                'error_type' => 'pix_key_required',
                'error' => 'Chave Pix não cadastrada na conta do Mercado Pago.',
                'message' => 'Para ativar o Pix automático no checkout, o dono da conta deve cadastrar uma chave Pix no Mercado Pago (Área Pix > Minhas Chaves). Escolha a opção Cartão de Crédito ou finalize com o Concierge no WhatsApp.',
                'canPayCard' => true
            ]);
            exit;
        }

        http_response_code(400);
        echo json_encode([
            'success' => false,
            'error' => $msg,
            'details' => $payData
        ]);
        exit;
    }

    $paymentId = (string)$payData['id'];
    $txData = $payData['point_of_interaction']['transaction_data'] ?? [];
    $qrCode = $txData['qr_code'] ?? '';
    $qrCodeBase64 = $txData['qr_code_base64'] ?? '';
    $ticketUrl = $txData['ticket_url'] ?? '';
    $status = strtolower((string)($payData['status'] ?? 'pending'));

    // Subtotal dos itens e frete para detalhamento
    $itemsSubtotalPix = 0.0;
    if (!empty($items) && is_array($items)) {
        foreach ($items as $it) {
            $qty = max(1, (int)($it['qty'] ?? $it['quantity'] ?? 1));
            $pr = parsePriceToFloat($it['price'] ?? 0);
            $itemsSubtotalPix += ($pr * $qty);
        }
    }
    $shippingPriceNumPix = isset($shipping['effectivePrice']) ? (float)$shipping['effectivePrice'] : (isset($shipping['price']) ? (float)$shipping['price'] : 0.0);
    if ($itemsSubtotalPix <= 0) {
        $itemsSubtotalPix = max(0, $totalAmount - $shippingPriceNumPix);
    }
    $formattedSubtotalPix = 'R$ ' . number_format($itemsSubtotalPix, 2, ',', '.');
    $formattedShippingPix = $shippingPriceNumPix > 0 ? ('R$ ' . number_format($shippingPriceNumPix, 2, ',', '.')) : 'Grátis';
    $shipNamePix = $shipping['name'] ?? 'Frete Padrão';

    // Registra pedido
    $orderRecord = [
        'id' => 'ord_' . time() . '_' . substr(md5($orderCode), 0, 5),
        'code' => $displayCode,
        'status' => 'novo',
        'value' => $formattedTotal,
        'baseValue' => $formattedTotal,
        'subtotal' => $formattedSubtotalPix,
        'subtotalNum' => $itemsSubtotalPix,
        'shippingCost' => $formattedShippingPix,
        'shippingNum' => $shippingPriceNumPix,
        'interestAmount' => 0.0,
        'formattedInterest' => 'R$ 0,00',
        'totalPaidAmount' => $totalAmount,
        'formattedTotalPaid' => $formattedTotal,
        'installments' => 1,
        'installmentAmount' => $totalAmount,
        'formattedInstallment' => $formattedTotal,
        'breakdown' => [
            'subtotal' => $formattedSubtotalPix,
            'subtotalNum' => $itemsSubtotalPix,
            'shipping' => $formattedShippingPix,
            'shippingNum' => $shippingPriceNumPix,
            'shippingName' => $shipNamePix,
            'interest' => 'R$ 0,00',
            'interestNum' => 0.0,
            'total' => $formattedTotal,
            'totalNum' => $totalAmount,
            'installments' => 1,
            'installmentAmount' => $formattedTotal,
            'paymentMethod' => 'pix'
        ],
        'clientName' => $customer['name'] ?? '',
        'client' => !empty($customer['name']) ? $customer['name'] : 'Cliente do site',
        'phone' => $customer['phone'] ?? '',
        'email' => $customer['email'] ?? '',
        'customer' => $customer,
        'items' => $items,
        'shipping' => $shipping,
        'channel' => 'checkout',
        'paymentMethod' => 'pix',
        'paymentStatus' => $status,
        'mercadopagoPaymentId' => $paymentId,
        'pixQrCode' => $qrCode,
        'pixQrCodeBase64' => $qrCodeBase64,
        'ticketUrl' => $ticketUrl,
        'clientIp' => $clientIp,
        'userAgent' => $_SERVER['HTTP_USER_AGENT'] ?? '',
        'createdAt' => date('c'),
        'updatedAt' => date('c')
    ];
    registerOrderInDatabase($orderRecord);

    echo json_encode([
        'success' => true,
        'paymentId' => $paymentId,
        'orderCode' => $orderCode,
        'displayCode' => $displayCode,
        'status' => $status,
        'qrCode' => $qrCode,
        'qrCodeBase64' => $qrCodeBase64,
        'ticketUrl' => $ticketUrl,
        'total' => $formattedTotal,
        'subtotal' => $formattedSubtotalPix,
        'shipping' => $formattedShippingPix,
        'shippingName' => $shipNamePix,
        'interest' => 'R$ 0,00',
        'interestNum' => 0.0,
        'installments' => 1,
        'installmentAmount' => $formattedTotal,
        'totalPaid' => $formattedTotal,
        'breakdown' => [
            'subtotal' => $formattedSubtotalPix,
            'shipping' => $formattedShippingPix,
            'shippingName' => $shipNamePix,
            'interest' => 'R$ 0,00',
            'total' => $formattedTotal,
            'installments' => 1,
            'installmentAmount' => $formattedTotal,
            'paymentMethod' => 'pix'
        ],
        'expiresAt' => $payData['date_of_expiration'] ?? null
    ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

// ── FLUXO 2: PROCESSAR CARTÃO DE CRÉDITO TRANSPARENTE ──
if ($action === 'process_card') {
    $token = trim((string)($data['token'] ?? ''));
    $paymentMethodId = strtolower(trim((string)($data['paymentMethodId'] ?? 'visa')));
    $installments = max(1, (int)($data['installments'] ?? 1));
    $issuerId = !empty($data['issuerId']) ? (string)$data['issuerId'] : null;

    if ($token === '') {
        http_response_code(400);
        echo json_encode(['error' => 'Token do cartão de crédito é obrigatório.']);
        exit;
    }

    // No cartão, o valor base enviado ao Mercado Pago é o total do pedido sem acréscimo artificial em 1x
    $cardTotalAmount = $totalAmount;
    $cardFormattedTotal = 'R$ ' . number_format($cardTotalAmount, 2, ',', '.');
    $cardAdditionalInfo = $additionalInfo;

    $cardPayload = [
        'transaction_amount' => $cardTotalAmount,
        'token' => $token,
        'description' => "Pedido NT Eleganz {$displayCode}",
        'installments' => $installments,
        'payment_method_id' => $paymentMethodId,
        'payer' => $payer,
        'additional_info' => $cardAdditionalInfo,
        'external_reference' => $orderCode,
        'notification_url' => $webhookUrl,
        'statement_descriptor' => !empty($settings['statementDescriptor']) ? $settings['statementDescriptor'] : 'NT ELEGANZ',
        // 3-D Secure 2.0. ATENÇÃO: forçar 'mandatory' retorna internal_error
        // nesta conta porque o 3DS 2.0 NÃO está ativado no Mercado Pago (é uma
        // liberação na conta, não no código). Mantemos 'optional': se/quando o
        // dono ativar o 3DS no painel do MP, o desafio passa a funcionar sozinho
        // (o frontend já trata three_ds_info/pending_challenge).
        'three_d_secure_mode' => 'optional'
    ];
    if ($issuerId) {
        $cardPayload['issuer_id'] = $issuerId;
    }

    $extraHeaders = [];
    if ($deviceId !== '') {
        $extraHeaders['X-Meli-Session-Id'] = $deviceId;
    }

    $idempotencyKey = 'card-' . $orderCode . '-' . time();
    $stockLock = acquireCheckoutStockLock();
    enforceOrderStockOrExit($items, $stockLock);

    $res = callMercadoPagoApi(MP_PAYMENTS_URL, 'POST', $cardPayload, $accessToken, $idempotencyKey, $extraHeaders);
    $payData = $res['data'] ?? [];

    if ($res['httpCode'] >= 400 || empty($payData['id'])) {
        releaseCheckoutStockLock($stockLock);
        $errMsg = $payData['message'] ?? 'Falha ao processar pagamento com cartão.';
        http_response_code(400);
        echo json_encode([
            'success' => false,
            'error' => $errMsg,
            'details' => $payData
        ]);
        exit;
    }

    $paymentId = (string)$payData['id'];
    $status = strtolower((string)($payData['status'] ?? 'pending'));
    $statusDetail = (string)($payData['status_detail'] ?? '');
    $isApproved = ($status === 'approved');

    // Mapeia mensagens amigáveis de status
    $statusMessages = [
        'accredited' => 'Pagamento aprovado com sucesso!',
        'pending_challenge' => 'Autenticação do banco necessária. Conclua a verificação para finalizar.',
        'pending_contingency' => 'Pagamento em análise pelo Mercado Pago. Confirmação em instantes.',
        'pending_review_manual' => 'Pagamento em análise de segurança. Avisaremos por e-mail.',
        'cc_rejected_bad_filled_card_number' => 'Número do cartão incorreto.',
        'cc_rejected_bad_filled_date' => 'Data de validade incorreta.',
        'cc_rejected_bad_filled_other' => 'Dados do cartão incorretos.',
        'cc_rejected_bad_filled_security_code' => 'Código de segurança (CVV) inválido.',
        'cc_rejected_blacklist' => 'Pagamento não autorizado.',
        'cc_rejected_call_for_authorize' => 'Cartão não autorizado. Ligue para o banco emissor.',
        'cc_rejected_card_disabled' => 'Cartão bloqueado. Ligue para o banco emissor.',
        'cc_rejected_duplicated_payment' => 'Você já efetuou um pagamento semelhante recentemente.',
        'cc_rejected_high_risk' => 'Pagamento recusado por segurança.',
        'cc_rejected_insufficient_amount' => 'Saldo insuficiente no cartão.',
        'cc_rejected_invalid_installments' => 'Número de parcelas não suportado para este cartão.'
    ];
    $userMsg = $statusMessages[$statusDetail] ?? ($isApproved ? 'Pagamento aprovado!' : 'Pagamento não concluído. Verifique os dados ou tente outro cartão.');

    // Extrai valores reais da transação do Mercado Pago com juros de parcelamento
    $baseAmount = (float)($payData['transaction_amount'] ?? $cardTotalAmount);
    $totalPaidAmount = isset($payData['transaction_details']['total_paid_amount'])
        ? (float)$payData['transaction_details']['total_paid_amount']
        : $baseAmount;
    $installmentAmount = isset($payData['transaction_details']['installment_amount'])
        ? (float)$payData['transaction_details']['installment_amount']
        : ($totalPaidAmount / max(1, $installments));
    $interestAmount = max(0, round($totalPaidAmount - $baseAmount, 2));

    // Subtotal dos itens
    $itemsSubtotal = 0.0;
    if (!empty($items) && is_array($items)) {
        foreach ($items as $it) {
            $qty = max(1, (int)($it['qty'] ?? $it['quantity'] ?? 1));
            $pr = parsePriceToFloat($it['price'] ?? 0);
            $itemsSubtotal += ($pr * $qty);
        }
    }
    $shippingPriceNum = isset($shipping['effectivePrice']) ? (float)$shipping['effectivePrice'] : (isset($shipping['price']) ? (float)$shipping['price'] : 0.0);
    if ($itemsSubtotal <= 0) {
        $itemsSubtotal = max(0, $baseAmount - $shippingPriceNum);
    }

    $formattedSubtotal = 'R$ ' . number_format($itemsSubtotal, 2, ',', '.');
    $formattedShipping = $shippingPriceNum > 0 ? ('R$ ' . number_format($shippingPriceNum, 2, ',', '.')) : 'Grátis';
    $formattedInterest = 'R$ ' . number_format($interestAmount, 2, ',', '.');
    $formattedTotalPaid = 'R$ ' . number_format($totalPaidAmount, 2, ',', '.');
    $formattedInstallment = 'R$ ' . number_format($installmentAmount, 2, ',', '.');
    $shipName = $shipping['name'] ?? 'Frete Padrão';

    // Registra pedido
    $orderRecord = [
        'id' => 'ord_' . time() . '_' . substr(md5($orderCode), 0, 5),
        'code' => $displayCode,
        'status' => $isApproved ? 'pago' : 'novo',
        'value' => $formattedTotalPaid, // Valor total pago pelo cliente (com juros se parcelado)
        'baseValue' => $cardFormattedTotal,
        'subtotal' => $formattedSubtotal,
        'subtotalNum' => $itemsSubtotal,
        'shippingCost' => $formattedShipping,
        'shippingNum' => $shippingPriceNum,
        'interestAmount' => $interestAmount,
        'formattedInterest' => $formattedInterest,
        'totalPaidAmount' => $totalPaidAmount,
        'formattedTotalPaid' => $formattedTotalPaid,
        'installments' => $installments,
        'installmentAmount' => $installmentAmount,
        'formattedInstallment' => $formattedInstallment,
        'breakdown' => [
            'subtotal' => $formattedSubtotal,
            'subtotalNum' => $itemsSubtotal,
            'shipping' => $formattedShipping,
            'shippingNum' => $shippingPriceNum,
            'shippingName' => $shipName,
            'interest' => $formattedInterest,
            'interestNum' => $interestAmount,
            'total' => $formattedTotalPaid,
            'totalNum' => $totalPaidAmount,
            'installments' => $installments,
            'installmentAmount' => $formattedInstallment,
            'paymentMethod' => 'credit_card'
        ],
        'clientName' => $customer['name'] ?? '',
        'client' => !empty($customer['name']) ? $customer['name'] : 'Cliente do site',
        'phone' => $customer['phone'] ?? '',
        'email' => $customer['email'] ?? '',
        'customer' => $customer,
        'items' => $items,
        'shipping' => $shipping,
        'channel' => 'checkout',
        'paymentMethod' => 'credit_card',
        'paymentMethodDetail' => 'cartao_' . $paymentMethodId,
        'paymentStatus' => $status,
        'statusDetail' => $statusDetail,
        'mercadopagoPaymentId' => $paymentId,
        'paidAt' => $isApproved ? ($payData['date_approved'] ?? date('c')) : null,
        'clientIp' => $_SERVER['HTTP_CF_CONNECTING_IP'] ?? $_SERVER['HTTP_X_FORWARDED_FOR'] ?? $_SERVER['REMOTE_ADDR'] ?? '',
        'userAgent' => $_SERVER['HTTP_USER_AGENT'] ?? '',
        'createdAt' => date('c'),
        'updatedAt' => date('c')
    ];
    $savedOrder = registerOrderInDatabase($orderRecord);
    releaseCheckoutStockLock($stockLock);

    if ($isApproved && $savedOrder && !empty($savedOrder['stockConflict'])) {
        handlePaidOrderStockConflict($savedOrder, $paymentId, $accessToken);
        http_response_code(409);
        echo json_encode([
            'success' => false,
            'outOfStock' => true,
            'stockConflict' => true,
            'refunded' => true,
            'error' => 'Esta peça única acabou de ser adquirida por outro cliente. O pagamento foi estornado automaticamente no Mercado Pago.'
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        exit;
    }

    if ($isApproved) {
        try {
            require_once __DIR__ . '/send_order_email.php';
            sendOrderConfirmationEmail($orderRecord);
        } catch (\Throwable $e) {}

        try {
            require_once __DIR__ . '/tracking.php';
            sendMetaConversionsApiPurchase($orderRecord);
        } catch (\Throwable $e) {}
    }

    // 3-D Secure: o banco exige o desafio. Devolve os dados para o frontend
    // renderizar o iframe de autenticação. O pedido fica pendente até o
    // webhook (ou o polling de check_payment) confirmar.
    $requiresChallenge = ($status === 'pending' && $statusDetail === 'pending_challenge'
        && !empty($payData['three_ds_info']['external_resource_url']));

    echo json_encode([
        'success' => $isApproved,
        'requiresChallenge' => $requiresChallenge,
        'threeDSInfo' => $requiresChallenge ? $payData['three_ds_info'] : null,
        'status' => $status,
        'statusDetail' => $statusDetail,
        'message' => $userMsg,
        'paymentId' => $paymentId,
        'orderCode' => $orderCode,
        'displayCode' => $displayCode,
        'total' => $formattedTotalPaid,
        'subtotal' => $formattedSubtotal,
        'shipping' => $formattedShipping,
        'shippingName' => $shipName,
        'interest' => $formattedInterest,
        'interestNum' => $interestAmount,
        'installments' => $installments,
        'installmentAmount' => $formattedInstallment,
        'totalPaid' => $formattedTotalPaid,
        'breakdown' => [
            'subtotal' => $formattedSubtotal,
            'shipping' => $formattedShipping,
            'shippingName' => $shipName,
            'interest' => $formattedInterest,
            'total' => $formattedTotalPaid,
            'installments' => $installments,
            'installmentAmount' => $formattedInstallment,
            'paymentMethod' => 'credit_card'
        ]
    ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

// ── FLUXO 4: PROCESSAR APPLE PAY TRANSPARENTE ──
if ($action === 'process_apple_pay') {
    $token = trim((string)($data['token'] ?? ''));
    $paymentMethodId = strtolower(trim((string)($data['paymentMethodId'] ?? 'visa')));
    if ($token === '') {
        http_response_code(400);
        echo json_encode(['error' => 'Token do Apple Pay é obrigatório.']);
        exit;
    }

    $appleFormattedTotal = 'R$ ' . number_format($totalAmount, 2, ',', '.');

    // Tenta primeiro via Orders API (recomendada oficialmente pelo Mercado Pago para Apple Pay)
    $ordersPayload = [
        'type' => 'online',
        'processing_mode' => 'automatic',
        'total_amount' => number_format($totalAmount, 2, '.', ''),
        'currency_id' => 'BRL',
        'external_reference' => $orderCode,
        'payer' => [
            'email' => $payer['email'] ?? 'cliente@nteleganz.com.br',
            'identification' => [
                'type' => 'CPF',
                'number' => preg_replace('/\D/', '', (string)($customer['cpf'] ?? '00000000000'))
            ]
        ],
        'transactions' => [
            'payments' => [
                [
                    'amount' => number_format($totalAmount, 2, '.', ''),
                    'payment_method' => [
                        'id' => $paymentMethodId,
                        'type' => 'credit_card',
                        'token' => $token,
                        'installments' => 1
                    ]
                ]
            ]
        ]
    ];

    $idempotencyKey = 'applepay-' . $orderCode . '-' . time();
    $appleStockLock = acquireCheckoutStockLock();
    enforceOrderStockOrExit($items, $appleStockLock);

    $res = callMercadoPagoApi('https://api.mercadopago.com/v1/orders', 'POST', $ordersPayload, $accessToken, $idempotencyKey);
    $payData = $res['data'] ?? [];

    // Fallback para Payments API caso necessário
    if ($res['httpCode'] >= 400 || empty($payData['id'])) {
        $paymentsPayload = [
            'transaction_amount' => $totalAmount,
            'token' => $token,
            'description' => "Pedido NT Eleganz {$displayCode} (Apple Pay)",
            'installments' => 1,
            'payment_method_id' => $paymentMethodId,
            'payer' => $payer,
            'external_reference' => $orderCode,
            'notification_url' => $webhookUrl,
            'statement_descriptor' => !empty($settings['statementDescriptor']) ? $settings['statementDescriptor'] : 'NT ELEGANZ'
        ];
        $res = callMercadoPagoApi(MP_PAYMENTS_URL, 'POST', $paymentsPayload, $accessToken, $idempotencyKey . '-fb');
        $payData = $res['data'] ?? [];
    }

    if ($res['httpCode'] >= 400 || empty($payData['id'])) {
        releaseCheckoutStockLock($appleStockLock);
        $errMsg = $payData['message'] ?? 'Falha ao processar pagamento com Apple Pay.';
        http_response_code(400);
        echo json_encode([
            'success' => false,
            'error' => $errMsg,
            'details' => $payData
        ]);
        exit;
    }

    $paymentId = (string)$payData['id'];
    $status = strtolower((string)($payData['status'] ?? 'pending'));
    $statusDetail = (string)($payData['status_detail'] ?? '');
    $isApproved = ($status === 'approved' || $status === 'authorized');

    // Registra pedido
    $orderRecord = [
        'id' => 'ord_' . time() . '_' . substr(md5($orderCode), 0, 5),
        'code' => $displayCode,
        'status' => $isApproved ? 'pago' : 'novo',
        'value' => $appleFormattedTotal,
        'clientName' => $customer['name'] ?? '',
        'clientEmail' => $customer['email'] ?? '',
        'clientPhone' => $customer['phone'] ?? '',
        'clientCpf' => $customer['cpf'] ?? '',
        'shippingAddress' => $address,
        'shippingMethod' => $shipping['name'] ?? 'Frete Especial',
        'shippingCost' => number_format($effectiveShipping, 2, ',', '.'),
        'paymentMethod' => 'apple_pay',
        'paymentStatus' => $status,
        'paymentDetails' => [
            'provider' => 'mercadopago',
            'method' => 'apple_pay',
            'cardBrand' => $paymentMethodId,
            'paymentId' => $paymentId,
            'statusDetail' => $statusDetail,
            'installments' => 1
        ],
        'items' => $items,
        'createdAt' => date('c'),
        'paidAt' => $isApproved ? date('c') : null,
        'mercadopagoPaymentId' => $paymentId
    ];

    $savedAppleOrder = registerOrderInDatabase($orderRecord);
    releaseCheckoutStockLock($appleStockLock);

    if ($isApproved && $savedAppleOrder && !empty($savedAppleOrder['stockConflict'])) {
        handlePaidOrderStockConflict($savedAppleOrder, $paymentId, $accessToken);
        http_response_code(409);
        echo json_encode([
            'success' => false,
            'outOfStock' => true,
            'stockConflict' => true,
            'refunded' => true,
            'error' => 'Esta peça única acabou de ser adquirida por outro cliente. O pagamento foi estornado automaticamente no Mercado Pago.'
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        exit;
    }

    if ($isApproved) {
        try {
            require_once __DIR__ . '/send_order_email.php';
            sendOrderConfirmationEmail($orderRecord);
        } catch (\Throwable $e) {}

        try {
            require_once __DIR__ . '/tracking.php';
            sendMetaConversionsApiPurchase($orderRecord);
        } catch (\Throwable $e) {}
    }

    echo json_encode([
        'success' => $isApproved,
        'status' => $status,
        'statusDetail' => $statusDetail,
        'message' => $isApproved ? 'Pagamento Apple Pay aprovado com sucesso!' : 'Pagamento Apple Pay em análise.',
        'paymentId' => $paymentId,
        'orderCode' => $orderCode,
        'displayCode' => $displayCode,
        'total' => $appleFormattedTotal
    ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

// ── FLUXO 3: CRIAR PREFERÊNCIA (FALLBACK CHECKOUT PRO) ──
enforceOrderStockOrExit($items);
$mpItems = [];
foreach ($items as $item) {
    $qty = max(1, (int)($item['qty'] ?? 1));
    $unitPrice = parsePriceToFloat($item['price'] ?? 0);
    if ($unitPrice <= 0) $unitPrice = 1.00;
    $descParts = array_filter([$item['brand'] ?? '', $item['name'] ?? 'Produto NT Eleganz']);
    $title = mb_substr(implode(' - ', $descParts), 0, 120);

    $mpItems[] = [
        'id' => (string)($item['id'] ?? uniqid('item_')),
        'title' => $title,
        'description' => $title,
        'quantity' => $qty,
        'unit_price' => $unitPrice,
        'currency_id' => 'BRL'
    ];
}
if ($effectiveShipping > 0) {
    $mpItems[] = [
        'id' => 'shipping_cost',
        'title' => 'Frete: ' . mb_substr($shipping['name'] ?? 'Frete Especial', 0, 50),
        'quantity' => 1,
        'unit_price' => $effectiveShipping,
        'currency_id' => 'BRL'
    ];
}

$prefPayload = [
    'items' => $mpItems,
    'payer' => $payer,
    'back_urls' => [
        'success' => "https://nteleganz.com.br/pedido/?code={$orderCode}&status=success",
        'failure' => "https://nteleganz.com.br/pedido/?code={$orderCode}&status=failure",
        'pending' => "https://nteleganz.com.br/pedido/?code={$orderCode}&status=pending"
    ],
    'auto_return' => 'approved',
    'notification_url' => $webhookUrl,
    'external_reference' => $orderCode,
    'statement_descriptor' => !empty($settings['statementDescriptor']) ? $settings['statementDescriptor'] : 'NT ELEGANZ'
];

$res = callMercadoPagoApi(MP_PREFERENCES_URL, 'POST', $prefPayload, $accessToken);
$resData = $res['data'] ?? [];
$checkoutUrl = $resData['init_point'] ?? null;

if (!$checkoutUrl || $res['httpCode'] >= 400) {
    http_response_code(502);
    echo json_encode([
        'error' => 'Falha ao gerar sessão de pagamento no Mercado Pago.',
        'details' => $resData['message'] ?? 'Erro de comunicação'
    ]);
    exit;
}

echo json_encode([
    'success' => true,
    'orderCode' => $orderCode,
    'displayCode' => $displayCode,
    'checkoutUrl' => $checkoutUrl,
    'total' => $formattedTotal
], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
