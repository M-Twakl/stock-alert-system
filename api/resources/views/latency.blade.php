@extends('layouts.app')

@section('title', 'Latency - Stock Alert System')

@section('content')
@php
    $percentiles = $report['percentiles'];
    $buckets = $report['buckets'];
    $max = collect($buckets)->max('count') ?: 1;
    $total = $report['sample'];
@endphp

<section class="panel">
    <h2>Latency histogram</h2>
    <p class="hint">
        Time from the moment a price was produced to the moment the notification was stored.
        Every notification row carries its own number, so this is measured, not estimated.
        The target in the brief is under one second, ideally tens of milliseconds.
    </p>

    @if ($total === 0)
        <p class="empty-state">
            No notifications recorded yet.<br>
            Run <code>docker compose exec engine node scripts/latency-run.js</code>: it creates a
            batch of alerts, pushes prices through them, and fills this page.
        </p>
    @else
        <div class="histogram">
            @foreach ($buckets as $bucket)
                <div class="bar-row">
                    <span class="bar-label mono">{{ $bucket['label'] }} ms</span>
                    <span class="bar-track">
                        <span class="bar-fill" style="width: {{ $bucket['count'] === 0 ? 0 : max(2, round($bucket['count'] / $max * 100)) }}%"></span>
                    </span>
                    <span class="bar-count mono">
                        {{ number_format($bucket['count']) }}
                        <span class="unit">{{ $total > 0 ? round($bucket['count'] / $total * 100) : 0 }}%</span>
                    </span>
                </div>
            @endforeach
        </div>

        <table class="table percentiles">
            <thead>
                <tr>
                    <th class="right">min</th><th class="right">p50</th><th class="right">p90</th>
                    <th class="right">p95</th><th class="right">p99</th><th class="right">max</th>
                    <th class="right">average</th><th class="right">under 1 s</th>
                </tr>
            </thead>
            <tbody>
                <tr>
                    <td class="mono right">{{ number_format($percentiles['min']) }} ms</td>
                    <td class="mono right">{{ number_format($percentiles['p50']) }} ms</td>
                    <td class="mono right">{{ number_format($percentiles['p90']) }} ms</td>
                    <td class="mono right">{{ number_format($percentiles['p95']) }} ms</td>
                    <td class="mono right">{{ number_format($percentiles['p99']) }} ms</td>
                    <td class="mono right">{{ number_format($percentiles['max']) }} ms</td>
                    <td class="mono right">{{ number_format($percentiles['avg']) }} ms</td>
                    <td class="mono right {{ $percentiles['under_1s'] === $total ? 'good' : 'bad' }}">
                        {{ number_format($percentiles['under_1s']) }} of {{ number_format($total) }}
                    </td>
                </tr>
            </tbody>
        </table>

        <p class="hint">
            Sample: the newest <strong>{{ number_format($total) }}</strong> notifications.
            Read it like this: half of the alerts arrived within {{ number_format($percentiles['p50']) }} ms,
            and 99 out of 100 within {{ number_format($percentiles['p99']) }} ms.
        </p>
    @endif
</section>

<section class="panel">
    <h2>How to read it</h2>
    <dl class="scenarios">
        <dt>p50</dt>
        <dd>Half of the notifications were faster than this, half slower. The typical case.</dd>
        <dt>p95 and p99</dt>
        <dd>The slow tail. One user in a hundred waits at least this long. This is the number a
            client feels, because a slow alert is the one they notice.</dd>
        <dt>under 1 s</dt>
        <dd>How many notifications met the brief's target. On this stack it should be all of them;
            on the naive branch it would not be, because the engine falls seconds behind under load.</dd>
    </dl>
</section>
@endsection
