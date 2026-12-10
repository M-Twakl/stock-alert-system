<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * T1 fix, part 1: the outbox table.
 *
 * An alert and its outbox row are written in the same Postgres transaction, so
 * the alert is never lost and the cache write is never the reason a request
 * fails. A worker (php artisan outbox:work) reads the pending rows and writes
 * them to Redis, then marks them processed.
 *
 * Columns asked for by the brief: id, alert_id, payload, processed_at.
 * attempts / available_at / last_error are there so a worker that cannot reach
 * Redis can back off and try again instead of spinning.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('outbox', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('alert_id');
            $table->jsonb('payload');
            $table->unsignedInteger('attempts')->default(0);
            $table->timestampTz('available_at')->useCurrent();
            $table->timestampTz('processed_at')->nullable();
            $table->text('last_error')->nullable();
            $table->timestampTz('created_at')->useCurrent();

            // The worker's query: pending rows, oldest first.
            $table->index(['processed_at', 'id'], 'outbox_pending_index');
            $table->index('alert_id', 'outbox_alert_id_index');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('outbox');
    }
};
