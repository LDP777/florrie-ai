import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useBeautician } from '../lib/supabase.js';
import { clearSalonInvite } from '../lib/salon-invite-return.js';
import { salonRequest, salonDate, nextSalonDate, invitationToken, salonJoinUrl } from '../lib/shared-salon.js';
import Button from '../components/ui/Button.jsx';
import PageHeader from '../components/ui/PageHeader.jsx';
import PageLoader from '../components/PageLoader.jsx';

const scope='availability_and_resources';
const time=stamp=>String(stamp || '').slice(11,16);
const prettyDate=value=>new Date(`${value}T12:00:00Z`).toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'});
function Field({label,children}) { return <label className="salon-field"><span>{label}</span>{children}</label>; }
function Sharing({value,onChange}) {
  return <label className="salon-check"><input type="checkbox" checked={value} onChange={event=>onChange(event.target.checked)} /><span>Share busy times from my Florrie diary<small>Members can see when you have bookings. Client names, treatments and notes stay private.</small></span></label>;
}
function Alert({children}) { return children?<p role="alert" className="salon-alert">{children}</p>:null; }

export default function SharedSalon() {
  const {beautician,loading:profileLoading}=useBeautician();
  const location=useLocation(),navigate=useNavigate();
  const token=invitationToken(location.hash);
  useEffect(()=>{if(token)clearSalonInvite();},[token]);
  const [salons,setSalons]=useState([]),[selected,setSelected]=useState('');
  const [snapshot,setSnapshot]=useState(null),[date,setDate]=useState(()=>salonDate());
  const [loading,setLoading]=useState(true),[loadError,setLoadError]=useState('');
  const [pending,setPending]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [create,setCreate]=useState(false),[panel,setPanel]=useState('availability');
  const loadVersion=useRef(0),mounted=useRef(true),pendingRef=useRef(false);
  const authId=beautician?.auth_id;
  const request=useCallback((path,options={})=>salonRequest(path,{...options,authId}),[authId]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;loadVersion.current++;};},[]);

  const loadList=useCallback(async(preferred)=>{
    const data=await request();
    if(!mounted.current)return;
    setSalons(data.salons);
    setSelected(current=>data.salons.some(s=>s.id===(preferred || current))?(preferred || current):(data.salons[0]?.id || ''));
    setLoading(false);setLoadError('');
  },[request]);
  useEffect(()=>{
    if(profileLoading)return;
    if(!beautician){setLoading(false);setLoadError('Your business profile is unavailable. Reload to try again.');return;}
    setLoading(true);
    loadList().catch(e=>{if(mounted.current){setLoadError(e.message);setLoading(false);}});
  },[profileLoading,beautician?.id,loadList]);

  const loadSalon=useCallback(async({quiet=false}={})=>{
    if(!selected)return;
    const version=++loadVersion.current;
    if(!quiet){setSnapshot(null);setLoading(true);}
    try {
      const result=await request(`/${selected}?from_date=${date}&to_date=${nextSalonDate(date)}`);
      if(mounted.current && version===loadVersion.current){setSnapshot(result);setLoadError('');}
    } catch(e) {
      if(mounted.current && version===loadVersion.current){setSnapshot(null);setLoadError(e.message);}
    } finally {if(mounted.current && version===loadVersion.current)setLoading(false);}
  },[selected,date,request]);
  useEffect(()=>{
    if(!selected){setSnapshot(null);return;}
    loadSalon();
    const refresh=()=>{if(!pendingRef.current)loadSalon({quiet:true});};
    const timer=setInterval(refresh,30000);window.addEventListener('focus',refresh);
    return()=>{loadVersion.current++;clearInterval(timer);window.removeEventListener('focus',refresh);};
  },[loadSalon,selected]);

  async function act(key,work,message) {
    if(pendingRef.current)return false;
    pendingRef.current=true;setPending(key);setError('');setNotice('');
    try {
      await work();
      if(mounted.current && message)setNotice(message);
      return true;
    } catch(e) {if(mounted.current)setError(e.message);return false;}
    finally {pendingRef.current=false;if(mounted.current)setPending('');}
  }
  async function mutate(key,path,method,body,message) {
    return act(key,async()=>{await request(path,{method,body});await loadSalon({quiet:true});},message);
  }
  const disabled=Boolean(pending);
  const own=Boolean(snapshot?.salon.is_owner);
  const base=`/${selected}`;
  const defaultName=beautician?.business_name || beautician?.first_name || '';

  return <div className="shared-salon-page">
    <PageHeader title="Shared salon" subtitle="Independent artists, one space" eyebrow={<Link to="/more">More</Link>} />
    <p className="salon-intro">Share rooms, chairs and agreed busy times. You keep your own clients, money, booking link and connected accounts.</p>
    {token && <Invitation key={token} token={token} request={request} defaultName={defaultName} disabled={disabled} act={act}
      onJoined={async id=>{navigate('/salon',{replace:true});await loadList(id);setPanel('availability');}}
      onDismiss={()=>navigate('/salon',{replace:true})} />}
    <Alert>{error || loadError}</Alert>
    {notice && <p role="status" className="salon-notice">{notice}</p>}
    {loadError && <Button variant="secondary" onClick={()=>{loadList().then(()=>loadSalon()).catch(e=>setLoadError(e.message));}}>Try again</Button>}
    {salons.length>0 && <div className="salon-toolbar">
      <Field label="Your shared salons"><select value={selected} onChange={e=>{setSelected(e.target.value);setError('');setNotice('');setPanel('availability');}} disabled={disabled}>
        {salons.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
      </select></Field>
      <Button variant="secondary" disabled={disabled} onClick={()=>setCreate(v=>!v)}>{create?'Cancel':'Create a salon'}</Button>
    </div>}
    {!loading && !loadError && !token && (!salons.length || create) && <CreateSalon defaultName={defaultName} disabled={disabled} onCreate={input=>act('create',async()=>{
      const result=await request('',{method:'POST',body:input});await loadList(result.salon.id);setCreate(false);
    },'Shared salon created. Add a resource and invite the artists who use it.')} />}
    {loading && <PageLoader />}
    {snapshot && <>
      <div className="salon-heading"><div><h2>{snapshot.salon.name}</h2>{snapshot.salon.address && <p>{snapshot.salon.address}</p>}<p>All times: {snapshot.salon.timezone.replaceAll('_',' ')}</p></div>
        <Button variant="quiet" onClick={()=>loadSalon({quiet:true})} disabled={disabled}>Refresh</Button></div>
      <div className="salon-tabs" aria-label="Shared salon sections">
        {['availability','people','settings'].map(p=><Button key={p} variant={panel===p?'primary':'secondary'} aria-pressed={panel===p} onClick={()=>{setPanel(p);setError('');}}>{p==='availability'?'Space & times':p==='people'?'Artists':'Settings'}</Button>)}
      </div>
      {panel==='availability' && <>
        <div className="salon-toolbar"><Field label="Date"><input type="date" value={date} required onChange={e=>{if(e.target.value)setDate(e.target.value);}} /></Field><span>{prettyDate(date)}</span></div>
        <section className="salon-section"><h3>Shared resources</h3><p className="salon-help">Reserve a room or chair here, and manage client appointments in your own diary. A client booking does not reserve a shared resource.</p>
          {!snapshot.resources.some(r=>r.active) && <p>{own?'Add your first room or chair in Settings.':'The coordinator has not added an active room or chair yet.'}</p>}
          {snapshot.resources.filter(r=>r.active).map(resource=><div className="salon-resource" key={resource.id}><h4>{resource.name}<span>{resource.kind}</span></h4>
            {snapshot.reservations.filter(r=>r.resource_id===resource.id).map(r=><div className="salon-booking" key={r.id}>
              <div><strong>{time(r.starts_at)}–{time(r.ends_at)}{r.ends_at.slice(0,10)!==r.starts_at.slice(0,10)?` (${prettyDate(r.ends_at.slice(0,10))})`:''}</strong><span>{r.display_name}{r.is_you?' · You':''}</span></div>
              {r.can_cancel && <Button variant="quiet" size="sm" disabled={disabled} onClick={()=>{
                if(window.confirm(`Cancel ${resource.name} at ${time(r.starts_at)}? This releases the space. Client appointments stay in their own diaries.`))mutate(`cancel-${r.id}`,`${base}/reservations/${r.id}`,'DELETE',undefined,'Resource reservation cancelled.');
              }}>Cancel</Button>}
            </div>)}
            {!snapshot.reservations.some(r=>r.resource_id===resource.id) && <p className="salon-help">No reservations recorded for this date.</p>}
          </div>)}
          {snapshot.resources.some(r=>r.active) && <Reservation key={`${selected}-${date}`} resources={snapshot.resources.filter(r=>r.active)} date={date} disabled={disabled}
            onReserve={input=>mutate('reserve',`${base}/reservations`,'POST',input,'Resource reserved. Manage the client appointment in your diary.')} />}
        </section>
        <section className="salon-section"><h3>Artist busy times</h3><p className="salon-help">Artists choose whether to share their diary here. Gaps mean no recorded booking; check working hours with the artist. This view does not include external calendars.</p>
          {snapshot.members.map(member=><div className="salon-artist-times" key={member.id}><h4>{member.display_name}{member.is_you?' · You':''}</h4>
            {!member.share_busy?<p className="salon-help">Diary sharing is off.</p>:snapshot.busy.some(b=>b.member_id===member.id)?<div className="salon-times">{snapshot.busy.filter(b=>b.member_id===member.id).map((busy,index)=><span key={`${busy.starts_at}-${index}`}>{time(busy.starts_at)}–{time(busy.ends_at)} · Busy</span>)}</div>:<p className="salon-help">No busy times recorded for this date.</p>}
          </div>)}
        </section>
      </>}
      {panel==='people' && <>
        <section className="salon-section"><h3>Artists in this salon</h3><p className="salon-help">Members see shared names and resource reservations. Diary sharing is each artist’s choice. The coordinator manages invitations and resources; client records stay with their artist.</p>
          {snapshot.members.map(member=><div className="salon-person" key={member.id}><div><strong>{member.display_name}{member.is_you?' · You':''}</strong><p>{member.is_owner?'Coordinator':'Artist'} · {member.share_busy?'Sharing busy times':'Diary sharing off'}</p></div>
            {own && !member.is_owner && <Button variant="quiet" size="sm" disabled={disabled} onClick={()=>{
              if(window.confirm(`Remove ${member.display_name}? Their access ends and their upcoming resource reservations are cancelled. Their business and client appointments stay intact.`))mutate(`remove-${member.id}`,`${base}/members/${member.id}`,'DELETE',undefined,'Artist removed from this shared salon.');
            }}>Remove</Button>}
          </div>)}
        </section>
        {own && <InviteArtists key={selected} invitations={snapshot.invitations} disabled={disabled} act={act} request={request} base={base} refresh={()=>loadSalon({quiet:true})} mutate={mutate} />}
      </>}
      {panel==='settings' && <>
        <SharingSettings key={`${selected}-${snapshot.membership.id}`} membership={snapshot.membership} disabled={disabled}
          onSave={input=>mutate('sharing',`${base}/sharing`,'PATCH',input,'Your sharing settings are saved.')} />
        {own && <>
          <SalonSettings key={selected} salon={snapshot.salon} disabled={disabled} onSave={input=>act('details',async()=>{await request(base,{method:'PATCH',body:input});await loadList(selected);await loadSalon({quiet:true});},'Salon details saved.')} />
          <ResourceSettings resources={snapshot.resources} disabled={disabled} onSave={(resource,input)=>mutate(`resource-${resource?.id || 'new'}`,resource?`${base}/resources/${resource.id}`:`${base}/resources`,resource?'PATCH':'POST',input,'Resource saved.')} />
        </>}
        <section className="salon-section"><h3>{own?'Close shared salon':'Leave shared salon'}</h3><p className="salon-help">{own?'Closing removes shared access for all members and cancels upcoming resource reservations. Each artist keeps their own business and client appointments.':'Leaving ends your shared access and cancels your upcoming resource reservations. You keep your business and client appointments.'}</p>
          <Button variant="danger" disabled={disabled} onClick={()=>{
            if(!window.confirm(own?'Close this shared salon and cancel its upcoming resource reservations?':'Leave this shared salon and cancel your upcoming resource reservations?'))return;
            act('leave',async()=>{await request(own?base:`${base}/leave`,{method:own?'DELETE':'POST'});setSnapshot(null);setSelected('');await loadList();},own?'Shared salon closed.':'You have left the shared salon.');
          }}>{own?'Close shared salon':'Leave salon'}</Button>
        </section>
      </>}
    </>}
    <p className="salon-footer">Your existing <Link to="/team">staff profiles</Link> and <Link to="/rota">rota</Link> remain in their own tools.</p>
  </div>;
}

function CreateSalon({defaultName,disabled,onCreate}) {
  const [name,setName]=useState(''),[address,setAddress]=useState(''),[displayName,setDisplayName]=useState(defaultName),[shareBusy,setShareBusy]=useState(false);
  return <section className="salon-section"><h2>Create a shared salon</h2><p className="salon-help">Name the physical salon, then invite the independent artists who work there. Your chosen name and resource reservations are visible to members.</p>
    <form onSubmit={e=>{e.preventDefault();onCreate({name,address,display_name:displayName,share_busy:shareBusy});}}>
      <Field label="Salon name"><input required maxLength={100} value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. The Henley Studio" /></Field>
      <Field label="Salon address"><textarea maxLength={500} value={address} onChange={e=>setAddress(e.target.value)} rows={2} /></Field>
      <Field label="Your name in this salon"><input required maxLength={80} value={displayName} onChange={e=>setDisplayName(e.target.value)} /></Field>
      <Sharing value={shareBusy} onChange={setShareBusy} /><Button type="submit" disabled={disabled || !name.trim() || !displayName.trim()}>Create shared salon</Button>
    </form>
  </section>;
}
function Invitation({token,request,defaultName,disabled,act,onJoined,onDismiss}) {
  const [invitation,setInvitation]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[name,setName]=useState(defaultName),[shareBusy,setShareBusy]=useState(false),[consent,setConsent]=useState(false);
  useEffect(()=>{let active=true;request('/invitations/preview',{method:'POST',body:{token}}).then(data=>{if(active)setInvitation(data.invitation);}).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});return()=>{active=false;};},[token,request]);
  return <section className="salon-section salon-invitation"><h2>Salon invitation</h2>{loading?<p>Checking your invitation…</p>:<>
    <Alert>{error}</Alert>{invitation && <><h3>{invitation.salon_name}</h3><p>{invitation.address}</p><p className="salon-help">Join with your existing Florrie business. Members will see your chosen name and resource reservations. You choose whether to share diary busy times.</p>
      <form onSubmit={e=>{e.preventDefault();act('join',async()=>{const result=await request('/invitations/accept',{method:'POST',body:{token,display_name:name,share_busy:shareBusy,accept_scope:scope}});await onJoined(result.salon_id);},'You have joined the shared salon.');}}>
        <Field label="Your name in this salon"><input required maxLength={80} value={name} onChange={e=>setName(e.target.value)} /></Field>
        <Sharing value={shareBusy} onChange={setShareBusy} />
        <label className="salon-check"><input type="checkbox" required checked={consent} onChange={e=>setConsent(e.target.checked)} /><span>I agree to share my chosen name and resource reservations with this salon’s members.</span></label>
        <div className="salon-actions"><Button type="submit" disabled={disabled || !consent || !name.trim()}>Join salon</Button><Button variant="quiet" onClick={onDismiss} disabled={disabled}>Dismiss</Button></div>
      </form></>}{!invitation && <Button variant="secondary" onClick={onDismiss}>Dismiss invitation</Button>}</>}
  </section>;
}
function Reservation({resources,date,disabled,onReserve}) {
  const [resource,setResource]=useState(resources[0]?.id || ''),[start,setStart]=useState('09:00'),[end,setEnd]=useState('10:00');
  const requestKey=useRef(crypto.randomUUID());
  function change(set,value){set(value);requestKey.current=crypto.randomUUID();}
  return <form className="salon-reserve" onSubmit={async e=>{e.preventDefault();if(await onReserve({resource_id:resource,starts_at:`${date}T${start}:00`,ends_at:`${date}T${end}:00`,request_key:requestKey.current}))requestKey.current=crypto.randomUUID();}}>
    <h4>Reserve space for {prettyDate(date)}</h4>
    <Field label="Resource"><select value={resource} onChange={e=>change(setResource,e.target.value)}>{resources.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
    <div className="salon-form-row"><Field label="Start"><input type="time" value={start} required onChange={e=>change(setStart,e.target.value)} /></Field><Field label="End"><input type="time" value={end} required onChange={e=>change(setEnd,e.target.value)} /></Field></div>
    {end<=start && <p className="salon-help">Choose an end time after the start time.</p>}
    <p className="salon-help">Members will see your salon name beside this reservation. The coordinator can cancel it to release the space.</p>
    <Button type="submit" disabled={disabled || !resource || !start || !end || end<=start}>Reserve resource</Button>
  </form>;
}
function SharingSettings({membership,disabled,onSave}) {
  const [name,setName]=useState(membership.display_name),[busy,setBusy]=useState(membership.share_busy);
  return <section className="salon-section"><h3>Your sharing</h3><form onSubmit={e=>{e.preventDefault();onSave({display_name:name,share_busy:busy});}}>
    <Field label="Your name in this salon"><input required maxLength={80} value={name} onChange={e=>setName(e.target.value)} /></Field><Sharing value={busy} onChange={setBusy} /><Button type="submit" disabled={disabled || !name.trim()}>Save sharing</Button>
  </form></section>;
}
function SalonSettings({salon,disabled,onSave}) {
  const [name,setName]=useState(salon.name),[address,setAddress]=useState(salon.address);
  return <section className="salon-section"><h3>Salon details</h3><form onSubmit={e=>{e.preventDefault();onSave({name,address});}}>
    <Field label="Salon name"><input required maxLength={100} value={name} onChange={e=>setName(e.target.value)} /></Field><Field label="Salon address"><textarea maxLength={500} rows={2} value={address} onChange={e=>setAddress(e.target.value)} /></Field><p className="salon-help">Time zone: {salon.timezone}. This follows the coordinator’s business setting when the salon is created.</p><Button type="submit" disabled={disabled || !name.trim()}>Save salon details</Button>
  </form></section>;
}
function ResourceSettings({resources,disabled,onSave}) {
  const [editing,setEditing]=useState(null),[name,setName]=useState(''),[kind,setKind]=useState('room'),[active,setActive]=useState(true);
  function choose(r){setEditing(r);setName(r?.name || '');setKind(r?.kind || 'room');setActive(r?.active ?? true);}
  return <section className="salon-section"><h3>Rooms & chairs</h3>{resources.map(r=><div key={r.id} className="salon-person"><div><strong>{r.name}</strong><p>{r.kind} · {r.active?'Active':'Inactive'}</p></div><Button variant="quiet" disabled={disabled} onClick={()=>choose(r)}>Edit</Button></div>)}
    <form onSubmit={async e=>{e.preventDefault();if(await onSave(editing,{name,kind,...(editing?{active}:{})}))choose(null);}}><h4>{editing?'Edit resource':'Add resource'}</h4>
      <Field label="Resource name"><input required maxLength={80} value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Treatment room 1" /></Field><Field label="Type"><select value={kind} onChange={e=>setKind(e.target.value)}><option value="room">Room</option><option value="chair">Chair</option><option value="other">Other</option></select></Field>
      {editing && <label className="salon-check"><input type="checkbox" checked={active} onChange={e=>setActive(e.target.checked)} /><span>Available to reserve</span></label>}
      <div className="salon-actions"><Button type="submit" disabled={disabled || !name.trim()}>{editing?'Save resource':'Add resource'}</Button>{editing && <Button variant="quiet" disabled={disabled} onClick={()=>choose(null)}>Cancel edit</Button>}</div>
    </form>
  </section>;
}
function InviteArtists({invitations,disabled,act,request,base,refresh,mutate}) {
  const [email,setEmail]=useState(''),[link,setLink]=useState(''),[copied,setCopied]=useState('');
  return <section className="salon-section"><h3>Invite an artist</h3><p className="salon-help">Use the email on their approved Florrie business account. Copy the link and share it yourself. It works once and expires after seven days.</p>
    <form onSubmit={e=>{e.preventDefault();act('invite',async()=>{const result=await request(`${base}/invitations`,{method:'POST',body:{invitee_email:email.trim()}});setLink(salonJoinUrl(result.join_path));setCopied('');await refresh();},'Invitation link created. Copy it below.');}}>
      <Field label="Artist’s Florrie email"><input type="email" required maxLength={254} value={email} onChange={e=>setEmail(e.target.value)} /></Field><Button type="submit" disabled={disabled || !email.trim()}>Create invitation link</Button>
    </form>
    {link && <div className="salon-copy"><Field label="Invitation link"><input readOnly value={link} onFocus={e=>e.target.select()} /></Field><Button variant="secondary" onClick={async()=>{try{await navigator.clipboard.writeText(link);setCopied('Link copied.');}catch{setCopied('Select the link above to copy it.');}}}>Copy link</Button>{copied && <p role="status">{copied}</p>}</div>}
    {invitations.length>0 && <><h4>Pending invitations</h4>{invitations.map(i=><div className="salon-person" key={i.id}><div><strong>{i.invitee_email}</strong><p>Expires {new Date(i.expires_at).toLocaleDateString('en-GB')}</p></div><Button variant="quiet" size="sm" disabled={disabled} onClick={()=>{
      if(window.confirm(`Revoke the invitation for ${i.invitee_email}?`))mutate(`revoke-${i.id}`,`${base}/invitations/${i.id}`,'DELETE',undefined,'Invitation revoked.');
    }}>Revoke</Button></div>)}</>}
  </section>;
}
