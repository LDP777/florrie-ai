const key='florrie_pending_salon_invite';
const ttl=60*60*1000;

// This is deliberately not a general returnTo redirect. Only a complete salon
// invitation fragment can cross sign-in, and it never leaves this app origin.
export function salonInvitePath(value) {
  return typeof value==='string' && /^\/salon#invite=[a-f0-9]{64}$/.test(value)?value:null;
}
export function salonInviteFromLocation(location) {
  if(location?.pathname!=='/salon' || location.search)return null;
  return salonInvitePath(`${location.pathname}${location.hash || ''}`);
}
export function rememberSalonInvite(value,storage,now=Date.now()) {
  const path=salonInvitePath(value);
  if(!path)return null;
  try{storage ??= globalThis.sessionStorage;storage?.setItem(key,JSON.stringify({path,expiresAt:now+ttl}));}catch{/* Router state still preserves password sign-in. */}
  return path;
}
export function readSalonInvite(storage,now=Date.now()) {
  try{
    storage ??= globalThis.sessionStorage;
    const saved=JSON.parse(storage?.getItem(key) || 'null');
    if(saved && Number.isFinite(saved.expiresAt) && saved.expiresAt>now && saved.expiresAt<=now+ttl)return salonInvitePath(saved.path);
  }catch{/* A blocked or invalid store cannot create a redirect. */}
  return null;
}
export function clearSalonInvite(storage) {
  try{storage ??= globalThis.sessionStorage;storage?.removeItem(key);}catch{/* Clearing the fragment also removes it from the current page. */}
}
