import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { isIOSNative } from '../lib/platform.js';
import { contentRequest } from '../lib/content-workflow.js';
import { contentV2Destination, readContentHandoff } from '../lib/content-navigation.js';
import { uploadFile, objectPath, privateContentUrl, PRIVATE_BUCKET } from '../lib/storage.js';
import { shareContentImage } from '../lib/content-share.js';
import { useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import Button from '../components/ui/Button.jsx';
import Icon from '../components/ui/Icon.jsx';
import ContentHome from '../components/content/ContentHome.jsx';
import ContentReviewDeck from '../components/content/ContentReviewDeck.jsx';
import ContentSheet from '../components/content/ContentSheet.jsx';
import { ChangeSheet, TimeSheet, ItemSheet, PostYourselfSheet, PhotosSheet, OffersSheet, VoiceSheet, ConnectionsSheet, ResultsSheet, PastPostsSheet } from '../components/content/ContentSheets.jsx';
import { asArray, needsChecking, postImage, postTitle, readLocal, saveLocal } from '../components/content/content-view.js';

export default function Content({ owner, authId }) { return owner && authId ? <ContentForOwner key={`${owner.id}:${authId}`} owner={owner} authId={authId}/> : <p role="status">Loading your content...</p>; }
function ContentForOwner({ owner, authId }) {
  const { hidden } = useClientPrivacy(), navigate=useNavigate(), location=useLocation();
  const [home,setHome]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[busy,setBusy]=useState(false),[cache,setCache]=useState({});
  const [deck,setDeck]=useState(null),[editing,setEditing]=useState(false),[sheet,setSheet]=useState(null),[sheetData,setSheetData]=useState(null),[sheetLoading,setSheetLoading]=useState(false),[sheetError,setSheetError]=useState('');
  const [toast,setToast]=useState(null),[announcement,setAnnouncement]=useState('');
  const [suggestions,setSuggestions]=useState({ideas:[],loading:true});
  const [revision,reloadIdeas]=useState(0);
  const [requested,setRequested]=useState(null);
  const privacy=useRef(hidden);privacy.current=hidden;
  const active=useRef(true),epoch=useRef(0),locked=useRef(false),loads=useRef(0),sheetGeneration=useRef(0),handoff=useRef(''),toastTimer=useRef(null),latestHome=useRef(null);
  const deckKey=`florrie:content-v2:deck:${owner.id}`,pendingKey=`florrie:content-v2:preparation:${owner.id}`;
  const notify=useCallback((message,action=null)=>{if(privacy.current)return;setToast({message,action});setAnnouncement(message);clearTimeout(toastTimer.current);toastTimer.current=setTimeout(()=>setToast(null),7500);},[]);
  const request=useCallback(async (path,options={},external=false)=>{
    const generation=epoch.current;
    let timer;
    const auth=await Promise.race([supabase.auth.getSession(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Your sign-in check is taking too long. Please try again.')),10000);})]).finally(()=>clearTimeout(timer));
    if (!active.current || generation!==epoch.current) throw new Error('Your account changed. Reopen Content.');
    if(auth.error||!auth.data?.session?.access_token||auth.data.session.user?.id!==authId)throw new Error('Sign in again to open your saved content.');
    const endpoint=external?path:`/api/content/v2${path}${path.includes('?')?'&':'?'}private_refs=1`;
    const result=await contentRequest(`${API_BASE}${endpoint}`,{token:auth.data.session.access_token,...options});
    if (!active.current || generation!==epoch.current) throw new Error('Your account changed. Reopen Content.');
    return result;
  },[authId]);
  function remember(post){if(post?.id)setCache(previous=>({...previous,[post.id]:post}));return post;}
  function rememberHome(data){const posts=[...asArray(data.posts_to_check),...asArray(data.coming_up),...asArray(data.reel_plans)];setCache(previous=>({...previous,...Object.fromEntries(posts.map(post=>[post.id,post]))}));latestHome.current=data;setHome(data);}
  const refresh=useCallback(async(showLoading=false)=>{
    const seq=++loads.current,generation=epoch.current;
    const current=()=>active.current&&seq===loads.current&&generation===epoch.current;
    if(showLoading)setLoading(true);
    try{
      const data=await request('/home',{timeoutMs:25000});
      if(!Array.isArray(data.posts_to_check)||!Array.isArray(data.coming_up))throw new Error("Florrie couldn't load your saved posts. Try again.");
      if(!current())return;
      rememberHome(data);setError('');setLoading(false);
      // Photo suggestions can arrive after the page is usable. Keep account and
      // refresh guards so a late response cannot overwrite newer content.
      if(Number(data.counts?.total)===0){
        try{const photos=await request('/photos');if(current())rememberHome({...latestHome.current,first_photos:photos});}
        catch{/* Photos remain available through the Photos button. */}
      }
    }catch(err){if(current())setError(err.message);}
    finally{if(current())setLoading(false);}
  },[request]);
  useEffect(()=>{active.current=true;refresh(true);const subscription=supabase.auth.onAuthStateChange?.((event,session)=>{if(event==='SIGNED_OUT'||session?.user?.id&&session.user.id!==authId){epoch.current++;setHome(null);setCache({});setDeck(null);setSheet(null);setError('Your account changed. Reopen Content for your signed-in salon.');}});return()=>{active.current=false;epoch.current++;clearTimeout(toastTimer.current);subscription?.data?.subscription?.unsubscribe();};},[refresh,authId]);
  const preparing=['queued','running'].includes(home?.preparation?.status);
  const ideaKey=home&&!preparing&&!hidden
    ? [revision,home.last_outcome?.id,home.counts?.total,home.counts?.photos,home.counts?.offers].join('|') : '';
  useEffect(()=>{
    if(!ideaKey){setSuggestions({ideas:[],loading:false});return;}
    let current=true;
    setSuggestions(old=>({...old,loading:true,failed:false}));
    request('/suggestions',{timeoutMs:25000}).then(data=>{
      if(current&&!privacy.current)setSuggestions({ideas:asArray(data.ideas),loading:false});
    }).catch(()=>{if(current&&!privacy.current)setSuggestions({ideas:[],loading:false,failed:true});});
    return ()=>{current=false;};
  },[ideaKey,request]);

  useEffect(()=>{
    let polling=false;
    const visible=()=>{if(document.visibilityState==='visible'){refresh();reloadIdeas(v=>v+1);}};
    document.addEventListener('visibilitychange',visible);
    const timer=setInterval(async()=>{
      if(document.visibilityState!=='visible'||polling)return;
      const data=latestHome.current;
      const id=data?.preparation?.id;
      if(id&&['queued','running'].includes(data.preparation.status)){
        polling=true;
        try {
          const preparation=await request('/preparations/'+id,{timeoutMs:12000});
          if(!active.current||latestHome.current?.preparation?.id!==id)return;
          // Keep polling until the finished drafts themselves can be read.
          if(['done','failed'].includes(preparation.status)){await refresh();return;}
          latestHome.current={...latestHome.current,preparation};
          setHome(old=>old?.preparation?.id===id?{...old,preparation}:old);
        } catch(err){if(active.current)setError(err.message);}
        finally {polling=false;}
      }else if(asArray(data?.coming_up).some(post=>post.state==='Posting'||post.state==='publishing'))refresh();
    },2500);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[request,refresh]);
  useEffect(()=>{if(hidden){sheetGeneration.current++;setSheetLoading(false);setDeck(null);setSheet(null);setEditing(false);setToast(null);setAnnouncement('Client details hidden.');}},[hidden]);
  function persistDeck(value){setDeck(value);saveLocal(deckKey,value);}
  function closeDeck(){setDeck(null);setEditing(false);if(deck?.index>=deck?.ids.length)saveLocal(deckKey,null);refresh();}
  function openDeck(first=null){if(hidden)return;const ids=asArray(latestHome.current?.posts_to_check).map(post=>post.id);if(first){const pos=ids.indexOf(first);if(pos>=0)ids.splice(pos,1);ids.unshift(first);}if(!ids.length)return;persistDeck({ids,index:0,approved:[]});setSheet(null);}
  async function openPost(id){try{const result=await request(`/posts/${id}`);const post=remember(result.post||result);if(privacy.current)return;if(post.kind!=='reel_plan'&&needsChecking(post))openDeck(post.id);else{setSheet({type:'item',postId:post.id});setSheetError('');}}catch(err){notify(err.message);}}
  async function prepare(requestValue,askText=null){if(hidden||locked.current)return false;locked.current=true;setBusy(true);setError('');let pending=readLocal(pendingKey);const same=pending&&JSON.stringify(pending.request)===JSON.stringify(requestValue)&&pending.text===askText;if(!same)pending={request_id:crypto.randomUUID(),request:requestValue,text:askText};saveLocal(pendingKey,pending);try{const data=await request(askText?'/ask':'/preparations',{method:'POST',body:askText?{request_id:pending.request_id,text:askText}:{request_id:pending.request_id,request:requestValue}});saveLocal(pendingKey,null);if(data.needs==='photos'){if(!privacy.current)openSheet('photos',{picking:true,brief:askText});return false;}setRequested(data.id);setHome(previous=>({...previous,preparation:data}));latestHome.current={...latestHome.current,preparation:data};setSheet(null);refresh();return true;}catch(err){if(err.status===409){const running=err.data?.preparation||err.data?.running;if(running){setHome(previous=>({...previous,preparation:running}));latestHome.current={...latestHome.current,preparation:running};saveLocal(pendingKey,null);}refresh();}setError(err.message);return false;}finally{locked.current=false;setBusy(false);}}
  useEffect(()=>{if(!home||hidden)return;const key=`${location.key}:${location.search}`;if(handoff.current===key)return;handoff.current=key;const input=readContentHandoff(location.state,location.search),destination=contentV2Destination(input,home.posts_to_check);
    if(input.postId){openPost(input.postId);return;}
    if(destination.preparation){prepare(destination.preparation);navigate(location.pathname,{replace:true,state:null});return;}
    if(destination.sheet){openSheet(destination.sheet);return;}
    if(destination.deck){openDeck();return;}
    const saved=readLocal(deckKey);if(saved?.ids?.length&&Number.isInteger(saved.index)&&saved.index<saved.ids.length){const existing=new Set([...home.posts_to_check,...home.coming_up].map(post=>post.id));if(existing.has(saved.ids[saved.index]))setDeck(saved);else saveLocal(deckKey,null);}
  },[home!==null,location.key,hidden]);
  async function mutate(post,action,body={}){if(hidden||locked.current)return null;locked.current=true;setBusy(true);try{const data=await request(`/posts/${post.id}${action&&action!=='delete'?`/${action}`:''}`,{method:action==='delete'?'DELETE':action?'POST':'PATCH',body});const updated=remember(data.post||data);refresh();return {...data,post:updated};}catch(err){notify(err.message);if(err.status===409){try{const data=await request(`/posts/${post.id}`);remember(data.post||data);}catch{/* Keep the prior post visible until a fresh read succeeds. */}refresh();}return null;}finally{locked.current=false;setBusy(false);}}
  async function revise(post,instruction){const data=await mutate(post,'revise',{instruction});if(data){setSheet(null);notify(data.note || 'Your change is saved.',{label:'Undo',run:()=>undo(data.post)});}return data?.post;}
  async function undo(post){const data=await mutate(post,'undo');if(data)notify('Change undone.');}
  async function approve(post){const data=await mutate(post,'approve',{expected_hash:post.material_hash,expected_version:post.version});if(data?.learned_rules?.length){const rule=data.learned_rules[0];notify(rule.kind==='replace'?`Noted. Next time Florrie will write "${rule.to_text}" instead of "${rule.from_text}".`:'Noted. Florrie will use this writing style next time.',{label:'Undo',run:()=>forgetRule(rule.id)});}else if(data?.note)notify(data.note);return data?.post;}
  async function deletePost(post,advance=false){const data=await mutate(post,'delete');if(data){setSheet(null);if(advance)persistDeck({...deck,index:deck.index+1});notify(post.status==='draft'?'Draft deleted.':'Post removed.',{label:'Undo',run:async()=>{const result=await mutate(post,'restore');if(result){persistDeck(null);setEditing(false);notify('Draft restored.');}}});}return data;}
  async function saveCaption(post,caption,expected_version,hashtags){const data=await request(`/posts/${post.id}`,{method:'PATCH',body:{caption,expected_version,hashtags},keepalive:document.visibilityState==='hidden'}).catch(async err=>{if(err.status===409){const latest=await request(`/posts/${post.id}`);remember(latest.post||latest);}throw err;});const updated=remember(data.post||data);return updated;}
  async function setTime(post,at){const data=await mutate(post,'timing',{at});if(data){setSheet(null);notify('Time changed. Your approval still stands.');}}
  async function openSheet(type,extra={}){setSheet({type,...extra});setSheetData(null);setSheetError('');const route={photos:'/photos',offers:'/offers',voice:'/voice',results:'/results?days=30',past:'/posts?status=posted'}[type];if(!route)return;const generation=++sheetGeneration.current;setSheetLoading(true);try{const data=await request(route);if(generation===sheetGeneration.current)setSheetData(data);}catch(err){if(generation===sheetGeneration.current)setSheetError(err.message);}finally{if(generation===sheetGeneration.current)setSheetLoading(false);}}
  function closeSheet(){sheetGeneration.current++;setSheetLoading(false);setSheet(null);setSheetError('');}
  async function copy(text){try{await navigator.clipboard.writeText(text);notify('Copied.');}catch{notify("Couldn't copy it. Select the words and copy them yourself.");}}
  async function updatePhoto(id,changes){if(locked.current||hidden)return;locked.current=true;setBusy(true);setSheetError('');try{await request('/photos',{method:'PATCH',body:{id,...changes}});const data=await request('/photos');setSheetData(data);refresh();}catch(err){setSheetError(err.message);notify(err.message);}finally{locked.current=false;setBusy(false);}}
  async function uploadPhotos(files) {
    if (locked.current || hidden || !files.length) return;
    const generation = sheetGeneration.current;
    const current = () => active.current && !privacy.current && generation === sheetGeneration.current;
    locked.current = true;
    setBusy(true);
    setSheetError('');
    try {
      let savedId;
      for (const file of files) {
        if (!current()) return;
        if (!file.type.startsWith('image/') || !file.size || file.size > 20*1024*1024)
          throw new Error('Choose an image under 20 MB.');
        const path = objectPath(owner.id, 'gallery', crypto.randomUUID() + '-' + file.name);
        await uploadFile({bucket:PRIVATE_BUCKET,path,file});
        const image_url = privateContentUrl(path);
        if (!image_url) throw new Error('Could not read the saved image. Try again.');
        const result = await request('/photos', {method:'POST', body:{image_url,after_url:image_url,permission_status:'pending'}});
        savedId = result.photo?.id;
      }
      refresh();
      const saved = await request('/photos');
      if (!current()) return;
      setSheetData(saved);
      if (files.length === 1 && saved.photos.some(photo => photo.id === savedId))
        setSheet(previous => previous?.type === 'photos' && !previous.picking ? {...previous,photoId:savedId} : previous);
    } catch (err) {
      if (current()) setSheetError(err.message);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  async function forgetRule(id){try{await request(`/voice/${id}`,{method:'DELETE'});setSheetData(await request('/voice'));refresh();notify('Writing rule forgotten.');}catch(err){notify(err.message);}}
  async function connect(channel='instagram') {
    const provider=channel==='google'?'google':'instagram';
    if(locked.current)return;
    locked.current=true;setBusy(true);
    try {
      const native=isIOSNative();
      const data=await request(provider==='google'?`/api/google-reviews/connect${native?'?platform=native':''}`:`/api/instagram/connect?${native?'platform=native':'return_to=connections'}`,{},true);
      const url=new URL(data.url);
      const valid=provider==='google'?url.hostname==='accounts.google.com':url.hostname==='www.instagram.com'&&url.pathname==='/oauth/authorize';
      if(url.protocol!=='https:'||url.username||url.password||!valid)throw new Error('Could not open a verified connection link. Try again from Connections.');
      if(native){const {Browser}=await import('@capacitor/browser');await Browser.open({url:url.href});}else window.location.assign(url.href);
    } catch(err){notify(err.message);}finally{locked.current=false;setBusy(false);}
  }
  async function disconnect(channel){if(locked.current)return;locked.current=true;setBusy(true);try{await request(channel==='google'?'/api/google-reviews/disconnect':'/api/instagram/disconnect',{method:'POST'},true);refresh();notify(`${channel==='google'?'Google Business Profile':'Instagram'} disconnected.`);}catch(err){notify(err.message);}finally{locked.current=false;setBusy(false);}}
  async function shareGalleryPhoto(photo,stillOpen){
    const fresh=await request('/photos');
    if(!stillOpen()||privacy.current)return;
    setSheetData(fresh);
    const item=fresh.photos.find(p=>p.id===photo.id);
    if(!item || postImage(item)!==postImage(photo))throw new Error('This photo changed. Open it again.');
    if(!['granted','no_client'].includes(item.permission_status))throw new Error('Check photo permission before sharing.');
    return shareContentImage(postImage(item),{canShare:()=>active.current&&!privacy.current&&stillOpen()});
  }
  function manualSheet(item) {
    const held=item.status==='approved'&&item.held&&!item.scheduled_for;
    openSheet(held?'self':'hold',{postId:item.id});
  }
  async function holdForOwner(item) {
    const generation=sheetGeneration.current;
    const data=await mutate(item,'manual',{expected_hash:item.material_hash,expected_version:item.version});
    if(!data||!active.current||privacy.current||generation!==sheetGeneration.current)return;
    persistDeck(null);
    setEditing(false);
    openSheet('self',{postId:item.id});
  }
  async function exportPart(item,part) {
    const generation=sheetGeneration.current, account=epoch.current;
    const current=()=>active.current&&!privacy.current&&epoch.current===account&&generation===sheetGeneration.current;
    const checked=async()=>{
      const {post}=await request('/posts/'+item.id+'/manual-copy',{method:'POST',body:{expected_hash:item.material_hash}});
      if(!current()||post.id!==item.id||post.material_hash!==item.material_hash)throw new Error('Open the latest version before sharing.');
      return post;
    };
    if(part==='image'){
      const fresh=await checked();
      const result=await shareContentImage(postImage(fresh),{canShare:current});
      if(!current()||result?.cancelled)return {};
      return {message:result?.downloaded?'Image downloaded.':'Share sheet closed.'};
    }
    // Safari requires clipboard.write in the tap handler. Resolve its contents
    // only after the server has checked approval, permissions and timing again.
    const value=checked().then(fresh=>{
      const text=part==='link'?fresh.link_url:[fresh.caption,asArray(fresh.hashtags).join(' ')].filter(Boolean).join('\n\n');
      if(!text||!current())throw new Error('Open the post again to check its details.');
      return text;
    });
    if(navigator.clipboard?.write&&typeof ClipboardItem!=='undefined'){
      const blob=value.then(text=>new Blob([text],{type:'text/plain'}));
      try{
        await Promise.all([blob,navigator.clipboard.write([new ClipboardItem({'text/plain':blob})])]);
        return {message:part==='link'?'Booking link copied.':'Caption copied.'};
      }catch{await blob;}
    }
    const text=await value;
    if(!current())return {};
    try{await navigator.clipboard.writeText(text);return {message:part==='link'?'Booking link copied.':'Caption copied.'};}
    catch{return {message:'Select the text below to copy it.',text};}
  }
  const post=sheet?.postId?cache[sheet.postId]:null;
  const sheetProps={busy,onClose:closeSheet};
  return <main className="fl-content-studio cv2-page">
    {loading&&!home?<><header className="fl-content-heading"><h1>Content</h1></header><div className="cv2-card cv2-loading" role="status">Loading your saved posts...</div></>:home?<ContentHome data={home} suggestions={suggestions} requested={requested} onRetry={()=>reloadIdeas(v=>v+1)} busy={busy} onReview={openDeck} onPrepare={requestValue=>prepare(requestValue||{type:'week'})} onAsk={text=>prepare(null,text)} onIdea={idea=>idea.request?.needs_photos?openSheet('photos',{picking:true}):idea.request?prepare(idea.request):prepare(null,idea.text||idea.label)} onOpen={item=>{remember(item);setSheet({type:'item',postId:item.id});}} onSheet={openSheet} onConnect={connect} onPhotoUpdate={updatePhoto} onConsent={id=>navigate(`/photo-consent?clientId=${encodeURIComponent(id)}`)}/>:null}
    {error&&<div className="cv2-error" role="alert"><p>{hidden?'Could not refresh your content.':error}</p><Button variant="secondary" onClick={()=>refresh(true)}>Try again</Button>{!hidden&&<Button variant="quiet" onClick={()=>openSheet('photos')}>Open saved photos</Button>}</div>}
    {deck&&!hidden&&<ContentReviewDeck posts={Object.values(cache)} ids={deck.ids} index={deck.index} approved={deck.approved||[]} owner={owner} busy={busy} onClose={closeDeck} onAdvance={item=>persistDeck({...deck,index:deck.index+1,approved:item?[...(deck.approved||[]),item]:(deck.approved||[])})} onApprove={approve} onManual={manualSheet} onChange={item=>setSheet({type:'change',postId:item.id})} onTime={item=>setSheet({type:'time',postId:item.id})} onRevise={revise} onUndo={undo} onDelete={deletePost} onSave={saveCaption} onConnect={connect} connected={home?.connections?.instagram?.connected&&!home?.connections?.instagram?.needs_reconnect} editing={editing} setEditing={setEditing}/>}
    {sheet&&sheetLoading?<ContentSheet title="Loading" onClose={closeSheet}><p role="status">Loading your saved details...</p></ContentSheet>:sheet&&sheetError&&!sheetData&&!post?<ContentSheet title="Couldn't load this" onClose={closeSheet}><p role="alert">{sheetError}</p><Button variant="secondary" onClick={()=>openSheet(sheet.type,sheet)}>Try again</Button></ContentSheet>:<>
      {sheet?.type==='change'&&post&&<ChangeSheet {...sheetProps} post={post} onRevise={instruction=>revise(post,instruction)} onEdit={()=>{setEditing(true);closeSheet();}} onTime={()=>setSheet({type:'time',postId:post.id})} onDelete={()=>deletePost(post,!!deck)}/>}
      {sheet?.type==='time'&&post&&<TimeSheet {...sheetProps} post={post} onTime={at=>setTime(post,at)}/>}
      {sheet?.type==='item'&&post&&<ItemSheet {...sheetProps} post={post} owner={owner} onTime={()=>setSheet({type:'time',postId:post.id})} onCopy={copy} onSelf={()=>manualSheet(post)} onConnect={connect} onAction={async action=>{if(action==='delete')return deletePost(post);const data=await mutate(post,action);if(data){if(action==='move-back'){closeSheet();openDeck(post.id);}else notify(action==='retry'?'Florrie will check this post and try again.':'Post updated.');}}}/>}
      {sheet?.type==='hold'&&post&&!hidden&&<ContentSheet title="Post it yourself?" onClose={closeSheet}>
        <p>Florrie will take this post off the schedule. You can save the image, copy the caption and share it when you’re ready.</p>
        <Button fullWidth disabled={busy} onClick={()=>holdForOwner(post)}>Approve for manual posting</Button>
        <Button fullWidth variant="quiet" disabled={busy} onClick={closeSheet}>Go back</Button>
      </ContentSheet>}
      {sheet?.type==='self'&&post&&!hidden&&<PostYourselfSheet {...sheetProps} post={post} onExport={part=>exportPart(post,part)}
        onPosted={async()=>{const generation=sheetGeneration.current;const data=await mutate(post,'posted-by-owner',{expected_hash:post.material_hash});
          if(data&&!privacy.current&&generation===sheetGeneration.current){openSheet('item',{postId:post.id});notify('Marked as posted by you.');}}}/>}
      {sheet?.type==='photos'&&<PhotosSheet key={sheet.photoId||'gallery'} {...sheetProps} data={sheetData} photoId={sheet.photoId} error={sheetError||error} onShare={shareGalleryPhoto} picking={sheet.picking} onUpload={uploadPhotos} onUpdate={updatePhoto} onConsent={id=>navigate(`/photo-consent?clientId=${encodeURIComponent(id)}`)} onPrepare={photo_ids=>{setSheetError('');return prepare({type:'show_work',photo_ids,...(sheet.brief?{text:sheet.brief}:{})});}}/>}
      {sheet?.type==='offers'&&<OffersSheet {...sheetProps} data={sheetData}/>}
      {sheet?.type==='voice'&&<VoiceSheet {...sheetProps} data={sheetData} onForget={forgetRule}/>}
      {sheet?.type==='connections'&&<ConnectionsSheet {...sheetProps} connections={home?.connections} onConnect={connect} onDisconnect={disconnect}/>}
      {sheet?.type==='results'&&<ResultsSheet {...sheetProps} data={sheetData} onPost={openPost}/>}
      {sheet?.type==='past'&&<PastPostsSheet {...sheetProps} data={sheetData} onOpen={item=>{remember(item);setSheet({type:'item',postId:item.id});}}/>}
    </>}
    {sheetError&&(sheetData||post)&&sheet?.type!=='photos'&&<div className="cv2-toast cv2-error-toast"><span>{hidden?'Could not save this change.':sheetError}</span><Button variant="quiet" onClick={()=>setSheetError('')} aria-label="Dismiss error"><Icon name="x" size={18}/></Button></div>}
    {toast&&<div className="cv2-toast"><span>{toast.message}</span>{toast.action&&<Button variant="quiet" onClick={()=>{const action=toast.action;setToast(null);action.run();}}>{toast.action.label}</Button>}</div>}
    <span className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</span>
  </main>;
}
