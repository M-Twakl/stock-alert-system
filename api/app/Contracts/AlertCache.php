<?php

namespace App\Contracts;

use App\Models\Alert;

/**
 * The in-memory cache of active alerts (requirement R3).
 *
 * The API and the matching engine both talk to this, so the naive Hash
 * implementation can be swapped for the Sorted Set one without touching
 * the controllers.
 */
interface AlertCache
{
    /** Add one active alert to the cache. Throws when the cache is unreachable. */
    public function add(Alert $alert): void;

    /** True when the cache answers a PING. */
    public function isUp(): bool;

    /** How many active alerts are currently held in the cache. */
    public function activeAlertCount(): int;

    /** Latest known price for a symbol, or null when the stream has not seen it yet. */
    public function latestPrice(string $symbol): ?float;

    /** Operational numbers for the dashboard. Never throws. */
    public function stats(): array;
}
