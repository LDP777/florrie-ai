import { ContentIdeas, StartPost } from './ContentIdeas.jsx';
import Button from '../ui/Button.jsx';
import Icon from '../ui/Icon.jsx';
import { useClientPrivacy } from '../../contexts/ClientPrivacyContext.jsx';
import { ContentImage } from './ContentPostPreview.jsx';
import { asArray, isBlocked, money, postTime, postTitle, shortTitle, stateLabel, when } from './content-view.js';
const STEPS = ['Checking your diary','Choosing photos you can use','Writing in your words','Checking prices, times and permissions','Choosing when each one goes out'];

export function ReadyCard({ posts, onReview }) {
  const { hidden } = useClientPrivacy();
  const changed = posts.filter(post => post.change_note).length;
  return <section className="cv2-card cv2-ready" aria-labelledby="cv2-ready-title"><span className="cv2-eyebrow">{changed ? `${changed} changed since you saw it` : 'Prepared for you'}</span>
    <h2 id="cv2-ready-title">{changed === posts.length ? <>{posts.length} {posts.length === 1 ? 'post needs' : 'posts need'} your <em>OK</em> again</> : <>{posts.length} {posts.length === 1 ? 'post' : 'posts'} <em>ready</em> to check</>}</h2>
    <ul className="cv2-thumbnails">{posts.slice(0,3).map(post => <li key={post.id}><button className="cv2-pick-draft" type="button" disabled={hidden} title={hidden?undefined:postTitle(post)} onClick={()=>onReview(post.id)}><span className="cv2-thumb-image"><ContentImage post={post}/>{post.change_note && <span className="cv2-thumb-badge">{isBlocked(post) ? 'Needs you' : 'Changed'}</span>}</span><span>{hidden ? 'Post' : shortTitle(post)}</span></button></li>)}</ul>
    <Button fullWidth size="lg" onClick={()=>onReview()} disabled={hidden}>{hidden ? 'Show client details to check posts' : `Check ${posts.length} ${posts.length === 1 ? 'post' : 'posts'}`}</Button><p className="cv2-ready-foot">Nothing goes out until you approve it.</p>
  </section>;
}
export function PreparingCard({ preparation }) {
  const { hidden } = useClientPrivacy();
  return <section className="cv2-card cv2-ready" aria-labelledby="cv2-preparing-title" aria-busy="true"><span className="cv2-eyebrow">Working on it</span><h2 id="cv2-preparing-title">Preparing <em>{hidden ? 'your posts' : (preparation.label || 'your posts').replace(/^Preparing /i,'')}</em></h2>
    <ol className="cv2-steps">{STEPS.map((label,index) => { const done = index < Number(preparation.step || 0); const detail = preparation.details?.steps?.[index]; return <li key={label} className={done ? 'is-done' : index === Number(preparation.step || 0) ? 'is-now' : ''}><span className="cv2-step-dot" aria-hidden="true">{done && <Icon name="check" size={13}/>}</span><span>{label}{done && !hidden && detail?.result && <small>{detail.result}</small>}<span className="sr-only">{done ? ', done' : ', waiting'}</span></span></li>; })}</ol><p className="cv2-muted">You can leave this screen. Each finished step is saved.</p>
  </section>;
}
function FirstPhotos({data,busy,onUpdate,onConsent,onOpen}) {
  const {hidden}=useClientPrivacy();
  if(hidden||!asArray(data?.photos).length)return null;
  return <ul className="cv2-first-photos">{[...data.photos].sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))).slice(0,3).map((photo,i)=><li key={photo.id}><button className="cv2-open-photo" aria-label={`Preview saved photo ${i+1}`} onClick={()=>onOpen(photo.id)}><ContentImage post={photo}/></button><div><div className="cv2-chips" role="group" aria-label="Which treatment is this?">{asArray(data.treatments).map(t=><Button key={t.id} variant="chip" disabled={busy} aria-pressed={photo.treatment_id===t.id} onClick={()=>onUpdate(photo.id,{treatment_id:t.id})}>{t.name}</Button>)}</div><Button variant="chip" disabled={busy} aria-pressed={photo.permission_status==='no_client'} onClick={()=>onUpdate(photo.id,{permission_status:'no_client',client_id:null,consent_id:null})}>No client in it</Button><label htmlFor={`cv2-first-client-${photo.id}`}>Or choose the client</label><select id={`cv2-first-client-${photo.id}`} value={photo.client_id||''} disabled={busy} onChange={event=>onUpdate(photo.id,{client_id:event.target.value||null,permission_status:'pending'})}><option value="">Choose a client</option>{asArray(data.clients).map(client=><option key={client.id} value={client.id}>{[client.first_name,client.last_name].filter(Boolean).join(' ')}</option>)}</select><small>{photo.permission_status==='granted'?'Client said yes':photo.permission_status==='no_client'?'No client in it':'Needs permission'}</small>{photo.client_id&&photo.permission_status!=='granted'&&<Button variant="quiet" size="sm" onClick={()=>onConsent(photo.client_id)}>Ask for permission</Button>}</div></li>)}</ul>;
}
export function ItemRows({ posts, onOpen }) {
  const { hidden } = useClientPrivacy();
  return <ul className="cv2-item-list">{posts.map(post=><li key={post.id}><Button variant="quiet" className="cv2-item-row" onClick={()=>onOpen(post)}> {post.kind==='reel_plan'?<span className="cv2-image cv2-reel-cover"><Icon name="video" size={24}/></span>:<ContentImage post={post}/>}<span className="cv2-item-copy"><strong>{hidden ? 'Post details hidden' : postTitle(post)}</strong>{post.kind!=='reel_plan'&&<small>{post.status==='posted'?when(post.posted_at):post.held?'No automatic posting':when(postTime(post))}</small>}<span className={`cv2-state ${post.status === 'failed' ? 'is-danger' : ''}`}>{post.held&&post.status==='approved'?'Post it yourself':post.kind==='reel_plan'?'View shot list':stateLabel(post)}</span></span><Icon name="chevron-right" size={18}/></Button></li>)}</ul>;
}
export function ComingUpList({ posts,onOpen }) { return <section className="cv2-section"><h2>{posts.length && posts.every(post=>post.status==='posted') ? 'Recently posted' : 'Your posts'}</h2>{posts.length ? <ItemRows posts={posts} onOpen={onOpen}/> : <p className="cv2-muted">Approved posts will appear here.</p>}</section>; }
export function ReelPlans({ posts,onOpen }) { return posts.length ? <section className="cv2-section"><h2>To film</h2><ItemRows posts={posts.map(post=>({...post,state:'To film'}))} onOpen={onOpen}/></section> : null; }
export function ResultsLine({ result,onOpen }) {
  const { hidden } = useClientPrivacy();
  const count = result?.bookings ?? result?.count ?? 0;
  return <section className="cv2-section"><h2>Results</h2><Button variant="quiet" className="cv2-results-line" onClick={onOpen}><span className="cv2-result-number">{count}</span><span><strong>{count === 1 ? 'booking' : 'bookings'} through your post links</strong><small>{count ? `${hidden ? '••••' : money(result?.value_pence)} booked in the last 30 days.` : 'In the last 30 days. Every post has its own link.'}</small></span><Icon name="chevron-right" size={18}/></Button></section>;
}
export function ToolsGrid({ counts,connected,onOpen }) { return <section className="cv2-tools" aria-label="Content tools">{[['photos','image','Photos',`${counts?.saved_photos ?? counts?.photos ?? 0} saved · ${counts?.photos ?? 0} ready`],['offers','tag','Offers',`${counts?.offers ?? 0} approved`],['voice','edit','How you write',`${counts?.voice_rules ?? 0} learned`],['connections','link','Connections',`Instagram ${connected ? 'on' : 'off'}`]].map(([id,icon,label,detail])=><Button key={id} variant="quiet" className="cv2-tool" onClick={()=>onOpen(id)}><Icon name={icon} size={20}/><span>{label}<small>{detail}</small></span></Button>)}</section>; }
export function Notice({ title,children,danger=false }) { return <div className={`cv2-notice${danger ? ' is-danger' : ''}`}><Icon name="alert-triangle" size={18}/><div><strong>{title}</strong>{children}</div></div>; }
export default function ContentHome({ data, suggestions, onRetry, requested, busy,onReview,onPrepare,onAsk,onIdea,onOpen,onSheet,onConnect,onPhotoUpdate,onConsent }) {
  const { hidden } = useClientPrivacy();
  const posts = asArray(data.posts_to_check).filter(post=>post.post_type!=='gallery');
  const coming = asArray(data.coming_up).filter(post=>post.post_type!=='gallery');
  const waiting = coming.filter(post=>stateLabel(post)==='Waiting for Instagram');
  const failed = coming.filter(post=>post.status==='failed');
  const ig = data.connections?.instagram || {};
  const running = ['queued','running'].includes(data.preparation?.status);
  const ideas = hidden ? [] : suggestions.ideas;
  const result = data.last_outcome;
  const latest = result && (!requested || result.id===requested) ? asArray(result.post_ids) : [];
  const byId = new Map(posts.map(post=>[post.id,post]));
  const ordered = [...latest.map(id=>byId.get(id)).filter(Boolean), ...posts.filter(p=>!latest.includes(p.id))];
  const emptyResult = !hidden && !running && result && !asArray(result.post_ids).length;
  const hasResults = Number(data.results_summary?.bookings ?? data.results_summary?.count)>0;
  const showPhotos = !hidden && asArray(data.first_photos?.photos).length>0;
  return <><header className="fl-content-heading"><h1>Content</h1></header>
    {waiting.length > 0 && <Notice title={ig.needs_reconnect ? 'Instagram signed you out' : "Instagram isn't connected"}><p>{waiting.length} approved {waiting.length===1?'post is':'posts are'} safe and will go out as soon as you reconnect.</p><Button variant="secondary" onClick={onConnect}>{ig.needs_reconnect?'Reconnect Instagram':'Connect Instagram'}</Button></Notice>}
    {failed.length > 0 && <Notice danger title={failed.length===1 ? "A post didn't go out" : `${failed.length} posts didn't go out`}><p>Nothing was posted. You can try again or post it yourself.</p><Button variant="secondary" onClick={()=>onOpen(failed[0])}>See what happened</Button></Notice>}
    {running ? <PreparingCard preparation={data.preparation}/> : posts.length>0 &&
      <ReadyCard posts={ordered} onReview={id=>onReview(id||ordered[0].id)}/>}
    {!hidden&&!running&&result?.type==='show_work'&&latest.length>0&&asArray(result.notes).length>0&&
      <Notice title="Check your photos"><p>{result.notes[0]}</p><Button variant="quiet" onClick={()=>onSheet('photos')}>Open Photos</Button></Notice>}
    {emptyResult&&<Notice title="No draft this time"><p>{asArray(result.notes)[0]||'Try a different idea or choose a photo you have permission to share.'}</p></Notice>}
    {data.preparation?.status==='failed' && <Notice danger title="Florrie couldn't finish these posts"><p>{hidden ? 'Show client details for the reason.' : data.preparation.error}</p><Button variant="secondary" disabled={busy||hidden} onClick={()=>onPrepare(data.preparation.request)}>Try preparing again</Button></Notice>}
    {!running&&<ContentIdeas secondary={posts.length>0} ideas={ideas} disabled={busy} onIdea={onIdea}/>}
    {!hidden&&!running&&<StartPost primary={!ideas.length&&!posts.length} disabled={busy}
      onPrepare={()=>onPrepare()} onAsk={onAsk} onIdea={onIdea}
      loading={suggestions.loading} failed={suggestions.failed} onRetry={onRetry}/>}
    {hidden&&!posts.length&&<p>Show client details to see your ideas and make posts.</p>}
    {showPhotos&&<section className="cv2-section"><h2>Photos to check</h2>
      <FirstPhotos onOpen={photoId=>onSheet('photos',{photoId})} data={data.first_photos} busy={busy} onUpdate={onPhotoUpdate} onConsent={onConsent}/>
    </section>}
    {coming.length>0&&<ComingUpList posts={coming} onOpen={onOpen}/>}
    <ReelPlans posts={asArray(data.reel_plans)} onOpen={onOpen}/>
    {data.results_summary?.winner && !hidden && <p className="post-learning">Your post links brought in {data.results_summary.winner.count} bookings for {data.results_summary.winner.name}. Florrie will look for a chance to feature it again.</p>}
    {hasResults
      ? <ResultsLine result={data.results_summary} onOpen={()=>onSheet('results')}/> : null}
    <div className="cv2-history-links">
      <Button variant="quiet" onClick={()=>onSheet('past')}>Past posts<Icon name="chevron-right" size={16}/></Button>
      {!hasResults&&<Button variant="quiet" onClick={()=>onSheet('results')}>Results<Icon name="chevron-right" size={16}/></Button>}
    </div>
    <ToolsGrid counts={data.counts} connected={ig.connected && !ig.needs_reconnect} onOpen={onSheet}/>
  </>;
}
