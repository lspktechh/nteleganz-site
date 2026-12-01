<?php
/**
 * NT Eleganz - Helper Unificado de Persistência de Pedidos
 * Garante salvamento atômico local em data/orders.json e sincronização com VPS PostgreSQL
 */

date_default_timezone_set('America/Sao_Paulo');

require_once __DIR__ . '/lib/vps_secret.php';
require_once __DIR__ . '/lib/live_data.php';

/**
 * De quanto em quanto tempo (segundos) a lista de pedidos é mesclada com a VPS.
 * Antes, TODA listagem (o painel lista ao abrir e a cada 25s) consultava a VPS, que leva de 0,5s a 7s,
 * e regravava o arquivo inteiro de pedidos. Os pedidos são gravados primeiro no arquivo local
 * (saveOrder), então a VPS só acrescenta o que foi criado fora daqui.
 */
if (!defined('NTE_ORDERS_VPS_SYNC_INTERVAL')) {
    define('NTE_ORDERS_VPS_SYNC_INTERVAL', 120);
}

if (!defined('ORDERS_FILE')) {
    define('ORDERS_FILE', __DIR__ . '/../data/orders.json');
}
if (!defined('VPS_API_ORDERS')) {
    define('VPS_API_ORDERS', 'https://137-131-233-254.sslip.io/nteleganz/api/orders');
}

function callVpsOrders(string $method, string $url, ?array $body = null): ?array {
    $ch = curl_init($url);
    if (!$ch) return null;

    // A API de pedidos da VPS exige a chave interna (dados pessoais de clientes).
    $headers = ['Accept: application/json', nte_vps_secret_header()];
    if ($body !== null) {
        $headers[] = 'Content-Type: application/json';
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
    }

    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 2);
    curl_setopt($ch, CURLOPT_TIMEOUT, 3);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, 0);

    $response = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);

    if ($response === false || $httpCode < 200 || $httpCode >= 400) {
        return null;
    }

    $decoded = json_decode($response, true);
    return is_array($decoded) ? $decoded : null;
}

/*
 * Pedidos ficam em data/orders.live.json, fora do git (ver lib/live_data.php). data/orders.json é
 * versionado: antes era gravado direto e cada deploy (a Hostinger puxa o repositório) o voltava para
 * a cópia do git — pedidos recentes só voltavam pela mesclagem com a VPS.
 */
function readLocalOrders(): array {
    $data = nte_live_read(ORDERS_FILE);
    return (is_array($data) && isset($data['orders']) && is_array($data['orders'])) ? $data['orders'] : [];
}

function saveLocalOrders(array $orders): bool {
    $payload = json_encode([
        'updatedAt' => date('c'),
        'count' => count($orders),
        'orders' => array_values($orders)
    ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);

    return $payload !== false && nte_live_write(ORDERS_FILE, $payload);
}

function normalizeOrderChannel(array $order): array {
    // Normaliza canal
    if (empty($order['channel'])) {
        $pm = strtolower((string)($order['paymentMethod'] ?? ''));
        $notes = (string)($order['notes'] ?? '');
        $source = strtolower((string)($order['source'] ?? ''));

        if ($pm === 'whatsapp' || $source === 'whatsapp' || stripos($notes, 'WhatsApp') !== false) {
            $order['channel'] = 'whatsapp';
        } else if ($pm === 'pix' || $pm === 'credit_card' || $pm === 'cartao' || $pm === 'mercadopago') {
            $order['channel'] = 'checkout';
        } else {
            $order['channel'] = 'checkout';
        }
    }

    // Normaliza nome do cliente se estiver genérico
    $currentClient = trim((string)($order['client'] ?? ''));
    if ($currentClient === '' || $currentClient === 'Cliente do site' || $currentClient === 'Cliente') {
        $candidate = trim((string)($order['clientName'] ?? ($order['customer']['name'] ?? '')));
        if ($candidate !== '') {
            $order['client'] = $candidate;
        }
    }

    // Normaliza telefone se estiver vazio no topo mas existir no customer
    if (empty($order['phone']) && !empty($order['customer']['phone'])) {
        $order['phone'] = $order['customer']['phone'];
    }

    // Normaliza email se estiver vazio no topo mas existir no customer
    if (empty($order['email']) && !empty($order['customer']['email'])) {
        $order['email'] = $order['customer']['email'];
    }

    // Normaliza produtos/itens e preenche productName, brand, size, color, imageUrl
    $rawItems = $order['items'] ?? [];
    if (is_string($rawItems)) {
        $decoded = @json_decode($rawItems, true);
        if (is_array($decoded)) {
            $rawItems = $decoded;
            $order['items'] = $decoded;
        }
    }
    if ((empty($rawItems) || !is_array($rawItems)) && !empty($order['raw_data']['items'])) {
        $rawItems = is_array($order['raw_data']['items']) ? $order['raw_data']['items'] : (@json_decode($order['raw_data']['items'], true) ?: []);
        if (!empty($rawItems) && is_array($rawItems)) {
            $order['items'] = $rawItems;
        }
    }
    if (is_array($rawItems) && !empty($rawItems)) {
        $firstItem = $rawItems[0] ?? [];
        if (empty($order['productName']) || $order['productName'] === '—') {
            if (count($rawItems) > 1) {
                $order['productName'] = count($rawItems) . ' itens no pedido';
            } else {
                $order['productName'] = $firstItem['name'] ?? ($firstItem['title'] ?? '');
            }
        }
        if (empty($order['productBrand']) && !empty($firstItem['brand'])) {
            $order['productBrand'] = $firstItem['brand'];
        }
        if (empty($order['size']) && !empty($firstItem['size'])) {
            $order['size'] = $firstItem['size'];
        }
        if (empty($order['color']) && !empty($firstItem['color'])) {
            $order['color'] = $firstItem['color'];
        }
        if (empty($order['imageUrl']) && !empty($firstItem['image'])) {
            $order['imageUrl'] = $firstItem['image'];
        }
    }

    return $order;
}

/**
 * Retorna todos os pedidos mesclando local com a VPS.
 * Nenhum pedido local é apagado caso a VPS falhe ou retorne lista incompleta.
 */
function getMergedOrders(): array {
    // Primeira leitura depois de migrar para o arquivo vivo: ele nasce da semente (cópia antiga do
    // git), então mescla com a VPS já nesta chamada em vez de esperar o intervalo.
    $firstLiveRead = !is_file(nte_live_path(ORDERS_FILE));
    $local = readLocalOrders();
    $indexed = [];

    // Indexa locais por ID e por Código
    foreach ($local as $item) {
        $key = !empty($item['id']) ? (string)$item['id'] : (!empty($item['code']) ? (string)$item['code'] : uniqid());
        $indexed[$key] = normalizeOrderChannel($item);
    }

    // Consulta VPS com timeout rápido — no máximo uma vez a cada NTE_ORDERS_VPS_SYNC_INTERVAL.
    $vps = ($firstLiveRead || nteOrdersVpsSyncDue()) ? callVpsOrders('GET', VPS_API_ORDERS) : null;
    if ($vps !== null && isset($vps['orders']) && is_array($vps['orders'])) {
        foreach ($vps['orders'] as $vItem) {
            $vKey = !empty($vItem['id']) ? (string)$vItem['id'] : (!empty($vItem['code']) ? (string)$vItem['code'] : null);
            if ($vKey && isset($indexed[$vKey])) {
                // Mescla mantendo dados locais novos se existirem
                $indexed[$vKey] = normalizeOrderChannel(array_merge($vItem, $indexed[$vKey]));
            } else if ($vKey) {
                $indexed[$vKey] = normalizeOrderChannel($vItem);
            }
        }
    }

    $orders = array_values($indexed);
    // Ordena por data decrescente
    usort($orders, function($a, $b) {
        $tA = strtotime($a['createdAt'] ?? $a['updatedAt'] ?? 'now');
        $tB = strtotime($b['createdAt'] ?? $b['updatedAt'] ?? 'now');
        return $tB <=> $tA;
    });

    // Regrava o arquivo só se algo mudou: com ~150 pedidos são centenas de KB a cada listagem.
    if (json_encode(array_values($orders)) !== json_encode(array_values($local))) {
        saveLocalOrders($orders);
    }
    return $orders;
}

/** Hora de mesclar com a VPS? Marca o horário ANTES de chamar, para requisições simultâneas não irem todas. */
function nteOrdersVpsSyncDue(): bool {
    $stamp = dirname(ORDERS_FILE) . '/.orders_vps_sync_at';
    $last = (int)@file_get_contents($stamp);
    if (time() - $last < NTE_ORDERS_VPS_SYNC_INTERVAL) return false;
    @file_put_contents($stamp, (string)time(), LOCK_EX);
    return true;
}

/**
 * Campos do pedido que as páginas públicas (pedido/ e "meus pedidos") de fato usam. Quem não é admin
 * recebe só isto: sem telefone, e-mail, endereço, CPF, IP, user agent nem dados de rastreamento.
 */
const NTE_PUBLIC_ORDER_FIELDS = [
    'id', 'code', 'status', 'value', 'items', 'createdAt', 'created_at', 'updatedAt',
    'productId', 'productName', 'productBrand', 'size', 'color', 'quantity', 'imageUrl',
    'channel', 'paymentMethod', 'paymentMethodDetail', 'paymentStatus', 'gatewayStatus',
    'statusDetail', 'paymentStatusDetail',
    'subtotal', 'subtotalNum', 'shippingCost', 'shippingNum', 'shipping',
    'interestAmount', 'formattedInterest', 'totalPaidAmount', 'formattedTotalPaid',
    'installments', 'installmentAmount', 'formattedInstallment', 'breakdown', 'baseValue',
    'shippedAt'
];

function publicOrderView(array $order): array {
    return array_intersect_key($order, array_flip(NTE_PUBLIC_ORDER_FIELDS));
}

/** Pedido pelo código (#NTE-1234 ou NTE-1234) na lista local + VPS; null se não existir. */
function findOrderByCode(string $code): ?array {
    $search = strtoupper(ltrim(trim($code), '#'));
    if ($search === '') return null;
    foreach (getMergedOrders() as $order) {
        if (strtoupper(ltrim((string)($order['code'] ?? ''), '#')) === $search) {
            return $order;
        }
    }
    return null;
}

/**
 * Lock exclusivo para serializar leitura + alteração + gravação de pedidos.
 */
function withOrdersLock(callable $fn) {
    $lockFile = __DIR__ . '/../data/orders.lock';
    $dir = dirname($lockFile);
    if (!is_dir($dir)) {
        @mkdir($dir, 0755, true);
    }
    $fp = @fopen($lockFile, 'c');
    if ($fp) {
        @flock($fp, LOCK_EX);
    }
    try {
        return $fn();
    } finally {
        if ($fp) {
            @flock($fp, LOCK_UN);
            @fclose($fp);
        }
    }
}

/**
 * Lock de checkout síncrono (cartão / Apple Pay) para impedir que dois pagamentos
 * simultâneos aprovem o mesmo item de estoque limitado ao mesmo tempo.
 *
 * @return resource|false|null
 */
function acquireCheckoutStockLock() {
    $lockFile = __DIR__ . '/../data/checkout_stock.lock';
    $dir = dirname($lockFile);
    if (!is_dir($dir)) {
        @mkdir($dir, 0755, true);
    }
    $fp = @fopen($lockFile, 'c');
    if ($fp) {
        @flock($fp, LOCK_EX);
    }
    return $fp;
}

/**
 * @param resource|false|null $fp
 */
function releaseCheckoutStockLock($fp): void {
    if ($fp && is_resource($fp)) {
        @flock($fp, LOCK_UN);
        @fclose($fp);
    }
}

/**
 * Indica se o pedido representa uma compra efetivamente paga (não pendente, recusada ou estornada).
 */
function isOrderPaidForStock(array $order): bool {
    $status = strtolower(trim((string)($order['status'] ?? '')));
    $payStatus = strtolower(trim((string)($order['paymentStatus'] ?? '')));

    $disqualifiedStatuses = [
        'refunded', 'reembolsado', 'estornado',
        'cancelado', 'cancelled', 'rejected', 'recusado', 'rejeitado',
        'pendente', 'pending', 'novo', 'aguardando', 'aguardando_pagamento',
        'chargeback', 'contestado'
    ];
    if (in_array($status, $disqualifiedStatuses, true)) {
        return false;
    }

    $paidOrderStatuses = ['pago', 'confirmado', 'em_separacao', 'enviado', 'entregue', 'concluido'];
    if (in_array($status, $paidOrderStatuses, true)) {
        return true;
    }

    $paidPaymentStatuses = ['approved', 'paid'];
    if (in_array($payStatus, $paidPaymentStatuses, true)) {
        return true;
    }

    return false;
}

/**
 * Agrega quantidades pedidas por produto para validar corretamente itens repetidos no carrinho.
 *
 * @return array<int, array{id: string, name: string, qty: int}>
 */
function aggregateOrderItemQuantities(array $items): array {
    $grouped = [];
    foreach ($items as $item) {
        if (!is_array($item)) continue;
        $itemId = trim((string)($item['id'] ?? ($item['productId'] ?? '')));
        $itemName = trim((string)($item['name'] ?? ($item['title'] ?? '')));
        $itemQty = max(1, (int)($item['qty'] ?? ($item['quantity'] ?? 1)));
        if ($itemId === '' && $itemName === '') continue;

        $key = $itemId !== '' ? ('id:' . $itemId) : ('name:' . mb_strtolower($itemName, 'UTF-8'));
        if (!isset($grouped[$key])) {
            $grouped[$key] = ['id' => $itemId, 'name' => $itemName, 'qty' => 0];
        }
        $grouped[$key]['qty'] += $itemQty;
    }
    return array_values($grouped);
}

/**
 * Encontra o índice do produto no array do catálogo por ID ou nome exato (case-insensitive).
 */
function findCatalogProductIndex(array $products, string $itemId, string $itemName): int {
    foreach ($products as $idx => $p) {
        if (!is_array($p)) continue;
        $pId = trim((string)($p['id'] ?? ''));
        $pName = trim((string)($p['name'] ?? ''));
        if ($itemId !== '' && $pId !== '' && $pId === $itemId) {
            return (int)$idx;
        }
        if ($itemId === '' && $itemName !== '' && $pName !== '' && strcasecmp($itemName, $pName) === 0) {
            return (int)$idx;
        }
    }
    if ($itemId !== '' && $itemName !== '') {
        foreach ($products as $idx => $p) {
            if (!is_array($p)) continue;
            $pName = trim((string)($p['name'] ?? ''));
            if ($pName !== '' && strcasecmp($itemName, $pName) === 0) {
                return (int)$idx;
            }
        }
    }
    return -1;
}

/**
 * Verifica atomicamente sob lock se todos os itens do pedido possuem estoque suficiente.
 *
 * @return array{ok: bool, unavailable: array, message: string}
 */
function validateOrderStockAvailability(array $items): array {
    $grouped = aggregateOrderItemQuantities($items);
    if (empty($grouped)) {
        return ['ok' => true, 'unavailable' => [], 'message' => ''];
    }

    $productsFile = __DIR__ . '/../data/products.json';
    if (!file_exists($productsFile)) {
        return ['ok' => true, 'unavailable' => [], 'message' => ''];
    }

    $lockFile = $productsFile . '.lock';
    $fp = @fopen($lockFile, 'c');
    if ($fp) {
        @flock($fp, LOCK_EX);
    }

    $unavailable = [];
    try {
        $raw = @file_get_contents($productsFile);
        $data = $raw ? @json_decode($raw, true) : null;
        $products = (is_array($data) && isset($data['products']) && is_array($data['products'])) ? $data['products'] : [];

        foreach ($grouped as $req) {
            $idx = findCatalogProductIndex($products, $req['id'], $req['name']);
            if ($idx < 0) continue;

            $p = $products[$idx];
            $currStock = (int)($p['stock'] ?? 0);
            $isAvailFlag = ($p['available'] ?? true) !== false && ($p['inStock'] ?? true) !== false;
            if (!$isAvailFlag || $currStock <= 0 || $currStock < $req['qty']) {
                $unavailable[] = [
                    'id' => (string)($p['id'] ?? $req['id']),
                    'name' => (string)($p['name'] ?? $req['name']),
                    'requestedQty' => $req['qty'],
                    'availableStock' => max(0, $currStock)
                ];
            }
        }
    } finally {
        if ($fp) {
            @flock($fp, LOCK_UN);
            @fclose($fp);
        }
    }

    if (!empty($unavailable)) {
        $first = $unavailable[0];
        $msg = ($first['availableStock'] <= 0)
            ? 'O produto "' . $first['name'] . '" acabou de ser vendido e não está mais disponível em estoque.'
            : 'O produto "' . $first['name'] . '" possui apenas ' . $first['availableStock'] . ' unidade(s) disponível(is) em estoque.';
        return ['ok' => false, 'unavailable' => $unavailable, 'message' => $msg];
    }

    return ['ok' => true, 'unavailable' => [], 'message' => ''];
}

/**
 * Baixa o estoque atomicamente apenas se houver saldo disponível para todos os itens.
 * Se alguma peça única ou item já tiver sido vendida/esgotada antes, aborta a baixa
 * e retorna ['conflict' => true, 'conflictItems' => ...].
 *
 * @return array{deducted: array, conflict: bool, conflictItems: array}
 */
function decrementOrderStockAtomic(array $items): array {
    $grouped = aggregateOrderItemQuantities($items);
    if (empty($grouped)) {
        return ['deducted' => [], 'conflict' => false, 'conflictItems' => []];
    }

    $productsFile = __DIR__ . '/../data/products.json';
    if (!file_exists($productsFile)) {
        return ['deducted' => [], 'conflict' => false, 'conflictItems' => []];
    }

    $lockFile = $productsFile . '.lock';
    $fp = @fopen($lockFile, 'c');
    if ($fp) {
        @flock($fp, LOCK_EX);
    }

    $deductedProducts = [];
    $conflictItems = [];
    try {
        $raw = @file_get_contents($productsFile);
        $data = $raw ? @json_decode($raw, true) : null;
        if (!is_array($data) || !isset($data['products']) || !is_array($data['products'])) {
            return ['deducted' => [], 'conflict' => false, 'conflictItems' => []];
        }

        $products = &$data['products'];
        $matchedTargets = [];

        // 1. Verifica disponibilidade antes de alterar qualquer produto
        foreach ($grouped as $req) {
            $idx = findCatalogProductIndex($products, $req['id'], $req['name']);
            if ($idx < 0) continue;

            $p = $products[$idx];
            $currStock = (int)($p['stock'] ?? 0);
            $isAvailFlag = ($p['available'] ?? true) !== false && ($p['inStock'] ?? true) !== false;
            if (!$isAvailFlag || $currStock <= 0 || $currStock < $req['qty']) {
                $conflictItems[] = [
                    'id' => (string)($p['id'] ?? $req['id']),
                    'name' => (string)($p['name'] ?? $req['name']),
                    'requestedQty' => $req['qty'],
                    'availableStock' => max(0, $currStock)
                ];
            } else {
                $matchedTargets[] = ['idx' => $idx, 'qty' => $req['qty']];
            }
        }

        if (!empty($conflictItems)) {
            return ['deducted' => [], 'conflict' => true, 'conflictItems' => $conflictItems];
        }

        // 2. Aplica baixa em todos os itens validados
        $catalogModified = false;
        foreach ($matchedTargets as $target) {
            $p = &$products[$target['idx']];
            $currStock = (int)($p['stock'] ?? 0);
            $newStock = max(0, $currStock - $target['qty']);

            $p['stock'] = $newStock;
            $p['inStock'] = ($newStock > 0);
            $p['available'] = ($newStock > 0);
            $p['singlePiece'] = ($newStock === 1);
            $p['pecaUnica'] = ($newStock === 1);
            $p['peca_unica'] = ($newStock === 1);
            $p['single_piece'] = ($newStock === 1);
            $p['updatedAt'] = gmdate('c');

            $catalogModified = true;
            $deductedProducts[] = [
                'id' => (string)($p['id'] ?? ''),
                'name' => (string)($p['name'] ?? ''),
                'previousStock' => $currStock,
                'newStock' => $newStock,
                'outOfStock' => ($newStock <= 0)
            ];
            unset($p);
        }

        if ($catalogModified) {
            $data['version'] = ((int)($data['version'] ?? 0)) + 1;
            $data['updatedAt'] = gmdate('c');
            $payload = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
            if ($payload !== false) {
                $tmp = $productsFile . '.tmp' . getmypid();
                if (@file_put_contents($tmp, $payload, LOCK_EX) !== false) {
                    @chmod($tmp, 0644);
                    @rename($tmp, $productsFile);
                }
            }

            // Enfileira sincronização com o banco PostgreSQL na VPS
            $queueFile = __DIR__ . '/../data/vps_product_queue.json';
            $qFp = @fopen($queueFile, 'c+');
            if ($qFp) {
                @flock($qFp, LOCK_EX);
                $qRaw = stream_get_contents($qFp);
                $queue = $qRaw ? @json_decode($qRaw, true) : [];
                if (!is_array($queue)) $queue = [];
                foreach ($deductedProducts as $dp) {
                    if (!empty($dp['id'])) {
                        $queue[$dp['id']] = 'upsert';
                    }
                }
                ftruncate($qFp, 0);
                rewind($qFp);
                fwrite($qFp, json_encode($queue, JSON_UNESCAPED_SLASHES));
                fflush($qFp);
                @flock($qFp, LOCK_UN);
                @fclose($qFp);
            }
        }
    } finally {
        if ($fp) {
            @flock($fp, LOCK_UN);
            @fclose($fp);
        }
    }

    return ['deducted' => $deductedProducts, 'conflict' => false, 'conflictItems' => []];
}

/**
 * Wrapper de compatibilidade para decrementOrderStockAtomic().
 */
function decrementOrderStock(array $items): array {
    $res = decrementOrderStockAtomic($items);
    return $res['deducted'];
}

/**
 * Solicita estorno automático no Mercado Pago em caso de venda simultânea sem estoque.
 */
function refundMercadoPagoPayment(string $paymentId, string $accessToken): array {
    $paymentId = trim($paymentId);
    $accessToken = trim($accessToken);
    if ($paymentId === '' || $accessToken === '') {
        return ['success' => false, 'httpCode' => 0, 'error' => 'Credenciais ou paymentId ausentes'];
    }

    $ch = curl_init("https://api.mercadopago.com/v1/payments/{$paymentId}/refunds");
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => '{}',
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_TIMEOUT => 15,
        CURLOPT_HTTPHEADER => [
            'Content-Type: application/json',
            'Authorization: Bearer ' . $accessToken,
            'X-Idempotency-Key: refund-conflict-' . $paymentId
        ]
    ]);
    $raw = curl_exec($ch);
    $httpCode = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    $decoded = $raw ? @json_decode($raw, true) : null;

    if ($httpCode >= 200 && $httpCode < 300) {
        return ['success' => true, 'httpCode' => $httpCode, 'data' => $decoded];
    }

    // Fallback: se o pagamento estava apenas autorizado/em processo, tenta cancelar via PUT
    $chCancel = curl_init("https://api.mercadopago.com/v1/payments/{$paymentId}");
    curl_setopt_array($chCancel, [
        CURLOPT_CUSTOMREQUEST => 'PUT',
        CURLOPT_POSTFIELDS => json_encode(['status' => 'cancelled']),
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_TIMEOUT => 15,
        CURLOPT_HTTPHEADER => [
            'Content-Type: application/json',
            'Authorization: Bearer ' . $accessToken
        ]
    ]);
    $rawCancel = curl_exec($chCancel);
    $codeCancel = (int)curl_getinfo($chCancel, CURLINFO_HTTP_CODE);
    curl_close($chCancel);

    return [
        'success' => ($codeCancel >= 200 && $codeCancel < 300),
        'httpCode' => $codeCancel ?: $httpCode,
        'data' => $rawCancel ? @json_decode($rawCancel, true) : $decoded
    ];
}

/**
 * Trata conflito de estoque em pedido recém-aprovado no Mercado Pago (estorna pagamento e marca pedido).
 */
function handlePaidOrderStockConflict(array $orderRecord, string $paymentId, string $accessToken): array {
    $refundRes = refundMercadoPagoPayment($paymentId, $accessToken);
    $conflictNames = array_map(static function ($ci) {
        return (string)($ci['name'] ?? 'Produto');
    }, $orderRecord['stockConflictItems'] ?? []);
    $itemsNote = !empty($conflictNames) ? (' (' . implode(', ', $conflictNames) . ')') : '';
    $existingNotes = trim((string)($orderRecord['notes'] ?? ''));
    $sysNote = '[Sistema] Pagamento estornado automaticamente: peça única já adquirida simultaneamente por outro cliente' . $itemsNote . '.';
    $nextNotes = $existingNotes !== '' ? ($existingNotes . "\n" . $sysNote) : $sysNote;

    $codeOrId = (string)($orderRecord['code'] ?? ($orderRecord['id'] ?? ''));
    $updated = updateOrder($codeOrId, [
        'status' => 'refunded',
        'paymentStatus' => 'refunded',
        'statusDetail' => 'out_of_stock_auto_refund',
        'stockConflict' => true,
        'stockDeducted' => false,
        'autoRefunded' => !empty($refundRes['success']),
        'notes' => $nextNotes
    ]);

    return $updated ?: $orderRecord;
}

/**
 * Salva ou cria um novo pedido de forma atômica no arquivo local e na VPS.
 * A baixa de estoque ocorre SOMENTE quando o pedido já nasce com pagamento aprovado.
 *
 * $existingMergeKeys: para chamadas não confiáveis (navegador do cliente). Se o pedido já existir, só
 * estes campos são aplicados, e o restante (status, valor, telefone, id...) é ignorado. null = tudo
 * (uso do servidor e do admin).
 */
function persistOrder(array $input, ?array $existingMergeKeys = null): array {
    if (empty($input['code'])) {
        $input['code'] = '#NTE-' . rand(1000, 9999);
    } else if (substr($input['code'], 0, 1) !== '#') {
        $input['code'] = '#' . $input['code'];
    }

    $input = normalizeOrderChannel($input);

    $now = date('c');
    if (empty($input['id'])) {
        $input['id'] = 'ord_' . time() . '_' . substr(md5(uniqid(mt_rand(), true)), 0, 6);
    }
    if (empty($input['createdAt'])) {
        $input['createdAt'] = $now;
    }
    $input['updatedAt'] = $now;

    // 1. Salva localmente sob lock exclusivo de pedidos + estoque
    $finalRecord = withOrdersLock(static function () use ($input, $existingMergeKeys, $now): array {
        $local = readLocalOrders();
        $foundIdx = -1;
        $cleanCode = strtoupper(ltrim($input['code'], '#'));
        foreach ($local as $idx => $existing) {
            $existCode = strtoupper(ltrim((string)($existing['code'] ?? ''), '#'));
            $existId = (string)($existing['id'] ?? '');
            if (($existId !== '' && $existId === $input['id']) || ($cleanCode !== '' && $existCode === $cleanCode)) {
                $foundIdx = $idx;
                break;
            }
        }

        if ($foundIdx >= 0) {
            $patch = $input;
            if ($existingMergeKeys !== null) {
                $patch = array_intersect_key($input, array_flip($existingMergeKeys));
                $patch['updatedAt'] = $now;
            }
            $candidate = normalizeOrderChannel(array_merge($local[$foundIdx], $patch));
        } else {
            $candidate = $input;
        }

        // Deduz estoque APENAS se o pedido estiver efetivamente PAGO e ainda não deduzido
        if (empty($candidate['stockDeducted']) && isOrderPaidForStock($candidate) && !empty($candidate['items']) && is_array($candidate['items'])) {
            $stockRes = decrementOrderStockAtomic($candidate['items']);
            if (!empty($stockRes['conflict'])) {
                $candidate['stockDeducted'] = false;
                $candidate['stockConflict'] = true;
                $candidate['stockConflictItems'] = $stockRes['conflictItems'];
            } else {
                $candidate['stockDeducted'] = true;
                if (!empty($stockRes['deducted'])) {
                    $candidate['deductedStockItems'] = $stockRes['deducted'];
                }
            }
        }

        if ($foundIdx >= 0) {
            $local[$foundIdx] = $candidate;
        } else {
            array_unshift($local, $candidate);
        }
        saveLocalOrders($local);
        return $candidate;
    });

    // 2. Tenta sincronizar com a VPS (preservando controle de estoque local)
    $vps = callVpsOrders('POST', VPS_API_ORDERS, $finalRecord);
    if ($vps !== null && isset($vps['order']) && is_array($vps['order'])) {
        $vpsOrder = $vps['order'];
        $finalRecord = withOrdersLock(static function () use ($finalRecord, $vpsOrder): array {
            $local = readLocalOrders();
            $cleanCode = strtoupper(ltrim((string)($finalRecord['code'] ?? ''), '#'));
            $targetId = (string)($finalRecord['id'] ?? '');
            $idxMatch = -1;
            foreach ($local as $idx => $existing) {
                $existCode = strtoupper(ltrim((string)($existing['code'] ?? ''), '#'));
                $existId = (string)($existing['id'] ?? '');
                if (($targetId !== '' && $existId === $targetId) || ($cleanCode !== '' && $existCode === $cleanCode)) {
                    $idxMatch = $idx;
                    break;
                }
            }
            $base = $idxMatch >= 0 ? $local[$idxMatch] : $finalRecord;
            $merged = array_merge($base, $vpsOrder);
            if (empty($merged['items']) && !empty($base['items'])) {
                $merged['items'] = $base['items'];
            }
            // Preserva flags locais de baixa/conflito de estoque
            foreach (['stockDeducted', 'deductedStockItems', 'stockConflict', 'stockConflictItems'] as $k) {
                if (array_key_exists($k, $base)) {
                    $merged[$k] = $base[$k];
                }
            }
            $merged = normalizeOrderChannel($merged);
            if ($idxMatch >= 0) {
                $local[$idxMatch] = $merged;
                saveLocalOrders($local);
            }
            return $merged;
        });
    }

    return $finalRecord;
}

/**
 * Atualiza um pedido existente por ID ou Código (realiza baixa atômica ao confirmar pagamento).
 */
function updateOrder(string $idOrCode, array $updateData): ?array {
    $searchCode = strtoupper(ltrim($idOrCode, '#'));
    $searchId = strtolower($idOrCode);

    $updated = withOrdersLock(static function () use ($searchCode, $searchId, $updateData): ?array {
        $local = readLocalOrders();
        $foundIdx = -1;

        foreach ($local as $idx => $item) {
            $c = strtoupper(ltrim((string)($item['code'] ?? ''), '#'));
            $i = strtolower((string)($item['id'] ?? ''));
            if (($searchCode !== '' && $c === $searchCode) || ($searchId !== '' && $i === $searchId)) {
                $foundIdx = $idx;
                break;
            }
        }

        if ($foundIdx < 0) {
            return null;
        }

        $updateData['updatedAt'] = date('c');
        $candidate = normalizeOrderChannel(array_merge($local[$foundIdx], $updateData));

        // Se o pedido passou a estar PAGO e ainda não teve o estoque deduzido, deduz atomicamente agora
        if (empty($candidate['stockDeducted']) && empty($candidate['stockConflict']) && isOrderPaidForStock($candidate) && !empty($candidate['items']) && is_array($candidate['items'])) {
            $stockRes = decrementOrderStockAtomic($candidate['items']);
            if (!empty($stockRes['conflict'])) {
                $candidate['stockDeducted'] = false;
                $candidate['stockConflict'] = true;
                $candidate['stockConflictItems'] = $stockRes['conflictItems'];
            } else {
                $candidate['stockDeducted'] = true;
                if (!empty($stockRes['deducted'])) {
                    $candidate['deductedStockItems'] = $stockRes['deducted'];
                }
            }
        }

        $local[$foundIdx] = $candidate;
        saveLocalOrders($local);
        return $candidate;
    });

    if ($updated === null) {
        return null;
    }

    // Sincroniza Meio Caminho se o pedido foi pago / concluído
    $st = strtolower((string)($updated['status'] ?? ''));
    $pst = strtolower((string)($updated['paymentStatus'] ?? ''));
    if ($st === 'pago' || $st === 'confirmado' || $pst === 'approved' || $pst === 'paid') {
        try {
            $liveFile = __DIR__ . '/../data/abandoned_checkouts.live.json';
            $baseFile = __DIR__ . '/../data/abandoned_checkouts.json';
            $targetFile = file_exists($liveFile) ? $liveFile : $baseFile;
            if (file_exists($targetFile)) {
                $raw = @file_get_contents($targetFile);
                $d = $raw ? @json_decode($raw, true) : null;
                if (is_array($d) && !empty($d['checkouts'])) {
                    $changed = false;
                    $codeClean = strtoupper(ltrim((string)($updated['code'] ?? ''), '#'));
                    foreach ($d['checkouts'] as &$chk) {
                        $chkCode = strtoupper(ltrim((string)($chk['orderCode'] ?? ''), '#'));
                        if ($codeClean !== '' && $chkCode === $codeClean && empty($chk['recovered'])) {
                            $chk['status'] = 'recuperado';
                            $chk['recovered'] = true;
                            $chk['finalizado'] = true;
                            $chk['orderCode'] = $updated['code'] ?? '';
                            $chk['finalizedAt'] = date('c');
                            $changed = true;
                        }
                    }
                    unset($chk);
                    if ($changed) {
                        $newPayload = json_encode($d, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
                        @file_put_contents($liveFile, $newPayload, LOCK_EX);
                        @file_put_contents($baseFile, $newPayload, LOCK_EX);
                    }
                }
            }
        } catch (\Throwable $e) {}
    }

    // Atualiza na VPS
    $vpsId = $updated['id'] ?? $idOrCode;
    callVpsOrders('PUT', VPS_API_ORDERS . '/' . urlencode($vpsId), $updateData);

    return $updated;
}
