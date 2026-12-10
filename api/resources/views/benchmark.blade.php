@extends('layouts.app')

@section('title', 'Benchmark report - Stock Alert System')

@section('content')
@php
    $fmt = function ($value) {
        if ($value === null) {
            return '—';
        }
        return floor($value) == $value ? number_format($value) : number_format($value, 2);
    };
@endphp

<section class="panel">
    <h2>Before / after</h2>
    <p class="hint">
        The same scenario, run once on the naive branch and once on the fixed branch. Every metric
        below is better when it is smaller. This checkout is running <strong>{{ $implementation }}</strong>.
    </p>

    @if ($error)
        <p class="hint bad">Could not read the benchmark table: {{ $error }}</p>
    @endif

    @if (empty($pivot))
        <p class="empty-state">
            No measurements recorded yet.<br>
            Run <code>docker compose exec engine node scripts/load-test-t2.js</code> on the naive branch,
            then the same command on the fixed branch. Both runs land in this table.
        </p>
    @else
        <table class="table">
            <thead>
                <tr>
                    <th>Scenario</th>
                    <th>Metric</th>
                    <th class="right">Before (naive)</th>
                    <th class="right">After (fixed)</th>
                    <th class="right">Change</th>
                </tr>
            </thead>
            <tbody>
                @foreach ($pivot as $scenario => $metrics)
                    @foreach ($metrics as $metric => $cell)
                        <tr>
                            <td>@if ($loop->first)<strong>{{ $scenario }}</strong>@endif</td>
                            <td>
                                {{ $metric }}
                                @php
                                    $unit = $cell['unit'] ?? null;
                                    $unitIsInName = $unit && str_contains(strtolower($metric), strtolower($unit));
                                @endphp
                                @if ($unit && ! $unitIsInName)<span class="unit">({{ $unit }})</span>@endif
                            </td>
                            <td class="mono right">{{ $fmt($cell['naive'] ?? null) }}</td>
                            <td class="mono right">{{ $fmt($cell['fixed'] ?? null) }}</td>
                            <td class="mono right {{ ($cell['change'] ?? 0) < 0 ? 'good' : (($cell['change'] ?? 0) > 0 ? 'bad' : '') }}">
                                @if (($cell['change'] ?? null) === null)
                                    —
                                @else
                                    {{ $cell['change'] > 0 ? '+' : '' }}{{ number_format($cell['change'], 1) }}%
                                @endif
                            </td>
                        </tr>
                    @endforeach
                @endforeach
            </tbody>
        </table>
    @endif
</section>

@if (! empty($pivot))
<section class="panel">
    <h2>In plain words</h2>
    @foreach ($pivot as $scenario => $metrics)
        <p class="hint"><strong>{{ $scenario }}</strong></p>
        <ul class="plain-list">
            @foreach ($metrics as $metric => $cell)
                <li>
                    {{ $metric }}: <strong>{{ $fmt($cell['naive'] ?? null) }}</strong> before,
                    <strong>{{ $fmt($cell['fixed'] ?? null) }}</strong> after.
                </li>
            @endforeach
        </ul>
    @endforeach
</section>
@endif

<section class="panel">
    <h2>What each scenario proves</h2>
    <dl class="scenarios">
        <dt>T1 - Redis goes down</dt>
        <dd>The API wrote Postgres, then Redis, and the request failed when the second write failed, so the
            client retried and the alert existed twice. Fixed by the transactional Outbox: the alert and an
            outbox row commit together, the API answers 201 straight away, and a worker moves the row into
            Redis when Redis is back.</dd>
        <dt>T2 - Load makes the engine fall behind</dt>
        <dd>One Hash per symbol meant every price scanned every alert for that symbol. Fixed by a Sorted Set
            scored on the target price: the engine asks Redis for the alerts this price has reached with
            ZRANGEBYSCORE, so the work no longer grows with the number of alerts.</dd>
        <dt>T3 - Duplicate trigger events</dt>
        <dd>Delivery is at least once, so the same trigger can arrive twice and the user got two notifications.
            Fixed by the conditional update <code>WHERE id = ? AND status = 'active'</code>: the notification is
            written only when exactly one row changed, so a replay changes nothing.</dd>
    </dl>
</section>

@if ($runs->isNotEmpty())
<section class="panel">
    <h2>Every recorded run</h2>
    <p class="hint">
        The load test tags every run it records with its phase-2 scenario name; the mode column says
        which branch produced it.
    </p>
    <table class="table">
        <thead>
            <tr>
                <th>Phase</th><th>Scenario</th><th>Mode</th><th>Metric</th>
                <th class="right">Value</th><th>Unit</th><th>Recorded</th>
            </tr>
        </thead>
        <tbody>
            @foreach ($runs as $run)
                <tr>
                    <td>{{ $run->phase }}</td>
                    <td><strong>{{ $run->scenario }}</strong></td>
                    <td><span class="tag {{ $run->mode === 'naive' ? 'active' : 'triggered' }}">{{ $run->mode }}</span></td>
                    <td>{{ $run->metric }}</td>
                    <td class="mono right">{{ $fmt((float) $run->value) }}</td>
                    <td>{{ $run->unit }}</td>
                    <td class="mono">{{ optional($run->created_at)->format('Y-m-d H:i') }}</td>
                </tr>
            @endforeach
        </tbody>
    </table>
</section>
@endif
@endsection
