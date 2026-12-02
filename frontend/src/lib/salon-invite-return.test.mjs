import test from 'node:test';
import assert from 'node:assert/strict';
import { salonInvitePath, salonInviteFromLocation, rememberSalonInvite, readSalonInvite, clearSalonInvite } from './salon-invite-return.js';
const path='/salon#invite='+'a'.repeat(64),now=10000;
const storage=()=>{const data=new Map();return{setItem:(k,v)=>data.set(k,v),getItem:k=>data.get(k),removeItem:k=>data.delete(k)};};
test('only an exact local salon invite can become a return destination',()=>{
 assert.equal(salonInvitePath(path),path);
 for(const value of ['https://evil.example'+path,'//evil.example'+path,'/salon?next=https://evil.example#invite='+'a'.repeat(64),path+'&next=/money',path+'\n','/money',null,{},'/salon#invite=short',path.toUpperCase()])assert.equal(salonInvitePath(value),null);
 assert.equal(salonInviteFromLocation({pathname:'/salon',hash:'#invite='+'a'.repeat(64),search:''}),path);
 assert.equal(salonInviteFromLocation({pathname:'/salon',hash:'#invite='+'a'.repeat(64),search:'?next=/money'}),null);
});
test('password and OAuth sign-in retain a valid invite for up to an hour',()=>{
 const store=storage();rememberSalonInvite(path,store,now);assert.equal(readSalonInvite(store,now+1),path);assert.equal(readSalonInvite(store,now+3600000),null);clearSalonInvite(store);assert.equal(readSalonInvite(store,now),null);
});
test('blocked or tampered storage cannot create an external redirect',()=>{
 const broken={getItem(){throw Error('Blocked');},setItem(){throw Error('Blocked');},removeItem(){throw Error('Blocked');}};
 assert.equal(rememberSalonInvite(path,broken,now),path);assert.equal(readSalonInvite(broken,now),null);clearSalonInvite(broken);
 const tampered={getItem:()=>JSON.stringify({path:'https://evil.example',expiresAt:now+1000})};assert.equal(readSalonInvite(tampered,now),null);
 assert.equal(readSalonInvite({getItem:()=>'{broken'},now),null);
});
