<?php
/**
 * NT Eleganz - API de Meio Caminho (Recuperação de Checkout Abandonado)
 * Registra clientes que iniciam o preenchimento dos passos do checkout mas não concluem.
 * Histórico permanente por tempo indeterminado com hora e data exatas de Brasília.
 */

date_default_timezone_set('America/Sao_Paulo');

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With');
header('Cache-Control: no-cache, no-store, must-revalidate');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit;
}

require_once __DIR__ . '/lib/admin_guard.php';
require_once __DIR__ . '/lib/abandoned_store.php';

// Arquivo *.live.json é protegido pelo .gitignore e nunca é sobrescrito por deploys do Git na Hostinger.
const ABANDONED_LIVE_FILE = NTE_ABANDONED_LIVE_FILE;
const ABANDONED_BASE_FILE = NTE_ABANDONED_BASE_FILE;
const ABANDONED_LOGS_FILE = __DIR__ . '/../data/abandoned_checkouts_audit.log.json';

function readAbandonedCheckouts(): array {
    return nte_abandoned_read_strict();
}

function saveAbandonedCheckouts(array $list, bool $allowShrink = false, ?int $previousCount = null, bool $forceSnapshot = false): bool {
    return nte_abandoned_write_atomic($list, $allowShrink, $previousCount, $forceSnapshot);
}

function logAbandonedDeletion(string $id, ?array $deletedItem = null): void {
    $dir = dirname(ABANDONED_LOGS_FILE);
    if (!is_dir($dir)) @mkdir($dir, 0755, true);
    $logs = file_exists(ABANDONED_LOGS_FILE) ? @json_decode(@file_get_contents(ABANDONED_LOGS_FILE), true) : [];
    if (!is_array($logs)) $logs = [];

    $logs[] = [
        'action' => 'delete',
        'id' => $id,
        'deletedAt' => date('c'),
        'exactTime' => date('H:i:s'),
        'exactDate' => date('d/m/Y'),
        'customerName' => $deletedItem['name'] ?? 'Não informado',
        'customerPhone' => $deletedItem['phone'] ?? 'Não informado',
        'customerEmail' => $deletedItem['email'] ?? 'Não informado',
        'step' => $deletedItem['step'] ?? null,
        'total' => $deletedItem['total'] ?? null,
        'ip' => $_SERVER['REMOTE_ADDR'] ?? 'unknown',
        'userAgent' => $_SERVER['HTTP_USER_AGENT'] ?? 'unknown'
    ];

    if (count($logs) > 500) $logs = array_slice($logs, -500);
    $logsJson = json_encode($logs, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);
    if ($logsJson !== false) {
        nte_write_atomic(ABANDONED_LOGS_FILE, $logsJson);
    }
}

$method = $_SERVER['REQUEST_METHOD'];
$rawBody = file_get_contents('php://input');
$input = $rawBody ? json_decode($rawBody, true) : null;
$idParam = isset($_GET['id']) ? trim((string)$_GET['id']) : '';
$statusFilter = isset($_GET['status']) ? trim((string)$_GET['status']) : '';

try {
    switch ($method) {
        case 'GET':
            nte_require_admin();
            $list = nte_abandoned_with_lock(static fn(): array => readAbandonedCheckouts());

            if ($idParam !== '') {
                $found = null;
                foreach ($list as $item) {
                    if (($item['id'] ?? '') === $idParam) {
                        $found = $item;
                        break;
                    }
                }
                if ($found) {
                    echo json_encode(['success' => true, 'checkout' => $found]);
                } else {
                    http_response_code(404);
                    echo json_encode(['error' => 'Registro não encontrado']);
                }
                exit;
            }

            if ($statusFilter !== '') {
                $list = array_values(array_filter($list, function($item) use ($statusFilter) {
                    if ($statusFilter === 'pendente') {
                        return ($item['status'] ?? 'pendente') === 'pendente' && empty($item['recovered']);
                    }
                    return ($item['status'] ?? '') === $statusFilter;
                }));
            }

            // Ordena por data de atualização mais recente
            usort($list, function($a, $b) {
                $tA = strtotime($a['updatedAt'] ?? $a['createdAt'] ?? 'now');
                $tB = strtotime($b['updatedAt'] ?? $b['createdAt'] ?? 'now');
                return $tB <=> $tA;
            });

            echo json_encode([
                'success' => true,
                'count' => count($list),
                'checkouts' => $list
            ]);
            exit;

        case 'POST':
            if (!is_array($input)) {
                http_response_code(400);
                echo json_encode(['error' => 'Corpo JSON inválido']);
                exit;
            }

            $phone = preg_replace('/\D/', '', (string)($input['phone'] ?? ''));
            $email = strtolower(trim((string)($input['email'] ?? '')));
            $name = trim((string)($input['name'] ?? ''));

            // Requer ao menos telefone ou email ou nome para identificar o cliente
            if ($phone === '' && $email === '' && $name === '') {
                http_response_code(400);
                echo json_encode(['error' => 'Informe ao menos nome, telefone ou e-mail']);
                exit;
            }

            $result = nte_abandoned_with_lock(static function () use ($input): array {
                $list = readAbandonedCheckouts();
                $prevCount = count($list);
                $now = date('c');
                $exactTime = date('H:i:s');
                $exactDate = date('d/m/Y');
                $fullDateTime = date('d/m/Y \à\s H:i:s');

                $sessionId = trim((string)($input['sessionId'] ?? ''));
                $foundIdx = -1;

                if ($sessionId !== '') {
                    foreach ($list as $idx => $item) {
                        $itemSession = trim((string)($item['sessionId'] ?? ''));
                        if ($itemSession === $sessionId) {
                            $foundIdx = $idx;
                            break;
                        }
                    }
                }

                $step = intval($input['step'] ?? 1);
                $statusIncoming = (string)($input['status'] ?? 'pendente');
                $stepNames = [
                    1 => 'Etapa 1: Identificação',
                    2 => 'Etapa 2: Endereço & Frete',
                    3 => ($statusIncoming === 'pagamento_pendente' ? 'Pagamento Pendente (Pix/Cartão Gerado)' : 'Etapa 3: Resumo & Pagamento')
                ];
                $stepName = $stepNames[$step] ?? "Etapa {$step}";

                if ($foundIdx >= 0) {
                    $existing = $list[$foundIdx];
                    $updated = array_merge($existing, $input, [
                        'updatedAt' => $now,
                        'lastTime' => $exactTime,
                        'lastDate' => $exactDate,
                        'step' => max(intval($existing['step'] ?? 1), $step),
                        'stepName' => $stepName,
                    ]);
                    $updated['createdAt'] = $existing['createdAt'] ?? $now;
                    $updated['exactTime'] = $existing['exactTime'] ?? $exactTime;
                    $updated['exactDate'] = $existing['exactDate'] ?? $exactDate;
                    $updated['fullDateTime'] = $existing['fullDateTime'] ?? $fullDateTime;

                    if (!empty($input['finalizado']) || ($input['status'] ?? '') === 'finalizado' || ($input['status'] ?? '') === 'recuperado') {
                        $updated['status'] = 'recuperado';
                        $updated['recovered'] = true;
                        $updated['finalizado'] = true;
                        $updated['orderCode'] = $input['orderCode'] ?? ($updated['orderCode'] ?? '');
                        $updated['finalizedAt'] = $now;
                        $updated['finalizedTime'] = $exactTime;
                    }

                    $list[$foundIdx] = $updated;
                    saveAbandonedCheckouts($list, false, $prevCount);
                    return ['code' => 200, 'checkout' => $updated];
                }

                $id = 'mc_' . time() . '_' . substr(md5(uniqid(mt_rand(), true)), 0, 5);
                $newRecord = array_merge($input, [
                    'id' => $id,
                    'sessionId' => $sessionId ?: $id,
                    'step' => $step,
                    'stepName' => $stepName,
                    'status' => ($input['status'] ?? 'pendente'),
                    'recovered' => !empty($input['finalizado']) || ($input['status'] ?? '') === 'recuperado',
                    'finalizado' => !empty($input['finalizado']),
                    'createdAt' => $now,
                    'updatedAt' => $now,
                    'exactTime' => $exactTime,
                    'exactDate' => $exactDate,
                    'fullDateTime' => $fullDateTime,
                ]);

                array_unshift($list, $newRecord);
                saveAbandonedCheckouts($list, false, $prevCount, true);
                return ['code' => 201, 'checkout' => $newRecord];
            });

            http_response_code($result['code']);
            echo json_encode(['success' => true, 'checkout' => $result['checkout']]);
            exit;

        case 'PUT':
            nte_require_admin();
            $targetId = $idParam !== '' ? $idParam : ($input['id'] ?? '');
            if ($targetId === '') {
                http_response_code(400);
                echo json_encode(['error' => 'Informe o ID para atualização']);
                exit;
            }

            $updatedItem = nte_abandoned_with_lock(static function () use ($targetId, $input) {
                $list = readAbandonedCheckouts();
                $prevCount = count($list);
                $foundIdx = -1;

                foreach ($list as $idx => $item) {
                    if (($item['id'] ?? '') === $targetId) {
                        $foundIdx = $idx;
                        break;
                    }
                }
                if ($foundIdx < 0) {
                    return null;
                }

                $list[$foundIdx] = array_merge($list[$foundIdx], is_array($input) ? $input : [], [
                    'updatedAt' => date('c')
                ]);
                saveAbandonedCheckouts($list, false, $prevCount);
                return $list[$foundIdx];
            });

            if ($updatedItem === null) {
                http_response_code(404);
                echo json_encode(['error' => 'Registro não encontrado']);
                exit;
            }

            echo json_encode(['success' => true, 'checkout' => $updatedItem]);
            exit;

        case 'DELETE':
            nte_require_admin();
            $targetId = $idParam !== '' ? $idParam : ($input['id'] ?? '');
            if ($targetId === '') {
                http_response_code(400);
                echo json_encode(['error' => 'Informe o ID para exclusão']);
                exit;
            }

            nte_abandoned_with_lock(static function () use ($targetId): void {
                $list = readAbandonedCheckouts();
                $deletedItem = null;
                foreach ($list as $it) {
                    if (($it['id'] ?? '') === $targetId) {
                        $deletedItem = $it;
                        break;
                    }
                }

                $filtered = array_filter($list, fn($it) => ($it['id'] ?? '') !== $targetId);
                saveAbandonedCheckouts(array_values($filtered), true, null, false);
                logAbandonedDeletion($targetId, $deletedItem);
            });

            echo json_encode(['success' => true, 'id' => $targetId, 'logged' => true]);
            exit;

        default:
            http_response_code(405);
            echo json_encode(['error' => 'Método não permitido']);
            exit;
    }
} catch (\Throwable $e) {
    error_log('[abandoned_checkouts] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Falha ao acessar histórico de Meio Caminho.']);
    exit;
}
