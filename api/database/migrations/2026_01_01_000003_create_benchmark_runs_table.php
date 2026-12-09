<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('benchmark_runs', function (Blueprint $table) {
            $table->id();
            $table->string('phase', 32);      // phase-2 (broken) | phase-3 (fixed)
            $table->string('scenario', 32);   // T1 | T2 | T3
            $table->string('mode', 16);       // naive | fixed
            $table->string('metric', 64);
            $table->double('value');
            $table->string('unit', 24)->nullable();
            $table->text('notes')->nullable();
            $table->timestampTz('created_at')->useCurrent();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('benchmark_runs');
    }
};
