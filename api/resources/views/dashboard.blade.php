@extends('layouts.app')

@section('title', 'Dashboard - Stock Alert System')

@section('content')
<div class="grid-status">
    <div class="pill" id="pill-postgres"><span class="led"></span> Postgres <b>?</b></div>
    <div class="pill" id="pill-redis"><span class="led"></span> Redis <b>?</b></div>
    <div class="pill" id="pill-engine"><span class="led"></span> Engine <b>?</b></div>
    <div class="pill static">Implementation <b>{{ $implementation }}</b></div>
    <div class="pill static muted" id="pill-updated">waiting for first poll...</div>
</div>

<section class="cards">
    <div class="card">
        <div class="label">Active alerts (Postgres)</div>
        <div class="value" id="m-active">-</div>
        <div class="sub" id="m-triggered">triggered: -</div>
    </div>
    <div class="card">
        <div class="label">Alerts in Redis cache</div>
        <div class="value" id="m-cache">-</div>
        <div class="sub">active alerts the engine can match</div>
    </div>
    <div class="card">
        <div class="label">Notifications sent</div>
        <div class="value" id="m-notifications">-</div>
        <div class="sub" id="m-latency">latency: -</div>
    </div>
    <div class="card">
        <div class="label">Prices / sec</div>
        <div class="value" id="m-prices">-</div>
        <div class="sub" id="m-stream">stream length: -</div>
    </div>
    <div class="card">
        <div class="label">Comparisons / sec</div>
        <div class="value" id="m-comparisons">-</div>
        <div class="sub" id="m-busy">engine busy: -</div>
    </div>
    <div class="card">
        <div class="label">Engine lag</div>
        <div class="value" id="m-lag">-</div>
        <div class="sub">price produced to price processed</div>
    </div>
</section>

<section class="panel">
    <h2>Create an alert</h2>
    <form id="alert-form" class="form-row" autocomplete="off">
        <label>Symbol <input name="symbol" value="AAPL" maxlength="10" required></label>
        <label>Target price <input name="target_price" type="number" step="0.01" min="0.01" required></label>
        <label>Direction
            <select name="direction">
                <option value="above">above</option>
                <option value="below">below</option>
            </select>
        </label>
        <label>User ID <input name="user_id" type="number" min="1" value="1001" required></label>
        <button type="submit">Create alert</button>
        <button type="button" class="secondary" id="demo-alert">Trigger a demo alert</button>
    </form>
    <p class="hint" id="form-result"></p>
</section>

<section class="two-col">
    <div class="panel">
        <h2>Recent alerts</h2>
        <table class="table">
            <thead>
                <tr><th>ID</th><th>Symbol</th><th>Target</th><th>Direction</th><th>Status</th></tr>
            </thead>
            <tbody id="alerts-body">
                <tr><td colspan="5" class="empty">No alerts yet.</td></tr>
            </tbody>
        </table>
    </div>

    <div class="panel">
        <h2>Live notifications <span class="live-dot" title="polling every second"></span></h2>
        <ul class="feed" id="feed">
            <li class="empty">Nothing yet. Create an alert and wait for the price to cross it.</li>
        </ul>
    </div>
</section>

<script>
const $ = (id) => document.getElementById(id);
const state = { lastNotificationId: null, seen: new Set(), polls: 0 };

function setPill(el, ok, text) {
    el.classList.remove('ok', 'bad');
    el.classList.add(ok ? 'ok' : 'bad');
    el.querySelector('b').textContent = text;
}

function fmt(value) {
    if (value === null || value === undefined) return '-';
    return Number(value).toLocaleString();
}

async function poll() {
    let data;
    try {
        const res = await fetch('/api/dashboard', { headers: { Accept: 'application/json' } });
        data = await res.json();
    } catch (e) {
        $('pill-updated').textContent = 'API unreachable';
        return;
    }

    state.polls++;

    const pg = data.postgres || {};
    const rd = data.redis || {};

    setPill($('pill-postgres'), !!pg.up, pg.up ? 'up' : 'down');
    setPill($('pill-redis'), !!rd.up, rd.up ? 'up' : 'down');

    const engine = rd.engine || null;
    const age = engine && engine.heartbeat_age_ms !== null && engine.heartbeat_age_ms !== undefined
        ? Number(engine.heartbeat_age_ms) : null;
    setPill($('pill-engine'), age !== null && age < 5000, age === null ? 'silent' : age + ' ms ago');

    $('pill-updated').textContent = 'updated ' + new Date().toLocaleTimeString();

    $('m-active').textContent = fmt(pg.alerts_active);
    $('m-triggered').textContent = 'triggered: ' + fmt(pg.alerts_triggered);
    $('m-cache').textContent = rd.up ? fmt(rd.active_alerts) : 'n/a';
    $('m-notifications').textContent = fmt(pg.notifications_total);

    const lat = data.latency;
    $('m-latency').textContent = lat
        ? `p50 ${lat.p50} ms / p95 ${lat.p95} ms / max ${lat.max} ms`
        : 'latency: no samples yet';

    // Phase 5: on the kafka branch the engine also reports consumer lag, so the
    // same two rows show partitions and lag instead of stream length and age.
    const kafka = engine && engine.broker === 'kafka' ? engine : null;

    // Several engine instances each see a share of the prices; the API adds them up.
    const engines = engine && engine.instances > 1 ? ' (' + engine.instances + ' engines)' : '';
    $('m-prices').textContent = engine ? fmt(engine.prices_per_sec) + engines : '-';
    $('m-stream').textContent = kafka
        ? 'group partitions: ' + fmt(kafka.partitions_engine)
        : (rd.up ? 'stream length: ' + fmt(rd.prices_stream_len) : 'stream: n/a');
    // 0 comparisons with prices flowing is healthy: it means no alerts are cached
    // for these symbols. Say so, or it reads like the engine is doing nothing.
    const flowing = engine && engine.prices_per_sec > 0;
    $('m-comparisons').textContent = !engine
        ? '-'
        : (engine.comparisons_per_sec === 0 && flowing
            ? '0 (no alerts cached for these symbols)'
            : fmt(engine.comparisons_per_sec));
    // Busy is the share of the second with a price in flight; cpu is what the
    // process actually burned. Showing both stops "busy" reading as "saturated".
    $('m-busy').textContent = engine
        ? 'engine busy: ' + engine.busy_pct + '% (cpu ' + (engine.cpu_pct !== undefined ? engine.cpu_pct : '-') + '% of a core, all engines)'
        : '-';
    $('m-lag').textContent = kafka
        ? 'kafka lag: engine ' + fmt(kafka.lag_engine) + ' / notifier ' + fmt(kafka.lag_notifier) + ' / cache ' + fmt(kafka.lag_cache_writer)
        : (engine ? engine.lag_ms + ' ms' : '-');

    renderAlerts(data.recent_alerts || []);
    renderNotifications(data.recent_notifications || []);
}

function renderAlerts(rows) {
    const body = $('alerts-body');
    if (!rows.length) {
        body.innerHTML = '<tr><td colspan="5" class="empty">No alerts yet.</td></tr>';
        return;
    }
    body.innerHTML = rows.map((a) => `
        <tr>
            <td class="mono">${a.id}</td>
            <td><strong>${a.symbol}</strong></td>
            <td class="mono">${Number(a.target_price).toFixed(2)}</td>
            <td>${a.direction}</td>
            <td><span class="tag ${a.status}">${a.status}</span></td>
        </tr>`).join('');
}

function renderNotifications(rows) {
    // rows come newest first; prepend anything we have not shown yet
    const fresh = rows.filter((n) => !state.seen.has(n.id));
    if (!fresh.length) return;

    const feed = $('feed');
    const empty = feed.querySelector('.empty');
    if (empty) empty.remove();

    fresh.slice().reverse().forEach((n) => {
        state.seen.add(n.id);
        const li = document.createElement('li');
        li.className = 'feed-item new';
        li.innerHTML = `
            <span class="symbol">${n.symbol}</span>
            <span class="move">${n.direction === 'above' ? '&ge;' : '&le;'} ${Number(n.target_price).toFixed(2)}</span>
            <span class="price">@ ${Number(n.trigger_price).toFixed(2)}</span>
            <span class="latency">${n.latency_ms} ms</span>
            <span class="user">user ${n.user_id}</span>`;
        feed.prepend(li);
        setTimeout(() => li.classList.remove('new'), 1200);
    });

    while (feed.children.length > 40) feed.removeChild(feed.lastElementChild);
}

$('alert-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    const payload = {
        symbol: form.symbol.value.trim().toUpperCase(),
        target_price: Number(form.target_price.value),
        direction: form.direction.value,
        user_id: Number(form.user_id.value),
    };
    await sendAlert('/api/alerts', payload);
});

$('demo-alert').addEventListener('click', async () => {
    await sendAlert('/api/demo/alerts', null);
});

async function sendAlert(url, payload) {
    const out = $('form-result');
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: payload ? JSON.stringify(payload) : '{}',
        });
        const body = await res.json().catch(() => ({}));
        if (res.ok) {
            const d = body.data || {};
            out.className = 'hint ok';
            out.textContent = `HTTP ${res.status} - alert #${d.id} ${d.symbol} ${d.direction} ${d.target_price}`;
        } else {
            out.className = 'hint bad';
            out.textContent = `HTTP ${res.status} - ${body.error || body.message || 'request failed'}`;
        }
    } catch (e) {
        out.className = 'hint bad';
        out.textContent = 'Request failed: ' + e.message;
    }
    poll();
}

poll();
setInterval(poll, 1000);
</script>
@endsection
