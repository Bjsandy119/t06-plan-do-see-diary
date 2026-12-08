-- T07 authentication schema, isolated from the original T06 tables.
-- This file creates isolated t07_* objects; the original diary data and policies are preserved.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.t07_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160), start_date date NOT NULL, end_date date NOT NULL,
  priority text NOT NULL CHECK (priority IN ('low','medium','high')) DEFAULT 'medium', success_criteria text NOT NULL DEFAULT '',
  estimated_minutes integer NOT NULL DEFAULT 0 CHECK (estimated_minutes >= 0), status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','paused')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
  CHECK (end_date >= start_date), UNIQUE (id, owner_id)
);
CREATE TABLE IF NOT EXISTS public.t07_plan_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), plan_id uuid NOT NULL, owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision >= 1), snapshot jsonb NOT NULL, saved_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (plan_id, owner_id) REFERENCES public.t07_plans(id, owner_id) ON DELETE CASCADE, UNIQUE(plan_id, revision)
);
CREATE OR REPLACE FUNCTION public.t07_preserve_plan_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF (to_jsonb(OLD) - 'updated_at' - 'version') IS DISTINCT FROM (to_jsonb(NEW) - 'updated_at' - 'version') THEN
    INSERT INTO public.t07_plan_revisions(plan_id, owner_id, revision, snapshot, saved_at)
    VALUES (OLD.id, OLD.owner_id, OLD.version, to_jsonb(OLD), now()) ON CONFLICT (plan_id, revision) DO NOTHING;
    NEW.version := OLD.version + 1; NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS t07_preserve_plan_revision_trigger ON public.t07_plans;
CREATE TRIGGER t07_preserve_plan_revision_trigger BEFORE UPDATE ON public.t07_plans FOR EACH ROW EXECUTE FUNCTION public.t07_preserve_plan_revision();

CREATE TABLE IF NOT EXISTS public.t07_todos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), plan_id uuid NOT NULL, owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200), due_date date, priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high')),
  tags text[] NOT NULL DEFAULT '{}', estimated_minutes integer NOT NULL DEFAULT 0 CHECK (estimated_minutes >= 0), status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','completed')),
  blocked_reason text NOT NULL DEFAULT '', sort_order integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
  FOREIGN KEY (plan_id, owner_id) REFERENCES public.t07_plans(id, owner_id) ON DELETE CASCADE, UNIQUE(id, owner_id)
);
CREATE INDEX IF NOT EXISTS t07_todos_plan_status_due_idx ON public.t07_todos(plan_id, status, due_date) WHERE deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS public.t07_execution_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), todo_id uuid NOT NULL, owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL, ended_at timestamptz NOT NULL, actual_minutes numeric(9,2) NOT NULL CHECK (actual_minutes >= 0),
  blocker_reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), CHECK (ended_at >= started_at),
  FOREIGN KEY (todo_id, owner_id) REFERENCES public.t07_todos(id, owner_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS t07_execution_todo_started_idx ON public.t07_execution_records(todo_id, started_at DESC);
CREATE TABLE IF NOT EXISTS public.t07_completion_records (
  todo_id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  completed_at timestamptz NOT NULL DEFAULT now(), active boolean NOT NULL DEFAULT true, updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (todo_id, owner_id) REFERENCES public.t07_todos(id, owner_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS public.t07_reflections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), plan_id uuid NOT NULL, owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  period_start date NOT NULL, period_end date NOT NULL, reflection text NOT NULL DEFAULT '', improvement text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), CHECK (period_end >= period_start),
  FOREIGN KEY (plan_id, owner_id) REFERENCES public.t07_plans(id, owner_id) ON DELETE CASCADE, UNIQUE(plan_id, period_start, period_end), UNIQUE(id, owner_id)
);
CREATE TABLE IF NOT EXISTS public.t07_plan_improvement_links (
  next_plan_id uuid PRIMARY KEY, source_reflection_id uuid NOT NULL, owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  improvement_text text NOT NULL CHECK (length(trim(improvement_text)) BETWEEN 1 AND 1000), created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (next_plan_id, owner_id) REFERENCES public.t07_plans(id, owner_id) ON DELETE CASCADE,
  FOREIGN KEY (source_reflection_id, owner_id) REFERENCES public.t07_reflections(id, owner_id) ON DELETE CASCADE
);
CREATE OR REPLACE FUNCTION public.t07_touch_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS t07_todos_touch_updated_at ON public.t07_todos;
CREATE TRIGGER t07_todos_touch_updated_at BEFORE UPDATE ON public.t07_todos FOR EACH ROW EXECUTE FUNCTION public.t07_touch_updated_at();
DROP TRIGGER IF EXISTS t07_reflections_touch_updated_at ON public.t07_reflections;
CREATE TRIGGER t07_reflections_touch_updated_at BEFORE UPDATE ON public.t07_reflections FOR EACH ROW EXECUTE FUNCTION public.t07_touch_updated_at();

-- Short-lived Supabase JWTs are server-verified; session_id rows make logout/password change immediately revocable.
CREATE TABLE IF NOT EXISTS public.t07_sessions (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, session_id text NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, session_id)
);
CREATE TABLE IF NOT EXISTS public.t07_revoked_sessions (
  session_id text PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE, revoked_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.t07_migration_claims (
  source_key text PRIMARY KEY CHECK (source_key = 't06-v1'), owner_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(), imported_at timestamptz, record_counts jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE OR REPLACE FUNCTION public.t07_session_is_active()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT auth.uid() IS NOT NULL AND NULLIF(auth.jwt()->>'session_id','') IS NOT NULL
    AND NULLIF(auth.jwt()->>'exp','')::bigint > extract(epoch FROM now())::bigint
    AND EXISTS (SELECT 1 FROM public.t07_sessions s WHERE s.user_id=auth.uid() AND s.session_id=auth.jwt()->>'session_id')
    AND NOT EXISTS (SELECT 1 FROM public.t07_revoked_sessions r WHERE r.user_id=auth.uid() AND r.session_id=auth.jwt()->>'session_id');
$$;
CREATE OR REPLACE FUNCTION public.t07_migration_available()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT auth.uid() IS NOT NULL AND public.t07_session_is_active() AND (
    NOT EXISTS (SELECT 1 FROM public.t07_migration_claims c WHERE c.source_key='t06-v1')
    OR EXISTS (SELECT 1 FROM public.t07_migration_claims c WHERE c.source_key='t06-v1' AND c.owner_id=auth.uid())
  );
$$;
CREATE OR REPLACE FUNCTION public.t07_delete_my_account()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE v_user_id uuid := auth.uid();
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF NOT public.t07_session_is_active() THEN RAISE EXCEPTION 'SESSION_INVALID'; END IF;
  DELETE FROM auth.users WHERE id=v_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.t07_session_is_active() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.t07_migration_available() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.t07_delete_my_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.t07_session_is_active(), public.t07_migration_available(), public.t07_delete_my_account() TO authenticated;

ALTER TABLE public.t07_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t07_plan_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t07_todos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t07_execution_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t07_completion_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t07_reflections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t07_plan_improvement_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t07_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t07_revoked_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t07_migration_claims ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS t07_plans_owner_all ON public.t07_plans;
CREATE POLICY t07_plans_owner_all ON public.t07_plans FOR ALL TO authenticated USING(owner_id=auth.uid() AND public.t07_session_is_active()) WITH CHECK(owner_id=auth.uid() AND public.t07_session_is_active());
DROP POLICY IF EXISTS t07_revisions_owner_read ON public.t07_plan_revisions;
CREATE POLICY t07_revisions_owner_read ON public.t07_plan_revisions FOR SELECT TO authenticated USING(owner_id=auth.uid() AND public.t07_session_is_active());
DROP POLICY IF EXISTS t07_revisions_import_own ON public.t07_plan_revisions;
CREATE POLICY t07_revisions_import_own ON public.t07_plan_revisions FOR INSERT TO authenticated WITH CHECK(owner_id=auth.uid() AND public.t07_session_is_active());
DROP POLICY IF EXISTS t07_todos_owner_all ON public.t07_todos;
CREATE POLICY t07_todos_owner_all ON public.t07_todos FOR ALL TO authenticated USING(owner_id=auth.uid() AND public.t07_session_is_active()) WITH CHECK(owner_id=auth.uid() AND public.t07_session_is_active());
DROP POLICY IF EXISTS t07_execution_owner_all ON public.t07_execution_records;
CREATE POLICY t07_execution_owner_all ON public.t07_execution_records FOR ALL TO authenticated USING(owner_id=auth.uid() AND public.t07_session_is_active()) WITH CHECK(owner_id=auth.uid() AND public.t07_session_is_active());
DROP POLICY IF EXISTS t07_completion_owner_all ON public.t07_completion_records;
CREATE POLICY t07_completion_owner_all ON public.t07_completion_records FOR ALL TO authenticated USING(owner_id=auth.uid() AND public.t07_session_is_active()) WITH CHECK(owner_id=auth.uid() AND public.t07_session_is_active());
DROP POLICY IF EXISTS t07_reflections_owner_all ON public.t07_reflections;
CREATE POLICY t07_reflections_owner_all ON public.t07_reflections FOR ALL TO authenticated USING(owner_id=auth.uid() AND public.t07_session_is_active()) WITH CHECK(owner_id=auth.uid() AND public.t07_session_is_active());
DROP POLICY IF EXISTS t07_links_owner_all ON public.t07_plan_improvement_links;
CREATE POLICY t07_links_owner_all ON public.t07_plan_improvement_links FOR ALL TO authenticated USING(owner_id=auth.uid() AND public.t07_session_is_active()) WITH CHECK(owner_id=auth.uid() AND public.t07_session_is_active());
DROP POLICY IF EXISTS t07_sessions_read_own ON public.t07_sessions;
CREATE POLICY t07_sessions_read_own ON public.t07_sessions FOR SELECT TO authenticated USING(user_id=auth.uid());
DROP POLICY IF EXISTS t07_sessions_insert_current ON public.t07_sessions;
CREATE POLICY t07_sessions_insert_current ON public.t07_sessions FOR INSERT TO authenticated WITH CHECK(user_id=auth.uid() AND session_id=auth.jwt()->>'session_id' AND (auth.jwt()->>'exp')::bigint > extract(epoch FROM now())::bigint AND NOT EXISTS (SELECT 1 FROM public.t07_revoked_sessions r WHERE r.user_id=auth.uid() AND r.session_id=auth.jwt()->>'session_id'));
DROP POLICY IF EXISTS t07_sessions_update_current ON public.t07_sessions;
CREATE POLICY t07_sessions_update_current ON public.t07_sessions FOR UPDATE TO authenticated USING(user_id=auth.uid() AND session_id=auth.jwt()->>'session_id') WITH CHECK(user_id=auth.uid() AND session_id=auth.jwt()->>'session_id');
DROP POLICY IF EXISTS t07_revoked_read_own ON public.t07_revoked_sessions;
CREATE POLICY t07_revoked_read_own ON public.t07_revoked_sessions FOR SELECT TO authenticated USING(user_id=auth.uid());
DROP POLICY IF EXISTS t07_revoked_insert_own ON public.t07_revoked_sessions;
CREATE POLICY t07_revoked_insert_own ON public.t07_revoked_sessions FOR INSERT TO authenticated WITH CHECK(user_id=auth.uid());
DROP POLICY IF EXISTS t07_migration_claim_read_own ON public.t07_migration_claims;
CREATE POLICY t07_migration_claim_read_own ON public.t07_migration_claims FOR SELECT TO authenticated USING(owner_id=auth.uid() AND public.t07_session_is_active());
DROP POLICY IF EXISTS t07_migration_claim_insert_own ON public.t07_migration_claims;
CREATE POLICY t07_migration_claim_insert_own ON public.t07_migration_claims FOR INSERT TO authenticated WITH CHECK(owner_id=auth.uid() AND public.t07_session_is_active());
DROP POLICY IF EXISTS t07_migration_claim_update_own ON public.t07_migration_claims;
CREATE POLICY t07_migration_claim_update_own ON public.t07_migration_claims FOR UPDATE TO authenticated USING(owner_id=auth.uid() AND public.t07_session_is_active()) WITH CHECK(owner_id=auth.uid() AND public.t07_session_is_active());

GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.t07_plans, public.t07_todos, public.t07_execution_records, public.t07_completion_records, public.t07_reflections, public.t07_plan_improvement_links TO authenticated;
GRANT SELECT, INSERT ON TABLE public.t07_plan_revisions TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.t07_sessions TO authenticated;
GRANT SELECT, INSERT ON TABLE public.t07_revoked_sessions TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.t07_migration_claims TO authenticated;

