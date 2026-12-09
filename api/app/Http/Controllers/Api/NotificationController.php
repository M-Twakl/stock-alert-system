<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Notification;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class NotificationController extends Controller
{
    /**
     * Newest first. The dashboard polls this with ?after_id=<last seen id>
     * so only fresh rows travel over the wire.
     */
    public function index(Request $request): JsonResponse
    {
        $filters = $request->validate([
            'after_id' => ['sometimes', 'integer', 'min:0'],
            'limit' => ['sometimes', 'integer', 'min:1', 'max:200'],
        ]);

        $query = Notification::query()->orderByDesc('id');

        if (isset($filters['after_id'])) {
            $query->where('id', '>', $filters['after_id']);
        }

        $rows = $query->limit($filters['limit'] ?? 50)->get();

        return response()->json([
            'data' => $rows->map(fn (Notification $n) => [
                'id' => $n->id,
                'alert_id' => $n->alert_id,
                'user_id' => $n->user_id,
                'symbol' => $n->symbol,
                'direction' => $n->direction,
                'target_price' => $n->target_price,
                'trigger_price' => $n->trigger_price,
                'latency_ms' => $n->latency_ms,
                'created_at' => optional($n->created_at)->toIso8601String(),
            ])->all(),
        ]);
    }
}
