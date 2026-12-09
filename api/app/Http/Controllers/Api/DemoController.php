<?php

namespace App\Http\Controllers\Api;

use App\Contracts\AlertCache;
use App\Http\Controllers\Controller;
use App\Services\AlertService;
use Illuminate\Http\JsonResponse;
use Throwable;

class DemoController extends Controller
{
    public function __construct(
        private readonly AlertService $alerts,
        private readonly AlertCache $cache,
    ) {}

    /**
     * Convenience for the live demo: put an alert a hair away from the current
     * price so it triggers within a second or two without typing anything.
     */
    public function store(): JsonResponse
    {
        $symbols = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN', 'GOOGL', 'META'];
        $symbol = $symbols[array_rand($symbols)];

        try {
            $price = $this->cache->latestPrice($symbol);
        } catch (Throwable $e) {
            return response()->json(['error' => 'cache_unreachable', 'detail' => $e->getMessage()], 500);
        }

        if ($price === null) {
            return response()->json([
                'error' => 'no_price_yet',
                'detail' => "The simulator has not published a price for {$symbol} yet. Wait a couple of seconds.",
            ], 409);
        }

        // Put the target just on the crossed side of the current price so the
        // alert fires on the next tick of that symbol instead of "maybe later".
        $direction = random_int(0, 1) === 0 ? 'above' : 'below';
        $offset = $price * 0.0002;
        $target = $direction === 'above' ? $price - $offset : $price + $offset;

        $alert = $this->alerts->create([
            'user_id' => 1001,
            'symbol' => $symbol,
            'target_price' => round(max(0.01, $target), 4),
            'direction' => $direction,
        ]);

        return response()->json([
            'data' => [
                'id' => $alert->id,
                'symbol' => $alert->symbol,
                'target_price' => $alert->target_price,
                'direction' => $alert->direction,
                'current_price' => $price,
            ],
        ], 201);
    }
}
