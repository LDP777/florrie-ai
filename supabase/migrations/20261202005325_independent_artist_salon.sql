-- Independent businesses share physical resources through a service-only API.
-- No existing client, appointment, money or connection policy is widened.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE public.salon_workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  address text NOT NULL DEFAULT '' CHECK (length(address) <= 500),
  timezone text NOT NULL DEFAULT 'Europe/London',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.salon_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL REFERENCES public.salon_workspaces(id) ON DELETE CASCADE,
  beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 80),
  share_busy boolean NOT NULL DEFAULT false,
  invitation_email text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','left','revoked')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  UNIQUE(salon_id, beautician_id),
  UNIQUE(salon_id, id)
);
CREATE TABLE public.salon_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL REFERENCES public.salon_workspaces(id) ON DELETE CASCADE,
  invitee_email text NOT NULL CHECK (length(invitee_email) BETWEEN 3 AND 254 AND invitee_email=lower(btrim(invitee_email))),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  scope text NOT NULL DEFAULT 'availability_and_resources' CHECK (scope='availability_and_resources'),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  accepted_at timestamptz,
  accepted_by uuid REFERENCES public.beauticians(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.salon_resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL REFERENCES public.salon_workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  kind text NOT NULL DEFAULT 'room' CHECK (kind IN ('room','chair','other')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(salon_id,id)
);
CREATE UNIQUE INDEX salon_resource_names ON public.salon_resources(salon_id,lower(name));
CREATE TABLE public.salon_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id uuid NOT NULL REFERENCES public.salon_workspaces(id) ON DELETE CASCADE,
  resource_id uuid NOT NULL,
  member_id uuid NOT NULL,
  beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
  request_key uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '24 hours'),
  FOREIGN KEY(salon_id,resource_id) REFERENCES public.salon_resources(salon_id,id) ON DELETE CASCADE,
  FOREIGN KEY(salon_id,member_id) REFERENCES public.salon_memberships(salon_id,id) ON DELETE CASCADE,
  UNIQUE(beautician_id,request_key),
  CONSTRAINT salon_resource_no_overlap EXCLUDE USING gist (
    resource_id WITH =, tstzrange(starts_at,ends_at,'[)') WITH &&
  ) WHERE (status='reserved')
);
CREATE INDEX salon_memberships_actor ON public.salon_memberships(beautician_id,salon_id);
CREATE INDEX salon_invitations_salon ON public.salon_invitations(salon_id,created_at);
CREATE INDEX salon_reservations_salon_time ON public.salon_reservations(salon_id,starts_at);
CREATE INDEX salon_reservations_member ON public.salon_reservations(member_id);
CREATE INDEX salon_workspaces_owner ON public.salon_workspaces(owner_beautician_id);

ALTER TABLE public.salon_workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.salon_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.salon_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.salon_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.salon_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.salon_workspaces,public.salon_memberships,public.salon_invitations,public.salon_resources,public.salon_reservations FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.salon_workspaces,public.salon_memberships,public.salon_invitations,public.salon_resources,public.salon_reservations TO service_role;

-- The API obtains p_actor from requireAuth, never from a request body. Every
-- operation rechecks membership in this transaction. The workspace row lock
-- serialises membership changes with reservations; the exclusion constraint
-- also protects against concurrent/direct service-role inserts.
CREATE FUNCTION public.salon_workspace_command(p_actor uuid,p_operation text,p_salon uuid DEFAULT NULL,p_input jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  w public.salon_workspaces;
  m public.salon_memberships;
  i public.salon_invitations;
  r public.salon_resources;
  booking public.salon_reservations;
  target public.salon_memberships;
  from_at timestamptz;
  to_at timestamptz;
  start_at timestamptz;
  end_at timestamptz;
  actor_timezone text;
  result jsonb;
  owner boolean;
BEGIN
  -- Lock the profile so an account-deletion freeze and a new workspace cannot
  -- pass each other. Deletion takes the same lock before scanning memberships.
  SELECT coalesce(b.timezone,'Europe/London') INTO actor_timezone FROM public.beauticians b
    WHERE b.id=p_actor AND b.owner_access_approved IS TRUE FOR KEY SHARE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.beautician_id=p_actor) THEN
    RAISE EXCEPTION 'SALON_ACCESS_DENIED' USING ERRCODE='42501';
  END IF;

  IF p_operation='list' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'address',s.address,'timezone',s.timezone,
      'is_owner',s.owner_beautician_id=p_actor,'display_name',sm.display_name,'share_busy',sm.share_busy) ORDER BY s.created_at),'[]'::jsonb)
      INTO result FROM public.salon_workspaces s JOIN public.salon_memberships sm ON sm.salon_id=s.id
      WHERE sm.beautician_id=p_actor AND sm.status='active' AND s.status='active';
    RETURN jsonb_build_object('salons',result);
  END IF;

  IF p_operation='create' THEN
    IF (SELECT count(*) FROM public.salon_workspaces WHERE owner_beautician_id=p_actor AND status='active') >= 10 THEN
      RAISE EXCEPTION 'SALON_LIMIT' USING ERRCODE='22023';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=actor_timezone) THEN actor_timezone:='Europe/London'; END IF;
    INSERT INTO public.salon_workspaces(owner_beautician_id,name,address,timezone)
      VALUES(p_actor,btrim(p_input->>'name'),coalesce(btrim(p_input->>'address'),''),actor_timezone) RETURNING * INTO w;
    INSERT INTO public.salon_memberships(salon_id,beautician_id,display_name,share_busy)
      VALUES(w.id,p_actor,btrim(p_input->>'display_name'),coalesce((p_input->>'share_busy')::boolean,false));
    RETURN jsonb_build_object('salon',jsonb_build_object('id',w.id,'name',w.name,'timezone',w.timezone));
  END IF;

  IF p_operation IN ('preview_invite','accept_invite') THEN
    -- Find the salon first so all mutations lock workspace before invitation.
    SELECT * INTO i FROM public.salon_invitations WHERE token_hash=p_input->>'token_hash';
    IF NOT FOUND THEN RAISE EXCEPTION 'SALON_INVITE_INVALID' USING ERRCODE='P0001'; END IF;
    SELECT * INTO w FROM public.salon_workspaces WHERE id=i.salon_id AND status='active' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SALON_INVITE_INVALID' USING ERRCODE='P0001'; END IF;
    SELECT * INTO i FROM public.salon_invitations WHERE id=i.id FOR UPDATE;
    IF i.revoked_at IS NOT NULL OR i.accepted_at IS NOT NULL OR i.expires_at<=now()
      OR i.scope<>'availability_and_resources' OR i.invitee_email IS DISTINCT FROM lower(btrim(p_input->>'verified_email')) THEN
      RAISE EXCEPTION 'SALON_INVITE_INVALID' USING ERRCODE='P0001';
    END IF;
    IF p_operation='preview_invite' THEN
      RETURN jsonb_build_object('invitation',jsonb_build_object('salon_id',w.id,'salon_name',w.name,'address',w.address,
        'timezone',w.timezone,'expires_at',i.expires_at,'scope',i.scope));
    END IF;
    IF p_input->>'accept_scope' IS DISTINCT FROM 'availability_and_resources' THEN
      RAISE EXCEPTION 'SALON_CONSENT_REQUIRED' USING ERRCODE='22023';
    END IF;
    IF EXISTS(SELECT 1 FROM public.salon_memberships WHERE salon_id=w.id AND beautician_id=p_actor AND status='active') THEN
      RAISE EXCEPTION 'SALON_ALREADY_MEMBER' USING ERRCODE='23505';
    END IF;
    IF (SELECT count(*) FROM public.salon_memberships WHERE salon_id=w.id AND status='active')>=50 THEN
      RAISE EXCEPTION 'SALON_LIMIT' USING ERRCODE='22023';
    END IF;
    INSERT INTO public.salon_memberships(salon_id,beautician_id,display_name,share_busy,invitation_email)
      VALUES(w.id,p_actor,btrim(p_input->>'display_name'),coalesce((p_input->>'share_busy')::boolean,false),i.invitee_email)
      ON CONFLICT(salon_id,beautician_id) DO UPDATE SET display_name=EXCLUDED.display_name,
        share_busy=EXCLUDED.share_busy,invitation_email=EXCLUDED.invitation_email,status='active',joined_at=now(),ended_at=NULL;
    UPDATE public.salon_invitations SET accepted_at=now(),accepted_by=p_actor WHERE id=i.id;
    RETURN jsonb_build_object('salon_id',w.id);
  END IF;

  SELECT * INTO w FROM public.salon_workspaces WHERE id=p_salon AND status='active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SALON_NOT_FOUND' USING ERRCODE='42501'; END IF;
  SELECT * INTO m FROM public.salon_memberships WHERE salon_id=w.id AND beautician_id=p_actor AND status='active';
  IF NOT FOUND THEN RAISE EXCEPTION 'SALON_ACCESS_DENIED' USING ERRCODE='42501'; END IF;
  owner:=w.owner_beautician_id=p_actor;

  IF p_operation IN ('edit','invite','revoke_invite','resource_create','resource_edit','revoke_member','close') AND NOT owner THEN
    RAISE EXCEPTION 'SALON_OWNER_REQUIRED' USING ERRCODE='42501';
  END IF;

  IF p_operation='snapshot' THEN
    from_at:=(p_input->>'from_date')::date::timestamp AT TIME ZONE w.timezone;
    to_at:=(p_input->>'to_date')::date::timestamp AT TIME ZONE w.timezone;
    IF from_at IS NULL OR to_at IS NULL OR to_at<=from_at OR to_at>from_at+interval '15 days' THEN
      RAISE EXCEPTION 'SALON_DATE_RANGE' USING ERRCODE='22023';
    END IF;
    SELECT jsonb_build_object(
      'salon',jsonb_build_object('id',w.id,'name',w.name,'address',w.address,'timezone',w.timezone,'is_owner',owner),
      'membership',jsonb_build_object('id',m.id,'display_name',m.display_name,'share_busy',m.share_busy),
      'members',coalesce((SELECT jsonb_agg(jsonb_build_object('id',sm.id,'display_name',sm.display_name,'share_busy',sm.share_busy,
        'is_you',sm.beautician_id=p_actor,'is_owner',sm.beautician_id=w.owner_beautician_id) ORDER BY sm.joined_at)
        FROM public.salon_memberships sm WHERE sm.salon_id=w.id AND sm.status='active'),'[]'::jsonb),
      'resources',coalesce((SELECT jsonb_agg(jsonb_build_object('id',sr.id,'name',sr.name,'kind',sr.kind,'active',sr.active) ORDER BY sr.created_at)
        FROM public.salon_resources sr WHERE sr.salon_id=w.id),'[]'::jsonb),
      'reservations',coalesce((SELECT jsonb_agg(jsonb_build_object('id',sb.id,'resource_id',sb.resource_id,'member_id',sb.member_id,
        'display_name',sm.display_name,'starts_at',to_char(sb.starts_at AT TIME ZONE w.timezone,'YYYY-MM-DD"T"HH24:MI:SS'),
        'ends_at',to_char(sb.ends_at AT TIME ZONE w.timezone,'YYYY-MM-DD"T"HH24:MI:SS'),'is_you',sb.beautician_id=p_actor,
        'can_cancel',owner OR sb.beautician_id=p_actor) ORDER BY sb.starts_at)
        FROM public.salon_reservations sb JOIN public.salon_memberships sm ON sm.id=sb.member_id
        WHERE sb.salon_id=w.id AND sb.status='reserved' AND sb.starts_at<to_at AND sb.ends_at>from_at),'[]'::jsonb),
      -- Appointments use salon wall time parked in UTC. Convert through each
      -- artist's timezone before showing times in the shared physical salon.
      'busy',coalesce((SELECT jsonb_agg(jsonb_build_object('member_id',busy.member_id,
        'starts_at',to_char(busy.starts_at AT TIME ZONE w.timezone,'YYYY-MM-DD"T"HH24:MI:SS'),
        'ends_at',to_char(busy.ends_at AT TIME ZONE w.timezone,'YYYY-MM-DD"T"HH24:MI:SS')) ORDER BY busy.starts_at)
        FROM (SELECT sm.id member_id,
          a.starts_at AT TIME ZONE 'UTC' AT TIME ZONE coalesce(b.timezone,'Europe/London') starts_at,
          a.ends_at AT TIME ZONE 'UTC' AT TIME ZONE coalesce(b.timezone,'Europe/London') ends_at
          FROM public.salon_memberships sm JOIN public.beauticians b ON b.id=sm.beautician_id
          JOIN public.appointments a ON a.beautician_id=sm.beautician_id
          WHERE sm.salon_id=w.id AND sm.status='active' AND sm.share_busy
            AND a.status IN ('pending','confirmed','in_progress','completed','no_show')
            AND (a.starts_at AT TIME ZONE 'UTC' AT TIME ZONE coalesce(b.timezone,'Europe/London'))<to_at
            AND (a.ends_at AT TIME ZONE 'UTC' AT TIME ZONE coalesce(b.timezone,'Europe/London'))>from_at
        ) busy),'[]'::jsonb),
      'invitations',CASE WHEN owner THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',si.id,'invitee_email',si.invitee_email,
        'expires_at',si.expires_at,'created_at',si.created_at) ORDER BY si.created_at)
        FROM public.salon_invitations si WHERE si.salon_id=w.id AND si.accepted_at IS NULL AND si.revoked_at IS NULL AND si.expires_at>now()),'[]'::jsonb) ELSE '[]'::jsonb END
    ) INTO result;
    RETURN result;
  ELSIF p_operation='edit' THEN
    UPDATE public.salon_workspaces SET name=btrim(p_input->>'name'),address=coalesce(btrim(p_input->>'address'),'') WHERE id=w.id;
  ELSIF p_operation='sharing' THEN
    UPDATE public.salon_memberships SET display_name=btrim(p_input->>'display_name'),share_busy=(p_input->>'share_busy')::boolean WHERE id=m.id;
  ELSIF p_operation='invite' THEN
    IF (SELECT count(*) FROM public.salon_invitations WHERE salon_id=w.id AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now())>=100 THEN
      RAISE EXCEPTION 'SALON_LIMIT' USING ERRCODE='22023';
    END IF;
    -- A replacement link invalidates any older pending link for that email.
    UPDATE public.salon_invitations SET revoked_at=now() WHERE salon_id=w.id AND invitee_email=lower(btrim(p_input->>'invitee_email')) AND accepted_at IS NULL AND revoked_at IS NULL;
    INSERT INTO public.salon_invitations(salon_id,invitee_email,token_hash) VALUES(w.id,lower(btrim(p_input->>'invitee_email')),p_input->>'token_hash') RETURNING * INTO i;
    RETURN jsonb_build_object('invitation',jsonb_build_object('id',i.id,'invitee_email',i.invitee_email,'expires_at',i.expires_at));
  ELSIF p_operation='revoke_invite' THEN
    UPDATE public.salon_invitations SET revoked_at=now() WHERE salon_id=w.id AND id=(p_input->>'invitation_id')::uuid AND accepted_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'SALON_INVITE_INVALID' USING ERRCODE='P0001'; END IF;
  ELSIF p_operation='resource_create' THEN
    INSERT INTO public.salon_resources(salon_id,name,kind) VALUES(w.id,btrim(p_input->>'name'),p_input->>'kind') RETURNING * INTO r;
    RETURN jsonb_build_object('resource',jsonb_build_object('id',r.id,'name',r.name,'kind',r.kind,'active',r.active));
  ELSIF p_operation='resource_edit' THEN
    SELECT * INTO r FROM public.salon_resources WHERE salon_id=w.id AND id=(p_input->>'resource_id')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'SALON_RESOURCE_NOT_FOUND' USING ERRCODE='22023'; END IF;
    IF (p_input->>'active')::boolean IS FALSE AND EXISTS(SELECT 1 FROM public.salon_reservations WHERE resource_id=r.id AND status='reserved' AND ends_at>now()) THEN
      RAISE EXCEPTION 'SALON_RESOURCE_IN_USE' USING ERRCODE='P0001';
    END IF;
    UPDATE public.salon_resources SET name=btrim(p_input->>'name'),kind=p_input->>'kind',active=(p_input->>'active')::boolean WHERE id=r.id;
  ELSIF p_operation='reserve' THEN
    SELECT * INTO r FROM public.salon_resources WHERE salon_id=w.id AND id=(p_input->>'resource_id')::uuid AND active;
    IF NOT FOUND THEN RAISE EXCEPTION 'SALON_RESOURCE_NOT_FOUND' USING ERRCODE='22023'; END IF;
    start_at:=(p_input->>'starts_at')::timestamp AT TIME ZONE w.timezone;
    end_at:=(p_input->>'ends_at')::timestamp AT TIME ZONE w.timezone;
    IF start_at IS NULL OR end_at IS NULL OR end_at<=start_at OR end_at>start_at+interval '24 hours'
      OR start_at>now()+interval '2 years'
      OR (start_at AT TIME ZONE w.timezone)<>(p_input->>'starts_at')::timestamp
      OR (end_at AT TIME ZONE w.timezone)<>(p_input->>'ends_at')::timestamp THEN
      RAISE EXCEPTION 'SALON_RESERVATION_TIME' USING ERRCODE='22023';
    END IF;
    SELECT * INTO booking FROM public.salon_reservations WHERE beautician_id=p_actor AND request_key=(p_input->>'request_key')::uuid;
    IF FOUND THEN
      IF booking.salon_id<>w.id OR booking.resource_id<>r.id OR booking.starts_at<>start_at OR booking.ends_at<>end_at OR booking.status<>'reserved' THEN
        RAISE EXCEPTION 'SALON_REQUEST_CHANGED' USING ERRCODE='P0001';
      END IF;
      RETURN jsonb_build_object('reservation_id',booking.id);
    END IF;
    IF start_at<now()-interval '5 minutes' THEN RAISE EXCEPTION 'SALON_RESERVATION_PAST' USING ERRCODE='22023'; END IF;
    INSERT INTO public.salon_reservations(salon_id,resource_id,member_id,beautician_id,request_key,starts_at,ends_at)
      VALUES(w.id,r.id,m.id,p_actor,(p_input->>'request_key')::uuid,start_at,end_at) RETURNING * INTO booking;
    RETURN jsonb_build_object('reservation_id',booking.id);
  ELSIF p_operation='cancel' THEN
    UPDATE public.salon_reservations SET status='cancelled',cancelled_at=now() WHERE salon_id=w.id AND id=(p_input->>'reservation_id')::uuid AND (beautician_id=p_actor OR owner);
    IF NOT FOUND THEN RAISE EXCEPTION 'SALON_ACCESS_DENIED' USING ERRCODE='42501'; END IF;
  ELSIF p_operation IN ('leave','revoke_member') THEN
    IF p_operation='leave' THEN target:=m;
    ELSE SELECT * INTO target FROM public.salon_memberships WHERE salon_id=w.id AND id=(p_input->>'member_id')::uuid AND status='active';
      IF NOT FOUND THEN RAISE EXCEPTION 'SALON_MEMBER_NOT_FOUND' USING ERRCODE='22023'; END IF;
    END IF;
    IF target.beautician_id=w.owner_beautician_id THEN RAISE EXCEPTION 'SALON_OWNER_CLOSE_REQUIRED' USING ERRCODE='22023'; END IF;
    UPDATE public.salon_invitations SET revoked_at=now() WHERE salon_id=w.id AND invitee_email=target.invitation_email AND accepted_at IS NULL;
    UPDATE public.salon_memberships SET status=CASE WHEN p_operation='leave' THEN 'left' ELSE 'revoked' END,share_busy=false,ended_at=now() WHERE id=target.id;
    UPDATE public.salon_reservations SET status='cancelled',cancelled_at=now() WHERE member_id=target.id AND status='reserved' AND ends_at>now();
  ELSIF p_operation='close' THEN
    UPDATE public.salon_workspaces SET status='closed' WHERE id=w.id;
    UPDATE public.salon_memberships SET status='revoked',share_busy=false,ended_at=now() WHERE salon_id=w.id;
    UPDATE public.salon_invitations SET revoked_at=now() WHERE salon_id=w.id AND accepted_at IS NULL;
    UPDATE public.salon_reservations SET status='cancelled',cancelled_at=now() WHERE salon_id=w.id AND status='reserved' AND ends_at>now();
  ELSE RAISE EXCEPTION 'SALON_OPERATION_INVALID' USING ERRCODE='22023';
  END IF;
  RETURN jsonb_build_object('success',true);
END;
$$;
REVOKE ALL ON FUNCTION public.salon_workspace_command(uuid,text,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.salon_workspace_command(uuid,text,uuid,jsonb) TO service_role;

-- Freeze sharing as soon as deletion is requested, including while external
-- provider cleanup is pending. The existing deletion path remains unchanged.
CREATE FUNCTION public.freeze_deleted_salon_memberships() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  PERFORM 1 FROM public.beauticians WHERE id=NEW.beautician_id FOR UPDATE;
  PERFORM 1 FROM public.salon_workspaces w WHERE w.owner_beautician_id=NEW.beautician_id
    OR EXISTS(SELECT 1 FROM public.salon_memberships m WHERE m.salon_id=w.id AND m.beautician_id=NEW.beautician_id)
    ORDER BY w.id FOR UPDATE;
  DELETE FROM public.salon_invitations WHERE accepted_by=NEW.beautician_id
    OR invitee_email IN (SELECT invitation_email FROM public.salon_memberships WHERE beautician_id=NEW.beautician_id)
    OR invitee_email IN (SELECT lower(email) FROM public.beauticians WHERE id=NEW.beautician_id);
  UPDATE public.salon_workspaces SET status='closed' WHERE owner_beautician_id=NEW.beautician_id;
  UPDATE public.salon_memberships SET status='revoked',share_busy=false,ended_at=now()
    WHERE beautician_id=NEW.beautician_id OR salon_id IN (SELECT id FROM public.salon_workspaces WHERE owner_beautician_id=NEW.beautician_id);
  UPDATE public.salon_invitations SET revoked_at=now() WHERE accepted_at IS NULL
    AND salon_id IN (SELECT id FROM public.salon_workspaces WHERE owner_beautician_id=NEW.beautician_id);
  UPDATE public.salon_reservations SET status='cancelled',cancelled_at=now()
    WHERE status='reserved' AND ends_at>now() AND (beautician_id=NEW.beautician_id
      OR salon_id IN (SELECT id FROM public.salon_workspaces WHERE owner_beautician_id=NEW.beautician_id));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.freeze_deleted_salon_memberships() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.freeze_deleted_salon_memberships() TO service_role;
CREATE TRIGGER freeze_deleted_salon_memberships AFTER INSERT ON public.account_deletions
  FOR EACH ROW EXECUTE FUNCTION public.freeze_deleted_salon_memberships();
