<?php

namespace App\Services;

use App\Contracts\AlertCache;
use Illuminate\Support\Facades\DB;
use Throwable;

/**
 * T1 fix, part 2: moving outbox rows into the cache.
 *
 * The API also tries this immediately after it commits, so the cache is up to
 * date without waiting for the worker. Whatever it could not deliver stays
 * pending here and the worker picks it up.
 */
class AlertOutbox
{
    public function __construct(private readonly AlertCache $cache) {}

    public function pendingCount(): int
    {
        return (int) DB::table('outbox')->whereNull('processed_at')->count();
    }

    public function processedCount(): int
    {
        return (int) DB::table('outbox')->whereNotNull('processed_at')->count();
    }

    /**
     * Deliver one batch of pending rows to the cache.
     *
     * @return int rows delivered (0 when Redis is still down, or when nothing is pending)
     */
    public function drain(int $limit = 500): int
    {
        return DB::transaction(function () use ($limit) {
            $rows = $this->claim($limit);
            if ($rows === []) {
                return 0;
            }

            $ids = array_map(fn ($row) => (int) $row->id, $rows);
            $payloads = array_map(fn ($row) => json_decode($row->payload, true), $rows);

            try {
                $this->cache->addMany($payloads);
            } catch (Throwable $e) {
                // Redis is still down. Keep the rows, remember why, wait a moment.
                DB::table('outbox')->whereIn('id', $ids)->update([
                    'attempts' => DB::raw('attempts + 1'),
                    'available_at' => now()->addSeconds(2),
                    'last_error' => mb_substr($e->getMessage(), 0, 500),
                ]);

                return 0;
            }

            DB::table('outbox')->whereIn('id', $ids)->update([
                'processed_at' => now(),
                'last_error' => null,
            ]);

            return count($ids);
        });
    }

    /**
     * SELECT ... FOR UPDATE SKIP LOCKED, so two workers never take the same row.
     * SQLite (used by the test suite) has no such clause; it also runs one
     * process at a time, so a plain select is enough there.
     *
     * @return array<int, object>
     */
    private function claim(int $limit): array
    {
        $limit = max(1, min(5000, $limit));
        $now = now()->toDateTimeString();
        $locking = DB::getDriverName() === 'pgsql' ? ' for update skip locked' : '';

        return DB::select(
            "select id, alert_id, payload from outbox
              where processed_at is null and available_at <= ?
              order by id
              limit {$limit}{$locking}",
            [$now]
        );
    }
}
