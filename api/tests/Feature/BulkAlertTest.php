<?php

namespace Tests\Feature;

use App\Contracts\AlertCache;
use App\Models\Alert;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\FakeAlertCache;
use Tests\TestCase;

class BulkAlertTest extends TestCase
{
    use RefreshDatabase;

    private FakeAlertCache $cache;

    protected function setUp(): void
    {
        parent::setUp();

        $this->cache = new FakeAlertCache();
        $this->app->instance(AlertCache::class, $this->cache);
    }

    public function test_it_stores_many_alerts_in_one_request(): void
    {
        $response = $this->postJson('/api/alerts/bulk', [
            'user_id' => 999999,
            'symbol' => 'loadtest',
            'direction' => 'above',
            'target_prices' => [10000.01, 10000.02, 10000.03],
        ]);

        $response->assertCreated()
            ->assertJsonPath('data.created', 3)
            ->assertJsonPath('data.cached', 3)
            ->assertJsonPath('data.symbol', 'LOADTEST');

        $this->assertSame(3, Alert::count());
        $this->assertSame(3, $this->cache->activeAlertCount());
        $this->assertArrayHasKey('alerts:LOADTEST:above', $this->cache->store);
    }

    public function test_it_rejects_a_bad_bulk_payload(): void
    {
        $this->postJson('/api/alerts/bulk', [
            'user_id' => 999999,
            'symbol' => 'LOADTEST',
            'direction' => 'sideways',
            'target_prices' => [],
        ])->assertStatus(422)->assertJsonValidationErrors(['direction', 'target_prices']);
    }
}
