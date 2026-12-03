<?php
/**
 * NT Eleganz — API de Configurações de Checkout Dinâmico
 * É a chave que decide como o site fecha pedido: só WhatsApp, os dois, só checkout online (Mercado Pago)
 * ou por horário. A lógica fica em lib/checkout_mode.php (também usada pelo api/mercadopago.php).
 *
 *  - GET: público. A loja precisa saber o modo para mostrar os botões certos.
 *  - POST: somente admin. Quem pode gravar aqui decide se o site aceita pagamento online.
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Upload-Token, X-Requested-With');
header('Cache-Control: no-cache, no-store, must-revalidate');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit;
}

require_once __DIR__ . '/lib/checkout_mode.php';
require_once __DIR__ . '/lib/admin_guard.php';

$method = $_SERVER['REQUEST_METHOD'];

if ($method === 'GET') {
    $settings = readCheckoutSettings();
    $status = computeCheckoutStatus($settings);

    echo json_encode([
        'success' => true,
        'settings' => $settings,
        'currentStatus' => $status
    ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

if ($method === 'POST') {
    nte_require_admin();

    $raw = file_get_contents('php://input');
    $input = $raw ? json_decode($raw, true) : null;

    if (!is_array($input)) {
        http_response_code(400);
        echo json_encode(['error' => 'Formato JSON inválido.']);
        exit;
    }

    $current = readCheckoutSettings();

    $mode = trim((string)($input['mode'] ?? $current['mode']));
    if (!in_array($mode, CHECKOUT_MODES, true)) {
        $mode = 'always_wpp';
    }

    $startTime = trim((string)($input['wppStartTime'] ?? $current['wppStartTime']));
    if (!preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/', $startTime)) {
        $startTime = '09:00';
    }

    $endTime = trim((string)($input['wppEndTime'] ?? $current['wppEndTime']));
    if (!preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/', $endTime)) {
        $endTime = '19:00';
    }

    $days = [];
    if (isset($input['wppActiveDays']) && is_array($input['wppActiveDays'])) {
        foreach ($input['wppActiveDays'] as $d) {
            $val = (int)$d;
            if ($val >= 0 && $val <= 6 && !in_array($val, $days, true)) {
                $days[] = $val;
            }
        }
    } else {
        $days = isset($current['wppActiveDays']) && is_array($current['wppActiveDays'])
            ? $current['wppActiveDays']
            : [1, 2, 3, 4, 5, 6];
    }
    sort($days);

    $builder = normalizeCheckoutBuilder(
        $input['builder'] ?? null,
        isset($current['builder']) && is_array($current['builder']) ? $current['builder'] : defaultCheckoutBuilder()
    );

    $updated = [
        'mode' => $mode,
        'wppStartTime' => $startTime,
        'wppEndTime' => $endTime,
        'wppActiveDays' => $days,
        'timezone' => 'America/Sao_Paulo',
        'wppButtonText' => trim((string)($input['wppButtonText'] ?? $current['wppButtonText'] ?? 'Finalizar pedido no WhatsApp')),
        'bankButtonText' => trim((string)($input['bankButtonText'] ?? $current['bankButtonText'] ?? 'Finalizar Pedido Seguro')),
        'builder' => $builder,
        'routingVersion' => CHECKOUT_ROUTING_VERSION,
        'updatedAt' => date('c')
    ];

    if (saveCheckoutSettings($updated)) {
        $status = computeCheckoutStatus($updated);
        echo json_encode([
            'success' => true,
            'message' => 'Configurações de checkout dinâmico salvas com sucesso.',
            'settings' => $updated,
            'currentStatus' => $status
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    } else {
        http_response_code(500);
        echo json_encode(['error' => 'Falha ao salvar configurações de checkout no servidor.']);
    }
    exit;
}

http_response_code(405);
echo json_encode(['error' => 'Método não permitido']);
