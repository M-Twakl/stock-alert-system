<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\LatencyReport;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * Phase 4: the latency histogram as JSON, for the report page and for the
 * `latency-run.js` script, which prints the same numbers in the terminal.
 */
class LatencyController extends Controller
{
    public function __construct(private readonly LatencyReport $report) {}

    public function index(Request $request): JsonResponse
    {
        $filters = $request->validate([
            'symbol' => ['sometimes', 'string', 'max:16'],
            'sample' => ['sometimes', 'integer', 'min:1', 'max:50000'],
        ]);

        $report = $this->report->build($filters['symbol'] ?? null, $filters['sample'] ?? 5000);

        return response()->json([
            'data' => $report + [
                'symbol' => isset($filters['symbol']) ? strtoupper($filters['symbol']) : null,
                'unit' => 'ms',
            ],
        ]);
    }
}
