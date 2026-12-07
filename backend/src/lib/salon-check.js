import { PATCH_TEST_LEAD_HOURS } from './patch-test-policy.js';
import { patchPreparation, salonWallInstant } from './booking-preparation.js';
import { googleReviewLink } from './google-review-link.mjs';

// Diary times are stored as local wall times in UTC-shaped columns.
function diaryClock(now, zone) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone || 'Europe/London',
    year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' });
  const p = Object.fromEntries(parts.formatToParts(now).map(x => [x.type, x.value]));
  return new Date(Date.UTC(+p.year, +p.month-1, +p.day, +p.hour, +p.minute, +p.second));
}

async function check(query, project) {
  try {
    const result = await query().abortSignal(AbortSignal.timeout(6000));
    return result.error ? null : await project(result);
  } catch { return null; }
}

export function reviewState(b) {
  if (!b) return null;
  if (b.autonomy?.review_request === 'off') return 'off';
  if (!googleReviewLink(b)) return 'link';
  const mode = b.autonomy?.review_request;
  if (!['auto','ask'].includes(mode) || !Number.isFinite(Date.parse(b.autonomy?.review_request_started_at))) return 'start';
  if (b.client_reminder_prefs?.paused === true) return 'paused';
  return mode;
}

// Use the same treatment coverage and waiting rules as Manage my booking.
// Batch by salon. Never fetch form answers, contact details, or signatures.
async function patchStates(db, b, rows, now, detailed) {
  const pending = rows.filter(r => (detailed || r.consultation_responses.length) && r.client_id);
  if (!pending.length || pending.length > 50) return new Map();
  const ids = [...new Set(pending.map(r => r.client_id))];
  const read = async (table, fields, key, values) => {
    if (!values.length) return [];
    if (values.length > 100) throw Error('Too many records');
    const result = await db.from(table).select(fields).eq('beautician_id',b.id)
      .in(key,values).limit(501).abortSignal(AbortSignal.timeout(3500));
    if (result.error || !result.data || result.data.length > 500) throw Error('Incomplete records');
    return result.data;
  };
  const treatmentsFor = r => [...new Set([r.treatment_id,...(r.extra_treatment_ids || [])].filter(Boolean))];
  const [clients, treatments, patches] = await Promise.all([
    read('clients',detailed ? 'id,total_visits,last_visit_at,first_name' : 'id,total_visits,last_visit_at','id',ids),
    read('treatments',detailed ? 'id,name,requires_patch_test' : 'id,requires_patch_test','id',[...new Set(pending.flatMap(treatmentsFor))]),
    read('patch_tests','id,client_id,treatment_id,covered_treatment_ids,parent_appointment_id,appointment_id,status,result,test_date,performed_at','client_id',ids),
  ]);
  const visits = await read('appointments','id,client_id,starts_at,ends_at,status,treatment_id','id',
    [...new Set(patches.map(p=>p.appointment_id).filter(Boolean))]);
  const states = new Map();
  for (const r of pending) {
    const client = clients.find(c=>c.id===r.client_id);
    const menu = treatments.filter(t=>treatmentsFor(r).includes(t.id));
    if (detailed && client && !treatmentsFor(r).length && patches.some(p=>p.appointment_id===r.id && p.client_id===r.client_id)) {
      // This is the patch-test visit itself. It doesn't need a second test.
      states.set(r.id,{state:'test_visit',name:client.first_name});
      continue;
    }
    if (!client || !menu.length || menu.length !== treatmentsFor(r).length) continue;
    const mine = p => p.client_id===r.client_id;
    const patch = patchPreparation({ appointment:{...r, beauticians:b,
      returning_client:client.total_visits>0 || !!client.last_visit_at}, treatments:menu,
      patches:patches.filter(mine), visits:visits.filter(mine), now:now.getTime() });
    // Missing evidence always needs a human check, including unimported history.
    const state = patch.state === 'needed' ? 'check_record' : patch.state;
    states.set(r.id, detailed ? {state,name:client.first_name,service:menu.map(t=>t.name).filter(Boolean).join(' + ')} : state);
  }
  return states;
}

export async function salonCheck(db, owner, now = new Date(), { detailed = false } = {}) {
  const b = await check(() => db.from('beauticians')
    .select('id,patch_test_expiry_months,timezone,google_review_link,google_place_id,autonomy,client_reminder_prefs').eq('id', owner).single(), r => r.data);
  let start;
  try { if (b) start = diaryClock(now, b.timezone); } catch { /* unknown diary window */ }
  const end = start && new Date(start.getTime() + 7 * 86400000);
  // Only the artist's brief needs the review flags. Do not load answers,
  // signatures or the rest of booking_care into the diary summary.
  const formFields = detailed ? 'client_id,status,flag:booking_care->>review_required,reviewed:booking_care->>reviewed_at' : 'status';
  const [visits, costs] = start ? await Promise.all([
    check(() => {
      const query = db.from('appointments')
      .select('id,client_id,treatment_id,extra_treatment_ids,starts_at,confirmation_sent_at,consultation_responses(' + formFields + ')')
      .eq('beautician_id', owner).eq('status','confirmed')
      .eq('consultation_responses.beautician_id', owner)
      .gte('starts_at', start.toISOString()).lt('starts_at', end.toISOString())
      .order('starts_at').limit(501);
      return detailed ? query.in('consultation_responses.status',['pending','completed'])
        : query.eq('consultation_responses.status','pending');
    }, async ({data}) => {
        if (!Array.isArray(data) || data.length > 500) return null;
        const states = new Map();
        // Bound each query, including busy weeks with more than fifty visits.
        for(let i=0;i<data.length;i+=50) {
          const batch = await patchStates(db,b,data.slice(i,i+50),now,detailed).catch(() => new Map());
          for (const [id,state] of batch) states.set(id,state);
        }
        return data.flatMap(row => {
          const responses = row.consultation_responses.filter(f=>!detailed || f.client_id===row.client_id);
          const forms = responses.filter(f => f.status === 'pending').length;
          const confirmation = !row.confirmation_sent_at;
          if (detailed) {
            const match=states.get(row.id);
            const hours=(Date.parse(salonWallInstant(row.starts_at,b.timezone || 'Europe/London'))-now.getTime())/3600000;
            return [{id:row.id,when:row.starts_at.slice(0,16),forms,confirmation,client:row.client_id,
              canArrange:hours>PATCH_TEST_LEAD_HOURS,within72:hours<=72,
              service:match?.service || null, reviewForm:responses.some(f=>f.flag==='true' && !f.reviewed),
              patch:match?.state ?? null,name:match?.name || null}];
          }
          return forms || confirmation ? [{ when: row.starts_at.slice(0,16), forms, confirmation, ...(forms ? { client:row.client_id, patch:states.get(row.id) || null } : {}) }] : [];
        });
      }),
    check(() => db.from('recurring_expenses').select('id', {count:'exact',head:true})
      .eq('beautician_id', owner).eq('active',true).lt('next_due_date', start.toISOString().slice(0,10)),
      r => Number.isInteger(r.count) ? r.count : null),
  ]) : [null, null];
  return { visits, costs, reviews: reviewState(b) };
}
