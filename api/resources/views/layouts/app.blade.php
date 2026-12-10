<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="icon" href="data:,">
    <title>@yield('title', 'Stock Alert System')</title>
    <link rel="stylesheet" href="/css/app.css">
</head>
<body>
    <header class="topbar">
        <div class="brand">
            <span class="dot"></span>
            <span>Real-Time Stock Price Alert System</span>
        </div>
        <nav>
            <a href="{{ route('dashboard') }}" class="{{ request()->routeIs('dashboard') ? 'active' : '' }}">Dashboard</a>
            <a href="{{ route('benchmark') }}" class="{{ request()->routeIs('benchmark') ? 'active' : '' }}">Benchmark report</a>
            <a href="{{ route('latency') }}" class="{{ request()->routeIs('latency') ? 'active' : '' }}">Latency</a>
        </nav>
        <div class="mode-badge" title="git branch">implementation: <strong>{{ $implementation ?? config('stock.implementation') }}</strong></div>
    </header>

    <main>
        @yield('content')
    </main>

    <footer class="footer">
        Phase 4: the three failures are fixed, and the latency histogram measures the result.
    </footer>
</body>
</html>
