<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Alert;
use App\Services\AlertService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Throwable;

class AlertController extends Controller
{
    public function __construct(private readonly AlertService $alerts) {}

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'user_id' => ['required', 'integer', 'min:1'],
            'symbol' => ['required', 'string', 'regex:/^[A-Za-z][A-Za-z0-9.]{0,9}$/'],
            'target_price' => ['required', 'numeric', 'gt:0'],
            'direction' => ['required', 'in:above,below'],
        ]);

        try {
            $alert = $this->alerts->create($data);
        } catch (Throwable $e) {
            // The alert may already be committed in Postgres at this point.
            // In the naive design that is invisible to the client, which is the bug.
            return response()->json([
                'error' => 'alert_created_but_cache_write_failed',
                'detail' => $e->getMessage(),
            ], 500);
        }

        return response()->json(['data' => $this->present($alert)], 201);
    }

    public function index(Request $request): JsonResponse
    {
        $filters = $request->validate([
            'symbol' => ['sometimes', 'string', 'max:16'],
            'user_id' => ['sometimes', 'integer'],
            'status' => ['sometimes', 'in:active,triggered'],
            'limit' => ['sometimes', 'integer', 'min:1', 'max:200'],
        ]);

        $query = Alert::query()->orderByDesc('id');

        if (isset($filters['symbol'])) {
            $query->where('symbol', strtoupper($filters['symbol']));
        }
        if (isset($filters['user_id'])) {
            $query->where('user_id', $filters['user_id']);
        }
        if (isset($filters['status'])) {
            $query->where('status', $filters['status']);
        }

        $limit = $filters['limit'] ?? 50;

        return response()->json([
            'data' => $query->limit($limit)->get()->map(fn (Alert $a) => $this->present($a))->all(),
            'count' => $query->count(),
        ]);
    }

    public function show(Alert $alert): JsonResponse
    {
        return response()->json(['data' => $this->present($alert)]);
    }

    private function present(Alert $alert): array
    {
        return [
            'id' => $alert->id,
            'user_id' => $alert->user_id,
            'symbol' => $alert->symbol,
            'target_price' => $alert->target_price,
            'direction' => $alert->direction,
            'status' => $alert->status,
            'created_at' => optional($alert->created_at)->toIso8601String(),
            'triggered_at' => optional($alert->triggered_at)->toIso8601String(),
        ];
    }
}
