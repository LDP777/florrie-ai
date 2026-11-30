import { describe, expect, it, vi } from 'vitest';
import { parseReviewArgs, runReviewCommand, safeInventory } from '../../scripts/client-erasure-reviews.mjs';
const owner='11111111-1111-4111-8111-111111111111',request='33333333-3333-4333-8333-333333333333',hash='a'.repeat(64);
const args=['resolve','--owner',owner,'--request',request,'--item-index','0','--item-hash',hash,'--action','removed','--evidence','CASE-1','--operator','levi.pither','--confirm-reviewed'];

describe('operator client erasure review command',()=>{
 it('requires an explicit reviewed confirmation and owner/request identity',()=>{
  expect(()=>parseReviewArgs(args.filter(a=>a!=='--confirm-reviewed'))).toThrow('confirm-reviewed');
  expect(()=>parseReviewArgs(['show','--request',request])).toThrow('owner');
  expect(()=>parseReviewArgs(['show','--owner',owner])).toThrow('request');
 });
 it('rejects unknown, duplicate and malformed item arguments',()=>{
  expect(()=>parseReviewArgs([...args,'--force'])).toThrow('Unknown');
  expect(()=>parseReviewArgs([...args,'--owner',owner])).toThrow('repeated');
  const bad=args.map(a=>a==='0'?'-1':a);expect(()=>parseReviewArgs(bad)).toThrow('item index');
  expect(()=>parseReviewArgs(args.map(a=>a===hash?'bad-hash':a))).toThrow('exact item hash');
 });
 it('rejects signed evidence links and personal contact details as operator references',()=>{
  expect(()=>parseReviewArgs(args.map(a=>a==='CASE-1'?'https://private.example/?token=SECRET':a))).toThrow('non-secret');
  expect(()=>parseReviewArgs(args.map(a=>a==='levi.pither'?'levi@example.test':a))).toThrow('non-secret');
 });
 it('supports read-only help without constructing a service client',()=>{
  expect(parseReviewArgs(['--help'])).toEqual({command:'help'});
  expect(parseReviewArgs(['list','--owner',owner])).toEqual({command:'list',owner});
  expect(parseReviewArgs(['due','--owner',owner])).toEqual({command:'due',owner});
 });
 it('requires a basis file and timezone-qualified review date only for retained records',()=>{
  const retained=args.map(a=>a==='removed'?'retained_with_lawful_basis':a);
  expect(()=>parseReviewArgs(retained)).toThrow('basis-file');
  expect(()=>parseReviewArgs([...retained,'--basis-file','/private/basis.txt','--review-due','2099-01-01'])).toThrow('timezone');
  expect(()=>parseReviewArgs([...args,'--basis-file','/private/basis.txt'])).toThrow('Only retained');
  expect(parseReviewArgs([...retained,'--basis-file','/private/basis.txt','--review-due','2099-01-01T00:00:00Z'])).toMatchObject({
   action:'retained_with_lawful_basis',basisFile:'/private/basis.txt',reviewDue:'2099-01-01T00:00:00.000Z'});
 });
 it('passes exact item-bound evidence without fetching or deleting provider content',async()=>{
  const rpc=vi.fn().mockResolvedValue({data:{status:'completed',completion_result:'erased'},error:null});
  const result=await runReviewCommand(parseReviewArgs(args),{db:{rpc}});
  expect(rpc).toHaveBeenCalledExactlyOnceWith('confirm_client_erasure_review',{
   p_owner:owner,p_request:request,p_item_index:0,p_item_hash:hash,p_action:'removed',
   p_reference:'CASE-1',p_operator:'levi.pither',p_basis:null,p_review_due:null});
  expect(result).toEqual({status:'completed',completion_result:'erased'});
 });
 it('reads the restricted basis file and rejects expired review dates before calling the service',async()=>{
  const retained=parseReviewArgs([...args.map(a=>a==='removed'?'retained_with_lawful_basis':a),'--basis-file','/private/basis.txt','--review-due','2099-01-01T00:00:00Z']);
  const rpc=vi.fn().mockResolvedValue({data:{status:'completed',completion_result:'completed_with_retained_records'},error:null});
  const readBasis=vi.fn().mockReturnValue(' Identified legal hold under CASE-LEGAL-1. ');
  await runReviewCommand(retained,{db:{rpc},readBasis});
  expect(readBasis).toHaveBeenCalledWith('/private/basis.txt');
  expect(rpc.mock.calls[0][1]).toMatchObject({p_basis:'Identified legal hold under CASE-LEGAL-1.',p_review_due:'2099-01-01T00:00:00.000Z'});
  rpc.mockClear();
  await expect(runReviewCommand(retained,{db:{rpc},readBasis,now:()=>new Date('2100-01-01T00:00:00Z')})).rejects.toThrow('future');
  expect(rpc).not.toHaveBeenCalled();
 });
 it('does not echo database errors containing provider or client secrets',async()=>{
  const rpc=vi.fn().mockResolvedValue({error:{code:'22023',message:'SIGNED-URL-SECRET customer@example.test'}});
  await expect(runReviewCommand(parseReviewArgs(args),{db:{rpc}})).rejects.toThrow('Review evidence was not saved');
  try {await runReviewCommand(parseReviewArgs(args),{db:{rpc}});} catch(error) {
   expect(error.message).not.toMatch(/SECRET|customer@example/);
  }
 });
 it('omits signed/external attachment references and basis text from console inventory',()=>{
  const result=safeInventory({request_id:request,beautician_id:owner,status:'needs_review',items:[
   {item_index:0,item_hash:hash,item:{type:'attachment',reference:'https://external.example/private.jpg?token=SECRET'}},
   {item_index:1,item_hash:hash,item:{type:'provider_record',provider:'stripe',reference:'cus_example'}},
   {item_index:2,item_hash:hash,item:{type:'training_record',id:'student-id',email:'client@example.test'}},
  ],evidence:[{item_index:1,action:'retained_with_lawful_basis',lawful_basis:'sensitive basis text',evidence_reference:'CASE-1'}]});
  const json=JSON.stringify(result);
  expect(json).not.toMatch(/SECRET|private.jpg|client@example|sensitive basis/);
  expect(result.items[0].item).toMatchObject({type:'attachment',reference_host:'external.example'});
  expect(result.items[0].item.reference_sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(result.items[1].item.reference).toBe('cus_example');
  expect(result.items[2].item).toEqual({type:'training_record',id:'student-id'});
 });
});
