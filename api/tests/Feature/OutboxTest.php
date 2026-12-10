<?php

namespace Tests\Feature;

use App\Contracts\AlertCache;
use App\Models\Alert;
use App\Services\AlertOutbox;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\Support\FakeAlertCache;
use Tests\TestCase;

/**
 * T1 on the fixed branch.
 *
 * The failure was: Redis down, alert already in Postgres, request answers 500,
 * client retries, two alerts. The fix is not "dedupe the retry"; it is "the
 * request never fails because of Redis", so the retry never happens.
 */
class OutboxTest extends TestCase
{
    use RefreshDatabase;

    private FakeAlertCache $cache;

    protected function setUp(): void
    {
        parent::setUp();

        $this->cache = new FakeAlertCache();
        $this->app->instance(AlertCache::class, $this->cache);
    }

    private function createAlert(array $overrides = [])
    {
        return $this->postJson('/api/alerts', $overrides + [
            'user_id' => 42,
            'symbol' => 'AAPL',
            'target_price' => 190,
            'direction' => 'above',
        ]);
    }

    public function test_it_answers_201_while_the_cache_is_down_and_stores_the_alert_once(): void
    {
        $this->cache->failWith = 'Connection refused';

        $this->createAlert()->assertCreated()->assertJsonPath('data.status', 'active');

        $this->assertSame(1, Alert::count());
        $this->assertSame(1, DB::table('outbox')->whereNull('processed_at')->count());
        $this->assertSame(0, $this->cache->activeAlertCount());
    }

    public function test_the_worker_delivers_the_alert_as_soon_as_the_cache_is_back(): void
    {
        $this->cache->failWith = 'Connection refused';
        $this->createAlert()->assertCreated();

        // Redis comes back.
        $this->cache->failWith = null;

        $outbox = $this->app->make(AlertOutbox::class);
        $this->assertSame(1, $outbox->drain(100));

        $this->assertSame(1, $this->cache->activeAlertCount());
        $this->assertSame(0, $outbox->pendingCount());
        $this->assertSame(1, $outbox->processedCount());

        // One create, one alert, and the client was never told to retry.
        $this->assertSame(1, Alert::count());
    }

    public function test_the_worker_keeps_the_rows_pending_while_the_cache_is_still_down(): void
    {
        $this->cache->failWith = 'Connection refused';
        $this->createAlert()->assertCreated();

        $outbox = $this->app->make(AlertOutbox::class);
        $this->assertSame(0, $outbox->drain(100));

        $row = DB::table('outbox')->first();
        $this->assertNull($row->processed_at);
        $this->assertSame(1, (int) $row->attempts);
        $this->assertStringContainsString('Connection refused', (string) $row->last_error);
        $this->assertSame(0, $this->cache->activeAlertCount());
    }

    public function test_the_outbox_row_carries_what_the_cache_needs(): void
    {
        $this->createAlert(['target_price' => 190.5])->assertCreated();

        $payload = json_decode(DB::table('outbox')->value('payload'), true);

        $this->assertSame('AAPL', $payload['symbol']);
        $this->assertSame('above', $payload['direction']);
        $this->assertEqualsWithDelta(190.5, $payload['target_price'], 0.0001);
        $this->assertSame(42, $payload['user_id']);
        $this->assertSame((int) Alert::first()->id, $payload['id']);
    }

    public function test_a_bulk_seed_writes_one_outbox_row_per_alert_and_caches_them(): void
    {
        $response = $this->postJson('/api/alerts/bulk', [
            'user_id' => 999999,
            'symbol' => 'LOADTEST',
            'direction' => 'above',
            'target_prices' => [10000.01, 10000.02, 10000.03],
        ]);

        $response->assertCreated()
            ->assertJsonPath('data.created', 3)
            ->assertJsonPath('data.cached', 3);

        $this->assertSame(3, Alert::count());
        $this->assertSame(3, DB::table('outbox')->count());
        $this->assertSame(0, DB::table('outbox')->whereNull('processed_at')->count());
        $this->assertSame(3, $this->cache->activeAlertCount());
    }

    public function test_a_bulk_seed_that_cannot_reach_the_cache_is_delivered_later(): void
    {
        $this->cache->failWith = 'Connection refused';

        $this->postJson('/api/alerts/bulk', [
            'user_id' => 999999,
            'symbol' => 'LOADTEST',
            'direction' => 'above',
            'target_prices' => [10000.01, 10000.02],
        ])->assertCreated()->assertJsonPath('data.cached', 0);

        $this->assertSame(2, DB::table('outbox')->whereNull('processed_at')->count());

        $this->cache->failWith = null;
        $this->assertSame(2, $this->app->make(AlertOutbox::class)->drain(100));
        $this->assertSame(2, $this->cache->activeAlertCount());
    }
}
