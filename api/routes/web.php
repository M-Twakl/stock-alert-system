<?php

use App\Http\Controllers\Web\DashboardController;
use Illuminate\Support\Facades\Route;

Route::get('/', [DashboardController::class, 'index'])->name('dashboard');
Route::get('/benchmark', [DashboardController::class, 'benchmark'])->name('benchmark');
Route::get('/latency', [DashboardController::class, 'latency'])->name('latency');
