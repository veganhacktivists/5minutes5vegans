#!/bin/sh
# Stop at the first failure, except reply generation below
set -e

php artisan migrate --force

# Not routes: they depend on the locale in the URL
php artisan optimize --except=routes

# Allowed to fail: the last good replies stay cached and the scheduler retries
if ! php artisan tweets:generate; then
    echo "tweets:generate failed, the scheduler will retry"
fi

# The storage volume holds files written by root (these steps, the scheduler),
# which php-fpm's www-data workers must be able to rewrite
chmod -R ugo+rw /app/storage

exec supervisord -c /etc/supervisord.conf
