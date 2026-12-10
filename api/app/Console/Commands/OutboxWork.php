<?php

namespace App\Console\Commands;

use App\Services\AlertOutbox;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Throwable;

/**
 * T1 fix, part 3: the worker.
 *
 *   php artisan outbox:work              run forever (this is what the container does)
 *   php artisan outbox:work --once       drain what is pending and exit (handy in a demo)
 *
 * While Redis is down every batch fails, the rows stay pending, and the worker
 * keeps trying. When Redis comes back the backlog lands in the cache.
 */
class OutboxWork extends Command
{
    protected $signature = 'outbox:work {--batch=500 : rows per round trip} {--sleep=200 : milliseconds to wait when nothing is pending} {--once : drain what is pending, then exit}';

    protected $description = 'Move pending outbox rows into the Redis cache';

    public function handle(AlertOutbox $outbox): int
    {
        $batch = max(1, (int) $this->option('batch'));
        $sleepMs = max(0, (int) $this->option('sleep'));
        $once = (bool) $this->option('once');

        $this->waitForSchema();
        $this->info("outbox worker started (batch {$batch})");

        $deliveredTotal = 0;
        $lastError = null;

        while (true) {
            $delivered = 0;

            try {
                $delivered = $outbox->drain($batch);
            } catch (Throwable $e) {
                if ($e->getMessage() !== $lastError) {
                    $this->warn('outbox drain failed: '.$e->getMessage());
                    $lastError = $e->getMessage();
                }
            }

            if ($delivered > 0) {
                $deliveredTotal += $delivered;
                $this->line("delivered {$delivered} rows (total {$deliveredTotal}, pending {$outbox->pendingCount()})");
            } elseif ($sleepMs > 0) {
                usleep($sleepMs * 1000);
            }

            if ($once) {
                break;
            }
        }

        $this->info("outbox worker stopped after {$deliveredTotal} rows");

        return self::SUCCESS;
    }

    /** The API container owns the migrations; wait for the table instead of racing it. */
    private function waitForSchema(): void
    {
        for ($attempt = 1; $attempt <= 60; $attempt++) {
            try {
                if (DB::getSchemaBuilder()->hasTable('outbox')) {
                    return;
                }
            } catch (Throwable) {
                // Postgres is not up yet.
            }

            sleep(2);
        }
    }
}
