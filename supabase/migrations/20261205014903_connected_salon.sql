-- Private associations. The bearer secret is never stored. Linking gives the
-- artist context only. It grants no customer access to records or permissions.
create table public.salon_profile_links (
  id uuid primary key default gen_random_uuid(),
  beautician_id uuid not null references public.beauticians(id) on delete cascade,
  thread_id uuid not null references public.clients(id) on delete cascade,
  client_id uuid references public.clients(id) on delete cascade,
  invite_hash text unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  requested_at timestamptz,
  approved_at timestamptz,
  unique (beautician_id,thread_id),
  check (client_id is null or client_id <> thread_id),
  check ((client_id is null and invite_hash is not null and requested_at is null and approved_at is null)
      or (client_id is not null and invite_hash is null and requested_at is not null))
);
create index salon_profile_thread on public.salon_profile_links(thread_id);
create index salon_profile_client on public.salon_profile_links(client_id);
create unique index salon_profile_approved on public.salon_profile_links(beautician_id,client_id) where approved_at is not null;

-- No visitor IDs, cookies, IP addresses or user agents. Counts are page opens.
create table public.content_link_days (
  campaign_id uuid not null references public.content_campaigns(id) on delete cascade,
  beautician_id uuid not null references public.beauticians(id) on delete cascade,
  day date not null default (now() at time zone 'UTC')::date,
  opens integer not null default 1 check (opens > 0),
  primary key(campaign_id,day)
);
create index content_link_days_owner on public.content_link_days(beautician_id,day);
create table public.content_enquiries (
  beautician_id uuid not null references public.beauticians(id) on delete cascade,
  campaign_id uuid not null references public.content_campaigns(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  message_id uuid not null unique references public.messages(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key(campaign_id,client_id)
);
create index content_enquiries_owner on public.content_enquiries(beautician_id,created_at);
create index content_enquiries_client on public.content_enquiries(client_id);

alter table public.salon_profile_links enable row level security;
alter table public.content_link_days enable row level security;
alter table public.content_enquiries enable row level security;
revoke all on public.salon_profile_links,public.content_link_days,public.content_enquiries from public,anon,authenticated;
grant select,insert,update,delete on public.salon_profile_links,public.content_link_days,public.content_enquiries to service_role;

create function public.record_campaign_open(p_slug text,p_token text) returns void
language sql security invoker set search_path='' as $$
  insert into public.content_link_days(campaign_id,beautician_id)
  select c.id,c.beautician_id from public.content_campaigns c
  join public.beauticians b on b.id=c.beautician_id
  join public.content_posts p on p.id=c.post_id and p.beautician_id=b.id
  where b.booking_slug=p_slug and c.token=p_token and p.deleted_at is null and p.post_type is distinct from 'gallery'
  on conflict (campaign_id,day) do update set opens=public.content_link_days.opens+1;
$$;
revoke all on function public.record_campaign_open(text,text) from public,anon,authenticated;
grant execute on function public.record_campaign_open(text,text) to service_role;

-- One-use claim. Lock both active records and verify the exact email while
-- consuming the token. No access or profile details are returned to the visitor.
create function public.request_salon_profile_link(p_slug text,p_hash text,p_email text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare owner_id uuid; target_id uuid; source_id uuid;
begin
  select id into owner_id from public.beauticians where booking_slug=p_slug;
  if owner_id is null or nullif(btrim(p_email),'') is null then return false; end if;
  select thread_id into source_id from public.salon_profile_links
    where beautician_id=owner_id and invite_hash=p_hash and expires_at>now() and client_id is null;
  if source_id is null then return false; end if;
  begin
    select id into strict target_id from public.clients where beautician_id=owner_id
      and lower(btrim(email))=lower(btrim(p_email)) and blocked_at is null and archived_at is null
      and deleted_at is null and nullif(instagram_id,'') is null for update;
  exception when no_data_found or too_many_rows then return false; end;
  perform id from public.clients where id=source_id and beautician_id=owner_id
    and nullif(instagram_id,'') is not null and blocked_at is null and archived_at is null and deleted_at is null for update;
  if not found then return false; end if;
  update public.salon_profile_links set client_id=target_id,invite_hash=null,requested_at=now(),expires_at=now()+interval '7 days'
    where beautician_id=owner_id and thread_id=source_id and invite_hash=p_hash and expires_at>now() and client_id is null;
  return found;
end $$;
revoke all on function public.request_salon_profile_link(text,text,text) from public,anon,authenticated;
grant execute on function public.request_salon_profile_link(text,text,text) to service_role;

-- Revoke on identity changes, archive, block or anonymisation, even on direct
-- authenticated updates. The trigger cannot be called as a public RPC.
create function public.retire_salon_profile_link() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from public.salon_profile_links where thread_id=old.id or client_id=old.id;
  if new.deleted_at is not null or new.beautician_id is distinct from old.beautician_id then
    delete from public.content_enquiries where client_id=old.id;
  end if;
  return new;
end $$;
revoke all on function public.retire_salon_profile_link() from public,anon,authenticated;
create trigger retire_salon_profile_link after update of email,instagram_id,beautician_id,blocked_at,archived_at,deleted_at on public.clients
for each row when (old.email is distinct from new.email or old.instagram_id is distinct from new.instagram_id
  or old.beautician_id is distinct from new.beautician_id or old.blocked_at is distinct from new.blocked_at
  or old.archived_at is distinct from new.archived_at or old.deleted_at is distinct from new.deleted_at)
execute function public.retire_salon_profile_link();

-- The activity window is UTC calendar days. Payment figures describe the
-- confirmed bookings made in the window. Never count assumed cash as a card
-- receipt or count the same Stripe payment twice.
create function public.campaign_signals(p_owner uuid,p_from date)
returns table(campaign_id uuid, opens bigint, enquiries bigint, deposits bigint, card_pence bigint)
language sql stable security invoker set search_path='' as $$
  with payments as (
    select min(s.campaign_id::text)::uuid campaign_id,t.stripe_payment_intent_id,max(t.amount_cents) amount,bool_or(t.type='deposit') deposit
    from public.content_booking_sources s
    join public.appointments a on a.id=s.appointment_id and a.beautician_id=p_owner
    join public.transactions t on t.appointment_id=a.id and t.beautician_id=p_owner and t.client_id=a.client_id
    where s.beautician_id=p_owner and a.created_at >= (p_from::timestamp at time zone 'UTC')
      and a.status in ('confirmed','in_progress','completed') and t.status='completed'
      and t.type in ('deposit','full_payment','payment','payment_link') and t.amount_cents>0
      and t.stripe_payment_intent_id like 'pi!_%' escape '!'
    group by t.stripe_payment_intent_id
    -- A conflicting reference needs reconciliation and cannot be credited twice.
    having count(distinct s.campaign_id)=1 and min(t.amount_cents)=max(t.amount_cents)
  ), paid as (
    select campaign_id,count(*) filter(where deposit) deposits,sum(amount)::bigint card_pence from payments group by campaign_id
  ), visits as (
    select campaign_id,sum(opens)::bigint opens from public.content_link_days where beautician_id=p_owner and day>=p_from group by campaign_id
  ), enquiries as (
    select campaign_id,count(*) n from public.content_enquiries where beautician_id=p_owner and created_at >= (p_from::timestamp at time zone 'UTC') group by campaign_id
  )
  select c.id,coalesce(v.opens,0),coalesce(e.n,0),coalesce(p.deposits,0),coalesce(p.card_pence,0)
  from public.content_campaigns c left join visits v on v.campaign_id=c.id left join enquiries e on e.campaign_id=c.id
  left join paid p on p.campaign_id=c.id where c.beautician_id=p_owner;
$$;
revoke all on function public.campaign_signals(uuid,date) from public,anon,authenticated;
grant execute on function public.campaign_signals(uuid,date) to service_role;

-- Only surface exceptions. A legacy blank appointment reference with a
-- matching receipt already has a recovery path in the refund handler.
create function public.salon_receipt_checks(p_owner uuid)
returns table(reference text, received timestamptz, pence bigint, issue text, appointment_id uuid, visit_day text)
language sql stable security invoker set search_path='' as $$
  with receipts as (
    select t.stripe_payment_intent_id as ref,max(t.created_at) as received,
      case when min(t.amount_cents)=max(t.amount_cents) then max(t.amount_cents)::bigint end as amount,
      case
        when count(distinct t.appointment_id)>1 or count(distinct t.client_id)>1 or min(t.amount_cents)<>max(t.amount_cents) then 'conflict'
        when bool_or(a.id is null) then 'unlinked'
        when bool_or(a.client_id is distinct from t.client_id or t.client_id is null) then 'client'
        when bool_or(nullif(a.stripe_payment_intent_id,'') is not null and a.stripe_payment_intent_id<>t.stripe_payment_intent_id) then 'reference'
      end as issue,
      case when count(distinct a.id)=1 then min(a.id::text)::uuid end as appointment_id,
      min(to_char(a.starts_at at time zone 'UTC','YYYY-MM-DD')) as visit_day
    from public.transactions t left join public.appointments a on a.id=t.appointment_id and a.beautician_id=p_owner
    where t.beautician_id=p_owner and t.status='completed' and t.type in ('deposit','full_payment')
      and t.stripe_payment_intent_id like 'pi!_%' escape '!' and t.created_at>=now()-interval '30 days'
    group by t.stripe_payment_intent_id
  )
  select right(r.ref,8),r.received,r.amount,r.issue,r.appointment_id,r.visit_day
    from receipts r where r.issue is not null order by r.received desc,r.ref;
$$;
revoke all on function public.salon_receipt_checks(uuid) from public,anon,authenticated;
grant execute on function public.salon_receipt_checks(uuid) to service_role;
