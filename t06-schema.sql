-- T06-only tables. This migration does not alter the existing public.notes table.
-- This project is intentionally anonymous/public; store only public-safe course-task data.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.t06_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  start_date date NOT NULL,
  end_date date NOT NULL,
  priority text NOT NULL CHECK (priority IN ('low','medium','high')) DEFAULT 'medium',
  success_criteria text NOT NULL DEFAULT '',
  estimated_minutes integer NOT NULL DEFAULT 0 CHECK (estimated_minutes >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','paused')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CHECK (end_date >= start_date)
);

CREATE TABLE IF NOT EXISTS public.t06_plan_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES public.t06_plans(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision >= 1),
  snapshot jsonb NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(plan_id, revision)
);

CREATE OR REPLACE FUNCTION public.t06_preserve_plan_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF (to_jsonb(OLD) - 'updated_at' - 'version') IS DISTINCT FROM (to_jsonb(NEW) - 'updated_at' - 'version') THEN
    INSERT INTO public.t06_plan_revisions(plan_id, revision, snapshot, saved_at)
    VALUES (OLD.id, OLD.version, to_jsonb(OLD), now())
    ON CONFLICT (plan_id, revision) DO NOTHING;
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS t06_preserve_plan_revision_trigger ON public.t06_plans;
CREATE TRIGGER t06_preserve_plan_revision_trigger BEFORE UPDATE ON public.t06_plans
FOR EACH ROW EXECUTE FUNCTION public.t06_preserve_plan_revision();

CREATE TABLE IF NOT EXISTS public.t06_todos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES public.t06_plans(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  due_date date,
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high')),
  tags text[] NOT NULL DEFAULT '{}',
  estimated_minutes integer NOT NULL DEFAULT 0 CHECK (estimated_minutes >= 0),
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','completed')),
  blocked_reason text NOT NULL DEFAULT '',
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS t06_todos_plan_status_due_idx ON public.t06_todos(plan_id, status, due_date) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.t06_execution_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  todo_id uuid NOT NULL REFERENCES public.t06_todos(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL,
  ended_at timestamptz NOT NULL,
  actual_minutes numeric(9,2) NOT NULL CHECK (actual_minutes >= 0),
  blocker_reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ended_at >= started_at)
);
CREATE INDEX IF NOT EXISTS t06_execution_todo_started_idx ON public.t06_execution_records(todo_id, started_at DESC);

CREATE TABLE IF NOT EXISTS public.t06_completion_records (
  todo_id uuid PRIMARY KEY REFERENCES public.t06_todos(id) ON DELETE CASCADE,
  completed_at timestamptz NOT NULL DEFAULT now(),
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.t06_reflections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES public.t06_plans(id) ON DELETE CASCADE,
  period_start date NOT NULL,
  period_end date NOT NULL,
  reflection text NOT NULL DEFAULT '',
  improvement text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end >= period_start),
  UNIQUE(plan_id, period_start, period_end)
);

CREATE TABLE IF NOT EXISTS public.t06_plan_improvement_links (
  next_plan_id uuid PRIMARY KEY REFERENCES public.t06_plans(id) ON DELETE CASCADE,
  source_reflection_id uuid NOT NULL REFERENCES public.t06_reflections(id) ON DELETE RESTRICT,
  improvement_text text NOT NULL CHECK (length(trim(improvement_text)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.t06_touch_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END;
$$;
DROP TRIGGER IF EXISTS t06_todos_touch_updated_at ON public.t06_todos;
CREATE TRIGGER t06_todos_touch_updated_at BEFORE UPDATE ON public.t06_todos FOR EACH ROW EXECUTE FUNCTION public.t06_touch_updated_at();
DROP TRIGGER IF EXISTS t06_reflections_touch_updated_at ON public.t06_reflections;
CREATE TRIGGER t06_reflections_touch_updated_at BEFORE UPDATE ON public.t06_reflections FOR EACH ROW EXECUTE FUNCTION public.t06_touch_updated_at();

ALTER TABLE public.t06_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t06_plan_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t06_todos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t06_execution_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t06_completion_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t06_reflections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.t06_plan_improvement_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS t06_plans_public_crud ON public.t06_plans;
CREATE POLICY t06_plans_public_crud ON public.t06_plans FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS t06_plan_revisions_public_read ON public.t06_plan_revisions;
CREATE POLICY t06_plan_revisions_public_read ON public.t06_plan_revisions FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS t06_todos_public_crud ON public.t06_todos;
CREATE POLICY t06_todos_public_crud ON public.t06_todos FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS t06_execution_public_crud ON public.t06_execution_records;
CREATE POLICY t06_execution_public_crud ON public.t06_execution_records FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS t06_completion_public_crud ON public.t06_completion_records;
CREATE POLICY t06_completion_public_crud ON public.t06_completion_records FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS t06_reflections_public_crud ON public.t06_reflections;
CREATE POLICY t06_reflections_public_crud ON public.t06_reflections FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS t06_improvement_public_crud ON public.t06_plan_improvement_links;
CREATE POLICY t06_improvement_public_crud ON public.t06_plan_improvement_links FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.t06_plans, public.t06_todos, public.t06_execution_records, public.t06_completion_records, public.t06_reflections, public.t06_plan_improvement_links TO anon, authenticated;
GRANT SELECT ON TABLE public.t06_plan_revisions TO anon, authenticated;
