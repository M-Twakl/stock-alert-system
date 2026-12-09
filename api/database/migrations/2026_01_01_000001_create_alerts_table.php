<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('alerts', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('user_id');
            $table->string('symbol', 16);
            $table->decimal('target_price', 14, 4);
            $table->string('direction', 8);          // above | below
            $table->string('status', 16)->default('active'); // active | triggered
            $table->timestampTz('created_at')->useCurrent();
            $table->timestampTz('triggered_at')->nullable();

            // R1: the index the matching path relies on.
            $table->index(['symbol', 'status'], 'alerts_symbol_status_index');
            $table->index(['user_id', 'status'], 'alerts_user_status_index');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('alerts');
    }
};
