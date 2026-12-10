<?php

namespace App\Http\Controllers\Api;

use App\Contracts\AlertCache;
use App\Http\Controllers\Controller;
use App\Models\Alert;
use App\Services\AlertService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Throwable;

class AlertController extends Controller
{
    public function __construct(
        private readonly AlertService $alerts,
        private readonly AlertCache $cache,
    ) {}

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

        $symbol = strtoupper($data['symbol']);
        $direction = $data['direction'];
        $userId = (int) $data['user_id'];

        $startedAt = microtime(true);
        $cacheRows = [];

        foreach (array_chunk($data['target_prices'], 500) as $chunk) {
            $placeholders = [];
            $bindings = [];

            foreach ($chunk as $price) {
                $placeholders[] = '(?,?,?,?,?)';
                array_push($bindings, $userId, $symbol, $price, $direction, 'active');
            }

            $rows = DB::select(
                'insert into alerts (user_id, symbol, target_price, direction, status) values '
                . implode(',', $placeholders)
                . ' returning id, target_price',
                $bindings
            );

            foreach ($rows as $row) {
                $cacheRows[] = [
                    'id' => (int) $row->id,
                    'user_id' => $userId,
                    'symbol' => $symbol,
                    'target_price' => (float) $row->target_price,
                    'direction' => $direction,
                ];
            }
        }

        $cached = $this->cache->addMany($cacheRows);

        return response()->json([
            'data' => [
                'created' => count($cacheRows),
                'cached' => $cached,
                'symbol' => $symbol,
                'direction' => $direction,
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
