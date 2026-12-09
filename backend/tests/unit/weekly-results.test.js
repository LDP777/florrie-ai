import {describe,it,expect} from 'vitest';
import {reviewPeriod,weeklyResults} from '../../src/lib/weekly-results.js';
import {reconcileTransactions} from '../../src/lib/money-reporting.js';

const now=new Date('2026-10-26T16:00Z');
const period=reviewPeriod(now,'Europe/London');
const at='2026-10-23T12:00Z';
const visit={id:'a',client_id:'c',created_at:at,status:'confirmed',ai_booked:true,price_cents:8500,starts_at:'2026-10-29T11:00Z',ends_at:'2026-10-29T11:30Z'};
const offer={client_id:'c',template_name:'gap_offer/2026-10-29/11:00/12:00',send_status:'sent',created_at:'2026-10-19T08:00Z'};
const reply={created_at:at,authored_by:'ai',ai_handled:true,digital_employee:'front_desk',send_status:'sent'};
const calc=x=>weeklyResults({period,appointments:[],offers:[],nudges:[],replies:[],transactions:[],directIds:new Set(['a','earlier']),...x});
describe('your week',()=>{
  it('uses seven salon dates across the clock change and refuses future or invalid dates',()=>{
    expect(period).toMatchObject({from:'2026-10-20',to:'2026-10-26',start:'2026-10-19T23:00:00.000Z'});
    expect(reviewPeriod(now,'Europe/London','2026-10-19').until).toBe(period.start);
    for(const end of ['2026-10-27','2026-02-30','bad',['2026-10-19']]) expect(()=>reviewPeriod(now,'Europe/London',end)).toThrow();
  });
  it('separates a confirmed direct booking, a web booking, money received and pending holds',()=>{
    const tx={created_at:at,type:'deposit',status:'completed',amount_cents:1700,appointment_id:'a',stripe_payment_intent_id:'pi_1'};
    const transactions=reconcileTransactions([tx,{...tx,id:'repeat'},{...tx,type:'refund',amount_cents:-300},{...tx,appointment_id:'earlier',stripe_payment_intent_id:'pi_2',amount_cents:500},{...tx,appointment_id:'web',stripe_payment_intent_id:'pi_3',amount_cents:900},{...tx,status:'pending',amount_cents:4700}],now);
    expect(calc({appointments:[visit,...['pending','cancelled','no_show'].map(status=>({...visit,status})),{...visit,id:'web',ai_booked:false,booked_via:'booking_page'}],transactions})).toMatchObject({ai_bookings:1,bookings_taken:1,booked_value_pence:8500,ai_received_pence:1900,takings_pence:2800,minutes_saved:5});
  });
  it('counts an opening once, only after an offer to the same client for that window',()=>{
    expect(calc({appointments:[visit,{...visit,id:'b',starts_at:'2026-10-29T11:30Z',ends_at:'2026-10-29T12:00Z'}],offers:[offer,offer]}).gaps_filled).toBe(1);
    for(const change of [{send_status:'failed'},{client_id:'somebody'},{created_at:'2026-10-24T00:00Z'},{template_name:'gap_offer/2026-10-29/13:00/14:00'}])
      expect(calc({appointments:[visit],offers:[{...offer,...change}]}).gaps_filled).toBe(0);
  });
  it('counts an accepted Instagram reply even without a delivery receipt, excludes failures, drafts and people',()=>{
    const replies=[reply,{...reply,send_status:null,external_message_id:'ig'},...[
      {authored_by:'human'},{authored_by:'ai_edited'},{send_status:'failed',external_message_id:'ig'},{send_status:null},{send_status:'pending'},{digital_employee:'reminders'},{created_at:period.until}
    ].map(change=>({...reply,...change}))];
    expect(calc({replies})).toMatchObject({messages_answered:2,unverified_replies:1,minutes_saved:6});
  });
});
