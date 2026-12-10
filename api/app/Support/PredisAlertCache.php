<?php

namespace App\Support;

use App\Contracts\AlertCache;
use App\Models\Alert;
use Predis\Client;
use Throwable;

/**
 * Phase 3 (T2 fix) implementation.
 *
 * Per symbol and direction there is one Redis Sorted Set whose score is the
 * alert's target price, so the engine can ask "which alerts has this price
 * reached?" instead of reading every alert. The alert itself (user, symbol,
 * target, direction) lives in a small Hash next to it, keyed by id.
 *
 * Keys, all under alerts:<SYMBOL>: so one prefix covers a symbol:
 *   alerts:AAPL:above   zset  member = alert id, score = target price
 *   alerts:AAPL:below   zset
 *   alerts:AAPL:data    hash  field = alert id, value = the alert as JSON
 */
class PredisAlertCache implements AlertCache
{
    private ?Client $redis = null;

    public function __construct(private readonly array $config) {}

    public static function key(string $symbol, string $direction): string
    {
        return "alerts:{$symbol}:{$direction}";
    }

    public static function dataKey(string $symbol): string
    {
        return "alerts:{$symbol}:data";
    }

    private function client(): Client
    {
        if ($this->redis === null) {
            $this->redis = new Client([
                'scheme' => 'tcp',
                'host' => $this->config['host'],
                'port' => $this->config['port'],
                'password' => $this->config['password'],
                'database' => $this->config['database'],
                'timeout' => $this->config['timeout'],
                'read_write_timeout' => $this->config['timeout'],
            ]);
        }

        return $this->redis;
    }

    public function add(Alert $alert): void
    {
        $this->addMany([[
            'id' => (int) $alert->id,
            'user_id' => (int) $alert->user_id,
            'symbol' => $alert->symbol,
            'target_price' => (float) $alert->target_price,
            'direction' => $alert->direction,
        ]]);
    }

    public function addMany(array $alerts): int
    {
        $written = 0;
        $chunkSize = 1000;

        foreach (array_chunk($alerts, $chunkSize) as $chunk) {
            $pipeline = $this->client()->pipeline();

            foreach ($chunk as $alert) {
                $pipeline->zadd(
                    self::key($alert['symbol'], $alert['direction']),
                    [(string) $alert['id'] => (float) $alert['target_price']]
                );
                $pipeline->hset(
                    self::dataKey($alert['symbol']),
                    (string) $alert['id'],
                    json_encode([
                        'id' => (int) $alert['id'],
                        'user_id' => (int) $alert['user_id'],
                        'symbol' => $alert['symbol'],
                        'target_price' => (float) $alert['target_price'],
                        'direction' => $alert['direction'],
                    ])
                );
                $written += 1;
            }

            $pipeline->execute();
        }

        return $written;
    }

    public function isUp(): bool
    {
        try {
            return $this->client()->ping() !== null;
        } catch (Throwable) {
            return false;
        }
    }

    public function activeAlertCount(): int
    {
        // Counted inside Redis so the dashboard does not need one round trip per key.
        // Only the Sorted Sets hold alerts now; the per-symbol Hash holds their details.
        $script = <<<'LUA'
local cursor = '0'
local total = 0
repeat
    local reply = redis.call('SCAN', cursor, 'MATCH', 'alerts:*', 'COUNT', 2000)
    cursor = reply[1]
    for _, key in ipairs(reply[2]) do
        local kind = redis.call('TYPE', key).ok
        if kind == 'zset' then
            total = total + redis.call('ZCARD', key)
        end
    end
until cursor == '0'
return total
LUA;

        return (int) $this->client()->eval($script, 0);
    }

    public function latestPrice(string $symbol): ?float
    {
        $value = $this->client()->get("price:{$symbol}");

        return $value === null ? null : (float) $value;
    }

    public function stats(): array
    {
        $stats = [
            'up' => false,
            'active_alerts' => null,
            'prices_stream_len' => null,
            'triggers_stream_len' => null,
            'engine' => null,
            'error' => null,
        ];

        try {
            $this->client()->ping();
            $stats['up'] = true;
            $stats['active_alerts'] = $this->activeAlertCount();
            $stats['prices_stream_len'] = (int) $this->client()->xlen(config('stock.streams.prices'));
            $stats['triggers_stream_len'] = (int) $this->client()->xlen(config('stock.streams.triggers'));

            $raw = $this->client()->hgetall('engine:stats');
            if ($raw) {
                $raw = array_map(fn ($v) => is_numeric($v) ? $v + 0 : $v, $raw);
                $stats['engine'] = $raw;
                $stats['engine']['heartbeat_age_ms'] = isset($raw['updated_at_ms'])
                    ? max(0, (int) round(microtime(true) * 1000) - (int) $raw['updated_at_ms'])
                    : null;
            }
        } catch (Throwable $e) {
            $stats['error'] = $e->getMessage();
        }

        return $stats;
    }
}
