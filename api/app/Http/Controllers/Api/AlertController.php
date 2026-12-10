<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Alert;
use App\Services\AlertService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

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

        // Phase 3 (T1 fix): the alert and its outbox row commit together and the
        // response no longer depends on Redis, so this cannot answer 500 with the
        // alert already stored. Nothing here makes the client want to retry.
        $alert = $this->alerts->create($data);

        return response()->json(['data' => $this->present($alert)], 201);
    }

    /**
     * Seed many alerts in one request. Built for the load test in phase 2, where
     * 100,000 alerts have to exist before the price generator starts.
     *
     * The rows go in with batched inserts and the cache is filled in pipelines,
     * so one request does in a second what 100,000 POSTs would not.
     */
    public function bulkStore(Request $request): JsonResponse
    {
        $data = $request->validate([
            'user_id' => ['required', 'integer', 'min:1'],
            'symbol' => ['required', 'string', 'regex:/^[A-Za-z][A-Za-z0-9.]{0,9}$/'],
            'direction' => ['required', 'in:above,below'],
            'target_prices' => ['required', 'array', 'min:1', 'max:200000'],
            'target_prices.*' => ['numeric', 'gt:0'],
        ]);

        $startedAt = microtime(true);

        $result = $this->alerts->createMany(
            (int) $data['user_id'],
            $data['symbol'],
            $data['direction'],
            $data['target_prices'],
        );

        return response()->json([
            'data' => [
                'created' => $result['created'],
                'cached' => $result['cached'],
                'symbol' => strtoupper($data['symbol']),
                'direction' => $data['direction'],
                'elapsed_ms' => (int) round((microtime(true) - $startedAt) * 1000),
            ],
        ], 201);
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
