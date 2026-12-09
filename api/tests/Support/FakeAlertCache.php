<?php

namespace Tests\Support;

use App\Contracts\AlertCache;
use App\Models\Alert;
use RuntimeException;

class FakeAlertCache implements AlertCache
{
    /** @var array<string, array<string, array>> */
    public array $store = [];

    public bool $up = true;

    public ?string $failWith = null;

    public function add(Alert $alert): void
    {
        if ($this->failWith !== null) {
            throw new RuntimeException($this->failWith);
        }

        $this->store["alerts:{$alert->symbol}:{$alert->direction}"][(string) $alert->id] = [
            'id' => $alert->id,
            'user_id' => $alert->user_id,
            'symbol' => $alert->symbol,
            'target_price' => (float) $alert->target_price,
            'direction' => $alert->direction,
        ];
    }

    public function isUp(): bool
    {
        return $this->up;
    }

    public function activeAlertCount(): int
    {
        return array_sum(array_map('count', $this->store));
    }

    public function latestPrice(string $symbol): ?float
    {
        return null;
    }

    public function stats(): array
    {
        return [
            'up' => $this->up,
            'active_alerts' => $this->activeAlertCount(),
            'prices_stream_len' => 0,
            'triggers_stream_len' => 0,
            'engine' => null,
            'error' => $this->up ? null : 'cache down',
        ];
    }
}
