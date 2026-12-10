#!/bin/sh
set -e

mkdir -p storage/logs storage/framework/cache storage/framework/sessions storage/framework/views bootstrap/cache

# APP_KEY is set by docker-compose; generate one only if it is missing.
if [ -z "${APP_KEY}" ]; then
    echo "[entrypoint] APP_KEY was empty, generating one for this container"
    php artisan key:generate --force
fi

echo "[entrypoint] waiting for Postgres at ${DB_HOST}:${DB_PORT} ..."
attempt=1
while [ "$attempt" -le 60 ]; do
    if php -r 'exit(@fsockopen(getenv("DB_HOST"), (int) getenv("DB_PORT")) ? 0 : 1);'; then
        break
    fi
    attempt=$((attempt + 1))
    sleep 2
done

if [ "${RUN_MIGRATIONS:-1}" = "0" ]; then
    echo "[entrypoint] RUN_MIGRATIONS=0, another container owns the migrations"
else
    echo "[entrypoint] running migrations"
    attempt=1
    while [ "$attempt" -le 10 ]; do
        if php artisan migrate --force; then
            break
        fi
        attempt=$((attempt + 1))
        echo "[entrypoint] migrate failed, retrying in 3s (attempt ${attempt})"
        sleep 3
    done
fi

# The outbox worker runs from this same image: `command: php artisan outbox:work`
# in docker-compose reaches us here as "$@".
if [ "$#" -gt 0 ]; then
    echo "[entrypoint] running: $*"
    exec "$@"
fi

export PHP_CLI_SERVER_WORKERS="${PHP_CLI_SERVER_WORKERS:-8}"
echo "[entrypoint] starting the API on 0.0.0.0:8000 with ${PHP_CLI_SERVER_WORKERS} workers"
exec php artisan serve --host=0.0.0.0 --port=8000 --no-reload
