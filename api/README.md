# api

The Laravel 12 side of the Real-Time Stock Price Alert System: the alert intake API,
the dashboard, the benchmark report, and the Redis cache of active alerts.

Setup, run instructions and the architecture live in the repository root:
[`../README.md`](../README.md) and [`../docs/architecture.md`](../docs/architecture.md).

Run it on its own (needs Postgres and Redis, or just use `docker compose` from the root):

```bash
composer install
cp .env.example .env
php artisan key:generate
php artisan migrate
php artisan serve
```

Tests:

```bash
php artisan test
```
