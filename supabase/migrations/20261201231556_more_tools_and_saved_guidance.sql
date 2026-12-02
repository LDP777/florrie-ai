-- Owner preferences organise navigation only; no automation or feature is paused.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE public.more_tool_preferences (
 beautician_id uuid PRIMARY KEY REFERENCES public.beauticians(id) ON DELETE CASCADE,
 hidden_tools text[] NOT NULL DEFAULT '{}' CHECK (cardinality(hidden_tools) <= 100),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.aftercare_cards (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
 treatment_name text NOT NULL CHECK (length(trim(treatment_name)) BETWEEN 1 AND 200),
 icon text NOT NULL DEFAULT 'sparkles',
 instructions jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(instructions)='array'),
 products jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(products)='array'),
 personal_note text NOT NULL DEFAULT '',
 send_after_hours integer NOT NULL DEFAULT 1 CHECK (send_after_hours BETWEEN 0 AND 720),
 auto_send boolean NOT NULL DEFAULT false CHECK (NOT auto_send),
 rebook_nudge_days integer NOT NULL DEFAULT 28 CHECK (rebook_nudge_days BETWEEN 1 AND 730),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX aftercare_cards_owner_created ON public.aftercare_cards(beautician_id, created_at DESC);
CREATE TABLE public.expense_budgets (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
 category text NOT NULL CHECK (length(trim(category)) BETWEEN 1 AND 80),
 monthly_limit_cents integer NOT NULL CHECK (monthly_limit_cents >= 0),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(beautician_id,category)
);
-- These are legacy staff records, not separate artist accounts or invitations.
CREATE TABLE public.team_members (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
 first_name text NOT NULL CHECK(length(trim(first_name)) BETWEEN 1 AND 120),
 last_name text, email text, phone text, avatar_url text,
 role text NOT NULL DEFAULT 'stylist' CHECK (role IN ('stylist','assistant','admin')),
 can_manage_bookings boolean NOT NULL DEFAULT true,
 can_view_clients boolean NOT NULL DEFAULT true,
 can_manage_treatments boolean NOT NULL DEFAULT false,
 can_view_money boolean NOT NULL DEFAULT false,
 working_hours jsonb,
 price_per_month_cents integer NOT NULL DEFAULT 1500 CHECK (price_per_month_cents >= 0),
 is_active boolean NOT NULL DEFAULT true,
 invited_at timestamptz, accepted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX team_members_owner ON public.team_members(beautician_id);
ALTER TABLE public.more_tool_preferences ENABLE ROW LEVEL SECURITY;
CREATE POLICY more_tool_preferences_owner ON public.more_tool_preferences FOR ALL TO authenticated
 USING (beautician_id IN (SELECT id FROM public.beauticians WHERE auth_id=(SELECT auth.uid())))
 WITH CHECK (beautician_id IN (SELECT id FROM public.beauticians WHERE auth_id=(SELECT auth.uid())));
REVOKE ALL ON public.more_tool_preferences FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.more_tool_preferences TO authenticated;
GRANT ALL ON public.more_tool_preferences TO service_role;
ALTER TABLE public.aftercare_cards ENABLE ROW LEVEL SECURITY;
CREATE POLICY aftercare_cards_owner ON public.aftercare_cards FOR ALL TO authenticated
 USING (beautician_id IN (SELECT id FROM public.beauticians WHERE auth_id=(SELECT auth.uid())))
 WITH CHECK (beautician_id IN (SELECT id FROM public.beauticians WHERE auth_id=(SELECT auth.uid())));
REVOKE ALL ON public.aftercare_cards FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.aftercare_cards TO authenticated;
GRANT ALL ON public.aftercare_cards TO service_role;
ALTER TABLE public.expense_budgets ENABLE ROW LEVEL SECURITY;
CREATE POLICY expense_budgets_owner ON public.expense_budgets FOR ALL TO authenticated
 USING (beautician_id IN (SELECT id FROM public.beauticians WHERE auth_id=(SELECT auth.uid())))
 WITH CHECK (beautician_id IN (SELECT id FROM public.beauticians WHERE auth_id=(SELECT auth.uid())));
REVOKE ALL ON public.expense_budgets FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.expense_budgets TO authenticated;
GRANT ALL ON public.expense_budgets TO service_role;
ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY team_members_owner ON public.team_members FOR ALL TO authenticated
 USING (beautician_id IN (SELECT id FROM public.beauticians WHERE auth_id=(SELECT auth.uid())))
 WITH CHECK (beautician_id IN (SELECT id FROM public.beauticians WHERE auth_id=(SELECT auth.uid())));
REVOKE ALL ON public.team_members FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.team_members TO authenticated;
GRANT ALL ON public.team_members TO service_role;
COMMENT ON TABLE public.aftercare_cards IS 'Private saved care guidance. Not connected to automated sending.';
COMMENT ON TABLE public.more_tool_preferences IS 'Navigation preferences only. Other tools remain accessible and all activity continues.';
COMMENT ON TABLE public.team_members IS 'Legacy staff profiles and rota records only. No login or independent artist sharing is granted.';
-- Keep redemptions safe when two devices use the same reward. The client
-- lock also validates ownership before looking at the points ledger.
CREATE FUNCTION public.check_loyalty_redemption_balance() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE balance bigint;
BEGIN
 IF NEW.points >= 0 THEN RETURN NEW; END IF;
 PERFORM 1 FROM public.clients WHERE id=NEW.client_id AND beautician_id=NEW.beautician_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Client unavailable'; END IF;
 IF EXISTS(SELECT 1 FROM public.loyalty_points WHERE id=NEW.id AND beautician_id=NEW.beautician_id) THEN RETURN NEW; END IF;
 SELECT coalesce(sum(points),0) INTO balance FROM public.loyalty_points WHERE client_id=NEW.client_id AND beautician_id=NEW.beautician_id;
 IF balance+NEW.points < 0 OR NEW.balance_after IS DISTINCT FROM balance+NEW.points THEN RAISE EXCEPTION 'Points changed. Refresh before using this reward.'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.check_loyalty_redemption_balance() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER check_loyalty_redemption_balance BEFORE INSERT ON public.loyalty_points FOR EACH ROW EXECUTE FUNCTION public.check_loyalty_redemption_balance();
NOTIFY pgrst, 'reload schema';
COMMIT;
