<?php

namespace App\Providers;

use App\Contracts\AlertCache;
use App\Support\PredisAlertCache;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->app->singleton(AlertCache::class, function () {
            return new PredisAlertCache(config('stock.redis'));
        });
    }

    public function boot(): void
    {
        //
    }
}
