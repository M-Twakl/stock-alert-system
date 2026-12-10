<?php

use App\Http\Controllers\Api\AlertController;
use App\Http\Controllers\Api\BenchmarkController;
use App\Http\Controllers\Api\DashboardController;
use App\Http\Controllers\Api\DemoController;
use App\Http\Controllers\Api\LatencyController;
use App\Http\Controllers\Api\NotificationController;
use Illuminate\Support\Facades\Route;

// R1 - accept and store alerts
Route::post('/alerts', [AlertController::class, 'store']);
Route::post('/alerts/bulk', [AlertController::class, 'bulkStore']);
Route::get('/alerts', [AlertController::class, 'index']);
Route::get('/alerts/{alert}', [AlertController::class, 'show'])->whereNumber('alert');

// R5 - what the matching engine produced
Route::get('/notifications', [NotificationController::class, 'index']);

// Dashboard / ops
Route::get('/dashboard', [DashboardController::class, 'state']);
Route::get('/health', [DashboardController::class, 'health']);

// Phase 4 - before/after numbers
Route::get('/benchmarks', [BenchmarkController::class, 'index']);
Route::post('/benchmarks', [BenchmarkController::class, 'store']);

// Phase 4 - the latency histogram behind the report page
Route::get('/latency', [LatencyController::class, 'index']);

// Demo helper: an alert a hair away from the current price
Route::post('/demo/alerts', [DemoController::class, 'store']);
