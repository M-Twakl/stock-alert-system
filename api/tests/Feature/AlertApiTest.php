<?php

namespace Tests\Feature;

use App\Contracts\AlertCache;
use App\Models\Alert;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\FakeAlertCache;
use Tests\TestCase;

class AlertApiTest extends TestCase
{
    use RefreshDatabase;

    private FakeAlertCache $cache;

    protected function setUp(): void
    {
        parent::setUp();

        $this->cache = new FakeAlertCache();
        $this->app->instance(AlertCache::class, $this->cache);
    }

    public function test_it_stores_an_alert_and_caches_it(): void
    {
        $response = $this->postJson('/api/alerts', [
            'user_id' => 42,
            'symbol' => 'aapl',
            'target_price' => 190.5,
            'direction' => 'above',
        ]);

        $response->assertCreated()
            ->assertJsonPath('data.symbol', 'AAPL')
            ->assertJsonPath('data.status', 'active');

        $this->assertDatabaseHas('alerts', [
            'user_id' => 42,
            'symbol' => 'AAPL',
            'direction' => 'above',
            'status' => 'active',
        ]);

        // the cache holds exactly the one active alert
        $this->assertSame(1, $this->cache->activeAlertCount());
        $this->assertArrayHasKey('alerts:AAPL:above', $this->cache->store);
    }

    public function test_it_rejects_bad_input(): void
    {
        $this->postJson('/api/alerts', [
            'user_id' => 42,
            'symbol' => 'AAPL',
            'target_price' => -5,
            'direction' => 'sideways',
        ])->assertStatus(422)
            ->assertJsonValidationErrors(['target_price', 'direction']);
    }

    public function test_it_answers_201_when_the_cache_is_down_instead_of_asking_the_client_to_retry(): void
    {
        // Phase 2 asserted a 500 here: that was T1. On the fixed branch the request
        // no longer depends on Redis, so there is nothing for the client to retry.
        $this->cache->failWith = 'Connection refused';

        $this->postJson('/api/alerts', [
            'user_id' => 42,
            'symbol' => 'AAPL',
            'target_price' => 190,
            'direction' => 'above',
        ])->assertCreated();

        $this->assertSame(1, Alert::count());
        $this->assertSame(1, \Illuminate\Support\Facades\DB::table('outbox')->whereNull('processed_at')->count());
    }

    public function test_it_lists_and_filters_alerts(): void
    {
        Alert::create(['user_id' => 1, 'symbol' => 'AAPL', 'target_price' => 190, 'direction' => 'above', 'status' => 'active', 'created_at' => now()]);
        Alert::create(['user_id' => 2, 'symbol' => 'TSLA', 'target_price' => 260, 'direction' => 'below', 'status' => 'triggered', 'created_at' => now()]);

        $this->getJson('/api/alerts')->assertOk()->assertJsonCount(2, 'data');
        $this->getJson('/api/alerts?symbol=aapl')->assertOk()->assertJsonCount(1, 'data')->assertJsonPath('data.0.symbol', 'AAPL');
        $this->getJson('/api/alerts?status=triggered')->assertOk()->assertJsonCount(1, 'data')->assertJsonPath('data.0.symbol', 'TSLA');
    }
}
