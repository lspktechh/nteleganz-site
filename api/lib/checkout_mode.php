<?php
/**
 * NT Eleganz — chave de checkout: WhatsApp x pagamento online (Mercado Pago).
 *
 * Fonte única da configuração que o painel grava em "Roteamento de Checkout Dinâmico". Quem consulta:
 *  - api/checkout_settings.php: expõe a configuração e o estado atual para a loja e para o painel;
 *  - api/mercadopago.php: recusa criar pagamento novo quando o painel está em "Só WhatsApp".
 *
 * Modos:
 *  - always_wpp : só WhatsApp. O pagamento online fica desligado (a loja esconde os botões, a página
 *                 /checkout/ leva de volta à loja e o servidor não cria pagamento novo).
 *  - both       : os dois. O cliente escolhe entre finalizar no site (Mercado Pago) ou pelo WhatsApp.
 *  - always_bank: só checkout online.
 *  - schedule   : WhatsApp no expediente configurado; fora dele, checkout online.
 *
 * Nada do checkout online é apagado: voltar a aceitar pagamento é só trocar o modo no painel.
 */

require_once __DIR__ . '/live_data.php';

const CHECKOUT_SETTINGS_FILE = __DIR__ . '/../../data/checkout_settings.json';
const CHECKOUT_MODES = ['schedule', 'always_wpp', 'always_bank', 'both'];

/**
 * Versão do roteamento. Configurações gravadas antes dela (sem "routingVersion") estavam num modo que
 * ainda aceitava pagamento online: na primeira leitura depois desta mudança a loja passa, uma única vez,
 * para "Só WhatsApp". Depois disso o painel manda e a escolha dele nunca é desfeita.
 */
const CHECKOUT_ROUTING_VERSION = 2;

function defaultCheckoutBuilder(): array {
    return [
        'steps' => [
            'identificacao' => true,
            'endereco' => true,
            'frete' => true,
            'resumo' => true,
        ],
        'fields' => [
            'name' => true,
            'email' => true,
            'phone' => true,
            'cpf' => true,
            'cep' => true,
            'street' => true,
            'number' => true,
            'complement' => true,
            'neighborhood' => true,
            'city' => true,
            'state' => true,
        ],
    ];
}

function normalizeCheckoutBuilder($rawBuilder, array $fallback = []): array {
    $defaults = defaultCheckoutBuilder();
    $baseSteps = isset($fallback['steps']) && is_array($fallback['steps'])
        ? array_merge($defaults['steps'], $fallback['steps'])
        : $defaults['steps'];
    $baseFields = isset($fallback['fields']) && is_array($fallback['fields'])
        ? array_merge($defaults['fields'], $fallback['fields'])
        : $defaults['fields'];

    $steps = [];
    foreach ($defaults['steps'] as $key => $defVal) {
        if (is_array($rawBuilder) && isset($rawBuilder['steps']) && is_array($rawBuilder['steps']) && array_key_exists($key, $rawBuilder['steps'])) {
            $steps[$key] = (bool)$rawBuilder['steps'][$key];
        } else {
            $steps[$key] = (bool)$baseSteps[$key];
        }
    }

    $fields = [];
    foreach ($defaults['fields'] as $key => $defVal) {
        if (is_array($rawBuilder) && isset($rawBuilder['fields']) && is_array($rawBuilder['fields']) && array_key_exists($key, $rawBuilder['fields'])) {
            $fields[$key] = (bool)$rawBuilder['fields'][$key];
        } else {
            $fields[$key] = (bool)$baseFields[$key];
        }
    }

    return [
        'steps' => $steps,
        'fields' => $fields,
    ];
}

function defaultCheckoutSettings(): array {
    return [
        'mode' => 'always_wpp',
        'wppStartTime' => '09:00',
        'wppEndTime' => '19:00',
        'wppActiveDays' => [1, 2, 3, 4, 5, 6], // 1=Seg a 6=Sáb (0=Dom desmarcado)
        'timezone' => 'America/Sao_Paulo',
        'wppButtonText' => 'Finalizar pedido no WhatsApp',
        'bankButtonText' => 'Finalizar Pedido Seguro',
        'builder' => defaultCheckoutBuilder(),
        'routingVersion' => CHECKOUT_ROUTING_VERSION,
        'updatedAt' => date('c')
    ];
}

function saveCheckoutSettings(array $settings): bool {
    return nte_live_write(
        CHECKOUT_SETTINGS_FILE,
        json_encode($settings, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)
    );
}

function readCheckoutSettings(): array {
    $data = nte_live_read(CHECKOUT_SETTINGS_FILE);
    if ($data === null || !is_array($data)) {
        $defaults = defaultCheckoutSettings();
        if (!nte_live_exists(CHECKOUT_SETTINGS_FILE)) {
            saveCheckoutSettings($defaults);
        }
        return $defaults;
    }

    $settings = array_merge(defaultCheckoutSettings(), $data);
    $settings['builder'] = normalizeCheckoutBuilder($data['builder'] ?? null);
    if ((int)($data['routingVersion'] ?? 0) < CHECKOUT_ROUTING_VERSION) {
        $settings['mode'] = 'always_wpp';
        $settings['routingVersion'] = CHECKOUT_ROUTING_VERSION;
        $settings['updatedAt'] = date('c');
        saveCheckoutSettings($settings);
    }
    if (!in_array($settings['mode'], CHECKOUT_MODES, true)) {
        $settings['mode'] = 'always_wpp';
    }
    return $settings;
}

/**
 * Calcula, no horário de Brasília, qual checkout está ativo agora.
 * activeCheckout: 'whatsapp' | 'bank' | 'both'. onlineBlocked: só no modo fixo "Só WhatsApp".
 */
function computeCheckoutStatus(array $settings): array {
    $mode = $settings['mode'] ?? 'always_wpp';
    $tzString = $settings['timezone'] ?? 'America/Sao_Paulo';

    try {
        $tz = new DateTimeZone($tzString);
    } catch (\Throwable $e) {
        $tz = new DateTimeZone('America/Sao_Paulo');
    }

    $now = new DateTime('now', $tz);
    $currMinutes = ((int)$now->format('H') * 60) + (int)$now->format('i');
    $currDay = (int)$now->format('w'); // 0 (Domingo) a 6 (Sábado)

    $active = 'whatsapp';
    $reason = '';

    if ($mode === 'always_wpp') {
        $active = 'whatsapp';
        $reason = 'Modo fixo: só WhatsApp. O pagamento online está desligado.';
    } elseif ($mode === 'both') {
        $active = 'both';
        $reason = 'Modo fixo: o cliente escolhe entre finalizar no site (Mercado Pago) ou pelo WhatsApp.';
    } elseif ($mode === 'always_bank') {
        $active = 'bank';
        $reason = 'Modo fixo: só checkout online.';
    } else {
        // Modo 'schedule' (Horário Dinâmico)
        $activeDays = is_array($settings['wppActiveDays'] ?? null)
            ? array_map('intval', $settings['wppActiveDays'])
            : [1, 2, 3, 4, 5, 6];
        $startTime = (string)($settings['wppStartTime'] ?? '09:00');
        $endTime = (string)($settings['wppEndTime'] ?? '19:00');

        if (!in_array($currDay, $activeDays, true)) {
            $isWpp = false;
            $reason = 'Hoje não há expediente de atendimento no WhatsApp. Direcionando para o checkout online.';
        } else {
            $startParts = explode(':', $startTime);
            $endParts = explode(':', $endTime);
            $startMin = ((int)($startParts[0] ?? 9) * 60) + (int)($startParts[1] ?? 0);
            $endMin = ((int)($endParts[0] ?? 19) * 60) + (int)($endParts[1] ?? 0);

            if ($startMin <= $endMin) {
                $isWpp = ($currMinutes >= $startMin && $currMinutes < $endMin);
            } else {
                // Atravessa meia-noite (ex: 20:00 às 06:00)
                $isWpp = ($currMinutes >= $startMin || $currMinutes < $endMin);
            }
            $reason = $isWpp
                ? "Dentro do horário de atendimento WhatsApp ({$startTime} às {$endTime})."
                : "Fora do horário de atendimento WhatsApp (ativo das {$startTime} às {$endTime}). Direcionando para o checkout online.";
        }
        $active = $isWpp ? 'whatsapp' : 'bank';
    }

    return [
        'isWhatsAppActive' => $active !== 'bank',
        'activeCheckout' => $active,
        'onlineBlocked' => ($mode === 'always_wpp'),
        'serverTime' => $now->format('H:i'),
        'serverDay' => $currDay,
        'timezone' => $tz->getName(),
        'reason' => $reason
    ];
}

/** O painel está em "Só WhatsApp": o servidor não deve criar pagamento novo. */
function nte_online_checkout_blocked(): bool {
    return computeCheckoutStatus(readCheckoutSettings())['onlineBlocked'];
}

/**
 * Encerra com 403 se o pagamento online está desligado. Só vale para CRIAR pagamento: webhooks, consulta
 * de status e parcelas continuam funcionando, para não perder pagamento (Pix) que já estava em andamento.
 */
function nte_require_online_checkout(): void {
    if (!nte_online_checkout_blocked()) {
        return;
    }
    http_response_code(403);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode([
        'success' => false,
        'code' => 'checkout_disabled',
        'error' => 'O pagamento online está indisponível no momento. Finalize o seu pedido pelo WhatsApp.'
    ], JSON_UNESCAPED_UNICODE);
    exit;
}
