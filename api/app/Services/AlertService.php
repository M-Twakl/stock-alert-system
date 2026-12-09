<?php

namespace App\Services;

use App\Contracts\AlertCache;
use App\Models\Alert;

class AlertService
{
    public function __construct(private readonly AlertCache $cache) {}

    /**
     * Store an alert durably, then publish it to the cache.
     *
     * Phase 1 (naive): two separate writes, Postgres first and Redis second.
     * They cannot share a transaction, which is exactly the hole T1 exposes:
     * when Redis is down the row is already committed but the request fails,
     * so the client retries and the alert exists twice.
     */
    public function create(array $data): Alert
    {
        $alert = Alert::create([
            'user_id' => $data['user_id'],
            'symbol' => strtoupper($data['symbol']),
            'target_price' => $data['target_price'],
            'direction' => $data['direction'],
            'status' => 'active',
            'created_at' => now(),
        ]);

        $this->cache->add($alert);

        return $alert;
    }
}
