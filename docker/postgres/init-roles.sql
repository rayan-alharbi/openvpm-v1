-- Idempotently provision the least-privilege openpims_app role for local environments.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'openpims_app') THEN
    -- No password here: the migrate service's `pnpm db:rls` sets it from
    -- OPENPIMS_APP_DB_PASSWORD, so the role is never reachable with a
    -- published default.
    CREATE ROLE openpims_app WITH LOGIN;
    RAISE NOTICE 'Role openpims_app created successfully.';
  ELSE
    RAISE NOTICE 'Role openpims_app already exists, skipping creation.';
  END IF;
END
$$;

-- Grant basic database connectivity and schema usage
GRANT CONNECT ON DATABASE openpims TO openpims_app;
GRANT USAGE ON SCHEMA public TO openpims_app;

-- Configure default privileges for all future tables created by the migration role
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO openpims_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO openpims_app;

-- Grant privileges on any existing tables/sequences
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO openpims_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO openpims_app;
