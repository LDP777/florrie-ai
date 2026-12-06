import { useState } from 'react';
import Button from '../ui/Button.jsx';
import Icon from '../ui/Icon.jsx';

// The miniature is a suggestion, never a screenshot of a client's post.
function Paper({ idea }) {
  return <div className="cv2-paper-stack" aria-hidden="true">
    <div className="cv2-paper">
      <svg viewBox="-50 -50 100 100" focusable="false">
        {[0,72,144,216,288].map(angle=><ellipse key={angle} cy="-19" rx="17" ry="28" transform={'rotate('+angle+')'} fill="currentColor" opacity=".58"/>)}
        <circle r="9" fill="#dbac63"/>
      </svg>
      <strong>{idea.cover}</strong><span>{idea.sub}</span>
    </div>
  </div>;
}

export function ContentIdeas({ ideas, secondary, disabled, onIdea }) {
  const [chosen,choose]=useState(null);
  if (!ideas.length) return null;
  const index=Math.max(0,ideas.findIndex(idea=>idea.id===chosen));
  const idea=ideas[index];
  const move=by=>choose(ideas[(index+by+ideas.length)%ideas.length].id);
  return <section className={'cv2-idea cv2-idea-'+idea.kind} aria-label="Ideas for your salon">
    <div className="cv2-idea-nav">
      <span className="cv2-eyebrow"><Icon name="sparkles" size={15}/>{idea.label}</span>
      {ideas.length>1&&<div>
        <button type="button" aria-label="Previous idea" onClick={()=>move(-1)}><Icon name="chevron-left" size={17}/></button>
        <span>{index+1} / {ideas.length}</span>
        <button type="button" aria-label="Next idea" onClick={()=>move(1)}><Icon name="chevron-right" size={17}/></button>
      </div>}
    </div>
    <div className="cv2-idea-body" aria-live="polite" aria-atomic="true">
      <div><h2>{idea.title}</h2><p>{idea.detail}</p></div>
      <Paper idea={idea}/>
    </div>
    <Button fullWidth variant={secondary?'secondary':'primary'} disabled={disabled} onClick={()=>onIdea(idea)}>Make a draft <Icon name="arrow-right" size={18}/></Button>
  </section>;
}

export function StartPost({ disabled, primary, onAsk, onIdea, onPrepare, loading, failed, onRetry }) {
  const [text,setText]=useState('');
  async function submit(event) {
    event.preventDefault();
    const value=text.trim();
    if (value && await onAsk(value)) setText('');
  }
  return <section className={'cv2-start'+(primary?' is-primary':'')} aria-label="Make a post">
    <h2>{primary?'What shall we post?':'Your own idea'}</h2>
    <form className="cv2-ask" onSubmit={submit}>
      <label className="sr-only" htmlFor="cv2-ask">Ask for a post in your own words</label>
      <textarea id="cv2-ask" rows={2} placeholder="Try “Help fill Friday, keep it short”" value={text}
        onChange={event=>setText(event.target.value)} maxLength={1000} disabled={disabled}/>
      <Button type="submit" variant="tonal" icon aria-label="Ask Florrie" disabled={disabled||!text.trim()}><Icon name="arrow-up" size={20}/></Button>
    </form>
    <div className="cv2-shortcuts">
      <Button variant="secondary" disabled={disabled} onClick={onPrepare}><Icon name="calendar" size={17}/>Plan my week</Button>
      <Button variant="secondary" disabled={disabled} onClick={()=>onIdea({request:{type:'show_work',needs_photos:true}})}><Icon name="image" size={17}/>Use a photo</Button>
    </div>
    {loading&&<p className="cv2-muted" role="status">Looking for ideas from your salon…</p>}
    {failed&&<Button variant="quiet" onClick={onRetry}>Reload salon ideas</Button>}
    {primary&&<p className="cv2-muted">You check every draft before it goes out.</p>}
  </section>;
}
