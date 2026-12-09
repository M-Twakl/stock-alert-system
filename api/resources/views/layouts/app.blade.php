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
        </nav>
        <div class="mode-badge" title="git branch">implementation: <strong>{{ $implementation ?? config('stock.implementation') }}</strong></div>
    </header>

    <main>
        @yield('content')
    </main>

    <footer class="footer">
        Phase 1 baseline (naive). The three deliberate failures and their fixes arrive in phases 2 and 3.
    </footer>
</body>
</html>
