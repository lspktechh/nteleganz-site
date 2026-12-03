<?php
/**
 * NT Eleganz — Ponte Admin -> VPS Evolution API
 *
 * Responsavel por consultar status de conexao, gerar QR Code, desconectar e
 * enviar mensagens com imagens de produtos convertidas em JPEG diretamente
 * pela instancia Evolution API (`nteleganz`) hospedada na VPS.
 */

date_default_timezone_set('America/Sao_Paulo');

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With, X-Upload-Token');
header('Cache-Control: no-cache, no-store, must-revalidate');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit;
}

require_once __DIR__ . '/lib/admin_guard.php';
require_once __DIR__ . '/lib/vps_secret.php';
require_once __DIR__ . '/lib/image_store.php';
require_once __DIR__ . '/lib/abandoned_store.php';

nte_require_admin();

const NTE_VPS_WPP_BASE = 'https://137-131-233-254.sslip.io/nteleganz/api/whatsapp';

/**
 * Executa chamada autenticada para a API da NT Eleganz na VPS.
 */
function nte_wpp_vps_request(string $path, string $method = 'GET', ?array $payload = null, int $timeout = 45): array
{
    $url = NTE_VPS_WPP_BASE . $path;
    $ch = curl_init($url);
    if (!$ch) {
        return ['status' => 500, 'body' => ['ok' => false, 'error' => 'Falha ao inicializar cURL']];
    }

    $headers = [
        'Accept: application/json',
        nte_vps_secret_header(),
    ];

    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 8);
    curl_setopt($ch, CURLOPT_TIMEOUT, $timeout);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, 0);

    if ($method !== 'GET') {
        curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
        $json = $payload !== null ? json_encode($payload, JSON_UNESCAPED_UNICODE) : '{}';
        $headers[] = 'Content-Type: application/json';
        curl_setopt($ch, CURLOPT_POSTFIELDS, $json);
    }

    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    $raw = curl_exec($ch);
    $httpCode = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $curlErr = curl_error($ch);
    curl_close($ch);

    if ($raw === false) {
        return [
            'status' => 502,
            'body' => ['ok' => false, 'error' => 'Falha de comunicacao com a VPS: ' . $curlErr]
        ];
    }

    $decoded = @json_decode($raw, true);
    if (!is_array($decoded)) {
        $decoded = ['ok' => ($httpCode >= 200 && $httpCode < 300), 'raw' => $raw];
    }

    return ['status' => $httpCode ?: 502, 'body' => $decoded];
}

/**
 * Busca os bytes brutos da imagem a partir do disco local, cache VPS ou HTTPS permitido.
 */
function nte_wpp_fetch_image_bytes(string $rawUrl): ?string
{
    $rawUrl = trim($rawUrl);
    if ($rawUrl === '') {
        return null;
    }

    $parsedPath = parse_url($rawUrl, PHP_URL_PATH);
    $path = is_string($parsedPath) ? $parsedPath : $rawUrl;
    $path = preg_replace('#^(\.\./)+#', '', ltrim($path, '/'));

    if ($path !== '') {
        $localCandidate = realpath(__DIR__ . '/../' . $path) ?: (__DIR__ . '/../' . $path);
        $rootDir = realpath(__DIR__ . '/..');
        if ($rootDir && strpos($localCandidate, $rootDir) === 0 && nte_img_local_ok($localCandidate)) {
            $bytes = @file_get_contents($localCandidate);
            if ($bytes !== false && nte_img_is_valid($bytes)) {
                return $bytes;
            }
        }
    }

    $safeName = nte_img_safe_name(basename($path !== '' ? $path : $rawUrl));
    if ($safeName !== null) {
        $productDisk = __DIR__ . '/../assets/images/products/' . $safeName;
        if (nte_img_local_ok($productDisk)) {
            $bytes = @file_get_contents($productDisk);
            if ($bytes !== false && nte_img_is_valid($bytes)) {
                return $bytes;
            }
        }
        $vpsBytes = nte_img_fetch_from_vps($safeName);
        if ($vpsBytes !== null && nte_img_is_valid($vpsBytes)) {
            return $vpsBytes;
        }
    }

    // Fallback controlado apenas para dominios oficiais do site/VPS
    if (preg_match('#^https://(www\.)?nteleganz\.com\.br/#i', $rawUrl) ||
        preg_match('#^https://137-131-233-254\.sslip\.io/#i', $rawUrl)) {
        $ch = curl_init($rawUrl);
        if ($ch) {
            curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
            curl_setopt($ch, CURLOPT_FOLLOWLOCATION, true);
            curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 4);
            curl_setopt($ch, CURLOPT_TIMEOUT, 10);
            curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
            curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, 0);
            $bytes = curl_exec($ch);
            $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
            curl_close($ch);
            if (is_string($bytes) && $code >= 200 && $code < 300 && nte_img_is_valid($bytes)) {
                return $bytes;
            }
        }
    }

    return null;
}

/**
 * Converte bytes de imagem (webp/png/avif/jpg) para JPEG em Base64 puro (sem prefixo data URI).
 */
function nte_wpp_encode_jpeg_item(array $item, int $index): ?array
{
    $url = trim((string)($item['url'] ?? $item['image'] ?? ''));
    if ($url === '') {
        return null;
    }

    $bytes = nte_wpp_fetch_image_bytes($url);
    if ($bytes === null) {
        return null;
    }

    $mime = nte_img_mime_from_bytes($bytes);
    $finalBytes = $bytes;
    $finalMime = $mime ?: 'image/jpeg';

    if (function_exists('imagecreatefromstring') && function_exists('imagejpeg')) {
        $src = @imagecreatefromstring($bytes);
        if ($src) {
            $w = imagesx($src);
            $h = imagesy($src);
            $maxDim = 1280;
            $targetW = $w;
            $targetH = $h;
            if ($w > $maxDim || $h > $maxDim) {
                $ratio = min($maxDim / max(1, $w), $maxDim / max(1, $h));
                $targetW = max(1, (int)round($w * $ratio));
                $targetH = max(1, (int)round($h * $ratio));
            }

            $dst = imagecreatetruecolor($targetW, $targetH);
            if ($dst) {
                // Fundo branco para imagens com transparencia (PNG/WebP)
                $white = imagecolorallocate($dst, 255, 255, 255);
                imagefill($dst, 0, 0, $white);
                imagecopyresampled($dst, $src, 0, 0, 0, 0, $targetW, $targetH, $w, $h);
                ob_start();
                imagejpeg($dst, null, 86);
                $encodedJpeg = ob_get_clean();
                imagedestroy($dst);
                if (is_string($encodedJpeg) && strlen($encodedJpeg) > 200) {
                    $finalBytes = $encodedJpeg;
                    $finalMime = 'image/jpeg';
                }
            }
            imagedestroy($src);
        }
    }

    $rawName = trim((string)($item['name'] ?? ('produto-' . ($index + 1))));
    $safeStem = preg_replace('/[^a-zA-Z0-9_-]+/', '-', strtolower($rawName));
    $safeStem = trim((string)$safeStem, '-') ?: ('produto-' . ($index + 1));

    return [
        'base64' => base64_encode($finalBytes),
        'mimetype' => $finalMime,
        'fileName' => $safeStem . '.jpg',
        'caption' => trim((string)($item['caption'] ?? ''))
    ];
}

/**
 * Marca o registro do Meio Caminho como contatado apos envio com sucesso.
 */
function nte_wpp_mark_meio_caminho_contacted(string $checkoutId, int $mediaCount): void
{
    if ($checkoutId === '') {
        return;
    }
    try {
        nte_abandoned_with_lock(static function () use ($checkoutId, $mediaCount): void {
            $list = nte_abandoned_read_strict();
            $prevCount = count($list);
            $updated = false;

            foreach ($list as $idx => $item) {
                if ((string)($item['id'] ?? '') === $checkoutId) {
                    $isRecovered = (($item['status'] ?? '') === 'recuperado') || !empty($item['recovered']) || !empty($item['finalizado']);
                    if (!$isRecovered) {
                        $list[$idx]['status'] = 'contatado';
                    }
                    $list[$idx]['lastWhatsappSentAt'] = date('c');
                    $list[$idx]['lastWhatsappMediaCount'] = $mediaCount;
                    $list[$idx]['updatedAt'] = date('c');
                    $updated = true;
                    break;
                }
            }

            if ($updated) {
                nte_abandoned_write_atomic($list, false, $prevCount);
            }
        });
    } catch (Throwable $e) {
        // Nao interrompe a resposta de sucesso se o envio no WhatsApp ja foi concluido
        error_log('[whatsapp_evolution] falha ao atualizar meio caminho: ' . $e->getMessage());
    }
}

$action = trim((string)($_GET['action'] ?? 'status'));
$method = $_SERVER['REQUEST_METHOD'];

if ($action === 'status' && $method === 'GET') {
    $res = nte_wpp_vps_request('/status', 'GET', null, 15);
    http_response_code($res['status']);
    echo json_encode($res['body'], JSON_UNESCAPED_UNICODE);
    exit;
}

if ($action === 'connect' && $method === 'POST') {
    $res = nte_wpp_vps_request('/connect', 'POST', [], 25);
    http_response_code($res['status']);
    echo json_encode($res['body'], JSON_UNESCAPED_UNICODE);
    exit;
}

if ($action === 'logout' && $method === 'POST') {
    $res = nte_wpp_vps_request('/logout', 'POST', [], 20);
    http_response_code($res['status']);
    echo json_encode($res['body'], JSON_UNESCAPED_UNICODE);
    exit;
}

if ($action === 'send' && $method === 'POST') {
    $rawBody = file_get_contents('php://input');
    $input = $rawBody ? json_decode($rawBody, true) : null;
    if (!is_array($input)) {
        http_response_code(400);
        echo json_encode(['ok' => false, 'error' => 'Corpo JSON invalido'], JSON_UNESCAPED_UNICODE);
        exit;
    }

    $phone = trim((string)($input['phone'] ?? ''));
    $message = trim((string)($input['message'] ?? ''));
    $checkoutId = trim((string)($input['checkoutId'] ?? ''));
    $rawImages = isset($input['images']) && is_array($input['images']) ? array_slice($input['images'], 0, 6) : [];

    if ($phone === '') {
        http_response_code(400);
        echo json_encode(['ok' => false, 'error' => 'Telefone do cliente nao informado'], JSON_UNESCAPED_UNICODE);
        exit;
    }

    $mediaItems = [];
    foreach ($rawImages as $idx => $imgItem) {
        if (!is_array($imgItem)) {
            continue;
        }
        $encoded = nte_wpp_encode_jpeg_item($imgItem, $idx);
        if ($encoded !== null) {
            $mediaItems[] = $encoded;
        }
    }

    if ($message === '' && empty($mediaItems)) {
        http_response_code(400);
        echo json_encode(['ok' => false, 'error' => 'Nenhuma mensagem ou imagem valida para envio'], JSON_UNESCAPED_UNICODE);
        exit;
    }

    $res = nte_wpp_vps_request('/send', 'POST', [
        'phone' => $phone,
        'message' => $message,
        'mediaItems' => $mediaItems
    ], 65);

    if ($res['status'] >= 200 && $res['status'] < 300 && !empty($res['body']['ok'])) {
        nte_wpp_mark_meio_caminho_contacted($checkoutId, count($mediaItems));
    }

    http_response_code($res['status']);
    echo json_encode($res['body'], JSON_UNESCAPED_UNICODE);
    exit;
}

http_response_code(400);
echo json_encode(['ok' => false, 'error' => 'Acao ou metodo HTTP invalido'], JSON_UNESCAPED_UNICODE);
exit;
