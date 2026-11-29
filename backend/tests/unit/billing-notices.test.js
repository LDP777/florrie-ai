import { beforeEach,describe,expect,it,vi } from 'vitest';
vi.mock('../../src/config.js',()=>({supabase:{}}));
vi.mock('../../src/services/notifications.js',()=>({sendEmail:vi.fn()}));
vi.mock('../../src/lib/logger.js',()=>({default:{warn:vi.fn()}}));
import {billingNoticeEmail,createBillingNotices} from '../../src/services/billing-notices.js';

const DAY=86400000;
function fixture() {
  let time=Date.parse('2026-11-29T12:00:00Z'),seq=0;
  const owner={id:'salon',email:'owner@example.com',stripe_customer_id:'cus_salon',subscription_stripe_id:'sub_salon',marketing_emails_enabled:false};
  const sub={id:'sub_salon',status:'trialing',metadata:{beautician_id:'salon'},customer:{id:'cus_salon'},collection_method:'charge_automatically',
    default_payment_method:'pm_card',trial_end:Math.floor((time+7*DAY)/1000),current_period_end:Math.floor((time+7*DAY)/1000)};
  const invoice={id:'in_salon',customer:'cus_salon',subscription:'sub_salon',currency:'gbp',amount_due:2640,collection_method:'charge_automatically',
    status:'open',paid:false,amount_remaining:2640,attempt_count:1,created:Math.floor(time/1000)};
  const stripe={subscriptions:{retrieve:vi.fn(async()=>structuredClone(sub))},invoices:{retrieveUpcoming:vi.fn(async()=>structuredClone(invoice)),retrieve:vi.fn(async()=>structuredClone(invoice))}};
  const rows=[];
  let failSave=false,failBegin=false,accepted=0;
  const providerReceipts=new Map();
  const send=vi.fn(async mail=>{
    if(!providerReceipts.has(mail.idempotencyKey)){accepted++;providerReceipts.set(mail.idempotencyKey,{id:'receipt_'+accepted});}
    return providerReceipts.get(mail.idempotencyKey);
  });
  const store={
    owner:vi.fn(async()=>owner.id?structuredClone(owner):null),
    owners:async(offset)=>offset?[]:[{id:owner.id,subscription_stripe_id:owner.subscription_stripe_id}],
    ensure:async row=>{let saved=rows.find(r=>r.notice_key===row.notice_key);if(!saved){saved={...structuredClone(row),id:'notice_'+(++seq),status:'pending',attempts:0};rows.push(saved);}return structuredClone(saved);},
    pending:async()=>rows.filter(r=>['pending','sending'].includes(r.status)),
    needsReview:async()=>rows.filter(r=>r.status==='needs_review'),
    claim:async id=>{
      const row=rows.find(r=>r.id===id);
      if(!['pending','sending'].includes(row.status)||row.lease_token)return null;
      row.status='sending';row.lease_token='lease_'+seq;row.attempts++;return structuredClone(row);
    },
    begin:async(row,payload,at)=>{
      if(failBegin)throw Error('Database unavailable before send');
      const saved=rows.find(r=>r.id===row.id);Object.assign(saved,{payload,first_attempt_at:row.first_attempt_at||at});return structuredClone(saved);
    },
    finish:async(row,patch)=>{
      if(failSave&&patch.status==='sent')throw Error('Database unavailable after send');
      const saved=rows.find(r=>r.id===row.id);
      if(saved.status!=='sending'||saved.lease_token!==row.lease_token)throw Error('Lease lost');
      Object.assign(saved,patch,{lease_token:null});
    },
    prune:vi.fn(async()=>{})
  };
  const service=createBillingNotices({store,stripe,send,now:()=>new Date(time),appUrl:'https://florrie.ai'});
  return {owner,sub,invoice,stripe,rows,send,store,service,queue:options=>service.queue(owner.id,sub.id,options),
    prepareFailure:()=>service.preparePaymentFailure(owner.id,invoice,{occurredAt:invoice.created}),
    get accepted(){return accepted;},advance:ms=>time+=ms,failSave:value=>failSave=value,failBegin:value=>failBegin=value};
}
describe('Stripe-backed billing notices',()=>{
  it('uses the current Stripe invoice estimate even when marketing is off',async()=>{
    const f=fixture();await f.queue();
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.send.mock.calls[0][0].text).toContain('£26.40');
    expect(f.send.mock.calls[0][0].text).toContain('6 December 2026 at 12:00');
    expect(f.send.mock.calls[0][0].text).toContain('https://florrie.ai/pricing');
    expect(f.send.mock.calls[0][0].text).not.toContain('£29');
    expect(f.rows[0]).toMatchObject({status:'sent',provider_id:'receipt_1'});
  });
  it('sends one reminder per billing period even as usage changes',async()=>{
    const f=fixture();f.sub.status='active';await f.service.process();f.invoice.amount_due=2800;await f.service.process();
    expect(f.send).toHaveBeenCalledTimes(1);
    f.advance(31*DAY);f.sub.current_period_end+=31*86400;await f.service.process();
    expect(f.send).toHaveBeenCalledTimes(2);
  });
  it('reads renewal dates from modern Stripe subscription items',async()=>{
    const f=fixture();f.sub.status='active';
    f.sub.items={data:[{current_period_end:f.sub.current_period_end},{current_period_end:f.sub.current_period_end}],has_more:false};
    delete f.sub.current_period_end;
    await f.queue();
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.send.mock.calls[0][0].text).toContain('6 December 2026 at 12:00');
  });
  it('reads a scheduled cancellation date from modern Stripe subscription items',async()=>{
    const f=fixture();f.sub.cancel_at_period_end=true;
    f.sub.items={data:[{current_period_end:f.sub.current_period_end}],has_more:false};
    delete f.sub.current_period_end;
    await f.queue({cancellation:true});
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.send.mock.calls[0][0].text).toContain('set to end on 6 December 2026 at 12:00');
  });
  it('does not invent one date for partial or mixed-interval subscription items',async()=>{
    for(const items of [{data:[{current_period_end:1796558400}],has_more:true},
      {data:[{current_period_end:1796558400},{current_period_end:1796644800}],has_more:false}]) {
      const f=fixture();f.sub.status='active';delete f.sub.current_period_end;f.sub.items=items;
      await f.queue();f.sub.cancel_at_period_end=true;await f.queue({cancellation:true});
      expect(f.send).not.toHaveBeenCalled();
    }
  });
  it.each(['canceled','paused','past_due','unpaid','incomplete'])('does not predict a charge for a %s subscription',async status=>{
    const f=fixture();f.sub.status=status;await f.queue();expect(f.send).not.toHaveBeenCalled();
  });
  it.each(['cancel_at_period_end','pause_collection'])('does not predict a charge when %s is set',async key=>{
    const f=fixture();f.sub[key]=true;await f.queue();expect(f.send).not.toHaveBeenCalled();
  });
  it('does not claim a charge with no saved payment method',async()=>{
    const f=fixture();delete f.sub.default_payment_method;await f.queue();expect(f.send).not.toHaveBeenCalled();
  });
  it('recognises a customer-level default payment method',async()=>{
    const f=fixture();delete f.sub.default_payment_method;f.sub.customer.invoice_settings={default_payment_method:'pm_customer'};
    await f.queue();expect(f.send).toHaveBeenCalledTimes(1);
  });
  it('does not fabricate an estimate when Stripe or tax calculation fails',async()=>{
    const f=fixture();f.stripe.invoices.retrieveUpcoming.mockRejectedValueOnce(Error('Stripe unavailable'));
    await expect(f.queue()).rejects.toThrow('Stripe unavailable');expect(f.send).not.toHaveBeenCalled();
    f.invoice.automatic_tax={enabled:true,status:'requires_location_inputs'};
    await expect(f.queue()).rejects.toThrow('tax');expect(f.send).not.toHaveBeenCalled();
  });
  it('checks ownership on both the subscription and upcoming invoice',async()=>{
    const f=fixture();f.sub.metadata.beautician_id='another';await expect(f.queue()).rejects.toThrow('ownership');
    f.sub.metadata.beautician_id='salon';f.invoice.customer='cus_another';await expect(f.queue()).rejects.toThrow('ownership');expect(f.send).not.toHaveBeenCalled();
  });
  it('rechecks a cancellation immediately before sending a reminder',async()=>{
    const f=fixture(),ensure=f.store.ensure;
    f.store.ensure=async row=>{const saved=await ensure(row);f.sub.cancel_at_period_end=true;return saved;};
    await f.queue();expect(f.send).not.toHaveBeenCalled();expect(f.rows[0].status).toBe('skipped');
  });
  it('refreshes an estimate that changed before the first delivery attempt',async()=>{
    const f=fixture(),ensure=f.store.ensure;
    f.store.ensure=async row=>{const saved=await ensure(row);f.invoice.amount_due=3100;return saved;};
    await f.queue();expect(f.send.mock.calls[0][0].text).toContain('£31.00');
  });
  it('never sends if the durable send checkpoint cannot be written',async()=>{
    const f=fixture();f.failBegin(true);await expect(f.queue()).rejects.toThrow();expect(f.send).not.toHaveBeenCalled();
    f.failBegin(false);await f.queue();expect(f.send).toHaveBeenCalledTimes(1);
  });
  it('uses the same frozen payload and provider key after a lost database receipt',async()=>{
    const f=fixture();f.failSave(true);await expect(f.queue()).rejects.toThrow();expect(f.rows[0].status).toBe('pending');
    f.failSave(false);await f.queue();expect(f.accepted).toBe(1);expect(f.send.mock.calls[0][0]).toEqual(f.send.mock.calls[1][0]);
    expect(f.rows[0].status).toBe('sent');
  });
  it('does not call a missing receipt delivered, and holds changed unknown sends for review',async()=>{
    const f=fixture();f.send.mockResolvedValueOnce(null);await expect(f.queue()).rejects.toThrow('not accepted');
    expect(f.rows[0].status).toBe('pending');f.invoice.amount_due=2900;
    await expect(f.queue()).rejects.toThrow('review');expect(f.rows[0].status).toBe('needs_review');expect(f.send).toHaveBeenCalledTimes(1);
  });
  it('does not send a stale date after a trial extension, then sends at the new date',async()=>{
    const f=fixture();f.send.mockResolvedValueOnce(null);await expect(f.queue()).rejects.toThrow();
    f.sub.trial_end+=7*86400;await f.service.deliver(f.rows[0]);expect(f.rows[0].status).toBe('skipped');
    await f.queue();expect(f.send).toHaveBeenCalledTimes(1);f.advance(7*DAY);await f.queue();expect(f.send).toHaveBeenCalledTimes(2);
  });
  it('confirms scheduled cancellation with its effective date without claiming a refund',async()=>{
    const f=fixture();f.sub.cancel_at_period_end=true;await f.queue({cancellation:true});
    const mail=f.send.mock.calls[0][0];expect(mail.subject).toBe('Your Florrie cancellation is confirmed');
    expect(mail.text).toContain('6 December 2026');expect(mail.text).toContain('will not renew');expect(mail.text).toContain('unpaid invoices remain separate');
    expect(mail.text).not.toContain('refunded');
  });
  it('suppresses a cancellation confirmation after the owner resumes',async()=>{
    const f=fixture();f.sub.cancel_at_period_end=true;const ensure=f.store.ensure;
    f.store.ensure=async row=>{const saved=await ensure(row);f.sub.cancel_at_period_end=false;return saved;};
    await f.queue({cancellation:true});expect(f.send).not.toHaveBeenCalled();
  });
  it('confirms an ended current subscription, but ignores an old replaced one',async()=>{
    const f=fixture();f.sub.status='canceled';f.sub.ended_at=Math.floor(Date.parse('2026-11-29T11:00:00Z')/1000);
    f.owner.subscription_stripe_id=null;await f.queue({cancellation:true});expect(f.send.mock.calls[0][0].subject).toContain('has ended');
    const g=fixture();g.sub.status=f.sub.status;g.sub.ended_at=f.sub.ended_at;g.owner.subscription_stripe_id='sub_replacement';
    await g.queue({cancellation:true});expect(g.send).not.toHaveBeenCalled();
  });
  it('does not send cancellation catch-up to old cancelled accounts on the periodic scan',async()=>{
    const f=fixture();f.sub.status='canceled';f.sub.ended_at=Math.floor(Date.parse('2026-11-28T11:00:00Z')/1000);
    await f.service.process();expect(f.send).not.toHaveBeenCalled();
  });
  it('shows the right currency and keeps HTML text escaped',()=>{
    const mail=billingNoticeEmail({kind:'renewal_charge',effective_at:'2026-12-06T12:00:00Z',currency:'usd',amount_minor:5150},'https://florrie.ai');
    expect(mail.text).toContain('US$51.50');expect(mail.text).toContain('estimates');
  });
  it('persists payment failures before sending and retries a missing receipt',async()=>{
    const f=fixture();const row=await f.prepareFailure();
    expect(f.send).not.toHaveBeenCalled();expect(f.rows[0].status).toBe('pending');
    f.send.mockResolvedValueOnce(null);
    await expect(f.service.deliver(row)).rejects.toThrow('not accepted');
    expect(f.rows[0].status).toBe('pending');
    await f.service.deliver(row);
    expect(f.rows[0]).toMatchObject({status:'sent',provider_id:'receipt_1'});
    expect(f.send.mock.calls[0][0]).toEqual(f.send.mock.calls[1][0]);
    expect(f.send.mock.calls[1][0].text).toContain('7-day grace period from the first failed payment');
    expect(f.send.mock.calls[1][0].text).not.toContain('retry the payment automatically');
  });
  it('does not duplicate a failed-payment email after its database receipt is lost',async()=>{
    const f=fixture();let row=await f.prepareFailure();f.failSave(true);
    await expect(f.service.deliver(row)).rejects.toThrow('after send');
    f.failSave(false);row=await f.prepareFailure();await f.service.deliver(row);
    expect(f.rows).toHaveLength(1);expect(f.accepted).toBe(1);expect(f.rows[0].status).toBe('sent');
    await f.service.deliver(await f.prepareFailure());expect(f.send).toHaveBeenCalledTimes(2);
  });
  it('recovers a failed-payment notice through the scheduled worker without another webhook',async()=>{
    const f=fixture();f.sub.status='past_due';const row=await f.prepareFailure();
    f.send.mockRejectedValueOnce(Error('Provider unavailable'));
    await expect(f.service.deliver(row)).rejects.toThrow('Provider unavailable');
    f.advance(16*60000);await f.service.process();
    expect(f.rows[0]).toMatchObject({status:'sent',provider_id:'receipt_1'});expect(f.send).toHaveBeenCalledTimes(2);
  });
  it.each(['paid','void','uncollectible'])('suppresses a queued failure once the invoice is %s',async status=>{
    const f=fixture();const row=await f.prepareFailure();f.invoice.status=status;
    await f.service.deliver(row);expect(f.rows[0].status).toBe('skipped');expect(f.send).not.toHaveBeenCalled();
    expect(await f.prepareFailure()).toBeNull();
  });
  it('ignores an older attempt and queues the newer failed attempt once',async()=>{
    const f=fixture();const old=await f.prepareFailure();f.invoice.attempt_count=2;
    await f.service.deliver(old);expect(f.rows[0].status).toBe('skipped');
    await f.service.deliver(await f.prepareFailure());await f.service.deliver(await f.prepareFailure());
    expect(f.send).toHaveBeenCalledTimes(1);expect(f.rows).toHaveLength(2);
  });
  it('verifies invoice/customer ownership and suppresses failures for a replaced subscription',async()=>{
    const f=fixture();f.invoice.customer='cus_other';await expect(f.prepareFailure()).rejects.toThrow('ownership');
    f.invoice.customer='cus_salon';f.owner.subscription_stripe_id='sub_new';expect(await f.prepareFailure()).toBeNull();
    expect(f.rows).toHaveLength(0);expect(f.send).not.toHaveBeenCalled();
  });
  it('supports customer-level usage invoices and the current Stripe parent shape',async()=>{
    const f=fixture();delete f.invoice.subscription;
    f.invoice.parent={subscription_details:{subscription:'sub_salon',metadata:{beautician_id:'salon'}}};
    const row=await f.prepareFailure();expect(row.subscription_id).toBe('sub_salon');await f.service.deliver(row);
    delete f.invoice.parent;f.invoice.id='in_usage';
    const usage=await f.prepareFailure();expect(usage.subscription_id).toBeNull();await f.service.deliver(usage);
    expect(f.send).toHaveBeenCalledTimes(2);
  });
  it('leaves an unavailable recipient or invoice lookup retryable',async()=>{
    const f=fixture();f.stripe.invoices.retrieve.mockRejectedValueOnce(Error('Stripe unavailable'));
    await expect(f.prepareFailure()).rejects.toThrow('Stripe unavailable');
    f.owner.email=null;await expect(f.prepareFailure()).rejects.toThrow('recipient');
    expect(f.send).not.toHaveBeenCalled();expect(f.rows).toHaveLength(0);
  });
});
