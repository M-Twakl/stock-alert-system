<?php

namespace App\Services;

use App\Contracts\AlertCache;
use App\Models\Alert;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Throwable;

class AlertService
{
    /** How many alerts are written to the cache in one go. */
    private const DELIVERY_CHUNK = 2000;

    public function __construct(private readonly AlertCache $cache) {}

    /**
     * Store an alert, then make it visible to the matching engine.
     *
     * Phase 3 (T1 fix): the alert and an outbox row are written in one Postgres
     * transaction, and the request no longer depends on Redis. The cache write
     * below is an optimisation: if it fails, the outbox row is still pending and
     * the worker delivers it as soon as Redis is back. The caller always gets
     * 201, so a client has no reason to retry and create a duplicate.
     */
    public function create(array $data): Alert
    {
        $alert = DB::transaction(function () use ($data) {
            $alert = Alert::create([
                'user_id' => $data['user_id'],
                'symbol' => strtoupper($data['symbol']),
                'target_price' => $data['target_price'],
                'direction' => $data['direction'],
                'status' => 'active',
                'created_at' => now(),
            ]);

            DB::table('outbox')->insert([
                'alert_id' => $alert->id,
                'payload' => json_encode($this->payloadFor($alert)),
                'available_at' => now(),
                'created_at' => now(),
            ]);

            return $alert;
        });

        $this->deliverNow([(int) $alert->id], [$this->payloadFor($alert)]);

        return $alert;
    }

    /**
     * Store many alerts in one request (used to seed the T2 load test).
     * Same write path as a single alert: rows and outbox rows in one transaction.
     *
     * @param  array<int, float|string>  $targetPrices
     * @return array{created:int, cached:int}
     */
    public function createMany(int $userId, string $symbol, string $direction, array $targetPrices): array
    {
        $symbol = strtoupper($symbol);
        $payloads = [];
        $alertIds = [];

        DB::transaction(function () use ($userId, $symbol, $direction, $targetPrices, &$payloads, &$alertIds) {
            foreach (array_chunk($targetPrices, 500) as $chunk) {
                $placeholders = [];
                $bindings = [];

                foreach ($chunk as $price) {
                    $placeholders[] = '(?,?,?,?,?)';
                    array_push($bindings, $userId, $symbol, $price, $direction, 'active');
                }

                $rows = DB::select(
                    'insert into alerts (user_id, symbol, target_price, direction, status) values '
                    . implode(',', $placeholders)
                    . ' returning id, target_price',
                    $bindings
                );

                $outbox = [];

                foreach ($rows as $row) {
                    $payload = [
                        'id' => (int) $row->id,
                        'user_id' => $userId,
                        'symbol' => $symbol,
                        'target_price' => (float) $row->target_price,
                        'direction' => $direction,
                    ];

                    $payloads[] = $payload;
                    $alertIds[] = (int) $row->id;
                    $outbox[] = [
                        'alert_id' => (int) $row->id,
                        'payload' => json_encode($payload),
                        'available_at' => now(),
                        'created_at' => now(),
                    ];
                }

                DB::table('outbox')->insert($outbox);
            }
        });

        return ['created' => count($payloads), 'cached' => $this->deliverNow($alertIds, $payloads)];
    }

    /**
     * Best effort: write these alerts to the cache right now and mark their
     * outbox rows processed. A failure is logged, never thrown, and the rows
     * stay pending for the worker.
     */
    private function deliverNow(array $alertIds, array $payloads): int
    {
        if ($payloads === []) {
            return 0;
        }

        $written = 0;

        foreach (array_chunk(array_keys($payloads), self::DELIVERY_CHUNK) as $indexes) {
            $rows = array_map(fn (int $i) => $payloads[$i], $indexes);
            $ids = array_map(fn (int $i) => $alertIds[$i], $indexes);

            try {
                $written += $this->cache->addMany($rows);
            } catch (Throwable $e) {
                Log::warning('alert: cache write failed, the outbox will retry', [
                    'alerts' => count($ids),
                    'error' => $e->getMessage(),
                ]);

                return $written;
            }

            DB::table('outbox')
                ->whereIn('alert_id', $ids)
                ->whereNull('processed_at')
                ->update(['processed_at' => now()]);
        }

        return $written;
    }

    private function payloadFor(Alert $alert): array
    {
        return [
            'id' => (int) $alert->id,
            'user_id' => (int) $alert->user_id,
            'symbol' => $alert->symbol,
            'target_price' => (float) $alert->target_price,
            'direction' => $alert->direction,
        ];
    }
}
