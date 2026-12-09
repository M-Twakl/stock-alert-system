<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\BenchmarkRun;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class BenchmarkController extends Controller
{
    public function index(): JsonResponse
    {
        $runs = BenchmarkRun::query()->orderBy('scenario')->orderBy('metric')->orderBy('id')->get();

        return response()->json([
            'data' => $runs->map(fn (BenchmarkRun $r) => [
                'id' => $r->id,
                'phase' => $r->phase,
                'scenario' => $r->scenario,
                'mode' => $r->mode,
                'metric' => $r->metric,
                'value' => $r->value,
                'unit' => $r->unit,
                'notes' => $r->notes,
                'created_at' => optional($r->created_at)->toIso8601String(),
            ])->all(),
        ]);
    }

    /**
     * Bench scripts post their measured numbers here so the report page has
     * one source of truth instead of numbers copied by hand into the README.
     */
    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'phase' => ['required', 'string', 'max:32'],
            'scenario' => ['required', 'string', 'max:32'],
            'mode' => ['required', 'in:naive,fixed'],
            'metric' => ['required', 'string', 'max:64'],
            'value' => ['required', 'numeric'],
            'unit' => ['sometimes', 'nullable', 'string', 'max:24'],
            'notes' => ['sometimes', 'nullable', 'string', 'max:1000'],
        ]);

        $run = BenchmarkRun::create($data + ['created_at' => now()]);

        return response()->json(['data' => ['id' => $run->id]], 201);
    }
}
