<?php

namespace App\Http\Controllers\Web;

use App\Http\Controllers\Controller;
use App\Models\BenchmarkRun;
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

    public function benchmark(): View
    {
        $runs = collect();
        $error = null;

        try {
            $runs = BenchmarkRun::query()
                ->orderBy('scenario')
                ->orderBy('metric')
                ->orderBy('id')
                ->get();
        } catch (Throwable $e) {
            $error = $e->getMessage();
        }

        return view('benchmark', [
            'implementation' => config('stock.implementation'),
            'runs' => $runs,
            'error' => $error,
        ]);
    }
}
