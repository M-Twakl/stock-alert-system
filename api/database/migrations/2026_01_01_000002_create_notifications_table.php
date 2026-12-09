<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('notifications', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('alert_id');
            $table->unsignedBigInteger('user_id');
            $table->string('symbol', 16);
            $table->string('direction', 8);
            $table->decimal('target_price', 14, 4);
            $table->decimal('trigger_price', 14, 4);
            $table->bigInteger('price_ts_ms')->nullable();  // when the price was produced
            $table->integer('latency_ms')->nullable();      // price produced -> notification stored
            $table->timestampTz('created_at')->useCurrent();

            $table->index(['alert_id'], 'notifications_alert_id_index');
            $table->index(['user_id'], 'notifications_user_id_index');
            $table->index(['symbol'], 'notifications_symbol_index');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('notifications');
    }
};
