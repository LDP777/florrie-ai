-- One read-only comparison for the recent brief and full Ledger history.
-- Sort on the complete reference internally. Only its suffix leaves the database.
create function public.salon_card_receipt_issues(p_owner uuid, p_since timestamptz)
returns table(row_index bigint, reference text, received timestamptz, pence bigint, issue text, appointment_id uuid, visit_day text)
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
      and t.stripe_payment_intent_id like 'pi!_%' escape '!' and (p_since is null or t.created_at>=p_since)
    group by t.stripe_payment_intent_id
  )
  select row_number() over (order by r.received desc,r.ref),right(r.ref,8),r.received,r.amount,r.issue,r.appointment_id,r.visit_day
    from receipts r where r.issue is not null order by r.received desc,r.ref;
$$;
revoke all on function public.salon_card_receipt_issues(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.salon_card_receipt_issues(uuid,timestamptz) to service_role;

-- Keep the original rolling window and response for Today and installed apps.
create or replace function public.salon_receipt_checks(p_owner uuid)
returns table(reference text, received timestamptz, pence bigint, issue text, appointment_id uuid, visit_day text)
language sql stable security invoker set search_path='' as $$
  select r.reference,r.received,r.pence,r.issue,r.appointment_id,r.visit_day
  from public.salon_card_receipt_issues(p_owner,now()-interval '30 days') r
  order by r.row_index;
$$;
revoke all on function public.salon_receipt_checks(uuid) from public,anon,authenticated;
grant execute on function public.salon_receipt_checks(uuid) to service_role;
notify pgrst,'reload schema';
