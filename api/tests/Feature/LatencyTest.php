<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class LatencyTest extends TestCase
{
    use RefreshDatabase;

    private function notification(int $latencyMs, string $symbol = 'AAPL'): void
    {
        DB::table('notifications')->insert([
            'alert_id' => 1,
            'user_id' => 1,
            'symbol' => $symbol,
            'direction' => 'above',
            'target_price' => 190,
            'trigger_price' => 190.5,
            'price_ts_ms' => 1700000000000,
            'latency_ms' => $latencyMs,
            'created_at' => now(),
        ]);
    }

    public function test_it_buckets_and_summarises_the_latencies(): void
    {
        foreach ([0, 1, 1, 2, 6, 11, 400, 1200] as $latency) {
            $this->notification($latency);
        }

        $response = $this->getJson('/api/latency')->assertOk();

        $response->assertJsonPath('data.sample', 8)
            ->assertJsonPath('data.percentiles.min', 0)
            ->assertJsonPath('data.percentiles.max', 1200)
            ->assertJsonPath('data.percentiles.under_1s', 7);

        $buckets = collect($response->json('data.buckets'))->pluck('count', 'label');

        $this->assertSame(1, $buckets['0-1']);
        $this->assertSame(2, $buckets['1-2']);
        $this->assertSame(1, $buckets['2-5']);
        $this->assertSame(1, $buckets['5-10']);
        $this->assertSame(1, $buckets['10-25']);
        $this->assertSame(1, $buckets['250-500']);
        $this->assertSame(1, $buckets['1000+']);
    }

    public function test_it_filters_by_symbol(): void
    {
        $this->notification(5, 'AAPL');
        $this->notification(50, 'TSLA');

        $this->getJson('/api/latency?symbol=tsla')
            ->assertOk()
            ->assertJsonPath('data.sample', 1)
            ->assertJsonPath('data.percentiles.p50', 50);
    }

    public function test_it_answers_an_empty_sample_instead_of_failing(): void
    {
        $this->getJson('/api/latency')
            ->assertOk()
            ->assertJsonPath('data.sample', 0)
            ->assertJsonPath('data.percentiles', null);
    }

    public function test_the_latency_page_renders_the_bars(): void
    {
        $this->notification(1);
        $this->notification(3);

        $this->get('/latency')
            ->assertOk()
            ->assertSee('Latency histogram')
            ->assertSee('bar-fill', false)
            ->assertSee('under 1 s');
    }
}
