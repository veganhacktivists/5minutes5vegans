#!/bin/sh
# Stop at the first failure, except reply generation below
set -e

# Everything that writes here runs as www-data. The storage volume can still hold
# files from when these steps and the scheduler ran as root.
chown -R www-data:www-data /app/storage /app/bootstrap/cache

artisan() {
    runuser -u www-data -- php artisan "$@"
}

artisan migrate --force

# Not routes: they depend on the locale in the URL
artisan optimize --except=routes

# Allowed to fail: the last good replies stay cached and the scheduler retries
if ! artisan tweets:generate; then
    echo "tweets:generate failed, the scheduler will retry"
fi

exec supervisord -c /etc/supervisord.conf
