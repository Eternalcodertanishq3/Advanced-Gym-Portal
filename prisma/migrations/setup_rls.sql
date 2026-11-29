-- ═══════════════════════════════════════════════════════════════
-- 🦅 GymFlow SaaS — PostgreSQL Row-Level Security (RLS) Policies
-- Enforces physical database-level tenant isolation across all tables
-- ═══════════════════════════════════════════════════════════════

-- Function to safely enable + force RLS and create tenant isolation policy on a table
CREATE OR REPLACE FUNCTION enable_tenant_rls(table_name text) RETURNS void AS $$
BEGIN
  -- 1. Enable and FORCE Row Level Security on the table (applies even to table owners)
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', table_name);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', table_name);

  -- 2. Drop existing policy if present
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I;', table_name);

  -- 3. Create restrictive tenant isolation policy using session variable 'app.current_tenant_id'
  -- Matches Prisma camelCase column "tenantId", or allows explicit 'SUPER_ADMIN_BYPASS'
  -- NOTE: Pre-auth/system queries (NextAuth login/OAuth, cron) must run inside withTenantRLS("SUPER_ADMIN_BYPASS", ...)
  --       or an explicit scoped tenant session.
  EXECUTE format('
    CREATE POLICY tenant_isolation_policy ON %I
    AS RESTRICTIVE
    USING (
      "tenantId" = NULLIF(current_setting(''app.current_tenant_id'', true), '''')
      OR current_setting(''app.current_tenant_id'', true) = ''SUPER_ADMIN_BYPASS''
    )
    WITH CHECK (
      "tenantId" = NULLIF(current_setting(''app.current_tenant_id'', true), '''')
      OR current_setting(''app.current_tenant_id'', true) = ''SUPER_ADMIN_BYPASS''
    );
  ', table_name);
END;
$$ LANGUAGE plpgsql;

-- Apply RLS across all tenant-scoped tables (exact PostgreSQL @@map names)
DO $$
DECLARE
  tbl text;
  tenant_tables text[] := ARRAY[
    'branches',
    'users',
    'members',
    'water_logs',
    'recipes',
    'challenges',
    'challenge_participants',
    'trainers',
    'receptionists',
    'admins',
    'workers',
    'plans',
    'subscriptions',
    'payments',
    'attendance',
    'gym_classes',
    'class_schedules',
    'class_bookings',
    'pt_sessions',
    'workout_plans',
    'exercises',
    'workout_logs',
    'diet_plans',
    'meals',
    'diet_logs',
    'progress',
    'progress_photos',
    'goals',
    'equipment',
    'maintenance_logs',
    'products',
    'sales',
    'sale_items',
    'tasks',
    'conversations',
    'messages',
    'notifications',
    'documents',
    'user_achievements',
    'xp_transactions',
    'audit_logs',
    'gym_settings',
    'testimonials',
    'visitor_passes',
    'backups'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    -- Only apply if table exists in the public schema
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = tbl
    ) THEN
      PERFORM enable_tenant_rls(tbl);
    END IF;
  END LOOP;
END;
$$;
