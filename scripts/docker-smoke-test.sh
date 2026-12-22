#!/usr/bin/env bash
# Builds the production image, starts it with throwaway settings and checks
# that it serves the site the way production does.
# Usage: scripts/docker-smoke-test.sh [image-tag]
set -euo pipefail

image="${1:-5minutes5vegans:smoke-test}"
container="5minutes5vegans-smoke-test"
port=8080
base_url="http://localhost:$port"

fail() {
    echo "FAIL: $*" >&2
    echo "--- container log ---" >&2
    docker logs --tail 50 "$container" >&2 || true
    exit 1
}

cleanup() {
    docker rm --force "$container" > /dev/null 2>&1 || true
}
trap cleanup EXIT

cd "$(dirname "$0")/.."
docker build --tag "$image" .

cleanup
docker run --detach --name "$container" --publish "127.0.0.1:$port:80" \
    --env APP_ENV=production \
    --env APP_KEY="base64:$(openssl rand -base64 32)" \
    --env APP_URL="$base_url" \
    --env DB_CONNECTION=sqlite \
    --env DB_DATABASE=/app/storage/smoke-test.sqlite \
    --env MAIL_MAILER=log \
    --env SHLINK_ENABLED=false \
    "$image" > /dev/null

echo "Waiting for the container's health check..."
for _ in $(seq 1 60); do
    status="$(docker inspect --format '{{.State.Health.Status}}' "$container" 2> /dev/null || echo "gone")"
    if [ "$status" = "healthy" ]; then
        break
    fi
    if [ "$status" != "starting" ]; then
        fail "container is $status"
    fi
    sleep 3
done
if [ "$status" != "healthy" ]; then
    fail "container not healthy after 3 minutes"
fi

# Checks one URL: expected status, then optionally a string the body must contain
check() {
    local path="$1" expected_status="$2" expected_text="${3:-}"
    local body status
    body="$(mktemp)"
    status="$(curl --silent --output "$body" --write-out '%{http_code}' --header 'Accept-Language: de-DE,de;q=0.9' "$base_url$path")"
    if [ "$status" != "$expected_status" ]; then
        fail "$path returned $status, expected $expected_status"
    fi
    if [ -n "$expected_text" ] && ! grep --quiet --fixed-strings "$expected_text" "$body"; then
        fail "$path doesn't contain '$expected_text'"
    fi
    rm "$body"
    echo "ok   $path $status"
}

check /up 200 '"status":"up"'
check /en 200 '5 Minutes 5 Vegans'
check /de/login 200 'name="password"'
check /en/tweets 200 '"variants"'
check /robots.txt 200
check /en/does-not-exist 404
check /.env 403

# A reset link carries its token and the email address: nginx must mask both in its access log
curl --silent --output /dev/null "$base_url/en/password/reset/smoketoken?email=smoke%40example.org"
container_log="$(docker logs "$container" 2>&1)"
if [[ "$container_log" == *smoketoken* || "$container_log" == *example.org* ]]; then
    fail "the access log shows a reset link's token or email address"
fi
if [[ "$container_log" != *"/en/password/reset/[hidden]"* ]]; then
    fail "the access log has no masked reset link"
fi
echo "ok   reset link masked in the access log"

redirect="$(curl --silent --output /dev/null --write-out '%{redirect_url}' --header 'Accept-Language: de-DE,de;q=0.9' "$base_url/")"
if [[ "$redirect" != */de ]]; then
    fail "/ redirected to '$redirect', expected /de"
fi
echo "ok   / redirects to /de"

stylesheet_pattern='/build/assets/app-[^"]*\.css'
page="$(curl --silent "$base_url/en")"
if [[ ! "$page" =~ $stylesheet_pattern ]]; then
    fail "/en links no built stylesheet"
fi
stylesheet="${BASH_REMATCH[0]}"
content_type="$(curl --silent --fail --output /dev/null --write-out '%{content_type}' "$base_url$stylesheet")"
if [ "$content_type" != "text/css" ]; then
    fail "$stylesheet served as '$content_type'"
fi
echo "ok   $stylesheet text/css"

php_version="$(docker exec "$container" php -r 'echo PHP_MAJOR_VERSION . "." . PHP_MINOR_VERSION;')"
if [ "$php_version" != "8.4" ]; then
    fail "PHP $php_version, expected 8.4"
fi
echo "ok   PHP $php_version"

extensions="$(docker exec "$container" php -m)"
for extension in bcmath intl pcntl pdo_mysql 'Zend OPcache'; do
    if ! grep --quiet --line-regexp --fixed-strings "$extension" <<< "$extensions"; then
        fail "PHP extension $extension missing"
    fi
done
echo "ok   PHP extensions"

processes="$(docker exec "$container" supervisorctl status || true)"
for program in php-fpm nginx laravel-worker laravel-scheduler; do
    if ! grep --quiet "^$program  *RUNNING" <<< "$processes"; then
        fail "$program isn't running: $processes"
    fi
done
echo "ok   supervisor programs running"

for program in laravel-worker laravel-scheduler; do
    program_user="$(docker exec "$container" sh -c "stat --format %U /proc/\$(supervisorctl pid $program)")"
    if [ "$program_user" != "www-data" ]; then
        fail "$program runs as '$program_user', expected www-data"
    fi
done
not_writable="$(docker exec "$container" find /app/storage /app/bootstrap/cache ! -user www-data)"
if [ -n "$not_writable" ]; then
    fail "files php-fpm may not be able to rewrite: $not_writable"
fi
echo "ok   storage and caches belong to www-data"

SECONDS=0
docker stop "$container" > /dev/null
if [ "$SECONDS" -ge 8 ]; then
    fail "docker stop took ${SECONDS}s, so the container ignores SIGTERM"
fi
echo "ok   stopped in ${SECONDS}s"

echo "Docker smoke test passed"
