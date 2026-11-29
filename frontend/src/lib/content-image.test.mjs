import test from 'node:test';
import assert from 'node:assert/strict';
import {isPrivateContentUrl,resolveContentImage} from './content-image.js';
test('renews private previews without mutating saved refs or persisting bearer links',async()=>{
 const source='https://fictional.supabase.co/storage/v1/object/authenticated/florrie-private/salon/gallery/photo.jpg';
 let count=0; const sign=async value=>{assert.equal(value,source);return `https://fictional.supabase.co/signed?token=${++count}`;};
 assert.equal(isPrivateContentUrl(source),true);
 assert.match(await resolveContentImage(source,{sign}),/token=1/);
 assert.match(await resolveContentImage(source,{sign}),/token=2/);
 assert.match(source,/authenticated/);
 await assert.rejects(resolveContentImage(source,{sign:async()=>null}),/private photo/);
});
test('retains local previews and existing published image links',async()=>{
 for(const source of ['blob:https://florrie.ai/preview','/florrie-petal.svg','https://example.com/published.jpg'])
  assert.equal(await resolveContentImage(source,{sign:()=>{throw Error('must not sign');}}),source);
});
