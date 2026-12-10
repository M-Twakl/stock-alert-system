<?php

namespace App\Services;

use App\Models\Notification;

/**
 * Phase 4: the latency distribution, shared by the JSON endpoint and the page.
 *
 * Every notification row already stores `latency_ms`: price produced -> row
 * stored. This turns those numbers into the buckets and percentiles both views
 * render, so the page and the API can never disagree.
 */
class LatencyReport
{
    /**
     * Upper bound of each bucket in milliseconds; the last one is open ended.
     *
     * The first buckets are narrow on purpose: a healthy stack answers in single
     * digit milliseconds, and a histogram that puts all of that in one bar hides
     * the difference between 1 ms and 9 ms.
     */
    private const EDGES = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000];

    /**
     * @return array{sample:int,buckets:array<int,array>,percentiles:?array}
     */
    public function build(?string $symbol = null, int $sample = 5000): array
    {
        $query = Notification::query()->whereNotNull('latency_ms')->orderByDesc('id');

        if ($symbol !== null && $symbol !== '') {
            $query->where('symbol', strtoupper($symbol));
        }

        $values = $query->limit(max(1, $sample))
            ->pluck('latency_ms')
            ->map(fn ($v) => (int) $v)
            ->sort()
            ->values();

        if ($values->isEmpty()) {
            return ['sample' => 0, 'buckets' => [], 'percentiles' => null];
        }

        return [
            'sample' => $values->count(),
            'buckets' => $this->buckets($values),
            'percentiles' => $this->percentiles($values),
        ];
    }

    private function buckets($values): array
    {
        $buckets = [];
        $previous = 0;

        foreach (self::EDGES as $edge) {
            $buckets[] = [
                'label' => "{$previous}-{$edge}",
                'from' => $previous,
                'to' => $edge,
                'count' => $values->filter(fn (int $v) => $v >= $previous && $v < $edge)->count(),
            ];
            $previous = $edge;
        }

        $buckets[] = [
            'label' => "{$previous}+",
            'from' => $previous,
            'to' => null,
            'count' => $values->filter(fn (int $v) => $v >= $previous)->count(),
        ];

        return $buckets;
    }

    private function percentiles($values): array
    {
        $pick = fn (float $q) => $values[(int) min($values->count() - 1, floor($q * $values->count()))];

        return [
            'min' => $values->first(),
            'p50' => $pick(0.50),
            'p90' => $pick(0.90),
            'p95' => $pick(0.95),
            'p99' => $pick(0.99),
            'max' => $values->last(),
            'avg' => (int) round($values->avg()),
            'under_1s' => $values->filter(fn (int $v) => $v < 1000)->count(),
        ];
    }
}
