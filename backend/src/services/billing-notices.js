import { billingAppUrl } from '../lib/billing-app-url.js';
import { createHash, randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { supabase } from '../config.js';
import { sendEmail } from './notifications.js';
import logger from '../lib/logger.js';
import { subscriptionPeriodEnd } from '../lib/stripe-billing-period.js';

const DAY=86400000;
const idOf=value=>typeof value==='string'?value:value?.id;
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const noticeKey=notice=>notice.kind==='payment_failed'
  ?hash([notice.beautician_id,notice.kind,notice.invoice_id,notice.attempt_count])
  :hash([notice.beautician_id,notice.subscription_id,notice.kind,notice.effective_at,!!notice.ended]);
const invoiceSubscription=invoice=>idOf(invoice.subscription)||idOf(invoice.parent?.subscription_details?.subscription)||null;
const checked=async query=>{const {data,error}=await query;if(error)throw error;return data;};
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const iso=seconds=>Number.isSafeInteger(seconds)&&seconds>0?new Date(seconds*1000).toISOString():null;
const displayDate=value=>new Intl.DateTimeFormat('en-GB',{dateStyle:'long',timeStyle:'short',timeZone:'Europe/London'}).format(new Date(value));

export function billingNoticeEmail(notice,appUrl) {
  const date=displayDate(notice.effective_at);
  let subject,body;
  if(notice.kind==='payment_failed') {
    subject='Your Florrie payment did not go through';
    body='Your Florrie subscription payment did not go through. Open Manage billing below to check the invoice and update your payment method.';
    body+=' There is a 7-day grace period from the first failed payment. Your diary, clients and messages remain available during that period; a retry does not restart it.';
    body+=' Your clients are not affected: their bookings, reminders and booking page keep working. If payment is still outstanding after the grace period, access to your account pauses until it is settled.';
  } else if(notice.kind==='cancellation') {
    subject=notice.ended?'Your Florrie subscription has ended':'Your Florrie cancellation is confirmed';
    body=notice.ended?`Your Florrie subscription ended on ${date} (UK time). It will not renew.`
      :`Your Florrie subscription is set to end on ${date} (UK time). It will not renew after that date.`;
    body+=' Any earlier unpaid invoices remain separate. You can check your billing details below.';
  } else {
    const amount=new Intl.NumberFormat('en-GB',{style:'currency',currency:notice.currency}).format(notice.amount_minor/100);
    subject=notice.kind==='trial_charge'?'Your Florrie trial is ending':'Your next Florrie payment';
    body=notice.kind==='trial_charge'?`Your free trial ends on ${date} (UK time).`:`Your next Florrie billing period starts on ${date} (UK time).`;
    body+=` Stripe currently estimates a payment of ${amount}. Your saved payment method will be charged automatically. Changes to your plan, usage, credits or tax may change the final amount.`;
    body+=' To cancel before the next billing period or update your payment method, open Manage billing below.';
  }
  const url=new URL('/pricing',appUrl).href;
  const text=`${body}\n\nManage billing: ${url}\n\nThis is a billing notice about your Florrie subscription.\nFlorrie`;
  const html=`<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#2d2a26"><h1 style="font-size:22px">${escape(subject)}</h1><p style="line-height:1.6">${escape(body)}</p><p><a href="${escape(url)}">Manage billing</a></p><p style="font-size:12px;color:#6b6560">This is a billing notice about your Florrie subscription.</p><p>Florrie</p></div>`;
  return {subject,text,html};
}

export function createBillingNoticeStore(db) {
  return {
    owner:id=>checked(db.from('beauticians').select('id,email,stripe_customer_id,subscription_stripe_id').eq('id',id).maybeSingle()),
    owners:(offset,limit)=>checked(db.from('beauticians').select('id,subscription_stripe_id').not('subscription_stripe_id','is',null).order('id').range(offset,offset+limit-1)),
    async ensure(row) {
      const {data,error}=await db.from('billing_notices').insert(row).select().single();
      if(!error)return data;
      if(error.code!=='23505')throw error;
      return checked(db.from('billing_notices').select('*').eq('notice_key',row.notice_key).single());
    },
    pending:now=>checked(db.from('billing_notices').select('*').in('status',['pending','sending']).lte('next_attempt_at',now).order('next_attempt_at').limit(100)),
    needsReview:()=>checked(db.from('billing_notices').select('id').eq('status','needs_review').limit(1)),
    claim:async id=>(await checked(db.rpc('claim_billing_notice',{p_id:id,p_lease:randomUUID()})))?.[0]||null,
    async begin(row,payload,at) {
      const saved=await checked(db.from('billing_notices').update({payload,first_attempt_at:row.first_attempt_at||at})
        .eq('id',row.id).eq('lease_token',row.lease_token).eq('status','sending').select('*').single());
      if(!saved)throw new Error('Billing notice lease changed');
      return saved;
    },
    async finish(row,patch) {
      const saved=await checked(db.from('billing_notices').update({...patch,lease_token:null,lease_until:null,updated_at:new Date().toISOString()})
        .eq('id',row.id).eq('lease_token',row.lease_token).eq('status','sending').select('id'));
      if(!saved?.length)throw new Error('Billing notice lease changed');
    },
    prune:before=>checked(db.from('billing_notices').delete().in('status',['sent','skipped']).lt('created_at',before)),
  };
}

export function createBillingNotices({store,stripe,send:sendImpl,now=()=>new Date(),appUrl=billingAppUrl()}) {
  const send=sendImpl||(params=>sendEmail(params));
  async function candidate(ownerId,subscriptionId,{cancellation=false}={}) {
    const owner=await store.owner(ownerId);
    if(!owner?.email||!stripe)return null;
    const sub=await stripe.subscriptions.retrieve(subscriptionId,{expand:['customer']});
    if(sub.id!==subscriptionId||sub.metadata?.beautician_id!==owner.id||idOf(sub.customer)!==owner.stripe_customer_id)throw new Error('Billing ownership could not be verified');
    if(owner.subscription_stripe_id && owner.subscription_stripe_id!==sub.id)return null;
    const time=+now(),base={beautician_id:owner.id,subscription_id:sub.id,to:owner.email};
    const end=iso(sub.ended_at||sub.cancel_at||(sub.cancel_at_period_end?subscriptionPeriodEnd(sub):null));
    if(cancellation && end && (sub.status==='canceled'||sub.cancel_at_period_end||sub.cancel_at)) {
      if(Date.parse(end)<time-7*DAY)return null;
      return {...base,kind:'cancellation',effective_at:end,ended:sub.status==='canceled'};
    }
    if(cancellation)return null;
    if(!['trialing','active'].includes(sub.status)||sub.pause_collection||sub.cancel_at_period_end||sub.cancel_at||sub.collection_method!=='charge_automatically')return null;
    if(!owner.subscription_stripe_id)return null;
    const effectiveAt=iso(sub.status==='trialing'?sub.trial_end:subscriptionPeriodEnd(sub));
    // The hourly scan starts in the eighth day before billing, leaving at
    // least seven days in a normal run rather than arriving just under seven.
    if(!effectiveAt || Date.parse(effectiveAt)<=time || Date.parse(effectiveAt)>time+8*DAY)return null;
    const customer=typeof sub.customer==='object'?sub.customer:await stripe.customers.retrieve(sub.customer);
    if(customer?.deleted || !(sub.default_payment_method||sub.default_source||customer?.invoice_settings?.default_payment_method||customer?.default_source))return null;
    // Invoice previews include discounts, credits, tax and pending invoice
    // items. A catalogue price alone cannot establish the upcoming charge.
    const invoice=await stripe.invoices.retrieveUpcoming({customer:owner.stripe_customer_id,subscription:sub.id});
    if(idOf(invoice.customer)!==owner.stripe_customer_id || (idOf(invoice.subscription)&&idOf(invoice.subscription)!==sub.id))throw new Error('Invoice ownership could not be verified');
    if(invoice.collection_method!=='charge_automatically' || !Number.isSafeInteger(invoice.amount_due)||invoice.amount_due<=0)return null;
    if(invoice.automatic_tax?.enabled && invoice.automatic_tax.status!=='complete')throw new Error('Invoice tax is not ready');
    if(!['gbp','eur','usd'].includes(invoice.currency))throw new Error('Billing notice currency needs review');
    return {...base,kind:sub.status==='trialing'?'trial_charge':'renewal_charge',effective_at:effectiveAt,amount_minor:invoice.amount_due,currency:invoice.currency};
  }
  async function queue(ownerId,subscriptionId,options) {
    const notice=await candidate(ownerId,subscriptionId,options);
    if(!notice)return {skipped:true};
    const row=await store.ensure({beautician_id:ownerId,subscription_id:subscriptionId,notice_key:noticeKey(notice),kind:notice.kind,
      effective_at:notice.effective_at,expires_at:notice.kind==='cancellation'?new Date(+now()+7*DAY).toISOString():notice.effective_at,
      payload:{notice,mail:billingNoticeEmail(notice,appUrl)}});
    return deliver(row);
  }
  async function paymentFailureCandidate(ownerId,reference) {
    const owner=await store.owner(ownerId);
    if(!owner)return null;
    if(!owner.email)throw new Error('Payment failure notice has no recipient');
    if(!stripe)throw new Error('Stripe billing notices are not configured');
    const invoice=await stripe.invoices.retrieve(reference.invoice_id);
    const subId=invoiceSubscription(invoice);
    const metadata=invoice.subscription_details?.metadata||invoice.parent?.subscription_details?.metadata||invoice.metadata;
    if(invoice.id!==reference.invoice_id || !owner.stripe_customer_id || idOf(invoice.customer)!==owner.stripe_customer_id
      || (metadata?.beautician_id && metadata.beautician_id!==owner.id))throw new Error('Invoice ownership could not be verified');
    if(subId && owner.subscription_stripe_id!==subId)return null;
    // A payment can succeed before Stripe redelivers the failure event, or
    // before our email retry. Never send a stale failure after that recovery.
    if(invoice.status!=='open' || invoice.paid===true || !Number.isSafeInteger(invoice.amount_remaining) || invoice.amount_remaining<=0
      || invoice.attempt_count!==reference.attempt_count)return null;
    if(Date.parse(reference.effective_at)<+now()-7*DAY)return null;
    return {beautician_id:owner.id,subscription_id:subId,to:owner.email,kind:'payment_failed',
      invoice_id:invoice.id,attempt_count:invoice.attempt_count,effective_at:reference.effective_at};
  }
  async function preparePaymentFailure(ownerId,invoice,{occurredAt}={}) {
    if(!invoice?.id || !Number.isSafeInteger(invoice.attempt_count) || invoice.attempt_count<1)
      throw new Error('Payment failure invoice is incomplete');
    const reference={invoice_id:invoice.id,attempt_count:invoice.attempt_count,
      effective_at:iso(occurredAt)||iso(invoice.created)||now().toISOString()};
    const notice=await paymentFailureCandidate(ownerId,reference);
    if(!notice)return null;
    return store.ensure({beautician_id:ownerId,subscription_id:notice.subscription_id,notice_key:noticeKey(notice),kind:notice.kind,
      effective_at:notice.effective_at,expires_at:new Date(Date.parse(notice.effective_at)+7*DAY).toISOString(),
      payload:{notice,mail:billingNoticeEmail(notice,appUrl)}});
  }
  async function deliver(entry) {
    let row=await store.claim(entry.id);
    if(!row)return {skipped:true};
    try {
      const current=row.kind==='payment_failed'
        ?await paymentFailureCandidate(row.beautician_id,row.payload.notice)
        :await candidate(row.beautician_id,row.subscription_id,{cancellation:row.kind==='cancellation'});
      if(!current || noticeKey(current)!==row.notice_key) {
        await store.finish(row,{status:'skipped',last_error:'Billing details changed'});
        return {skipped:true};
      }
      if(row.first_attempt_at && hash(current)!==hash(row.payload.notice)) {
        await store.finish(row,{status:'needs_review',last_error:'Billing changed after an unconfirmed delivery'});
        throw new Error('Changed billing notice needs delivery review');
      }
      row=await store.begin(row,row.first_attempt_at?row.payload:{notice:current,mail:billingNoticeEmail(current,appUrl)},now().toISOString());
      const receipt=await send({to:row.payload.notice.to,...row.payload.mail,idempotencyKey:`billing-notice/v1/${row.id}`,timeoutMs:8000});
      if(!receipt?.id)throw new Error('Billing notice was not accepted');
      await store.finish(row,{status:'sent',provider_id:receipt.id,sent_at:now().toISOString(),last_error:null});
      return {sent:true};
    } catch(error) {
      // A timeout may have happened after acceptance. Freeze the payload and
      // keep the same provider key; the SQL claim stops retries after 23h.
      await store.finish(row,{status:'pending',next_attempt_at:new Date(+now()+15*60000).toISOString(),last_error:'Billing notice awaiting retry'}).catch(()=>{});
      throw error;
    }
  }
  async function process() {
    if(!stripe)throw new Error('Stripe billing notices are not configured');
    let sent=0,errors=0,checkedOwners=0;
    for(const row of await store.pending(now().toISOString())||[]) {
      try {if((await deliver(row)).sent)sent++;}catch{errors++;}
    }
    for(let offset=0;;offset+=100) {
      const owners=await store.owners(offset,100);
      for(const owner of owners||[]) {
        checkedOwners++;
        try{if((await queue(owner.id,owner.subscription_stripe_id)).sent)sent++;}catch{errors++;}
      }
      if(!owners||owners.length<100)break;
    }
    await store.prune(new Date(+now()-90*DAY).toISOString());
    if((await store.needsReview())?.length)throw new Error('Billing delivery needs operator review');
    if(errors)throw new Error(`${errors} billing notices need retry or review`);
    return {sent,checked:checkedOwners};
  }
  return {candidate,queue,preparePaymentFailure,deliver,process};
}

const stripe=process.env.STRIPE_SECRET_KEY?new Stripe(process.env.STRIPE_SECRET_KEY,{timeout:15000,maxNetworkRetries:1}):null;
const service=createBillingNotices({store:createBillingNoticeStore(supabase),stripe});
export const processBillingNotices=()=>service.process();
export const prepareInvoicePaymentFailure=(ownerId,invoice,options)=>service.preparePaymentFailure(ownerId,invoice,options);
export const deliverBillingNotice=notice=>service.deliver(notice);
export async function notifySubscriptionBilling(event) {
  const sub=event?.data?.object,owner=sub?.metadata?.beautician_id;
  if(!owner||!sub?.id)return;
  try{return await service.queue(owner,sub.id,{cancellation:event.type!=='customer.subscription.trial_will_end'});}
  catch(error){logger.warn({owner,subscriptionId:sub.id},'Billing notice needs retry');throw error;}
}
