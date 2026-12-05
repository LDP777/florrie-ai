-- A deleted booking can explain a missing link. Require matching evidence
-- from the live payment event and the same salon's deletion record. Never
-- infer from names, restore a booking or make a claim about refunds.
create or replace function public.salon_card_receipt_issues(p_owner uuid, p_since timestamptz)
returns table(row_index bigint, reference text, received timestamptz, pence bigint, issue text, appointment_id uuid, visit_day text)
language sql stable security invoker set search_path='' as $$
  with receipts as (
    select t.stripe_payment_intent_id as ref,max(t.created_at) as received,
      case when bool_and(t.client_id is not null and t.appointment_id is null)
                  and count(distinct t.client_id)=1 and count(t.amount_cents)=count(*)
           then min(t.client_id::text)::uuid end as former_client,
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
      and t.stripe_payment_intent_id like 'pi!_%' escape '!' and (p_since is null or t.created_at>=p_since)
    group by t.stripe_payment_intent_id
  ), events as (
    select coalesce(e.data#>'{data,object}',e.data) as intent
    from public.stripe_events e
    where e.type='payment_intent.succeeded' and e.beautician_id=p_owner
  ), evidence as (
    select r.ref,min(e.intent#>>'{metadata,appointment_id}') as original_id
    from receipts r join events e on e.intent->>'id'=r.ref
    where r.issue='unlinked' and r.former_client is not null and r.amount>0
    group by r.ref
    having count(distinct e.intent#>>'{metadata,appointment_id}')=1
       and bool_and(coalesce(
         e.intent->>'livemode'='true' and e.intent->>'status'='succeeded'
         and e.intent->>'currency'='gbp' and e.intent->>'amount_received'=r.amount::text
         and e.intent#>>'{metadata,beautician_id}'=p_owner::text
         and e.intent#>>'{metadata,client_id}'=r.former_client::text
         and e.intent#>>'{metadata,appointment_id}' is not null, false))
  ), removed as (
    select r.ref,to_char(d.starts_at at time zone 'Europe/London','YYYY-MM-DD') as visit_day
    from receipts r join evidence e on e.ref=r.ref
    join public.deleted_appointments d on d.id::text=e.original_id
      and d.beautician_id=p_owner and d.client_id=r.former_client
      and (nullif(d.stripe_payment_intent_id,'') is null or d.stripe_payment_intent_id=r.ref)
    where not exists (
      select 1 from public.appointments a where a.beautician_id=p_owner
        and (a.id=d.id or a.stripe_payment_intent_id=r.ref)
    )
  )
  select row_number() over (order by r.received desc,r.ref),right(r.ref,8),r.received,r.amount,
    case when d.ref is not null then 'deleted' else r.issue end,r.appointment_id,coalesce(d.visit_day,r.visit_day)
  from receipts r left join removed d on d.ref=r.ref
  where r.issue is not null order by r.received desc,r.ref;
$$;
revoke all on function public.salon_card_receipt_issues(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.salon_card_receipt_issues(uuid,timestamptz) to service_role;

-- Today shows unresolved issues in its usual window. Ledger retains both lists.
create or replace function public.salon_receipt_checks(p_owner uuid)
returns table(reference text, received timestamptz, pence bigint, issue text, appointment_id uuid, visit_day text)
language sql stable security invoker set search_path='' as $$
  select r.reference,r.received,r.pence,r.issue,r.appointment_id,r.visit_day
  from public.salon_card_receipt_issues(p_owner,now()-interval '30 days') r
  where r.issue <> 'deleted' order by r.row_index;
$$;
revoke all on function public.salon_receipt_checks(uuid) from public,anon,authenticated;
grant execute on function public.salon_receipt_checks(uuid) to service_role;
notify pgrst,'reload schema';
