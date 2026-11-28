#!/bin/sh
set -e

echo "==> [OpenVPM Migrate] Connecting to PostgreSQL at ${DATABASE_URL%%@*}@... to apply migrations..."
pnpm --filter @openpims/db db:migrate

echo "==> [OpenVPM Migrate] Applying Row-Level Security (RLS) policies and configuring least-privilege role openpims_app..."
pnpm --filter @openpims/db db:rls

echo "==> [OpenVPM Migrate] Migrations and RLS policies successfully applied. Exiting clean."
exit 0
