<?php

namespace Tests\Feature;

use App\Contracts\AlertCache;
use App\Models\BenchmarkRun;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\FakeAlertCache;
use Tests\TestCase;

class DashboardPageTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        $this->app->instance(AlertCache::class, new FakeAlertCache());
    }

    public function test_dashboard_page_renders(): void
    {
        $this->get('/')
            ->assertOk()
            ->assertSee('Live notifications')
            ->assertSee('Create an alert');
    }

    public function test_benchmark_page_shows_the_empty_state(): void
    {
        $this->get('/benchmark')
            ->assertOk()
            ->assertSee('No measurements recorded yet');
    }

    public function test_benchmark_page_lists_recorded_runs(): void
    {
        BenchmarkRun::create([
            'phase' => 'phase-2', 'scenario' => 'T2', 'mode' => 'naive',
            'metric' => 'engine lag', 'value' => 18000, 'unit' => 'ms',
            'notes' => '100k alerts on one symbol', 'created_at' => now(),
        ]);

        $this->get('/benchmark')
            ->assertOk()
            ->assertSee('engine lag')
            ->assertSee('18,000');
    }

    public function test_dashboard_state_endpoint_reports_both_stores(): void
    {
        $this->getJson('/api/dashboard')
            ->assertOk()
            ->assertJsonPath('implementation', 'fixed')
            ->assertJsonPath('postgres.up', true)
            ->assertJsonPath('redis.up', true);
    }

    public function test_health_endpoint_reports_redis_state(): void
    {
        $this->getJson('/api/health')->assertOk()->assertJsonPath('redis', 'up');
    }
}
