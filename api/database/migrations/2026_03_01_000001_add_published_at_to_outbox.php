<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Phase 5 (B3): the outbox also feeds Kafka.
 *
 * `processed_at` means "the cache has it". `published_at` means "the topic has
 * it". They are tracked separately because the API's inline cache write can beat
 * the publisher, and an alert that is already cached still has to appear on
 * alerts.created for the cache writer and for anything else downstream.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('outbox', function (Blueprint $table) {
            $table->timestampTz('published_at')->nullable()->after('processed_at');
            $table->index(['published_at', 'id'], 'outbox_unpublished_index');
        });
    }

    public function down(): void
    {
        Schema::table('outbox', function (Blueprint $table) {
            $table->dropIndex('outbox_unpublished_index');
            $table->dropColumn('published_at');
        });
    }
};
