<?php
declare(strict_types=1);

/**
 * Passes this site's calls to the panel's assistant API.
 *
 * The browser is a paired device, and this file is what holds its token: in an
 * httpOnly cookie, so page JavaScript never sees it. Only the calls listed here
 * go through, so the cookie opens the assistant and nothing else.
 */

const COOKIE = '__Host-vasu';
const DAYS_90 = 90 * 86400;
const ID = '[0-9A-Za-z-]{1,64}';
const ALLOWED = [
    'GET' => '~^/(config|poll|conversations|conversations/' . ID . ')$~D',
    'POST' => '~^/(live|speech)$~D',
    'PATCH' => '~^/profile$~D',
    'DELETE' => '~^/conversations/' . ID . '$~D',
];

// Set only when trying the site out against a local panel.
$panel = rtrim(getenv('VASU_PANEL') ?: 'https://webedgesolution.in/api/assistant', '/');
$method = $_SERVER['REQUEST_METHOD'];
$path = (string) preg_replace('~^/api(?=/)~', '', (string) parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH));

header('Cache-Control: no-store');

// Another website can make a browser send a form here, but not this header.
if (($_SERVER['HTTP_X_VASU'] ?? '') !== '1') {
    fail(403, 'FORBIDDEN', 'That request was not made from this site.');
}

if ($method === 'POST' && $path === '/login') {
    $in = json_decode((string) file_get_contents('php://input'), true);
    [$status, $answer] = ask($panel, 'POST', '/login', null, [
        'email' => (string) ($in['email'] ?? ''),
        'password' => (string) ($in['password'] ?? ''),
        'name' => browserName($_SERVER['HTTP_USER_AGENT'] ?? ''),
        'platform' => 'web',
    ]);
    if ($status === 0 || $status >= 500) {
        fail(502, 'UNAVAILABLE', 'The panel isn’t answering. Please try again in a little while.');
    }
    if ($status >= 400) {
        // Not 401: that would read as "signed out" rather than "wrong password".
        fail($status === 401 ? 422 : $status, (string) ($answer['error']['code'] ?? 'FAILED'), (string) ($answer['error']['message'] ?? 'You couldn’t be signed in.'));
    }
    if (!isset($answer['deviceToken'], $answer['deviceId'])) {
        fail(502, 'UNAVAILABLE', 'The panel gave an answer this page doesn’t understand.');
    }
    remember($answer['deviceId'] . ':' . $answer['deviceToken'], time() + DAYS_90);
    reply(200, ['ok' => true]);
}

[$deviceId, $token] = explode(':', (string) ($_COOKIE[COOKIE] ?? ''), 2) + ['', ''];
if ($token === '' || !preg_match('~^' . ID . '$~D', $deviceId)) {
    fail(401, 'UNAUTHENTICATED', 'Sign in to continue.');
}

if ($method === 'POST' && $path === '/logout') {
    [$status, $answer] = ask($panel, 'DELETE', "/devices/$deviceId", $token);
    // Already removed in the panel is as good as removed now.
    if ($status === 0 || ($status >= 400 && !in_array($status, [401, 404], true))) {
        fail(502, 'UNAVAILABLE', 'The panel isn’t answering, so this browser is still signed in. Please try again.');
    }
    remember('', 1);
    reply(200, ['ok' => true]);
}

if (!preg_match(ALLOWED[$method] ?? '~(?!)~', $path)) {
    fail(404, 'RESOURCE_NOT_FOUND', 'There is nothing here.');
}

// ── Pass it on, and the answer back as it arrives ──

set_time_limit(300);
while (ob_get_level() > 0) {
    ob_end_clean();
}
$query = (string) ($_SERVER['QUERY_STRING'] ?? '');
$curl = open($panel . $path . ($query === '' ? '' : "?$query"), $method, $token);
if ($method === 'POST' || $method === 'PATCH') {
    curl_setopt($curl, CURLOPT_POSTFIELDS, (string) file_get_contents('php://input'));
}
$started = false;
$start = static function () use ($curl, &$started): void {
    if ($started) {
        return;
    }
    $started = true;
    http_response_code((int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE));
    header('Content-Type: ' . (curl_getinfo($curl, CURLINFO_CONTENT_TYPE) ?: 'application/json'));
    header('X-Accel-Buffering: no');
};
curl_setopt_array($curl, [
    CURLOPT_TIMEOUT => 290,
    CURLOPT_WRITEFUNCTION => static function ($curl, string $data) use ($start): int {
        $start();
        echo $data;
        flush();
        return strlen($data);
    },
]);
$ok = curl_exec($curl);
if ($started) {
    exit;
}
if (!$ok) {
    fail(502, 'UNAVAILABLE', 'The panel isn’t answering. Please try again in a little while.');
}
$start(); // an answer without a body

/** @return array{0: int, 1: mixed} */
function ask(string $panel, string $method, string $path, ?string $token, ?array $body = null): array
{
    $curl = open($panel . $path, $method, $token);
    curl_setopt_array($curl, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 20]);
    if ($body !== null) {
        curl_setopt($curl, CURLOPT_POSTFIELDS, json_encode($body, JSON_THROW_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE));
    }
    $answer = curl_exec($curl);
    return [$answer === false ? 0 : (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE), json_decode((string) $answer, true)];
}

function open(string $url, string $method, ?string $token): CurlHandle
{
    $headers = ['Content-Type: application/json', 'Accept: */*'];
    if ($token !== null) {
        // Twice, because some hosts drop Authorization before PHP sees it.
        array_push($headers, "Authorization: Bearer $token", "X-Assistant-Token: $token");
    }
    $curl = curl_init($url);
    curl_setopt_array($curl, [CURLOPT_CUSTOMREQUEST => $method, CURLOPT_HTTPHEADER => $headers, CURLOPT_CONNECTTIMEOUT => 10]);
    return $curl;
}

function remember(string $value, int $until): void
{
    setcookie(COOKIE, $value, ['expires' => $until, 'path' => '/', 'secure' => true, 'httponly' => true, 'samesite' => 'Strict']);
}

function reply(int $status, array $body): never
{
    http_response_code($status);
    header('Content-Type: application/json');
    exit(json_encode($body, JSON_UNESCAPED_UNICODE));
}

function fail(int $status, string $code, string $message): never
{
    reply($status, ['error' => ['code' => $code, 'message' => $message]]);
}

/** "Chrome on Windows": how it is told apart in the panel, and by name when talking. */
function browserName(string $agent): string
{
    $find = static function (array $names) use ($agent): ?string {
        foreach ($names as $pattern => $name) {
            if (preg_match("~$pattern~", $agent)) {
                return $name;
            }
        }
        return null;
    };
    $browser = $find(['Edg' => 'Edge', 'OPR/' => 'Opera', 'SamsungBrowser' => 'Samsung Internet', 'Firefox|FxiOS' => 'Firefox', 'Chrome|CriOS' => 'Chrome', 'Safari' => 'Safari']) ?? 'Browser';
    $system = $find(['Android' => 'Android', 'iPhone' => 'iPhone', 'iPad' => 'iPad', 'Windows' => 'Windows', 'CrOS' => 'ChromeOS', 'Mac OS' => 'Mac', 'Linux' => 'Linux']);
    return $system === null ? $browser : "$browser on $system";
}
