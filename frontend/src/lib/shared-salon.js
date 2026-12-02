import { supabase } from './supabase.js';
import { API_BASE } from './config.js';
import { apiFetch } from './api-fetch.js';

export async function salonRequest(path='', {method='GET',body,signal,authId}={}) {
  if(!supabase)throw new Error('Sign in to open your shared salon.');
  const {data,error}=await supabase.auth.getSession();
  const session=data?.session;
  if(error || !session?.access_token || (authId && session.user?.id!==authId))throw new Error('Your sign-in changed. Reload to continue.');
  const response=await apiFetch(`${API_BASE}/api/salon${path}`,{
    method,cache:'no-store',signal:signal || AbortSignal.timeout(20000),
    headers:{Authorization:`Bearer ${session.access_token}`,'Content-Type':'application/json'},
    ...(body===undefined?{}:{body:JSON.stringify(body)}),
  });
  const payload=await response.json().catch(()=>null);
  const current=await supabase.auth.getSession();
  if(current.data?.session?.user?.id!==session.user.id)throw new Error('Your sign-in changed. Reload to continue.');
  if(!response.ok || !payload) {
    const failure=new Error(payload?.error || 'Could not load your shared salon. Please try again.');
    failure.status=response.status;
    throw failure;
  }
  return payload;
}

export function salonDate(timezone='Europe/London',now=new Date()) {
  return new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
}
export function nextSalonDate(date) {
  return new Date(Date.parse(`${date}T12:00:00Z`)+86400000).toISOString().slice(0,10);
}
export function invitationToken(hash) {
  const token=new URLSearchParams(String(hash || '').replace(/^#/, '')).get('invite');
  return token && /^[a-f0-9]{64}$/.test(token)?token:null;
}
export function salonJoinUrl(path) {
  // A link copied inside the native app still opens the public web app.
  const web=/^https:\/\//.test(window.location.origin)?window.location.origin:'https://florrie.ai';
  return new URL(path,web).href;
}
