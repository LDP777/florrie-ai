import './post-results.css';
import { useRef, useState } from 'react';
import Button from '../ui/Button.jsx';
import Icon from '../ui/Icon.jsx';
import ContentSheet from './ContentSheet.jsx';
import ContentPostPreview, { ContentImage } from './ContentPostPreview.jsx';
import { ItemRows, Notice } from './ContentHome.jsx';
import { useClientPrivacy, PrivateSection } from '../../contexts/ClientPrivacyContext.jsx';
import { localScheduleValue, scheduleInstant } from '../../lib/content-workflow.js';
import { asArray, money, postTime, postTitle, stateLabel, when } from './content-view.js';

export function ChangeSheet({ post,busy,onClose,onRevise,onEdit,onTime,onDelete }) {
  const [instruction,setInstruction]=useState('');
  const alternatives=asArray(post.alternatives);
  const chips=[['more_me','More like me'],['less_salesy','Less salesy'],['shorter','Shorter'],...(alternatives.length?[['other_photo',(post.media?.layout?.kind || post.media?.kind)==='before_after'?'Use just the after photo':'Use the other photo']]:[]),...(asArray(post.facts).some(f=>/patch/i.test(f.key||'')&&f.status==='warn')?[['patch','Mention the patch test']]:[]),...(!asArray(post.claims).some(c=>c.kind==='price')?[['price','Add the price']]:[])];
  return <ContentSheet title="What should change?" onClose={onClose}><p className="cv2-muted">Only that part changes. Everything else stays as it is.</p><div className="cv2-chips">{chips.map(([id,label])=><Button key={id} variant="chip" disabled={busy} onClick={()=>onRevise(id)}>{label}</Button>)}</div><form className="cv2-form" onSubmit={e=>{e.preventDefault();onRevise(instruction.trim());}}><label htmlFor="cv2-instruction">Or tell Florrie what to change</label><input id="cv2-instruction" value={instruction} onChange={e=>setInstruction(e.target.value)} maxLength={300}/><Button variant="secondary" type="submit" disabled={busy||!instruction.trim()}>Make this change</Button></form><div className="cv2-action-list"><Button variant="quiet" disabled={busy} onClick={onEdit}><Icon name="edit" size={18}/>Edit the words myself<Icon name="chevron-right" size={18}/></Button><Button variant="quiet" disabled={busy} onClick={onTime}><Icon name="clock" size={18}/><span>Change when it goes out<small>{when(postTime(post))}</small></span><Icon name="chevron-right" size={18}/></Button><Button variant="danger" disabled={busy} onClick={onDelete}><Icon name="trash" size={18}/>Delete draft</Button></div></ContentSheet>;
}
export function TimeSheet({ post,busy,onClose,onTime }) {
  const [value,setValue]=useState(localScheduleValue(postTime(post))),[error,setError]=useState('');
  const tomorrow=hour=>{const date=new Date();date.setDate(date.getDate()+1);date.setHours(hour,hour===12?30:0,0,0);return date.toISOString();};
  return <ContentSheet title="When should it go out?" onClose={onClose}><div className="cv2-action-list"><Button variant="secondary" disabled={busy||!postTime(post)} onClick={()=>onTime(postTime(post))}><span>Florrie's suggestion<small>{post.timing?.reason || post.timing_reason || when(postTime(post))}</small></span></Button><Button variant="quiet" disabled={busy} onClick={()=>onTime(tomorrow(12))}>Tomorrow lunchtime</Button><Button variant="quiet" disabled={busy} onClick={()=>onTime(tomorrow(18))}>Tomorrow evening</Button></div><form className="cv2-form" onSubmit={e=>{e.preventDefault();try{setError('');onTime(scheduleInstant(value));}catch(err){setError(err.message);}}}><label htmlFor="cv2-time">Choose a date and time</label><input id="cv2-time" type="datetime-local" value={value} onChange={e=>setValue(e.target.value)}/>{error&&<p role="alert" className="cv2-inline-error">{error}</p>}<Button variant="secondary" type="submit" disabled={busy||!value}>Use this time</Button></form><Button variant="quiet" fullWidth disabled={busy} onClick={()=>onTime(null)}><span>Hold it, don't schedule yet<small>Approved posts wait here until you pick a time</small></span></Button></ContentSheet>;
}
export function ItemSheet({ post,owner,busy,onClose,onAction,onTime,onCopy,onSelf,onConnect }) {
  const state=stateLabel(post),live=!!(post.external_post_id || post.published_by_owner),posting=state==='Posting',approved=['approved','scheduled'].includes(post.status);
  return <ContentSheet title={post.kind==='reel_plan'?'To film':'Your post'} onClose={onClose}><PrivateSection>
    <div className="cv2-item-summary"><span className="cv2-state">{state}</span><h3>{postTitle(post)}</h3><p>{live?'Posted':post.status==='failed'?'Was due':'Goes out'} {when(live?post.posted_at:postTime(post))}</p></div>
    {state==='Waiting for Instagram'&&<Notice title="Waiting for Instagram"><p>Your approval is safe. This post can go out when you reconnect.</p><Button variant="secondary" onClick={onConnect}>Reconnect Instagram</Button></Notice>}
    {post.status==='failed'&&<Notice danger title="Didn't post"><p>{post.failure_reason || 'Instagram did not accept this post.'}</p><Button variant="secondary" disabled={busy} onClick={()=>onAction('retry')}>Try again</Button></Notice>}
    {posting&&<p className="cv2-notice">Florrie is checking with Instagram. This post will stay here until there is an answer.</p>}
    {live&&<p className="cv2-notice">{post.published_by_owner?"You posted this yourself. Florrie hasn't checked Instagram for it.":'Instagram confirmed this post is live.'}</p>}
    {post.kind==='reel_plan'?<ReelPlan post={post} onCopy={onCopy}/>:<ContentPostPreview post={post} owner={owner} compact/>}
    {asArray(post.activity || post.history).length>0&&<section className="cv2-history"><h3>What happened</h3><ul>{asArray(post.activity || post.history).slice(-3).reverse().map((line,index)=><li key={index}>{line.note || line.reason || line.action || 'Post updated'}{line.at&&<small>{when(line.at)}</small>}</li>)}</ul></section>}
    {post.kind!=='reel_plan'&&<div className="cv2-action-list">{!live&&!posting&&<><Button variant="quiet" disabled={busy} onClick={onTime}>Change when it goes out</Button>{approved&&<><Button variant="secondary" disabled={busy} onClick={()=>onAction('post-now')}>Post it now</Button><Button variant="quiet" disabled={busy} onClick={()=>onAction('move-back')}><span>Move back to check<small>It won't go out until you approve it again</small></span></Button></>}<Button variant="quiet" disabled={busy} onClick={onSelf}>Post it yourself</Button></>}{post.link_url&&<Button variant="quiet" onClick={()=>onCopy(post.link_url)}>Copy this post's booking link</Button>}</div>}
    {['draft','approved','scheduled'].includes(post.status)&&!live&&!posting&&<div className="cv2-action-list"><Button variant="danger" disabled={busy} onClick={()=>onAction('delete')}><Icon name="trash" size={18}/>{post.kind==='reel_plan'?'Delete reel draft':post.status==='draft'?'Delete draft':'Remove post'}</Button></div>}
  </PrivateSection></ContentSheet>;
}
function ReelPlan({post,onCopy}) {
  const reel=post.reel||{};
  const text=[postTitle(post),...asArray(reel.shots).map((shot,index)=>`${index+1}. ${shot.instruction} (${shot.seconds}s)\n${shot.words || shot.on_screen || shot.on_screen_words || ''}${shot.spoken_line?`\nSay: ${shot.spoken_line}`:''}`),post.caption,...asArray(reel.needs)].join('\n\n');
  return <><div className="cv2-reel-frame"><Icon name="video" size={30}/><strong>You film this.</strong><p>Florrie has written the shots and words. There is no video yet.</p></div><h3>{typeof reel.length==='string' ? reel.length : `${reel.length_seconds || reel.length || 15} second plan`}</h3><ol className="cv2-shots">{asArray(reel.shots).map((shot,index)=><li key={index}><strong>{shot.instruction}</strong><small>{shot.seconds} seconds</small><p>{shot.words || shot.on_screen || shot.on_screen_words}</p>{shot.spoken_line&&<p>Say: {shot.spoken_line}</p>}</li>)}</ol><h3>Caption for later</h3><p>{post.caption}</p>{asArray(reel.needs).map(need=><p key={need} className="cv2-muted">{need}</p>)}<Button variant="secondary" fullWidth onClick={()=>onCopy(text)}>Copy the shot list and words</Button></>;
}
export function PostYourselfSheet({post,busy,onClose,onShare,onCopy,onPosted}) { return <ContentSheet title="Post it yourself" onClose={onClose}><PrivateSection><p>Three steps. Florrie can't confirm these posts, so she'll count them as posted by you.</p><ol className="cv2-manual-steps"><li><h3>Save the image</h3><ContentImage post={post}/><p>Save Image from the share sheet. On the web, press and hold the image or download it.</p><Button variant="secondary" disabled={busy} onClick={onShare}>Save the image</Button></li><li><h3>Copy caption</h3><Button variant="secondary" onClick={()=>onCopy([post.caption,asArray(post.hashtags).join(' ')].filter(Boolean).join('\n\n'))}>Copy caption</Button></li><li><h3>Post it in Instagram and come back</h3></li></ol><Button fullWidth disabled={busy} onClick={onPosted}>I've posted it</Button></PrivateSection></ContentSheet>; }
const PERMISSIONS={granted:'Client said yes',no_client:'No client in it',withdrawn:'Permission withdrawn',pending:'Needs permission'};
export function PhotosSheet({data,busy,picking,onClose,onUpload,onUpdate,onConsent,onPrepare}) {
  const input=useRef(null),[chosen,setChosen]=useState([]),[selected,setSelected]=useState(null);
  const {hidden}=useClientPrivacy();
  const photos=asArray(data?.photos),photo=photos.find(p=>p.id===selected);
  return <ContentSheet title={picking?'Choose photos for your post':'Photos'} onClose={onClose} footer={picking?<Button fullWidth disabled={busy||hidden||!chosen.length} onClick={()=>onPrepare(chosen)}>Use these photos</Button>:null}>
    <PrivateSection><p className="cv2-muted">Photos without a treatment, or still needing permission, stay out of posts.</p><input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/heic" multiple hidden onChange={event=>{onUpload([...event.target.files]);event.target.value='';}}/><Button variant="secondary" disabled={busy} onClick={()=>input.current?.click()}><Icon name="camera" size={18}/>Add photos</Button>
    <div className="cv2-photo-grid">{photos.map(item=><Button key={item.id} variant="quiet" className="cv2-photo-choice" aria-pressed={picking?chosen.includes(item.id):selected===item.id} disabled={busy || (picking&&(!item.treatment_id||!['granted','no_client'].includes(item.permission_status)))} onClick={()=>picking?setChosen(ids=>ids.includes(item.id)?ids.filter(id=>id!==item.id):[...ids,item.id]):setSelected(item.id)}><ContentImage post={item}/><span>{item.treatment_name || 'Choose a treatment'}</span><small>{PERMISSIONS[item.permission_status] || 'Needs permission'}</small></Button>)}</div>
    {!photos.length&&<p>No photos here yet.</p>}
    {photo&&<section className="cv2-photo-details"><h3>Which treatment is this?</h3><div className="cv2-chips">{asArray(data?.treatments).map(t=><Button key={t.id} variant="chip" disabled={busy} aria-pressed={photo.treatment_id===t.id} onClick={()=>onUpdate(photo.id,{treatment_id:t.id})}>{t.name}</Button>)}</div><h3>Who is in it?</h3><Button variant="chip" disabled={busy} aria-pressed={photo.permission_status==='no_client'} onClick={()=>onUpdate(photo.id,{permission_status:'no_client',client_id:null,consent_id:null})}>No client in it</Button><label htmlFor="cv2-photo-client">Client</label><select id="cv2-photo-client" value={photo.client_id || ''} disabled={busy} onChange={event=>onUpdate(photo.id,{client_id:event.target.value || null,permission_status:'pending'})}><option value="">Choose the client</option>{asArray(data?.clients).map(client=><option key={client.id} value={client.id}>{[client.first_name,client.last_name].filter(Boolean).join(' ') || client.name}</option>)}</select><p>{PERMISSIONS[photo.permission_status] || 'Needs permission'}</p>{photo.client_id&&photo.permission_status!=='granted'&&<Button variant="secondary" onClick={()=>onConsent(photo.client_id)}>Ask for permission</Button>}{photo.permission_status==='granted'&&<Button variant="quiet" disabled={busy} onClick={()=>onUpdate(photo.id,{permission_status:'withdrawn'})}>Record withdrawn permission</Button>}</section>}
    </PrivateSection>
  </ContentSheet>;
}
export function OffersSheet({data,onClose}) { return <ContentSheet title="Offers" onClose={onClose}><PrivateSection>{asArray(data?.offers).length ? asArray(data.offers).map(offer=><article className="cv2-card cv2-offer" key={offer.id}><span className="cv2-eyebrow">Approved offer</span><h3>{offer.title || offer.code}</h3><p>{offer.description || offer.terms}</p>{offer.code&&<p>Code: <strong>{offer.code}</strong></p>}<h4>What Florrie tells a client who asks</h4><blockquote>{offer.client_reply}</blockquote></article>):<p>No approved offers yet. Add and approve an offer in your promotion settings.</p>}</PrivateSection></ContentSheet>; }
export function VoiceSheet({data,busy,onClose,onForget}) { return <ContentSheet title="How you write" onClose={onClose}><PrivateSection><p className="cv2-muted">Florrie learns from words you edit and then approve.</p>{asArray(data?.rules).length ? <ul className="cv2-voice-list">{data.rules.map(rule=><li key={rule.id}><span>{rule.kind==='replace'?<>Write “{rule.to_text}” instead of “{rule.from_text}”</>:rule.kind==='no_exclaim'?'Leave out exclamation marks':rule.kind==='sign_off'?`Sign off with “${rule.value}”`:`Use up to ${rule.value} hashtags`}</span><Button variant="quiet" size="sm" disabled={busy} onClick={()=>onForget(rule.id)}>Forget</Button></li>)}</ul>:<p>No learned rules yet. Make a post sound like you, then approve it.</p>}</PrivateSection></ContentSheet>; }
export function ConnectionsSheet({connections,busy,onClose,onConnect,onDisconnect}) { return <ContentSheet title="Connections" onClose={onClose}>{[['instagram','Instagram','instagram'],['google','Google Business Profile','map-pin']].map(([key,label,icon])=>{const connection=connections?.[key]||{},connected=connection.connected&&!connection.needs_reconnect;return <section key={key} className="cv2-connection"><Icon name={icon} size={23}/><div><h3>{label}</h3><p>{connection.needs_reconnect?'Signed out':connected?'Connected':'Not connected'}</p>{connected?<Button variant="quiet" disabled={busy} onClick={()=>onDisconnect(key)}>Disconnect</Button>:<Button variant="secondary" disabled={busy} onClick={()=>onConnect(key)}>{connection.needs_reconnect?'Reconnect':'Connect'}</Button>}</div></section>;})}</ContentSheet>; }
export function ResultsSheet({data,onClose,onPost}) {
  const {hidden}=useClientPrivacy();
  const activity=data?.activity, winner=data?.winner, total=data?.total;
  const cash=v=>hidden?'••••':money(v);
  return <ContentSheet title="Bookings from your posts" onClose={onClose}>
    {!total ? <p role="status">Checking your links…</p> : <>
      <div className="cv2-results-total">
        <span className="cv2-eyebrow">Last {data.days || 30} days</span>
        <span className="cv2-result-number">{total.bookings}</span>
        <strong>confirmed through your links</strong>
        <p>{cash(total.value_pence)} booked{activity?' · '+cash(activity.card_pence)+' in card payments':''}</p>
      </div>
      {activity&&<div className="post-signals">{[['Link opens',activity.opens],['Enquiries',activity.enquiries],['Deposits',activity.deposits]].map(([label,value])=><div key={label}><strong>{value}</strong><small>{label}</small></div>)}</div>}
      <PrivateSection placeholder="Show details to see individual posts">
        {winner&&<aside className="post-learning"><strong>Worth showing again</strong><p>{winner.name} led with {winner.count} linked bookings. Florrie will favour it when it fits your diary or you have a suitable photo.</p></aside>}
        {!asArray(data.measured).length&&<p>Share the booking link from a post to start measuring it.</p>}
        {!!asArray(data.measured).length&&!activity&&<p role="status">Link opens, enquiries and card figures are unavailable. Reopen Results to check again.</p>}
        {asArray(data.measured).map(r=><Button key={r.post_id} variant="quiet" className="cv2-result-row" onClick={()=>onPost(r.post_id)}>
          <span>{r.title}<small>{r.signals?r.signals.opens+' opens · '+r.signals.enquiries+' enquiries · ':''}{r.bookings} {r.bookings===1?'booking':'bookings'}</small>
          {r.signals&&<small>{r.signals.deposits} deposits · {cash(r.signals.card_pence)} paid by card</small>}</span>
          <strong>{cash(r.value_pence)}<small>booked</small></strong>
        </Button>)}
        <details className="post-method"><summary>How Florrie counts</summary>
          <p>Use each post’s own link in your bio or Story. Opens include repeat visits and previews. In Inbox, mark a message as an enquiry from a post. Each conversation counts once per post.</p>
          <p>Bookings use the link the client booked through. Card payments include deposits and other recorded Stripe payments for those bookings, before fees and refunds. Booked value is the appointment price.</p>
          <p>{total.pending || 0} pending · {total.cancelled || 0} cancelled, moved or missed. These sit outside the total. Tracking starts when the link is measured and uses UTC dates.</p>
        </details>
        <details className="post-method"><summary>Not measured</summary>{asArray(data.inferred).length?data.inferred.map((item,i)=><p key={i}>{item.text||item.explanation}</p>):<p>No other possible connections to show.</p>}</details>
      </PrivateSection>
    </>}
  </ContentSheet>;
}
export function PastPostsSheet({data,onClose,onOpen}) { return <ContentSheet title="Past posts" onClose={onClose}>{asArray(data?.posts || data).length?<ItemRows posts={asArray(data?.posts || data)} onOpen={onOpen}/>:<p>No past posts yet.</p>}</ContentSheet>; }
