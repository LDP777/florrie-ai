import { useEffect, useMemo, useRef, useState } from 'react';
import Button from './ui/Button.jsx';
import { API_BASE } from '../lib/config.js';
import { supabase } from '../lib/supabase.js';
import { isNativeApp } from '../lib/platform.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import { startWhatsAppConnection } from '../lib/whatsapp-connect.js';
import { createOwnerAuth } from '../lib/owner-auth.js';

export default function WhatsAppSignup({ onReturn, owner }) {
  return owner?.id ? <SignupForOwner key={owner.id} onReturn={onReturn} owner={owner}/> : null;
}

function SignupForOwner({ onReturn, owner }) {
  const [availability,setAvailability] = useState(null);
  const [error,setError] = useState('');
  const [opening,setOpening] = useState(false);
  const [retry,setRetry] = useState(0);
  const [mode,setMode] = useState('business_app');
  const alive = useRef(true), blocked = useRef(false);
  const checkedAuth = useMemo(() => createOwnerAuth({ auth: supabase.auth, authId: owner.auth_id,
    isCurrent: () => alive.current && !blocked.current }), [owner.auth_id]);
  useEffect(() => {
    alive.current = true;
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || session?.user?.id && session.user.id !== owner.auth_id) {
        blocked.current = true; setAvailability(null);
        setError('Reopen connections for your signed-in salon.');
      }
    });
    return () => { alive.current = false; data?.subscription?.unsubscribe(); };
  }, [owner.auth_id]);
  useEffect(()=>{
    let active=true;
    setError(''); setAvailability(null);
    readAuthenticatedJson({auth:checkedAuth,url:`${API_BASE}/api/whatsapp/embedded/availability`})
      .then(d=>{
        if(typeof d.available !== 'boolean') throw new Error('Incomplete setup status');
        if(active && !blocked.current)setAvailability(d);
      })
      .catch(()=>{if(active && !blocked.current)setError('Could not check WhatsApp setup. Try again.');});
    return()=>{active=false;};
  },[retry,checkedAuth]);
  useEffect(()=>{
    const visible=()=>{if(document.visibilityState==='visible')onReturn();};
    document.addEventListener('visibilitychange',visible);
    let listener,cancelled=false;
    if(isNativeApp()) import('@capacitor/browser').then(async({Browser})=>{
      listener=await Browser.addListener('browserFinished',()=>onReturn());
      if(cancelled)await listener.remove();
    }).catch(()=>{});
    return()=>{cancelled=true;document.removeEventListener('visibilitychange',visible);void listener?.remove();};
  },[onReturn]);
  async function connect(){
    if(opening || blocked.current || !(mode==='business_app'?availability?.business_app_available:availability?.available))return;
    setOpening(true);setError('');
    try{await startWhatsAppConnection({api:API_BASE,native:isNativeApp(),mode,
      beforeOpen:()=>checkedAuth.getSession(),getToken:async()=>{
      const {data,error:sessionError}=await checkedAuth.getSession();
      if(sessionError)throw new Error('Please sign in again.');
      return data.session?.access_token;
    }});}catch(e){if(alive.current)setError(e.message);}finally{if(alive.current)setOpening(false);}
  }
  return <section style={{background:'var(--surface, #FFFCF9)',border:'1px solid var(--border)',borderRadius:24,padding:24,marginTop:20}}>
    <h2 style={{fontFamily:'var(--font-serif)',margin:'0 0 12px'}}>Your WhatsApp, connected</h2>
    <p>Sign in to Meta, choose your salon and verify its number. You can do this on your own phone.</p>
    <fieldset style={{border:0,padding:0,margin:'16px 0'}}><legend>Which number do you want to use?</legend>
      <label style={{display:'flex',gap:10,padding:'14px 0',minHeight:44}}><input type="radio" name="whatsapp-mode" disabled={opening} checked={mode==='business_app'} onChange={()=>setMode('business_app')} />My existing WhatsApp Business app number</label>
      <label style={{display:'flex',gap:10,padding:'14px 0',minHeight:44}}><input type="radio" name="whatsapp-mode" disabled={opening} checked={mode==='cloud_api'} onChange={()=>setMode('cloud_api')} />A separate business number</label>
    </fieldset>
    <p style={{color:'var(--text-muted)'}}>{mode==='business_app'?'Keep using your WhatsApp Business app, number and chats. Personal WhatsApp accounts need a separate business setup.':'Use a separate business number that can receive a verification text or call. Keep your current WhatsApp account and chats.'}</p>
    {error&&<p role="alert">{error}</p>}
    {(mode==='business_app'?availability?.business_app_available:availability?.available) ? <Button onClick={connect} disabled={opening}>{opening?'Opening Meta…':'Continue with Meta'}</Button>
      : error ? !blocked.current && <Button variant="secondary" onClick={()=>setRetry(n=>n+1)}>Retry</Button>
      : <p>{availability?mode==='business_app'?'Connecting an existing WhatsApp Business app is being checked before release. Keep using your app; do not delete or move your number.':'Self-service setup is being checked before release. You can keep using Florrie and return here when it is ready.':'Checking setup…'}</p>}
    <p style={{fontSize:13,color:'var(--text-muted)',marginBottom:0}}>After setup, return to Florrie and check a test enquiry in Connections. Your reply settings stay as you chose them.</p>
  </section>;
}
