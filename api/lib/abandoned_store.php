<?php
/**
 * NT Eleganz - Armazenamento atômico e protegido contra concorrência para Meio Caminho.
 */

require_once __DIR__ . '/image_store.php'; // nte_write_atomic()

const NTE_ABANDONED_LIVE_FILE = __DIR__ . '/../../data/abandoned_checkouts.live.json';
const NTE_ABANDONED_BASE_FILE = __DIR__ . '/../../data/abandoned_checkouts.json';
const NTE_ABANDONED_LOCK_FILE = __DIR__ . '/../../data/abandoned_checkouts.lock';
const NTE_ABANDONED_BACKUP_DIR = __DIR__ . '/../../data/backups';
const NTE_ABANDONED_BACKUP_KEEP = 25;

/**
 * Executa operação de leitura/alteração/gravação sob lock exclusivo.
 */
function nte_abandoned_with_lock(callable $fn)
{
    $dir = dirname(NTE_ABANDONED_LOCK_FILE);
    if (!is_dir($dir) && !@mkdir($dir, 0755, true) && !is_dir($dir)) {
        throw new RuntimeException('Não foi possível criar diretório de dados.');
    }
    $fp = @fopen(NTE_ABANDONED_LOCK_FILE, 'c');
    if (!$fp || !@flock($fp, LOCK_EX)) {
        if ($fp) @fclose($fp);
        throw new RuntimeException('Não foi possível obter lock de escrita para Meio Caminho.');
    }
    try {
        return $fn();
    } finally {
        @flock($fp, LOCK_UN);
        @fclose($fp);
    }
}

function nte_abandoned_parse_file(string $path): ?array
{
    if (!is_file($path)) {
        return null;
    }
    $raw = @file_get_contents($path);
    if ($raw === false || trim($raw) === '') {
        return null;
    }
    $decoded = @json_decode($raw, true);
    if (!is_array($decoded) || !isset($decoded['checkouts']) || !is_array($decoded['checkouts'])) {
        return null;
    }
    return $decoded['checkouts'];
}

function nte_abandoned_latest_backup(): ?array
{
    if (!is_dir(NTE_ABANDONED_BACKUP_DIR)) {
        return null;
    }
    $files = glob(NTE_ABANDONED_BACKUP_DIR . '/abandoned-*.json') ?: [];
    rsort($files);
    foreach ($files as $f) {
        $parsed = nte_abandoned_parse_file($f);
        if ($parsed !== null) {
            return $parsed;
        }
    }
    return null;
}

/**
 * Lê a lista de checkouts garantindo que arquivo corrompido nunca vire array vazio.
 */
function nte_abandoned_read_strict(): array
{
    $liveExists = is_file(NTE_ABANDONED_LIVE_FILE) && (@filesize(NTE_ABANDONED_LIVE_FILE) > 0);
    $liveItems = nte_abandoned_parse_file(NTE_ABANDONED_LIVE_FILE);
    $baseItems = nte_abandoned_parse_file(NTE_ABANDONED_BASE_FILE);

    if ($liveExists && $liveItems === null) {
        if ($baseItems !== null) {
            $liveItems = $baseItems;
        } else {
            $backupItems = nte_abandoned_latest_backup();
            if ($backupItems !== null) {
                $liveItems = $backupItems;
            } else {
                throw new RuntimeException('Arquivo de Meio Caminho corrompido; gravação bloqueada para evitar perda.');
            }
        }
    }

    $items = $liveItems ?? ($baseItems ?? []);

    if ($liveItems !== null && is_array($baseItems) && !empty($baseItems)) {
        $existingIds = [];
        foreach ($items as $it) {
            if (!empty($it['id'])) {
                $existingIds[(string)$it['id']] = true;
            }
        }
        foreach ($baseItems as $bItem) {
            $bId = (string)($bItem['id'] ?? '');
            if ($bId !== '' && empty($existingIds[$bId])) {
                $items[] = $bItem;
                $existingIds[$bId] = true;
            }
        }
    }

    return $items;
}

/**
 * Cria snapshot rotativo de segurança antes de gravações importantes.
 */
function nte_abandoned_snapshot_before_write(bool $force = false): void
{
    if (!is_file(NTE_ABANDONED_LIVE_FILE)) {
        return;
    }
    if (!is_dir(NTE_ABANDONED_BACKUP_DIR) && !@mkdir(NTE_ABANDONED_BACKUP_DIR, 0755, true) && !is_dir(NTE_ABANDONED_BACKUP_DIR)) {
        return;
    }

    $existing = glob(NTE_ABANDONED_BACKUP_DIR . '/abandoned-*.json') ?: [];
    sort($existing);
    if (!$force && !empty($existing)) {
        $latest = end($existing);
        if ((time() - (@filemtime($latest) ?: 0)) < 60) {
            return;
        }
    }

    $raw = @file_get_contents(NTE_ABANDONED_LIVE_FILE);
    if (!$raw || @json_decode($raw, true) === null) {
        return;
    }

    $snapPath = sprintf('%s/abandoned-%s-%d.json', NTE_ABANDONED_BACKUP_DIR, date('Ymd-His'), mt_rand(100, 999));
    @file_put_contents($snapPath, $raw, LOCK_EX);

    $all = glob(NTE_ABANDONED_BACKUP_DIR . '/abandoned-*.json') ?: [];
    if (count($all) > NTE_ABANDONED_BACKUP_KEEP) {
        sort($all);
        foreach (array_slice($all, 0, count($all) - NTE_ABANDONED_BACKUP_KEEP) as $old) {
            @unlink($old);
        }
    }
}

/**
 * Grava atomicamente a lista de Meio Caminho, bloqueando encolhimento acidental.
 */
function nte_abandoned_write_atomic(array $list, bool $allowShrink = false, ?int $previousCount = null, bool $forceSnapshot = false): bool
{
    if (!$allowShrink && $previousCount !== null && count($list) < $previousCount) {
        throw new RuntimeException('Bloqueado encolhimento inesperado da lista de Meio Caminho.');
    }

    nte_abandoned_snapshot_before_write($forceSnapshot);

    $payload = json_encode([
        'updatedAt' => date('c'),
        'count' => count($list),
        'checkouts' => array_values($list)
    ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);

    if ($payload === false) {
        return false;
    }

    $okLive = nte_write_atomic(NTE_ABANDONED_LIVE_FILE, $payload);
    if ($okLive) {
        nte_write_atomic(NTE_ABANDONED_BASE_FILE, $payload);
    }
    return $okLive;
}
