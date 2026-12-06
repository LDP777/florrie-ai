import { expect, it } from 'vitest';
import { valueReceipt } from '../../src/services/value-receipt.js';

const booking = { id:'a', client_id:'c', booked_via:'booking_page', status:'confirmed',
  price_cents:3000, deposit_paid:true, deposit_cents:600, created_at:'2026-12-01T12:00Z' };
const receipt = (rows, actions=[], fees=[]) => valueReceipt('2026-12',rows,actions,fees);

it('includes the deposit once and excludes cancelled, pending, missed and unrelated manual visits', () => {
  const result = receipt([booking,...['cancelled','pending','no_show'].map(status=>({...booking,status})),
    {...booking,booked_via:'manual'}]);
  expect(result.total_pence).toBe(3000);
  expect(result.parts.deposits_protected_pence).toBe(600);
  expect(result.items).toHaveLength(1);
});
it('matches a successful November offer once and ignores failed reminders', () => {
  const action = {client_id:'c',action_type:'gap_fill_waitlist',created_at:'2026-11-30T12:00Z',outcome:'success'};
  const result = receipt([booking,{...booking,id:'b',ai_booked:true}], [action,{...action,action_type:'rebook_nudge',outcome:'failed'}]);
  expect(result.parts).toMatchObject({gap_fill_pence:3000,ai_pence:3000,rebook_pence:0,online_pence:0});
});
it('keeps collected fees separate, subtracts refunds and excludes refunded deposits', () => {
  const fee = {...booking,policy_fee_payment_intent_id:'pi',policy_fee_amount_cents:2400,
    transactions:[{type:'refund',status:'completed',amount_cents:-400,stripe_payment_intent_id:'pi'}]};
  const result = receipt([fee],[],[fee]);
  expect(result.total_pence).toBe(3000);
  expect(result.parts).toMatchObject({fees_pence:2000,deposits_protected_pence:0});
  expect(receipt([],[],[{...fee,policy_fee_payment_intent_id:null}]).parts.fees_pence).toBe(0);
});
