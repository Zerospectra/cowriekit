<?php
// Receive mock webhooks in PHP:
//   php -S 127.0.0.1:3000 examples/webhook.php
//   npx cowriekit mock --webhook http://127.0.0.1:3000/

$secret = getenv('PAYSTACK_SECRET_KEY') ?: 'sk_test_cowriekit';
$body = file_get_contents('php://input');
$signature = $_SERVER['HTTP_X_PAYSTACK_SIGNATURE'] ?? '';

if (!hash_equals(hash_hmac('sha512', $body, $secret), $signature)) {
    http_response_code(401);
    exit;
}

$event = json_decode($body, true);
error_log("{$event['event']} {$event['data']['reference']}");
http_response_code(200);
