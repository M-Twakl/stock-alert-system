@extends('layouts.app')

@section('title', 'Benchmark report - Stock Alert System')

@section('content')
<section class="panel">
    <h2>Before / after</h2>
    @if ($error)
        <p class="hint bad">Could not read the benchmark table: {{ $error }}</p>
    @endif
    @if ($runs->isEmpty())
        <p class="empty-state">
            No measurements recorded yet.<br>
            Phases 2 and 3 write here: reproduce a failure in <code>naive</code> mode, record the numbers,
            switch to <code>fixed</code>, run the same scenario, record again. Both rows land in the table below.
        </p>
    @else
        <table class="table">
            <thead>
                <tr>
                    <th>Phase</th><th>Scenario</th><th>Mode</th><th>Metric</th>
                    <th class="right">Value</th><th>Unit</th><th>Notes</th><th>Recorded</th>
                </tr>
            </thead>
            <tbody>
                @foreach ($runs as $run)
                    <tr>
                        <td>{{ $run->phase }}</td>
                        <td><strong>{{ $run->scenario }}</strong></td>
                        <td><span class="tag {{ $run->mode === 'naive' ? 'active' : 'triggered' }}">{{ $run->mode }}</span></td>
                        <td>{{ $run->metric }}</td>
                        <td class="mono right">{{ rtrim(rtrim(number_format($run->value, 2, '.', ','), '0'), '.') }}</td>
                        <td>{{ $run->unit }}</td>
                        <td class="notes">{{ $run->notes }}</td>
                        <td class="mono">{{ optional($run->created_at)->format('Y-m-d H:i') }}</td>
                    </tr>
                @endforeach
            </tbody>
        </table>
    @endif
</section>

<section class="panel">
    <h2>What each scenario proves</h2>
    <dl class="scenarios">
        <dt>T1 - Redis goes down</dt>
        <dd>The API writes Postgres, then Redis. Stop Redis and create an alert: the row is committed but the
            response is 500, so the client retries and the alert exists twice. Fixed by the transactional Outbox.</dd>
        <dt>T2 - Load makes the engine fall behind</dt>
        <dd>One Hash per symbol means every price scans every alert for that symbol. 100,000 alerts on one symbol
            turns into hundreds of thousands of comparisons per second and seconds of lag. Fixed by a Sorted Set
            scored on the target price plus ZRANGEBYSCORE.</dd>
        <dt>T3 - Duplicate trigger events</dt>
        <dd>Delivery is at least once, so the same trigger can arrive twice and the user gets two notifications.
            Fixed by the conditional update <code>WHERE id = ? AND status = 'active'</code> and notifying only when
            exactly one row changed.</dd>
    </dl>
</section>
@endsection
