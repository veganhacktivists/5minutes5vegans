# How production runs

Some of this lives in Coolify rather than in the repo. It's written down here
so it doesn't have to be rediscovered. Last checked 26 September 2026.

## Where it runs

- **Coolify Cloud** (app.coolify.io): team "Vegan Hacktivists's Team", project
  "5 Minutes 5 Vegans", environment "production", application
  "5m5v-website", on the server `hetzner-1`.
- **Deploys:** a GitHub webhook deploys every push to master. Builds take
  roughly four to eight minutes. During a rolling update the old and new
  containers both answer for a few minutes, so a check right after a merge can
  still hit the old one. Coolify also has a Rollback page.
- **Build:** Coolify's Dockerfile build pack, from the `Dockerfile`. It uses
  the official `php:8.4-fpm` image, Node 24 only to build the front end, and
  `composer install --no-dev`, so dev packages such as tinker aren't in
  production. `scripts/docker-smoke-test.sh` builds and checks the image in CI.
- **Traffic path:** Cloudflare, then Coolify's proxy (Traefik), then nginx in
  the container, then php-fpm running as www-data. Every request reaches the
  app from the proxy's address. The nginx access log in Coolify's Logs shows
  172.18.0.22. See "Visitor IP" in [AGENTS.md](../AGENTS.md).
- **Reset links in the logs:** a password reset link carries its token and the
  email address. The access log writes it as `/en/password/reset/[hidden]`, in
  the request and in any Referer (`docker/nginx.conf`), and the reset
  page sends `Referrer-Policy: no-referrer`. nginx's error log can't be masked,
  so a reset link that fails upstream (php-fpm down, say) is still written there
  in full.
- **Redirects:** a Cloudflare Redirect Rule in the 5minutes5vegans.org zone,
  "Main site: www and http to https (301)", sends GET and HEAD requests for
  `www.5minutes5vegans.org`, and for `http://5minutes5vegans.org`, to
  `https://5minutes5vegans.org` with a 301. It keeps the path and query string.
  Other methods, like the bot's POST, still get Coolify's 307, which keeps the
  method. "Always Use HTTPS" is off because `dev.` and `new.5minutes5vegans.org`
  only answer over plain HTTP, and it would send them to an HTTPS that gives
  Cloudflare error 526.

## Starting up

`docker/start.sh` runs, in order:
1. `chown` on `storage/` and `bootstrap/cache/`, so www-data owns anything root
   left there
2. the migrations
3. `optimize --except=routes`, which caches config, events and views
4. `tweets:generate`, to fill the replies cache
5. supervisor, which starts php-fpm, nginx, the queue worker and the scheduler

Steps 2 to 4 run as www-data, like php-fpm.

It stops at the first step that fails, apart from `tweets:generate`. If
generation fails, the site starts anyway, and the scheduler tries again within
ten minutes.

## Background jobs

Supervisor (`docker/supervisord.conf`) runs two background programs next to
php-fpm and nginx, and restarts them whenever they exit:
- the queue worker, `php artisan queue:work`
- the scheduler, `php artisan schedule:work`

Both run as www-data, so php-fpm can write to the log and cache files they
create. The Terminal in Coolify is root, so run artisan there as
`runuser -u www-data -- php artisan ...`. A log file that root creates stops the
site's own errors reaching it.

The scheduler runs:
- `tweets:generate` every ten minutes. It never overlaps itself. If it keeps
  failing, admin@veganhacktivists.org gets an email at most every six hours.
- `tweets:prune` daily at midnight UTC. It removes posts older than 60 days
  (the feed doesn't show them) and keeps the newest 500 per language.

Coolify's scheduled task "Run scheduled jobs" (`php artisan schedule:run`,
every minute) ran the schedule before the in-container scheduler existed. It's
been **disabled** since 25 September 2026 rather than deleted. If the
in-container scheduler ever stops, enable it again from the task's page, with
the command changed to `runuser -u www-data -- php artisan schedule:run`.

To check the scheduler, open the app's Terminal in Coolify and run:

```bash
supervisorctl status
```

`laravel-scheduler` should say RUNNING. The worker's and the scheduler's
output goes to Coolify's Logs, next to nginx's access log, and should show
`tweets:generate` running every ten minutes.

## Rolling back past Bluesky

Coolify's Rollback page puts the old code back but leaves the database alone.
Versions from before Bluesky posts would show them as X posts with broken links,
so to go back that far:

1. Roll back or stop `5m5v-bot`, so no more Bluesky posts arrive.
2. Open the Terminal of `5m5v-database`, log in to the database and run
   `DELETE FROM tweets WHERE platform = 'bluesky';`
3. Roll back `5m5v` on its Rollback page.

Leave the `platform` column where it is. The old code ignores it, and new posts
get its default, `x`. Don't run `migrate:rollback`: the running site needs the
column until the old version is up.

## Health check

The Dockerfile's `HEALTHCHECK` requests `http://localhost/up` inside the
container with curl and expects a 2xx. It allows 90 seconds for the first
start, then checks every 30 seconds, with a 5-second timeout and 10 retries.
Coolify's own health check is off, because this one replaces it.

`/up` returns 200 when the app can reach its database and 503 when it can't.
It uses no session or cookies.

## Environment variables

These are set in Coolify under Environment Variables. Only the names are
written here.

| Variable | What it's for |
| --- | --- |
| `APP_ENV` | `production`. That turns on the https handling, HSTS and secure cookies. |
| `APP_KEY`, `APP_URL` | Laravel's own. |
| `DB_*` | The MySQL database. |
| `API_KEY` | Shared with the bot, which sends it as `X-API-KEY`. |
| `SHLINK_API_KEY` | Short links on go.veganhacktivists.org. Without it the replies use full links. |
| `NOCAPTCHA_SITEKEY`, `NOCAPTCHA_SECRET` | reCAPTCHA at sign-up. Without the secret, registration returns 503. |
| `UMAMI_WEBSITE_ID`, `UMAMI_SCRIPT_URL` | Analytics at analytics.veganhacktivists.org. With no ID, nothing is tracked. |
| `COOLIFY_PROXY_IPS` | `172.18.0.0/16`, the proxy's Docker network. Without it every visitor shares one set of sign-up and login limits. |
| `MAIL_*` | Password reset emails and the failure alerts. |
| `SENTRY_LARAVEL_DSN`, `SENTRY_TRACES_SAMPLE_RATE` | Error tracking, if it's set up. |

Checked in the container on 26 September 2026:
- The cache and sessions use `file`, the queue is `sync` and mail is `smtp`.
- `storage/` persists across deploys (its logs go back to 2025), so the cache
  and sessions survive a deploy.
- Nothing is ever queued with `sync`, so the queue worker has nothing to do.

## Analytics

Umami is cookieless, so there's no consent banner. It records page views and
these events:
- Copy reply
- Copy failed
- Reword
- Open post
- How it works

Each event carries the page's language, plus the topic for ready-made replies.
Nothing about the visitor is sent. The password reset page isn't tracked,
because its address holds the reset token.
