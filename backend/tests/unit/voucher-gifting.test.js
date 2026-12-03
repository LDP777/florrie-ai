import { describe, it, expect, vi } from 'vitest';
vi.mock('../../src/config.js', () => ({ supabase: {} }));
vi.mock('../../src/services/notifications.js', () => ({ sendEmail: vi.fn() }));
import { createVoucherCommerce } from '../../src/services/voucher-commerce.js';
import { voucherDeliveryEmail, giftVoucherUrl } from '../../src/lib/voucher-commerce.js';
const now = new Date('2026-12-03T12:00:00Z');
const owner = { id: 'owner-a', booking_slug: 'fictional-salon', business_name: 'Fictional Salon' };
const voucher = { id:'private-voucher-id', beautician_id:owner.id, gift_token:'00000000-0000-4000-8000-000000000004', code:'GIFT-FICTIONAL', status:'active', amount_cents:5000, remaining_cents:3000, expires_at:'2027-06-02T12:00:00Z', purchaser_name:'Fictional Buyer', recipient_name:'Fictional Recipient', purchaser_email:'private-buyer@example.test', recipient_email:'private-recipient@example.test', message:'Happy birthday <script>alert(1)</script>', purchase_order_id:null };
function fixture(overrides={}) {
  const store = { bySlug:vi.fn(async slug=>slug===owner.booking_slug?owner:null), owner:vi.fn(async id=>id===owner.id?owner:null), deleting:vi.fn(async()=>false), voucher:vi.fn(async()=>({...voucher})), gift:vi.fn(async(id,token)=>id===owner.id&&token===voucher.gift_token?{...voucher}:null), manualDelivery:vi.fn(async()=>null), ...overrides };
  const service=createVoucherCommerce({store,stripe:null,now:()=>now,appUrl:'https://florrie.example.test',emailReady:()=>true});
  return {service,store};
}
describe('private gift presentation',()=>{
  it('requires the right salon and unguessable gift token without exposing order or contact data',async()=>{
    const {service}=fixture();
    await expect(service.gift('other-salon',voucher.gift_token)).rejects.toMatchObject({status:404});
    await expect(service.gift(owner.booking_slug,'wrong')).rejects.toMatchObject({status:404});
    const gift=await service.gift(owner.booking_slug,voucher.gift_token);
    expect(gift.remaining_cents).toBe(3000); expect(gift.amount_cents).toBe(5000); expect(gift.code).toBe(voucher.code);
    const text=JSON.stringify(gift); expect(text).not.toContain('@'); expect(text).not.toContain('private-voucher-id'); expect(text).not.toContain('purchase_order'); expect(text).not.toContain('owner-a');
    const url=new URL(gift.gift_url); expect(url.pathname).toBe('/gift-vouchers/fictional-salon/gift'); expect(url.search).toBe(''); expect(url.hash).toBe('#gift='+voucher.gift_token);
  });
  it('removes redemption codes for cancelled, refunded, used or expired gifts',async()=>{
    for(const value of [{status:'cancelled'},{status:'redeemed',remaining_cents:0},{status:'active',remaining_cents:0},{expires_at:'2026-12-01T00:00:00Z'}]) {
      const {service}=fixture({gift:async()=>({...voucher,...value})});
      const gift=await service.gift(owner.booking_slug,voucher.gift_token); expect(gift.code).toBeNull(); expect(gift.status).not.toBe('active');
    }
    const {service}=fixture({deleting:async()=>true});
    await expect(service.gift(owner.booking_slug,voucher.gift_token)).rejects.toMatchObject({status:404});
  });
  it('does not let another owner obtain a share link',async()=>{
    const {service}=fixture(); await expect(service.ownerGift('other-owner',voucher.id)).rejects.toMatchObject({status:404});
    expect((await service.ownerGift(owner.id,voucher.id)).gift_url).toContain('#gift=');
  });
  it('attaches only delivery states to an owned online gift', async () => {
    const deliveries = vi.fn(async () => [{ kind: 'recipient', status: 'sent', delivery_email: 'private@example.test', provider_id: 'secret' }]);
    const { service } = fixture({ voucher: async () => ({ ...voucher, purchase_order_id: 'order-a' }), deliveries });
    await expect(service.ownerGift('other-owner', voucher.id)).rejects.toMatchObject({ status: 404 });
    expect(deliveries).not.toHaveBeenCalled();
    const result = await service.ownerGift(owner.id, voucher.id);
    expect(result.order_delivery).toEqual([{ kind: 'recipient', status: 'sent' }]);
    expect(result.delivery).toBeNull();
    expect(JSON.stringify(result)).not.toContain('private@example.test');
    expect(JSON.stringify(result)).not.toContain('provider_id');
  });
  it('sends a safe gift presentation and keeps the buyer receipt separate',()=>{
    const order={...voucher,...owner,purchaser_email:'buyer@example.test',recipient_email:'recipient@example.test'};
    const recipient=voucherDeliveryEmail(order,voucher,'recipient','https://florrie.example.test');
    const buyer=voucherDeliveryEmail(order,voucher,'buyer','https://florrie.example.test');
    expect(recipient.to).toBe('recipient@example.test'); expect(buyer.to).toBe('buyer@example.test'); expect(buyer.subject).toContain('receipt');
    expect(recipient.html).toContain('Open your gift card'); expect(recipient.text).toContain(giftVoucherUrl(owner.booking_slug,voucher,'https://florrie.example.test'));
    expect(recipient.html).not.toContain('<script>'); expect(recipient.html).toContain('&lt;script&gt;');
    expect(recipient.html).not.toContain('buyer@example.test'); expect(recipient.text).toContain('£30.00');
  });
  it('sends manual vouchers through a frozen idempotent outbox and records provider acceptance',async()=>{
    const row={id:'delivery',voucher_id:voucher.id,order_id:null,status:'sending',generation:0,delivery_email:'buyer@example.test',lease_token:'lease',lease_until:new Date(+now+120000).toISOString(),first_attempt_at:now.toISOString()};
    const send=vi.fn(async()=>({id:'provider-acceptance'}));
    const {store}=fixture({claimDelivery:vi.fn(async()=>row),beginDelivery:vi.fn(async(row,payload)=>({...row,payload})),finishDelivery:vi.fn(async()=>{})});
    const service=createVoucherCommerce({store,stripe:null,send,now:()=>now,appUrl:'https://florrie.example.test',emailReady:()=>true});
    expect(await service.deliver(row.id)).toBe(true);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({to:'buyer@example.test',idempotencyKey:'gift-voucher-email/v1/delivery/0'}));
    expect(store.finishDelivery).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({status:'sent',provider_id:'provider-acceptance'}));
    send.mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(service.deliver(row.id)).rejects.toThrow('provider unavailable');
    expect(store.finishDelivery).toHaveBeenLastCalledWith(expect.anything(),expect.objectContaining({status:'pending',last_error:'Email delivery will retry'}));
  });
});
