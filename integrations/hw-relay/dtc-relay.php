<?php
// Coletor independente da VPS. Instalar em public_html; configuração e SQLite ficam FORA dela.
declare(strict_types=1);
ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, private');
header('X-Content-Type-Options: nosniff');
function reply(int $code, array $body): never { http_response_code($code); echo json_encode($body, JSON_UNESCAPED_SLASHES); exit; }
try {
    $private = dirname(__DIR__) . '/dtc-relay-private';
    if (!is_file($private . '/config.php')) reply(503, ['error' => 'Not configured']);
    $config = require $private . '/config.php';
    $op = $_GET['op'] ?? 'receive';
    $key = $op === 'receive' ? ($_GET['key'] ?? '') : preg_replace('/^Bearer /i', '', $_SERVER['HTTP_AUTHORIZATION'] ?? '');
    $expected = $config[$op === 'receive' ? 'ingress_key' : 'reader_key'] ?? '';
    if (!is_string($key) || !is_string($expected) || strlen($expected) < 32 || !hash_equals($expected, $key)) reply(403, ['error' => 'Forbidden']);
    if ($_SERVER['REQUEST_METHOD'] !== 'POST' && !($op === 'health' && $_SERVER['REQUEST_METHOD'] === 'GET')) reply(405, ['error' => 'Use POST']);
    if (!in_array($op, ['receive', 'read', 'ack', 'health'], true)) reply(404, ['error' => 'Unknown operation']);
    if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 32768) reply(413, ['error' => 'Too large']);
    $raw = file_get_contents('php://input', false, null, 0, 32769);
    if ($raw === false || strlen($raw) > 32768) reply(413, ['error' => 'Too large']);
    $input = $raw === '' ? [] : json_decode($raw, true, 16, JSON_THROW_ON_ERROR);
    if (!is_array($input)) reply(400, ['error' => 'Invalid JSON']);
    umask(0077);
    $db = new PDO('sqlite:' . $private . '/queue.sqlite', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $db->exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; PRAGMA max_page_count=131072');
    $db->exec('CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,received_at TEXT NOT NULL,payload TEXT,acked_at TEXT); CREATE INDEX IF NOT EXISTS idx_pending ON events(acked_at,received_at)');
    if ($op === 'receive') {
        // Somente os campos selecionados no postback Dash DR. Contato, endereço e cartão não entram.
        $allowed = explode(',', 'clickid,sub1,customer_address_country,utm_source,utm_term,utm_content,utm_campaign,order_created_at,order_paid_at,product_sku,product_name,order_currency,order_payout,order_type,order_status,order_number,event,order_id');
        $clean = [];
        foreach ($allowed as $name) if (array_key_exists($name, $input)) {
            $v = $input[$name];
            if ((!is_scalar($v) && $v !== null) || strlen((string)$v) > 2048) reply(422, ['error' => 'Invalid field']);
            $clean[$name] = $v;
        }
        if (!$clean) reply(422, ['error' => 'No mapped fields']);
        ksort($clean);
        $payload = json_encode($clean, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $id = hash('sha256', $payload);
        $db->exec('BEGIN IMMEDIATE');
        $existing = $db->prepare('SELECT id FROM events WHERE id=?'); $existing->execute([$id]);
        if (!$existing->fetchColumn()) {
            if ((int)$db->query('SELECT COUNT(*) FROM events WHERE acked_at IS NULL')->fetchColumn() >= 100000) { $db->exec('ROLLBACK'); reply(503, ['error' => 'Queue full']); }
            $s = $db->prepare('INSERT INTO events(id,received_at,payload) VALUES(?,?,?)');
            $s->execute([$id, gmdate('Y-m-d\TH:i:s\Z'), $payload]);
        }
        $db->exec('COMMIT'); // Só agora é seguro responder sucesso ao H&W.
        reply(200, ['ok' => true, 'stored' => true]);
    }
    if ($op === 'ack') {
        $ids = $input['ids'] ?? null;
        if (!is_array($ids) || count($ids) > 50) reply(400, ['error' => 'Invalid ids']);
        foreach ($ids as $id) if (!is_string($id) || !preg_match('/^[a-f0-9]{64}$/D', $id)) reply(400, ['error' => 'Invalid id']);
        $db->beginTransaction();
        $s = $db->prepare('UPDATE events SET payload=NULL,acked_at=COALESCE(acked_at,?) WHERE id=?');
        foreach ($ids as $id) $s->execute([gmdate('Y-m-d\TH:i:s\Z'), $id]);
        $db->commit();
        reply(200, ['ok' => true]);
    }
    $cleanup = $db->prepare('DELETE FROM events WHERE acked_at IS NOT NULL AND acked_at<?');
    $cleanup->execute([gmdate('Y-m-d\TH:i:s\Z', time() - 120 * 86400)]);
    $meta = $db->query('SELECT COUNT(*) AS pending,MIN(received_at) AS oldest_at FROM events WHERE acked_at IS NULL')->fetch(PDO::FETCH_ASSOC);
    $result = ['ok' => true, 'pending' => (int)$meta['pending'], 'oldest_at' => $meta['oldest_at']];
    if ($op === 'read') {
        $rows = $db->query('SELECT id,received_at,payload FROM events WHERE acked_at IS NULL ORDER BY received_at,id LIMIT 50')->fetchAll(PDO::FETCH_ASSOC);
        $result['events'] = array_map(fn($r) => ['id' => $r['id'], 'received_at' => $r['received_at'], 'input' => json_decode($r['payload'], true, 16, JSON_THROW_ON_ERROR)], $rows);
    }
    reply(200, $result);
} catch (JsonException $e) { reply(400, ['error' => 'Invalid JSON']); }
catch (Throwable $e) { reply(503, ['error' => 'Storage unavailable']); }
