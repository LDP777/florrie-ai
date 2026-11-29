import ChannelLogo from './ui/ChannelLogo.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import Button from './ui/Button.jsx';
import { API_BASE } from '../lib/config.js';
import { supabase } from '../lib/supabase.js';
import { isNativeApp } from '../lib/platform.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import { startWhatsAppConnection } from '../lib/whatsapp-connect.js';
import { createOwnerAuth } from '../lib/owner-auth.js';

export default function WhatsAppSignup({ onReturn, owner, compact = false }) {
  return owner?.id ? <SignupForOwner key={owner.id} onReturn={onReturn} owner={owner} compact={compact}/> : null;
}

function SignupForOwner({ onReturn, owner, compact }) {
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
    const visible=()=>{if(document.visibilityState==='visible')onReturn?.();};
    document.addEventListener('visibilitychange',visible);
    let listener,cancelled=false;
    if(isNativeApp()) import('@capacitor/browser').then(async({Browser})=>{
      listener=await Browser.addListener('browserFinished',()=>onReturn?.());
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
  const available = mode === 'business_app' ? availability?.business_app_available : availability?.available;
  return <section className={compact ? 'mc-wa-signup' : undefined} aria-label="Choose your WhatsApp number" style={compact ? undefined : {background:'var(--surface, #FFFCF9)',border:'1px solid var(--border)',borderRadius:24,padding:24,marginTop:20}}>
    {!compact && <><h2 style={{fontFamily:'var(--font-serif)',margin:'0 0 12px'}}>Connect WhatsApp</h2>
    <p>Sign in with Meta and choose your salon’s number.</p></>}
    <fieldset className="mc-number-options" style={{border:0,padding:0,margin:'16px 0'}}><legend>Which number will you use?</legend>
      <label className="mc-number-option" style={{display:'flex',gap:10,padding:'14px 12px',minHeight:44}}><input type="radio" name="whatsapp-mode" disabled={opening} checked={mode==='business_app'} onChange={()=>setMode('business_app')} /><span>My WhatsApp Business app number</span></label>
      <label className="mc-number-option" style={{display:'flex',gap:10,padding:'14px 12px',minHeight:44}}><input type="radio" name="whatsapp-mode" disabled={opening} checked={mode==='cloud_api'} onChange={()=>setMode('cloud_api')} /><span>A separate business number</span></label>
    </fieldset>
    {available && <p className="mc-detail">{mode==='business_app'?'Keep your Business app and number. Meta will explain what changes and ask whether to share chat history.':'Use a number that isn’t on WhatsApp and can receive a verification text or call.'}</p>}
    {error&&<p role="alert" className="mc-alert">{error}</p>}
    {available ? <Button fullWidth={compact} onClick={connect} disabled={opening}><ChannelLogo channel="whatsapp" tone="white" size={20}/>{opening?'Opening Meta…':'Continue with Meta'}</Button>
      : error ? !blocked.current && <Button variant="secondary" onClick={()=>setRetry(n=>n+1)}>Retry</Button>
      : <p className="mc-note" role="status">{availability?mode==='business_app'?'This option isn’t ready yet. Keep your WhatsApp account and chats; don’t delete or move your number.':'Connection is being prepared for your salon. You can finish the rest of your setup now.':'Checking setup…'}</p>}
    {available && <p className="mc-detail" style={{marginBottom:0}}>Next: sign in with Meta, then return here for a test enquiry.</p>}
  </section>;
}
