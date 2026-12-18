# syntax=docker/dockerfile:1

# PHP extensions are compiled here, so their -dev packages stay out of the runtime image
FROM php:8.4-fpm-trixie AS php-extensions
RUN apt-get update \
    && apt-get install --yes --no-install-recommends libicu-dev \
    && docker-php-ext-install -j"$(nproc)" bcmath intl opcache pcntl pdo_mysql

FROM php:8.4-fpm-trixie AS php
# intl needs libicu at runtime. Its package name changes with each Debian release,
# so a base image on a newer Debian fails here rather than at runtime.
RUN apt-get update \
    && apt-get install --yes --no-install-recommends curl libicu76 nginx supervisor \
    && rm -rf /var/lib/apt/lists/*
COPY --from=php-extensions /usr/local/lib/php/extensions/ /usr/local/lib/php/extensions/
COPY --from=php-extensions /usr/local/etc/php/conf.d/ /usr/local/etc/php/conf.d/
RUN cp "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini"
COPY docker/php-fpm.conf /usr/local/etc/php-fpm.d/zz-app.conf
COPY docker/nginx.conf /etc/nginx/nginx.conf
COPY docker/supervisord.conf /etc/supervisord.conf
WORKDIR /app

FROM php AS vendor
COPY --from=composer:2 /usr/bin/composer /usr/bin/composer
RUN apt-get update \
    && apt-get install --yes --no-install-recommends unzip \
    && rm -rf /var/lib/apt/lists/*
COPY composer.json composer.lock ./
RUN composer install --no-dev --no-interaction --no-progress --prefer-dist --no-scripts --no-autoloader
COPY . .
RUN composer dump-autoload --no-dev --optimize

FROM node:24-trixie-slim AS assets
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY vite.config.js ./
COPY resources ./resources
RUN pnpm build

FROM php
COPY --from=vendor /app /app
COPY --from=assets /app/public/build /app/public/build
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=10 \
    CMD curl --fail --silent --show-error http://localhost/up || exit 1
CMD ["/app/docker/start.sh"]
