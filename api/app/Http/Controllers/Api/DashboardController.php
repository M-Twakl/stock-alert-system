<?php

namespace App\Http\Controllers\Api;

use App\Contracts\AlertCache;
use App\Http\Controllers\Controller;
use App\Models\Alert;
use App\Models\Notification;
use Illuminate\Http\JsonResponse;
use Illuminate\Support\Facades\DB;
use Throwable;

class DashboardController extends Controller
{
    public function __construct(private readonly AlertCache $cache) {}

    /**
     * One poll target for the dashboard. Every Redis read is best-effort so the
     * page still renders while Redis is stopped, which is what T1 looks like.
     */
    public function state(): JsonResponse
    {
        $postgres = [
            'up' => false,
            'alerts_active' => null,
            'alerts_triggered' => null,
            'alerts_total' => null,
            'notifications_total' => null,
        ];

        try {
            DB::select('select 1');
            $postgres['up'] = true;
            $postgres['alerts_active'] = Alert::where('status', 'active')->count();
            $postgres['alerts_triggered'] = Alert::where('status', 'triggered')->count();
            $postgres['alerts_total'] = $postgres['alerts_active'] + $postgres['alerts_triggered'];
            $postgres['notifications_total'] = Notification::count();
        } catch (Throwable $e) {
            $postgres['error'] = $e->getMessage();
        }

        $recentAlerts = [];
        $recentNotifications = [];
        $latency = null;

        if ($postgres['up']) {
            $recentAlerts = Alert::query()->orderByDesc('id')->limit(8)->get()
                ->map(fn (Alert $a) => [
                    'id' => $a->id,
                    'symbol' => $a->symbol,
                    'target_price' => $a->target_price,
                    'direction' => $a->direction,
                    'status' => $a->status,
                    'triggered_at' => optional($a->triggered_at)->toIso8601String(),
                ])->all();

            $recentNotifications = Notification::query()->orderByDesc('id')->limit(15)->get()
                ->map(fn (Notification $n) => [
                    'id' => $n->id,
                    'alert_id' => $n->alert_id,
                    'symbol' => $n->symbol,
                    'direction' => $n->direction,
                    'target_price' => $n->target_price,
                    'trigger_price' => $n->trigger_price,
                    'latency_ms' => $n->latency_ms,
                    'created_at' => optional($n->created_at)->toIso8601String(),
                ])->all();

            $latency = $this->latencySummary();
        }

        return response()->json([
            'implementation' => config('stock.implementation'),
            'time' => now()->toIso8601String(),
            'postgres' => $postgres,
            'redis' => $this->cache->stats(),
            'recent_alerts' => $recentAlerts,
            'recent_notifications' => $recentNotifications,
            'latency' => $latency,
        ]);
    }

    public function health(): JsonResponse
    {
        $redisUp = $this->cache->isUp();

        return response()->json([
            'implementation' => config('stock.implementation'),
            'redis' => $redisUp ? 'up' : 'down',
        ], $redisUp ? 200 : 503);
    }

    private function latencySummary(): ?array
    {
        $values = Notification::query()
            ->orderByDesc('id')
            ->limit(200)
            ->pluck('latency_ms')
            ->filter(fn ($v) => $v !== null)
            ->map(fn ($v) => (int) $v)
            ->sort()
            ->values();

        if ($values->isEmpty()) {
            return null;
        }

        $pick = fn (float $q) => $values[(int) min($values->count() - 1, floor($q * $values->count()))];

        return [
            'sample' => $values->count(),
            'p50' => $pick(0.50),
            'p95' => $pick(0.95),
            'max' => $values->last(),
        ];
    }
}
