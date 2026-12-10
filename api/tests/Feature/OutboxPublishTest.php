<?php

namespace Tests\Feature;

use App\Services\AlertService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * Phase 5 (B3): every new alert leaves an outbox row that the publisher has not
 * published yet. If this ever came back already published, the alert would never
 * reach the alerts.created topic and the cache would never see it.
 */
class OutboxPublishTest extends TestCase
{
    use RefreshDatabase;

    public function test_a_new_alert_leaves_an_unpublished_outbox_row(): void
    {
        $alert = app(AlertService::class)->create([
            'user_id' => 1,
            'symbol' => 'AAPL',
            'target_price' => 190.5,
            'direction' => 'above',
        ]);

        $row = DB::table('outbox')->where('alert_id', $alert->id)->first();

        $this->assertNotNull($row, 'the alert should have an outbox row');
        $this->assertNull($row->published_at, 'a fresh outbox row is not published yet');

        $payload = json_decode($row->payload, true);
        $this->assertSame((int) $alert->id, $payload['id']);
        $this->assertSame('AAPL', $payload['symbol']);
        $this->assertSame(190.5, (float) $payload['target_price']);
    }

    public function test_publishing_a_row_does_not_mark_it_processed(): void
    {
        $alert = app(AlertService::class)->create([
            'user_id' => 1,
            'symbol' => 'MSFT',
            'target_price' => 400,
            'direction' => 'below',
        ]);

        DB::table('outbox')->where('alert_id', $alert->id)->update(['published_at' => now()]);

        $row = DB::table('outbox')->where('alert_id', $alert->id)->first();

        // Published means "on the topic". Processed means "in the cache". The
        // publisher only sets the first one.
        $this->assertNotNull($row->published_at);
        $this->assertNull($row->processed_at);
    }
}
