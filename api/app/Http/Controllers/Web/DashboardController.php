<?php

namespace App\Http\Controllers\Web;

use App\Http\Controllers\Controller;
use App\Models\BenchmarkRun;
use App\Services\LatencyReport;
use Illuminate\Contracts\View\View;
use Illuminate\Support\Facades\DB;
use Throwable;

class DashboardController extends Controller
{
    public function index(): View
    {
        return view('dashboard', [
            'implementation' => config('stock.implementation'),
        ]);
    }

    public function latency(LatencyReport $report): View
    {
        return view('latency', [
            'implementation' => config('stock.implementation'),
            'report' => $report->build(null, 5000),
        ]);
    }

    public function benchmark(): View
    {
        $runs = collect();
        $error = null;
        $pivot = [];

        try {
            $runs = BenchmarkRun::query()
                ->orderBy('scenario')
                ->orderBy('metric')
                ->orderBy('id')
                ->get();
        } catch (Throwable $e) {
            $error = $e->getMessage();
        }

        // Same scenario and metric, naive next to fixed. The newest run of each
        // mode wins, so running a scenario again just updates its column.
        foreach ($runs as $run) {
            $cell = &$pivot[$run->scenario][$run->metric];
            $cell['unit'] = $run->unit;
            $cell[$run->mode] = (float) $run->value;
            $cell['at_'.$run->mode] = optional($run->created_at)->format('Y-m-d H:i');
            unset($cell);
        }

        foreach ($pivot as $scenario => $metrics) {
            foreach ($metrics as $metric => $cell) {
                $before = $cell['naive'] ?? null;
                $after = $cell['fixed'] ?? null;

                $pivot[$scenario][$metric]['change'] = ($before !== null && $after !== null && $before != 0.0)
                    ? (($after - $before) / $before) * 100
                    : null;
            }
        }

        return view('benchmark', [
            'implementation' => config('stock.implementation'),
            'runs' => $runs,
            'pivot' => $pivot,
            'error' => $error,
        ]);
    }
}
