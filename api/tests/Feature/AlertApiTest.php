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

    public function test_naive_mode_returns_500_when_the_cache_is_down_but_keeps_the_row(): void
    {
        $this->cache->failWith = 'Connection refused';

        $response = $this->postJson('/api/alerts', [
            'user_id' => 42,
            'symbol' => 'AAPL',
            'target_price' => 190,
            'direction' => 'above',
        ]);

        $response->assertStatus(500)
            ->assertJsonPath('error', 'alert_created_but_cache_write_failed');

        // T1: the alert is durable even though the caller was told it failed,
        // which is what makes a client retry create a duplicate.
        $this->assertSame(1, Alert::count());

        $this->postJson('/api/alerts', [
            'user_id' => 42,
            'symbol' => 'AAPL',
            'target_price' => 190,
            'direction' => 'above',
        ])->assertStatus(500);

        $this->assertSame(2, Alert::count());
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
