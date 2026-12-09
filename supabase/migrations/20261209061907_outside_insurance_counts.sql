-- A chart's reported outside treatments stay independent of schedule and treatment logs.
CREATE TABLE public.outside_insurance_counts (
  chart_number text NOT NULL CHECK (chart_number <> '' AND chart_number = btrim(chart_number)),
  treatment text NOT NULL CHECK (treatment IN ('shockwave', 'manual')),
  visit_count integer CHECK (visit_count >= 0),
  PRIMARY KEY (chart_number, treatment)
);

ALTER TABLE public.outside_insurance_counts ENABLE ROW LEVEL SECURITY;

-- Match the schedule's shared data access model. Legacy app_users sign-ins use
-- the anon database role and tab permissions are enforced by the app.
REVOKE ALL ON public.outside_insurance_counts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.outside_insurance_counts TO anon, authenticated;
GRANT ALL ON public.outside_insurance_counts TO service_role;

CREATE POLICY outside_insurance_counts_read ON public.outside_insurance_counts
  FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY outside_insurance_counts_add ON public.outside_insurance_counts
  FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY outside_insurance_counts_change ON public.outside_insurance_counts
  FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

NOTIFY pgrst, 'reload schema';
