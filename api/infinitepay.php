<?php
/**
 * NT Eleganz — Integração de Checkout Seguro InfinitePay
 * Cria o pedido pendente com validação de catálogo, VIP e estoque de peça única,
 * gera a sessão na API da InfinitePay com todos os dados de produto, cliente e endereço,
 * e retorna a URL oficial de pagamento.
 */

declare(strict_types=1);

date_default_timezone_set('America/Sao_Paulo');

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit;
}

require_once __DIR__ . '/lib/checkout_mode.php';
require_once __DIR__ . '/lib/vip_auth.php';
require_once __DIR__ . '/orders_helper.php';

nte_require_online_checkout();

const INFINITE_API_KEY = 'inchk_NN5xxnfdy3fprsmHaHcIOgXVqP2GfE6_pUcseRD7JBQ';
const INFINITE_HANDLE = 'nteleganz';
const INFINITE_LINKS_URL = 'https://api.checkout.infinitepay.io/links';

function nte_inf_parse_price_cents($price): int
{
    if (is_numeric($price)) {
        return (int)round((float)$price * 100);
    }
    $cleaned = preg_replace('/[^\d,.]/', '', (string)$price);
    if (strpos($cleaned, ',') !== false) {
        $cleaned = str_replace('.', '', $cleaned);
        $cleaned = str_replace(',', '.', $cleaned);
    }
    return (int)round(((float)$cleaned) * 100);
}

function nte_inf_catalog_map(): array
{
    $products = [];
    $productsFile = __DIR__ . '/../data/products.json';
    if (file_exists($productsFile)) {
        $raw = @file_get_contents($productsFile);
        $data = $raw ? @json_decode($raw, true) : null;
        if (is_array($data) && !empty($data['products']) && is_array($data['products'])) {
            $products = $data['products'];
        }
    }

    if (empty($products)) {
        $ch = curl_init('https://137-131-233-254.sslip.io/nteleganz/api/products');
        if ($ch) {
            curl_setopt_array($ch, [
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_CONNECTTIMEOUT => 3,
                CURLOPT_TIMEOUT => 5,
                CURLOPT_SSL_VERIFYPEER => false,
                CURLOPT_SSL_VERIFYHOST => 0,
            ]);
            $res = curl_exec($ch);
            curl_close($ch);
            $vpsData = $res ? @json_decode($res, true) : null;
            if (is_array($vpsData) && !empty($vpsData['products']) && is_array($vpsData['products'])) {
                $products = $vpsData['products'];
            }
        }
    }

    $byId = [];
    $byName = [];
    foreach ($products as $p) {
        if (!is_array($p)) continue;
        if (!empty($p['id'])) $byId[(string)$p['id']] = $p;
        if (!empty($p['slug'])) $byId[(string)$p['slug']] = $p;
        $nameKey = mb_strtolower(trim((string)($p['name'] ?? '')));
        if ($nameKey !== '') $byName[$nameKey] = $p;
    }
    return ['byId' => $byId, 'byName' => $byName];
}

function nte_inf_resolve_shipping_cents(array $shipping, float $subtotalFloat): array
{
    $liveFile = __DIR__ . '/../data/shipping_methods.live.json';
    $baseFile = __DIR__ . '/../data/shipping_methods.json';
    $file = file_exists($liveFile) ? $liveFile : $baseFile;

    $methods = [];
    if (file_exists($file)) {
        $decoded = @json_decode((string)@file_get_contents($file), true);
        if (is_array($decoded)) {
            $methods = isset($decoded['methods']) && is_array($decoded['methods']) ? $decoded['methods'] : $decoded;
        }
    }

    $shipId = (string)($shipping['id'] ?? '');
    $matched = null;
    foreach ($methods as $m) {
        if (is_array($m) && (string)($m['id'] ?? '') === $shipId) {
            $matched = $m;
            break;
        }
    }

    if ($matched !== null) {
        $freeAbove = isset($matched['freeAbove']) ? (float)$matched['freeAbove'] : 0.0;
        $rawPrice = (float)($matched['price'] ?? 0);
        $effective = ($freeAbove > 0 && $subtotalFloat >= $freeAbove) ? 0.0 : $rawPrice;
        return [
            'cents' => max(0, (int)round($effective * 100)),
            'name' => (string)($matched['name'] ?? ($shipping['name'] ?? 'Frete Especial Segurado')),
            'deadline' => (string)($matched['deadline'] ?? ($shipping['deadline'] ?? '3 a 7 dias úteis')),
        ];
    }

    $fallbackPrice = isset($shipping['effectivePrice'])
        ? (float)$shipping['effectivePrice']
        : (float)($shipping['price'] ?? 0);

    return [
        'cents' => max(0, (int)round($fallbackPrice * 100)),
        'name' => (string)($shipping['name'] ?? 'Frete Especial Segurado'),
        'deadline' => (string)($shipping['deadline'] ?? '3 a 7 dias úteis'),
    ];
}

$rawInput = file_get_contents('php://input');
$data = $rawInput ? json_decode($rawInput, true) : null;

if (!is_array($data) || empty($data['items']) || !is_array($data['items']) || !isset($data['customer']) || !is_array($data['customer'])) {
    http_response_code(400);
    echo json_encode(['error' => 'Dados incompletos. Forneça "items" e "customer".'], JSON_UNESCAPED_UNICODE);
    exit;
}

$customer = $data['customer'];
$items = $data['items'];
$shipping = is_array($data['shipping'] ?? null) ? $data['shipping'] : [];

$orderCode = !empty($data['code']) ? strtoupper(ltrim((string)$data['code'], '#')) : 'NTE-' . rand(1000, 9999);
$displayCode = '#' . $orderCode;

$infiniteCatalog = nte_inf_catalog_map();
$catalogById = $infiniteCatalog['byId'] ?? [];
$catalogByName = $infiniteCatalog['byName'] ?? [];
$buyerIsVip = nte_vip_token_is_valid(trim((string)($data['vipToken'] ?? ($customer['vipToken'] ?? ''))));

$infiniteItems = [];
$normalizedItems = [];
$subtotalCents = 0;

foreach ($items as $item) {
    if (!is_array($item)) continue;
    $qty = max(1, (int)($item['qty'] ?? 1));
    $itemId = (string)($item['id'] ?? $item['productId'] ?? '');
    $itemNameKey = mb_strtolower(trim((string)($item['name'] ?? '')));
    $catProduct = ($itemId !== '' && isset($catalogById[$itemId]))
        ? $catalogById[$itemId]
        : (($itemNameKey !== '' && isset($catalogByName[$itemNameKey])) ? $catalogByName[$itemNameKey] : null);

    if ($catProduct !== null) {
        $isVipExclusive = !empty($catProduct['isVipExclusive']) || !empty($catProduct['vipExclusive']);
        if ($isVipExclusive) {
            $duration = (string)($catProduct['vipReleaseDuration'] ?? '48');
            $isStillVip = ($duration === 'forever');
            if (!$isStillVip && !empty($catProduct['vipEarlyAccessUntil'])) {
                $untilTs = strtotime((string)$catProduct['vipEarlyAccessUntil']);
                if ($untilTs > time()) {
                    $isStillVip = true;
                }
            }
            if ($isStillVip && !$buyerIsVip) {
                http_response_code(403);
                echo json_encode([
                    'error' => 'O produto "' . ($catProduct['name'] ?? 'exclusivo') . '" está em período de acesso exclusivo para membros NT VIP.',
                    'vipRequired' => true
                ], JSON_UNESCAPED_UNICODE);
                exit;
            }
        }

        $parsedPriceCents = nte_inf_parse_price_cents($catProduct['price'] ?? 0);
        $unitPriceCents = $parsedPriceCents > 0
            ? $parsedPriceCents
            : (!empty($catProduct['priceNum']) ? (int)round((float)$catProduct['priceNum'] * 100) : 0);

        if ($buyerIsVip && !empty($item['vipPricing']) && nte_vip_discount_percent($catProduct) > 0) {
            $unitPriceCents = (int)round(nte_vip_apply_discount($unitPriceCents / 100, $catProduct) * 100);
        }

        $itemName = (string)($catProduct['name'] ?? ($item['name'] ?? 'Produto NT Eleganz'));
        $itemBrand = (string)($catProduct['brand'] ?? ($item['brand'] ?? 'NT Eleganz'));
        $itemImage = (string)($item['image'] ?? ($catProduct['image'] ?? ($catProduct['images'][0] ?? '')));
    } else {
        $unitPriceCents = nte_inf_parse_price_cents($item['price'] ?? 0);
        $itemName = (string)($item['name'] ?? 'Produto NT Eleganz');
        $itemBrand = (string)($item['brand'] ?? 'NT Eleganz');
        $itemImage = (string)($item['image'] ?? '');
    }

    if ($unitPriceCents <= 0) {
        $unitPriceCents = 100;
    }

    $sizeStr = trim((string)($item['size'] ?? ''));
    $colorStr = trim((string)($item['color'] ?? ''));

    // Nome e descrição completos enviados para a tela externa da InfinitePay
    $variantParts = [];
    if ($sizeStr !== '') $variantParts[] = 'Tam: ' . $sizeStr;
    if ($colorStr !== '') $variantParts[] = 'Cor: ' . $colorStr;
    $variantLabel = !empty($variantParts) ? ' (' . implode(' | ', $variantParts) . ')' : '';

    $displayItemName = trim(($itemBrand !== '' ? $itemBrand . ' - ' : '') . $itemName . $variantLabel);
    $fullDesc = trim("{$qty}x {$itemBrand} {$itemName}" . ($variantLabel !== '' ? " {$variantLabel}" : ''));

    $infiniteItems[] = [
        'name' => mb_substr($displayItemName, 0, 80),
        'quantity' => $qty,
        'price' => $unitPriceCents,
        'description' => mb_substr($fullDesc, 0, 120)
    ];

    $unitFloat = $unitPriceCents / 100;
    $normalizedItems[] = [
        'id' => $itemId,
        'brand' => $itemBrand,
        'name' => $itemName,
        'size' => $sizeStr,
        'color' => $colorStr,
        'qty' => $qty,
        'priceNum' => $unitFloat,
        'price' => 'R$ ' . number_format($unitFloat, 2, ',', '.'),
        'image' => $itemImage,
        'vipPricing' => !empty($item['vipPricing']),
    ];

    $subtotalCents += ($unitPriceCents * $qty);
}

if (empty($normalizedItems)) {
    http_response_code(400);
    echo json_encode(['error' => 'Nenhum item válido informado para o pedido.'], JSON_UNESCAPED_UNICODE);
    exit;
}

// Verifica estoque disponível (bloqueia peça única já vendida antes de gerar link)
$stockLock = acquireCheckoutStockLock();
try {
    $stockCheck = validateOrderStockAvailability($normalizedItems);
    if (empty($stockCheck['ok'])) {
        http_response_code(409);
        echo json_encode([
            'error' => $stockCheck['message'] ?? 'Uma ou mais peças do seu carrinho acabaram de ser vendidas.',
            'stockUnavailable' => true
        ], JSON_UNESCAPED_UNICODE);
        exit;
    }
} finally {
    releaseCheckoutStockLock($stockLock);
}

// Frete calculado no servidor
$shippingResolved = nte_inf_resolve_shipping_cents($shipping, $subtotalCents / 100);
$shippingCents = $shippingResolved['cents'];
$shippingName = $shippingResolved['name'];
$shippingDeadline = $shippingResolved['deadline'];

if ($shippingCents > 0) {
    $infiniteItems[] = [
        'name' => mb_substr('Frete: ' . $shippingName, 0, 80),
        'quantity' => 1,
        'price' => $shippingCents,
        'description' => mb_substr("Frete: {$shippingName} ({$shippingDeadline})", 0, 120)
    ];
}

$totalCents = $subtotalCents + $shippingCents;

// Formata telefone para o padrão E.164 exigido pela InfinitePay (+55...)
$rawPhone = preg_replace('/\D/', '', (string)($customer['phone'] ?? ''));
if (strlen($rawPhone) === 10 || strlen($rawPhone) === 11) {
    $formattedPhone = '+55' . $rawPhone;
} elseif (strlen($rawPhone) > 11 && strpos($rawPhone, '55') === 0) {
    $formattedPhone = '+' . $rawPhone;
} elseif (strlen($rawPhone) > 11) {
    $formattedPhone = '+' . $rawPhone;
} else {
    $formattedPhone = '';
}

$infiniteCustomer = [
    'name' => trim((string)($customer['name'] ?? '')),
    'email' => trim((string)($customer['email'] ?? ''))
];
if ($formattedPhone !== '') {
    $infiniteCustomer['phone_number'] = $formattedPhone;
}

$addr = is_array($customer['address'] ?? null) ? $customer['address'] : [];
$cleanCep = preg_replace('/\D/', '', (string)($addr['cep'] ?? ''));

$infiniteAddress = [
    'cep' => $cleanCep,
    'street' => trim((string)($addr['street'] ?? '')),
    'neighborhood' => trim((string)($addr['neighborhood'] ?? '')),
    'number' => trim((string)($addr['number'] ?? '')),
    'complement' => trim((string)($addr['complement'] ?? '')),
    'city' => trim((string)($addr['city'] ?? '')),
    'state' => strtoupper(trim((string)($addr['state'] ?? '')))
];

$redirectUrl = "https://nteleganz.com.br/pedido/?code={$orderCode}";
$webhookUrl = "https://nteleganz.com.br/api/infinitepay_webhook.php";

$payload = [
    'handle' => INFINITE_HANDLE,
    'items' => $infiniteItems,
    'order_nsu' => $orderCode,
    'order_id' => $orderCode,
    'redirect_url' => $redirectUrl,
    'webhook_url' => $webhookUrl,
    'customer' => $infiniteCustomer,
    'address' => $infiniteAddress
];

$ch = curl_init(INFINITE_LINKS_URL);
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_POSTFIELDS => json_encode($payload, JSON_UNESCAPED_UNICODE),
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_CONNECTTIMEOUT => 5,
    CURLOPT_TIMEOUT => 15,
    CURLOPT_HTTPHEADER => [
        'Content-Type: application/json',
        'Authorization: Bearer ' . INFINITE_API_KEY
    ]
]);

$response = curl_exec($ch);
$httpCode = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
$curlErr = curl_error($ch);
curl_close($ch);

$resData = $response ? json_decode($response, true) : null;
$checkoutUrl = $resData['url'] ?? null;

if (!$checkoutUrl || $httpCode >= 400) {
    http_response_code(502);
    echo json_encode([
        'error' => 'Falha ao gerar checkout na InfinitePay.',
        'details' => $resData['message'] ?? $resData['error'] ?? ($curlErr ?: 'Erro desconhecido')
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

$subtotalFloat = $subtotalCents / 100;
$shippingFloat = $shippingCents / 100;
$totalFloat = $totalCents / 100;

$formattedSubtotal = 'R$ ' . number_format($subtotalFloat, 2, ',', '.');
$formattedShipping = $shippingFloat > 0 ? ('R$ ' . number_format($shippingFloat, 2, ',', '.')) : 'Grátis';
$formattedTotal = 'R$ ' . number_format($totalFloat, 2, ',', '.');

$orderRecord = [
    'id' => 'ord_' . time() . '_' . substr(md5($orderCode), 0, 6),
    'code' => $displayCode,
    'status' => 'novo',
    'channel' => 'Checkout Online',
    'value' => $formattedTotal,
    'formattedTotalPaid' => $formattedTotal,
    'totalPaidAmount' => $totalFloat,
    'subtotal' => $formattedSubtotal,
    'subtotalNum' => $subtotalFloat,
    'shippingCost' => $formattedShipping,
    'shippingNum' => $shippingFloat,
    'clientName' => $customer['name'] ?? '',
    'client' => $customer['name'] ?? '',
    'cpf' => preg_replace('/\D/', '', (string)($customer['cpf'] ?? '')),
    'phone' => $customer['phone'] ?? '',
    'email' => $customer['email'] ?? '',
    'customer' => $customer,
    'items' => $normalizedItems,
    'shipping' => [
        'id' => $shipping['id'] ?? '',
        'name' => $shippingName,
        'deadline' => $shippingDeadline,
        'price' => $shippingFloat,
        'effectivePrice' => $shippingFloat,
    ],
    'paymentMethod' => 'infinitepay',
    'paymentMethodDetail' => 'infinitepay',
    'paymentStatus' => 'pending',
    'checkoutUrl' => $checkoutUrl,
    'tracking' => is_array($data['tracking'] ?? null) ? $data['tracking'] : [],
    'clientIp' => $_SERVER['HTTP_CF_CONNECTING_IP'] ?? $_SERVER['HTTP_X_FORWARDED_FOR'] ?? $_SERVER['REMOTE_ADDR'] ?? '',
    'userAgent' => $_SERVER['HTTP_USER_AGENT'] ?? '',
    'createdAt' => date('c'),
    'updatedAt' => date('c')
];

persistOrder($orderRecord);

echo json_encode([
    'success' => true,
    'orderCode' => $orderCode,
    'displayCode' => $displayCode,
    'checkoutUrl' => $checkoutUrl,
    'total' => $formattedTotal
], JSON_UNESCAPED_UNICODE);
