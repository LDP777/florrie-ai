import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { encrypt } from '../../src/lib/crypto.js';
vi.mock('../../src/config.js',()=>({supabase:{}}));
const { createAccountDeletionService, deletionSnapshot, deletionReferenceHashes, processDeletion, CleanupReviewRequired } = await import('../../src/services/account-deletion.js');
const { createDeletionOperations, deleteBilling, deleteStoredObjects } = await import('../../src/services/account-deletion-operations.js');

const user={id:'u1',identities:[{provider:'email'}]};
const profile={id:'b1',auth_id:'u1',stripe_customer_id:'cus_saved',subscription_stripe_id:'sub_saved',instagram_page_token:'private-token'};
let row, log, failCreate, failSave, operations, store, service;
beforeEach(()=>{
 row=null; log=[]; failCreate=false; failSave=()=>false;
 store={
  find:async id=>row?.auth_id===id?structuredClone(row):null,
  findByToken:async token=>row?.status_token_hash===createHash('sha256').update(token).digest('hex')?structuredClone(row):null,
  profile:async()=>profile,
  inventory:vi.fn(async()=>({profile,connections:{email:null,google_reviews:null,whatsapp:null}})),
  membershipInventory:vi.fn(async()=>[]),
  voucherInventory:vi.fn(async()=>[]),
  clearExpiredSecrets:vi.fn(async()=>({email_verifiers:0,google_nonces:0})),
  create:async payload=>{if(failCreate)throw new Error('write failed');row={id:'d1',status:'pending',completed_steps:{},manual_confirmations:{},...payload};log.push('intent');return structuredClone(row);},
  get:async()=>structuredClone(row),
  claim:async(_id,token)=>{if(row.lease_token||row.status==='completed')return null;row.lease_token=token;return structuredClone(row);},
  save:async(_id,token,patch)=>{if(failSave(patch))throw new Error('checkpoint failed');if(row.lease_token!==token)throw new Error('claim changed');Object.assign(row,structuredClone(patch));return structuredClone(row);},
  pending:async()=>row&&row.status!=='completed'?[{id:row.id}]:[],
 };
 operations=Object.fromEntries(['access','customerMemberships','customerVouchers','business','billing','storage','auth'].map(name=>[name,vi.fn(async()=>{log.push(name);})]));
 operations.preflight=vi.fn(async()=>{});
 operations.providers={google:vi.fn(async()=>log.push('google'))};
 service=createAccountDeletionService({store,operations,encode:JSON.stringify,decode:JSON.parse});
});

describe('durable account deletion',()=>{
 it('keeps owner access open when the voucher preflight requires resolution',async()=>{
  const error=Object.assign(new Error('Refund or resolve remaining online vouchers'),{code:'voucher_credit_outstanding',status:409});
  operations.preflight.mockRejectedValueOnce(error);
  await expect(service.request(user)).rejects.toBe(error);
  expect(row).toBeNull();expect(log).toEqual([]);expect(operations.access).not.toHaveBeenCalled();
 });
 it('saves recovery references before erasing the business and only reports complete after every cleanup step',async()=>{
  operations.business.mockImplementation(async snapshot=>{expect(JSON.parse(row.snapshot_encrypted).stripe_customer_id).toBe('cus_saved');expect(snapshot.subscription_stripe_id).toBe('sub_saved');log.push('business');});
  const result=await service.request(user);
  expect(log).toEqual(['intent','access','customerMemberships','customerVouchers','billing','business','storage','google','auth']);
  expect(result.completed).toBe(true);expect(result.status_token).toHaveLength(43);
  expect(row.snapshot_encrypted).toBeNull();expect(JSON.stringify(result)).not.toContain('private-token');
 });
 it('does nothing destructive if durable intent cannot be saved',async()=>{
  failCreate=true;await expect(service.request(user)).rejects.toThrow();expect(log).toEqual([]);expect(operations.business).not.toHaveBeenCalled();
 });
 it('keeps billing references and never claims completion after billing failure',async()=>{
  operations.billing.mockRejectedValueOnce(new Error('temporary Stripe failure'));
  expect((await service.request(user)).completed).toBe(false);
  expect(row.pending_step).toBe('billing');expect(row.snapshot_encrypted).toContain('sub_saved');expect(operations.auth).toHaveBeenCalledTimes(1);expect(operations.business).toHaveBeenCalledTimes(1);
  expect((await service.request(user)).completed).toBe(true);expect(operations.business).toHaveBeenCalledTimes(1);expect(operations.billing).toHaveBeenCalledTimes(2);
 });
 it('a restart resumes failed storage without repeating completed billing',async()=>{
  operations.storage.mockRejectedValueOnce(new Error('storage unavailable'));
  await service.request(user);
  const result=await processDeletion('d1',{store,operations,decode:JSON.parse});
  expect(result.completed).toBe(true);expect(operations.billing).toHaveBeenCalledTimes(1);expect(operations.storage).toHaveBeenCalledTimes(2);
 });
 it('can retry only the saved request using its status capability after Auth removal',async()=>{
  operations.providers.google.mockRejectedValueOnce(new CleanupReviewRequired('provider review'));
  const pending=await service.request(user);
  expect(operations.auth).toHaveBeenCalledTimes(1);
  expect(await service.retryByToken('unknown-token')).toBeNull();
  expect((await service.retryByToken(pending.status_token)).completed).toBe(true);
  expect(operations.auth).toHaveBeenCalledTimes(1);expect(log.filter(value=>value==='intent')).toHaveLength(1);
 });
 it('keeps incomplete auth deletion retryable',async()=>{
  operations.auth.mockRejectedValueOnce(new Error('admin returned error'));
  expect((await service.request(user)).completed).toBe(false);expect(row.pending_step).toBe('auth');
  expect((await service.request(user)).completed).toBe(true);expect(operations.auth).toHaveBeenCalledTimes(2);
 });
 it('a failed checkpoint repeats an idempotent operation instead of dropping it',async()=>{
  let rejected=false;failSave=patch=>{if(patch.completed_steps?.billing&&!rejected){rejected=true;return true;}return false;};
  expect((await service.request(user)).completed).toBe(false);
  expect((await service.request(user)).completed).toBe(true);expect(operations.billing).toHaveBeenCalledTimes(2);
 });
 it('a failed completion write leaves a recoverable request even after auth is gone',async()=>{
  let rejected=false;failSave=patch=>{if(patch.status==='completed'&&!rejected){rejected=true;return true;}return false;};
  expect((await service.request(user)).completed).toBe(false);expect(row.snapshot_encrypted).not.toBeNull();
  expect((await service.retryPending()).completed).toBe(1);expect(operations.auth).toHaveBeenCalledTimes(1);expect(row.snapshot_encrypted).toBeNull();
 });
 it('never invents provider revocation; operator evidence permits resuming its remaining steps',async()=>{
  operations.providers.apple=vi.fn(async()=>{throw new CleanupReviewRequired('Apple token unavailable');});
  const pending=await service.request(user);expect(pending.status).toBe('needs_review');expect(operations.auth).toHaveBeenCalledTimes(1);
  expect(pending.provider_action).toMatchObject({provider:'apple',url:'https://support.apple.com/102571'});
  row.manual_confirmations.apple={reference:'provider-console-audit-123'};
  expect((await service.request(user)).completed).toBe(true);expect(operations.providers.apple).toHaveBeenCalledTimes(1);
 });
 it('does not run a second cleanup while another worker owns the lease',async()=>{
  let unblock;operations.billing.mockImplementation(()=>new Promise(resolve=>{unblock=resolve;}));
  const first=service.request(user);await vi.waitFor(()=>expect(unblock).toBeTypeOf('function'));
  const second=await service.request(user);expect(second.completed).toBe(false);expect(operations.business).not.toHaveBeenCalled();
  unblock();await first;
 });
});

describe('connection recovery inventory',()=>{
 it('retains voucher provider references and does not erase a pending checkout or refund',async()=>{
  const voucher={id:'voucher-one',beautician_id:profile.id,checkout_session_id:'cs_voucher',stripe_payment_intent_id:'pi_voucher',stripe_charge_id:'ch_voucher',status:'refund_pending',outstanding_cents:0};
  store.voucherInventory.mockResolvedValue([voucher]);
  operations.customerVouchers.mockImplementationOnce(async snapshot=>{
   expect(snapshot.connections.vouchers).toEqual([voucher]);
   expect(JSON.parse(row.snapshot_encrypted).connections.vouchers).toEqual([voucher]);
   throw new Error('Refund confirmation pending');
  });
  expect((await service.request(user)).pending_step).toBe('customer_vouchers');
  expect(operations.business).not.toHaveBeenCalled();
  for(const value of ['cs_voucher','pi_voucher','ch_voucher'])expect(row.billing_reference_hashes).toContain(createHash('sha256').update(value).digest('hex'));
  expect((await service.request(user)).completed).toBe(true);
  expect(operations.customerMemberships).toHaveBeenCalledTimes(1);
 });
 it('seals membership references before cancellation, preserves failures, and captures in-flight references on retry',async()=>{
  const member={id:'member-one',beautician_id:profile.id,membership_id:'plan-one',stripe_account_id:'acct_member',stripe_customer_id:null,stripe_subscription_id:null,status:'checkout_pending'};
  store.membershipInventory.mockImplementation(async()=>[structuredClone(member)]);
  operations.customerMemberships.mockImplementationOnce(async snapshot=>{
   expect(JSON.parse(row.snapshot_encrypted).connections.memberships).toEqual([member]);
   expect(snapshot.connections.memberships[0].id).toBe('member-one');
   throw new Error('In-flight checkout');
  });
  expect((await service.request(user)).pending_step).toBe('customer_memberships');
  expect(operations.business).not.toHaveBeenCalled();expect(operations.auth).not.toHaveBeenCalled();
  member.stripe_customer_id='cus_late';member.stripe_subscription_id='sub_late';member.status='active';
  operations.customerMemberships.mockImplementationOnce(async snapshot=>{
   expect(snapshot.connections.memberships[0].stripe_subscription_id).toBe('sub_late');
   for(const value of ['cus_late','sub_late','acct_member'])expect(row.billing_reference_hashes).toContain(createHash('sha256').update(value).digest('hex'));
  });
  expect((await service.request(user)).completed).toBe(true);
  expect(operations.customerMemberships).toHaveBeenCalledTimes(2);
 });
 it('does not proceed when membership inventory is unreadable or crosses tenants',async()=>{
  store.membershipInventory.mockRejectedValueOnce(new Error('Read failed'));
  expect((await service.request(user)).pending_step).toBe('membership_inventory_v1');
  expect(operations.customerMemberships).not.toHaveBeenCalled();expect(operations.business).not.toHaveBeenCalled();
  store.membershipInventory.mockResolvedValueOnce([{id:'foreign',beautician_id:'other'}]);
  expect((await service.request(user)).status).toBe('needs_review');
  expect(operations.business).not.toHaveBeenCalled();
 });
 it('seals new connections after durable intent and before any erase',async()=>{
  const connections={email:{provider:'google',credentials:'email-secret',status:'connected'},google_reviews:{tokens:'review-secret'},whatsapp:{credentials:'wa-secret',mode:'embedded',phone_id:'123'}};
  store.inventory.mockImplementation(async()=>{expect(row).not.toBeNull();return {profile,connections};});
  operations.providers.google.mockRejectedValue(new CleanupReviewRequired('review'));
  operations.business.mockImplementation(async snapshot=>{
   expect(snapshot.connections).toEqual({...connections,memberships:[],vouchers:[]});
   expect(JSON.parse(row.snapshot_encrypted).connections).toEqual({...connections,memberships:[],vouchers:[]});
   expect(row.completed_steps.inventory_v2).toBe(true);
  });
  const result=await service.request(user);
  expect(result.completed).toBe(false);
  expect(JSON.stringify(result)).not.toMatch(/email-secret|review-secret|wa-secret/);
 });
 it('leaves all recoverable data intact if any connection inventory read fails',async()=>{
  store.inventory.mockRejectedValueOnce(new Error('connection table unavailable'));
  const failed=await service.request(user);
  expect(failed.completed).toBe(false);expect(row.pending_step).toBe('inventory_v2');
  expect(operations.business).not.toHaveBeenCalled();expect(operations.billing).not.toHaveBeenCalled();
  expect((await service.retryPending()).completed).toBe(1);
 });
 it('does not treat a missing inventory field or wrong tenant as an empty connection',async()=>{
  store.inventory.mockResolvedValueOnce({profile,connections:{email:null}})
   .mockResolvedValueOnce({profile:{...profile,id:'other'},connections:{email:null,google_reviews:null,whatsapp:null}});
  expect((await service.request(user)).status).toBe('needs_review');
  expect((await service.request(user)).status).toBe('needs_review');
  expect(operations.business).not.toHaveBeenCalled();
 });
 it('retries the access freeze before taking the inventory',async()=>{
  operations.access.mockRejectedValueOnce(new Error('auth unavailable'));
  expect((await service.request(user)).completed).toBe(false);
  expect(store.inventory).not.toHaveBeenCalled();expect(operations.business).not.toHaveBeenCalled();
  expect((await service.request(user)).completed).toBe(true);
 });
 it('continues independent provider cleanup and Auth removal when a provider needs review',async()=>{
  operations.providers.google.mockRejectedValue(new CleanupReviewRequired('provider review'));
  operations.providers.whatsapp=vi.fn(async()=>{});
  const result=await service.request(user);
  expect(result.status).toBe('needs_review');expect(row.pending_step).toBe('provider_google');
  expect(operations.providers.whatsapp).toHaveBeenCalledTimes(1);
  expect(operations.auth).toHaveBeenCalledTimes(1);
  expect(row.snapshot_encrypted).not.toBeNull();
 });
});

describe('provider and storage boundaries',()=>{
 it('uses current online voucher balances in preflight and passes saved refs to cleanup',async()=>{
  const voucherInventory=vi.fn(async()=>[{id:'v1',beautician_id:'b1',outstanding_cents:1200}]);
  const closeVouchers=vi.fn(async()=>({checked:1}));
  const ops=createDeletionOperations({}, {stripe:null,voucherInventory,closeVouchers});
  await expect(ops.preflight(profile)).rejects.toMatchObject({code:'voucher_credit_outstanding',status:409});
  expect(closeVouchers).not.toHaveBeenCalled();
  voucherInventory.mockResolvedValueOnce([{id:'v1',beautician_id:'b1',outstanding_cents:0}]);
  await expect(ops.preflight(profile)).resolves.toBeUndefined();
  const references=[{id:'v1',beautician_id:'b1',checkout_session_id:'cs_saved'}];
  await ops.customerVouchers({beautician_id:'b1',connections:{vouchers:references}});
  expect(closeVouchers).toHaveBeenCalledWith('b1',references);
 });
 it('requires a confirmed future ban before continuing cleanup',async()=>{
  const updateUserById=vi.fn().mockResolvedValueOnce({data:{user:{id:'u1'}}}).mockResolvedValueOnce({data:{user:{id:'u1',banned_until:'2126-01-01T00:00:00Z'}}});
  const operation=createDeletionOperations({auth:{admin:{updateUserById}}},{stripe:null}).access;
  await expect(operation({auth_id:'u1'})).rejects.toThrow('not confirmed');
  await expect(operation({auth_id:'u1'})).resolves.toBeUndefined();
  expect(updateUserById).toHaveBeenLastCalledWith('u1',{ban_duration:'876000h'});
 });
 it.each(['returned','thrown','malformed'])('does not treat %s auth deletion failure as success',async kind=>{
  const db={auth:{admin:{deleteUser:async()=>{if(kind==='thrown')throw new Error('offline');return kind==='returned'?{error:{message:'denied'}}:{};}}}};
  await expect(createDeletionOperations(db,{stripe:null}).auth({auth_id:'u1'})).rejects.toBeDefined();
 });
 it('allows retry after auth has already been removed',async()=>{
  const db={auth:{admin:{deleteUser:async()=>({error:{code:'user_not_found',status:404}})}}};
  await expect(createDeletionOperations(db,{stripe:null}).auth({auth_id:'u1'})).resolves.toBeUndefined();
 });
 it('verifies an empty successful Auth deletion response by looking up the same account',async()=>{
  const deleteUser=vi.fn(async()=>({data:{user:{}},error:null}));
  const getUserById=vi.fn(async()=>({data:{user:null},error:{code:'user_not_found',status:404}}));
  const db={auth:{admin:{deleteUser,getUserById}}};
  await expect(createDeletionOperations(db,{stripe:null}).auth({auth_id:'u1'})).resolves.toBeUndefined();
  expect(deleteUser).toHaveBeenCalledWith('u1');expect(getUserById).toHaveBeenCalledWith('u1');
 });
 it.each([
  ['the account still exists',{data:{user:{id:'u1'}},error:null}],
  ['lookup returns another account',{data:{user:{id:'other'}},error:null}],
  ['lookup has no account and no explicit absence error',{data:{user:null},error:null}],
  ['lookup fails temporarily',{data:{user:null},error:{status:503,message:'offline'}}],
  ['lookup has a missing-user code with a server error',{data:{user:null},error:{status:503,code:'user_not_found'}}],
  ['lookup returns an unrelated 404',{data:{user:null},error:{status:404,code:'route_not_found'}}],
 ])('keeps empty Auth deletion pending when %s',async(_reason,verification)=>{
  const db={auth:{admin:{deleteUser:async()=>({data:{user:{}},error:null}),getUserById:async()=>verification}}};
  await expect(createDeletionOperations(db,{stripe:null}).auth({auth_id:'u1'})).rejects.toBeDefined();
 });
 it('does not reinterpret a different deleted user as confirmation',async()=>{
  const getUserById=vi.fn();
  const db={auth:{admin:{deleteUser:async()=>({data:{user:{id:'other'}},error:null}),getUserById}}};
  await expect(createDeletionOperations(db,{stripe:null}).auth({auth_id:'u1'})).rejects.toThrow('unexpected user');
  expect(getUserById).not.toHaveBeenCalled();
 });
 it('accepts the matching deleted user without another lookup',async()=>{
  const getUserById=vi.fn();
  const db={auth:{admin:{deleteUser:async()=>({data:{user:{id:'u1'}},error:null}),getUserById}}};
  await expect(createDeletionOperations(db,{stripe:null}).auth({auth_id:'u1'})).resolves.toBeUndefined();
  expect(getUserById).not.toHaveBeenCalled();
 });
 it('a transient Stripe customer lookup does not lose or delete billing references',async()=>{
  const stripe={customers:{retrieve:vi.fn().mockRejectedValue(new Error('timeout')),del:vi.fn()}};
  await expect(deleteBilling(profile,stripe)).rejects.toThrow();expect(stripe.customers.del).not.toHaveBeenCalled();
 });
 it('requires server billing ownership metadata before deleting the customer',async()=>{
  const stripe={customers:{retrieve:async()=>({metadata:{beautician_id:'other'}}),del:vi.fn()}};
  await expect(deleteBilling({...profile,beautician_id:'b1'},stripe)).rejects.toBeInstanceOf(CleanupReviewRequired);expect(stripe.customers.del).not.toHaveBeenCalled();
 });
 it('customer deletion is confirmed and repeated deletion is idempotent',async()=>{
  const stripe={customers:{retrieve:vi.fn().mockResolvedValueOnce({metadata:{beautician_id:'b1'}}).mockResolvedValueOnce({deleted:true}),del:vi.fn(async()=>({deleted:true}))}};
  await deleteBilling({...profile,beautician_id:'b1'},stripe);await deleteBilling({...profile,beautician_id:'b1'},stripe);expect(stripe.customers.del).toHaveBeenCalledTimes(1);
 });
 it('storage removal checks returned errors and retries the actual inventory',async()=>{
  const remove=vi.fn().mockResolvedValueOnce({error:{message:'offline'}}).mockResolvedValueOnce({data:[]});
  const db={rpc:vi.fn().mockResolvedValueOnce({data:[{bucket_id:'private',name:'b1/photo'}]}).mockResolvedValueOnce({data:[{bucket_id:'private',name:'b1/photo'}]}).mockResolvedValueOnce({data:[]}),storage:{from:()=>({remove})}};
  await expect(deleteStoredObjects({auth_id:'u1',beautician_id:'b1'},db)).rejects.toBeDefined();
  await deleteStoredObjects({auth_id:'u1',beautician_id:'b1'},db);expect(remove).toHaveBeenNthCalledWith(2,['b1/photo']);
 });
 it('legacy Apple identity stays pending without a revocable token',async()=>{
  await expect(createDeletionOperations({}, {stripe:null}).providers.apple({identity_providers:['apple']})).rejects.toBeInstanceOf(CleanupReviewRequired);
 });
});

describe('connection-specific provider cleanup',()=>{
 const reviewSecret='review-oauth-secret', emailKey='11'.repeat(32);
 const reviewKey=createHash('sha256').update(`florrie.google-reviews.tokens:${reviewSecret}`).digest('hex');
 const env={OAUTH_STATE_SECRET:reviewSecret,EMAIL_CONNECTIONS_KEY:emailKey};
 it('decrypts Google review and Gmail credentials with their own keys and revokes both',async()=>{
  const request=vi.fn(async()=>({status:200}));
  const providers=createDeletionOperations({}, {stripe:null,request,env}).providers;
  const snapshot={connections:{google_reviews:{tokens:encrypt({refresh_token:'review-token'},reviewKey)},email:{provider:'google',credentials:encrypt({refresh_token:'gmail-token'},emailKey),status:'connected'}}};
  await providers.google_reviews(snapshot);await providers.email_google(snapshot);
  expect(request.mock.calls.map(([,init])=>new URLSearchParams(init.body).get('token'))).toEqual(['review-token','gmail-token']);
  expect(request.mock.calls.every(([url,init])=>url==='https://oauth2.googleapis.com/revoke' && init.redirect==='error')).toBe(true);
 });
 it('accepts an explicit already-invalid Google token but not an arbitrary failure',async()=>{
  const request=vi.fn().mockResolvedValueOnce({status:400,json:async()=>({error:'invalid_token'})})
   .mockResolvedValueOnce({status:400,json:async()=>({error:'invalid_request'})})
   .mockResolvedValueOnce({status:503,json:async()=>({error:'unavailable'})});
  const revoke=createDeletionOperations({}, {stripe:null,request}).providers.google;
  const snapshot={google_calendar_tokens:{refresh_token:'saved-token'}};
  await expect(revoke(snapshot)).resolves.toBeUndefined();
  await expect(revoke(snapshot)).rejects.toBeInstanceOf(CleanupReviewRequired);
  await expect(revoke(snapshot)).rejects.not.toBeInstanceOf(CleanupReviewRequired);
 });
 it('cannot forget Microsoft or embedded WhatsApp merely because old profile fields are empty',async()=>{
  const providers=createDeletionOperations({}, {stripe:null}).providers;
  await expect(providers.email_microsoft({connections:{email:{provider:'microsoft',credentials:'sealed',status:'connected'}}})).rejects.toBeInstanceOf(CleanupReviewRequired);
  await expect(providers.whatsapp({connections:{whatsapp:{mode:'embedded',credentials:'sealed',phone_id:'123'}}})).rejects.toBeInstanceOf(CleanupReviewRequired);
 });
 it('does not make a provider request if a credential key is missing or the payload cannot be decrypted',async()=>{
  const request=vi.fn(),snapshot={connections:{google_reviews:{tokens:encrypt({access_token:'hidden'},reviewKey)}}};
  await expect(createDeletionOperations({}, {stripe:null,request,env:{}}).providers.google_reviews(snapshot)).rejects.toThrow();
  await expect(createDeletionOperations({}, {stripe:null,request,env:{OAUTH_STATE_SECRET:'wrong'}}).providers.google_reviews(snapshot)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
 });
});

it('preserves an SMS-only channel and requires provider cleanup before completion', async()=>{
 const snapshot=deletionSnapshot({id:'b1',sms_channel_id:'channel-owned'},user);
 expect(snapshot.sms_channel_id).toBe('channel-owned');
 await expect(createDeletionOperations({}, {stripe:null}).providers.sms(snapshot)).rejects.toBeInstanceOf(CleanupReviewRequired);
});

it('can recover after a lost DELETE response on another server without creating another job', async () => {
 const server = () => createAccountDeletionService({store,operations,encode:JSON.stringify,decode:JSON.parse,receiptSecret:'ab'.repeat(32)});
 const receipt = await server().prepareReceipt(user);
 expect(receipt).toMatch(/^[A-Za-z0-9_-]{43}$/);
 expect(await server().publicStatus(receipt)).toBeNull();
 expect(await server().retryByToken(receipt)).toBeNull();
 expect(row).toBeNull();
 const other = await server().prepareReceipt({id:'another-owner'});
 expect(other).not.toBe(receipt);
 await expect(server().request(user,other)).rejects.toMatchObject({code:'deletion_receipt_changed'});
 expect(row).toBeNull();
 await server().request(user,receipt);
 expect((await server().publicStatus(receipt)).completed).toBe(true);
 expect((await server().retryByToken(receipt)).completed).toBe(true);
 expect(await server().publicStatus(other)).toBeNull();
 expect(operations.auth).toHaveBeenCalledTimes(1);
});
