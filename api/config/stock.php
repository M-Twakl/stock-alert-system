<?php

return [
    /*
    | Which implementation this checkout is.
    |
    | Each phase of the project lives on its own git branch, so this value is a
    | label that the dashboard shows, not a runtime switch. On the phase-3
    | branch it reads 'fixed'.
    */
    'implementation' => 'naive',

    'redis' => [
        'host' => env('REDIS_HOST', '127.0.0.1'),
        'port' => (int) env('REDIS_PORT', 6379),
        'password' => env('REDIS_PASSWORD') ?: null,
        'database' => (int) env('REDIS_DB', 0),
        'timeout' => (float) env('REDIS_TIMEOUT', 1.0),
    ],

    'streams' => [
        'prices' => env('PRICE_STREAM', 'prices'),
        'triggers' => env('TRIGGER_STREAM', 'triggers'),
    ],
];
