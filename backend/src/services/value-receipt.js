// Booking value and money collected answer different questions. Never add them.
export function valueReceipt(month, bookings, actions, fees) {
  const parts = { gap_fill_pence: 0, rebook_pence: 0, online_pence: 0, ai_pence: 0,
    deposits_protected_pence: 0, fees_pence: 0 };
  const items = [];
  const counts = { deposits: 0, gap_fill: 0, rebook: 0, credited_appointments: 0 };
  const available = actions.filter(a => a.outcome === 'success' && a.client_id)
    .sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const a of [...bookings].sort((a,b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
    if (!['confirmed','completed','in_progress'].includes(a.status) || !(a.price_cents > 0)) continue;
    const index = available.findIndex(x => {
      const hours = (Date.parse(a.created_at) - Date.parse(x.created_at)) / 3600000;
      return x.client_id === a.client_id && hours >= 0 && hours <= (x.action_type === 'rebook_nudge' ? 168 : 48);
    });
    const action = index < 0 ? null : available.splice(index,1)[0];
    const reason = action ? (action.action_type === 'rebook_nudge' ? 'rebook' : 'gap_fill')
      : a.ai_booked ? 'ai' : a.booked_via === 'booking_page' ? 'online' : null;
    if (!reason) continue;
    const refunds = (a.transactions || []).filter(t => t.type === 'refund' && t.status === 'completed');
    const deposit = a.payment_type !== 'full' && a.deposit_paid && a.deposit_status !== 'refunded' && !refunds.length ? a.deposit_cents || 0 : 0;
    parts.deposits_protected_pence += deposit;
    if (deposit) counts.deposits++;
    parts[reason + '_pence'] += a.price_cents;
    counts[reason] = (counts[reason] || 0) + 1;
    items.push(item(a, reason, a.price_cents, deposit));
  }
  counts.credited_appointments = items.length;
  const total_pence = items.reduce((sum,i) => sum + i.amount_pence, 0);
  for (const a of fees) {
    if (!a.policy_fee_payment_intent_id || !(a.policy_fee_amount_cents > 0)) continue;
    const refunded = (a.transactions || []).filter(t => t.type === 'refund' && t.status === 'completed'
      && (!t.stripe_payment_intent_id || t.stripe_payment_intent_id === a.policy_fee_payment_intent_id))
      .reduce((sum,t) => sum + Math.abs(t.amount_cents),0);
    const net = a.policy_fee_amount_cents - refunded;
    if (net > 0) {
      parts.fees_pence += net;
      items.push(item(a,'fee',net,0));
    }
  }
  return { month, total_pence, parts, counts, items: items.sort((a,b) => b.amount_pence - a.amount_pence) };
}

function item(a, reason, amount_pence, deposit_pence) {
  const client = [a.clients?.first_name, a.clients?.last_name?.slice(0,1)].filter(Boolean).join(' ');
  return { appointment_id:a.id, client:client || 'A client', treatment:a.treatments?.name || 'Appointment',
    reason, amount_pence, deposit_pence, booked_at:a.created_at,
    appt_at:reason === 'fee' ? a.policy_fee_charged_at : a.starts_at };
}
