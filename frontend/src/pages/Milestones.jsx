import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import { useBeautician, supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { readAuthenticatedJson } from '../lib/authenticated-json.js';
import { count, describe, goals, isArchive, isIncome, nextLabel, pounds, prettyDate, sharedWords, spotlight } from '../lib/milestones.js';
import { milestoneArt } from '../lib/milestone-art.js';
import { shareImageBlob } from '../lib/content-share.js';
import PageLoader from '../components/PageLoader.jsx';
import MoreLoadError from '../components/MoreLoadError.jsx';
import Icon from '../components/ui/Icon.jsx';
import Button from '../components/ui/Button.jsx';
import PageHeader from '../components/ui/PageHeader.jsx';
import '../styles/milestones.css';

function CardPreview({ item, business, onClose }) {
  const [showAmount, setShowAmount] = useState(false);
  const [named, setNamed] = useState(Boolean(business));
  const [image, setImage] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef(null);
  const alive = useRef(true);
  const words = sharedWords(item, showAmount, named ? business : '');
  const key = words.caption;
  const ready = image?.key === key ? image : null;
  useLayoutEffect(() => {
    const node = dialog.current, opener = document.activeElement;
    alive.current = true;
    node.showModal();
    return () => {
      alive.current = false;
      node.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    let active = true, url;
    setMessage('');
    setImage(null);
    milestoneArt(words).then(blob => {
      if (!active) return;
      url = URL.createObjectURL(blob);
      setImage({ key, blob, url });
    }).catch(() => { if (active) setMessage('The image couldn’t load. You can still copy the words.'); });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [key]);
  async function share() {
    if (!ready || busy) return;
    setBusy(true); setMessage('');
    try {
      const result = await shareImageBlob(ready.blob, { title: 'My milestone', prefix: 'milestone',
        webShare: true, canShare: () => alive.current });
      if (result.downloaded) setMessage('Image download started.');
    } catch { setMessage('Couldn’t open sharing. Try again or copy the words.'); }
    finally { setBusy(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(words.caption); setMessage('Caption copied.'); }
    catch { setMessage('Select and copy the caption below.'); }
  }
  return createPortal(<dialog ref={dialog} className="ms-preview" aria-labelledby="ms-card-title"
    onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => {
      const r = dialog.current.getBoundingClientRect();
      if (e.target === dialog.current && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) onClose();
    }}>
    <header><h2 id="ms-card-title">Your card</h2>
      <Button variant="quiet" icon size="icon" aria-label="Close preview" onClick={onClose}><Icon name="x" /></Button>
    </header>
    <div className="ms-preview-body">
      {ready ? <img alt={words.caption} src={ready.url} /> : <div className="ms-placeholder">{message ? 'Image unavailable' : 'Preparing your card…'}</div>}
      {business && <label><input type="checkbox" checked={named} disabled={busy} onChange={e => setNamed(e.target.checked)} />Show salon name</label>}
      {isIncome(item) && <label><input type="checkbox" checked={showAmount} disabled={busy} onChange={e => setShowAmount(e.target.checked)} />Show the amount</label>}
      <p role="status">{message}</p>
      {message.startsWith('Select') && <textarea readOnly aria-label="Caption" value={words.caption} onFocus={e => e.target.select()} />}
    </div>
    <footer>
      <Button variant="secondary" disabled={busy} onClick={copy}>Copy caption</Button>
      <Button disabled={!ready || busy} onClick={share}><Icon name="share" size={17} />Save or share</Button>
    </footer>
  </dialog>, document.body);
}

function Highlight({ data, item, open }) {
  if (!item) return <section className="ms-start">
    <img src="/florrie-petal.svg" width="40" height="40" alt="" />
    <h2>{data.unavailable.includes('visits') ? 'Your diary highlights' : 'Your first visit starts here'}</h2>
    <p>{data.unavailable.includes('visits') ? 'Try loading your appointments again.' : 'When you mark an appointment complete, it counts towards your milestones.'}</p>
    <Link to="/calendar/week">Open diary <Icon name="arrow-right" size={16} /></Link>
  </section>;
  const d = describe(item);
  const clients = data.goals.find(g => g.kind === 'clients')?.value;
  return <section className="ms-hero">
    <div className="ms-petals" aria-hidden="true">{[0,1,2,3,4].map(n => <i key={n} style={{ transform: 'rotate(' + n*72 + 'deg)' }} />)}</div>
    <div className="ms-kicker"><Icon name={d.icon} size={17} />{item.current ? 'So far' : d.when}</div>
    <h2><span>{d.big}</span>{d.label}</h2>
    {item.kind === 'returning' && <p>That’s {Math.round(100 * item.value / clients)}% of the {count(clients)} {clients === 1 ? 'client' : 'clients'} you’ve seen.</p>}
    {open && <Button className="ms-card-button" variant="secondary" onClick={() => open(item)}><Icon name="share" size={16} />Make a card</Button>}
  </section>;
}

function Progress({ rows }) {
  const [next] = rows;
  const forecast = rows.filter(g => g.possibleDate).sort((a,b) => a.possibleDate.localeCompare(b.possibleDate))[0];
  if (!next) return null;
  const left = next.target - next.value;
  return <section aria-labelledby="ms-next">
    <h2 id="ms-next">Up next</h2>
    <div className="ms-panel ms-goals">
      {!forecast && next.value > 0 && <p><strong>{count(left)} {next.kind === 'clients' ? '' : 'more '}{goals[next.kind].unit}{left === 1 ? '' : 's'}</strong> to reach {count(next.target)}.</p>}
      {forecast && <Link className="ms-forecast" to={'/calendar/week?view=day&date=' + forecast.possibleDate}>
        <span>Your <strong>{nextLabel(forecast)}</strong> could be on <u>{prettyDate(forecast.possibleDate)}</u>.</span><Icon name="arrow-right" size={18} />
      </Link>}
      {rows.map(g => <div className="ms-goal" key={g.kind}>
        <div><span>{goals[g.kind].label}</span><span><b>{count(g.value)}</b> / {count(g.target)}</span></div>
        <progress aria-label={goals[g.kind].label} value={g.value} max={g.target} />
      </div>)}
    </div>
  </section>;
}

function MomentRow({ item, record, open }) {
  const d = describe(item);
  const clickable = open && !isArchive(item);
  const content = <>
    <span className={'ms-icon ms-' + item.kind}><Icon name={d.icon} size={19} /></span>
    <span className="ms-line"><strong>{d.title}</strong><small>{d.when}</small></span>
    {record && <b>{d.big}</b>}
    {clickable && <Icon name="chevron-right" size={16} />}
  </>;
  return clickable ? <Button variant="quiet" className="ms-row" onClick={() => open(item)} aria-label={'Make a card for ' + d.title + ', ' + d.when}>{content}</Button>
    : <div className="ms-row">{content}</div>;
}

function History({ items, open }) {
  const [filter,setFilter] = useState('all');
  const [limit,setLimit] = useState(5);
  const groups = { all: 'All', clients: 'Clients', diary: 'Diary', money: 'Income' };
  const group = m => isIncome(m) ? 'money' : ['returning','clients','profiles'].includes(m.kind) ? 'clients' : 'diary';
  const options = Object.keys(groups).filter(k => k === 'all' || items.some(m => group(m) === k));
  const active = options.includes(filter) ? filter : 'all';
  const matches = items.filter(m => active === 'all' || group(m) === active);
  const earned = matches.filter(m => !isArchive(m)), archive = matches.filter(isArchive);
  if (!items.length) return null;
  return <section aria-labelledby="ms-history">
    <h2 id="ms-history">Your firsts &amp; highlights</h2>
    {options.length > 2 && <div className="ms-filters" role="group" aria-label="Filter highlights">
      {options.map(k => <Button key={k} variant="quiet" aria-pressed={active === k} onClick={() => { setFilter(k); setLimit(5); }}>{groups[k]}</Button>)}
    </div>}
    {earned.length > 0 && <div className="ms-panel">
      {earned.slice(0,limit).map(m => <MomentRow key={m.id} item={m} open={open} />)}
      {earned.length > limit && <Button className="ms-expand" variant="quiet" fullWidth onClick={() => setLimit(n => n+10)}>Show more ({earned.length-limit})</Button>}
    </div>}
    {archive.length > 0 && <details className="ms-archive"><summary>Earlier diary and profile notes ({archive.length})</summary>
      <p>These are older snapshots. A busy day could still have gaps. Saved profiles include people who haven’t visited.</p>
      <div className="ms-panel">{archive.map(m => <MomentRow key={m.id} item={m} />)}</div>
    </details>}
  </section>;
}

function Gallery({ artist, data, retry }) {
  const { hidden } = useClientPrivacy();
  const [selected,setSelected] = useState(null);
  useLayoutEffect(() => { if (hidden) setSelected(null); }, [hidden]);
  const open = hidden ? null : setSelected;
  const records = [data.busiest, !hidden && data.best].filter(Boolean);
  const visible = data.history.filter(m => !hidden || !isIncome(m));
  return <div className="ms-page">
    <PageHeader title="Milestones" action={<Button as={Link} to="/settings?section=notifications" variant="quiet" icon size="icon" aria-label="Milestone notification settings"><Icon name="bell" /></Button>} />
    {data.unavailable.length > 0 && <div className="ms-issue" role="status">Couldn’t check {data.unavailable.join(' and ')}.
      <Button variant="quiet" onClick={retry}>Try again</Button></div>}
    <Highlight data={data} item={spotlight(data)} open={open} />
    {visible.some(m => m.date === data.today && !isArchive(m)) && <section aria-labelledby="ms-earned">
      <h2 id="ms-earned">Reached today</h2>
      <div className="ms-panel">{visible.filter(m => m.date === data.today && !isArchive(m)).map(m => <MomentRow key={m.id} item={m} open={open} />)}</div>
    </section>}
    <Link className="ms-week" to="/week-review">Your week with Florrie <Icon name="arrow-right" size={15}/></Link>
    {hidden && <p className="ms-private"><Icon name="eye-off" size={16} />Privacy is on. Income and sharing are hidden.</p>}
    <Progress rows={data.goals} />
    {records.length > 0 && <section aria-labelledby="ms-best">
      <h2 id="ms-best">Personal bests</h2>
      <div className="ms-panel">{records.map(m => <MomentRow key={m.id} item={m} record open={open} />)}
        {!hidden && data.week && data.best && <div className="ms-week"><Link to="/money">This week in Money <Icon name="arrow-right" size={15} /></Link><b>{pounds(data.week.value)}</b></div>}
      </div>
    </section>}
    <History items={visible.filter(m => m.date !== data.today || isArchive(m))} open={open} />
    <details className="ms-method"><summary>How Florrie counts</summary>
      <p>Each completed appointment counts once. A client counts on their first completed visit and becomes a returning client when they come back on a different day. Imported profiles alone don’t count.</p>
      {!hidden && <p>Weeks start on Monday. Income matches Money, including refunds and any payments you record. Corrections can change past milestones.</p>}
      <p>A full day means at least four bookings covered every open minute when Florrie checked that evening. Florrie includes extra hours and takes out breaks.</p>
      <p>Florrie uses your saved history. Dates under Up next assume everyone booked in the next 30 days comes in. Earlier milestones appear without sending you an alert.</p>
    </details>
    {selected && !hidden && <CardPreview key={selected.id} item={selected} business={artist.business_name?.trim() || ''} onClose={() => setSelected(null)} />}
  </div>;
}

export default function Milestones() {
  const { beautician, loading } = useBeautician();
  const owner = beautician?.id;
  const [state,setState] = useState(null);
  const [attempt,setAttempt] = useState(0);
  useEffect(() => {
    if (!owner) return;
    let current = true;
    let sequence = 0;
    function load() {
      const request = ++sequence;
      readAuthenticatedJson({ auth: supabase.auth, url: API_BASE + '/api/activity/milestones' }).then(data => {
        if (!Array.isArray(data?.history) || !Array.isArray(data?.goals) || !Array.isArray(data?.unavailable)) throw new Error('Incomplete milestones');
        if (current && request === sequence) setState({ owner, data });
      }).catch(() => { if (current && request === sequence) setState({ owner, error: true }); });
    }
    const resume = () => { if (!document.hidden) load(); };
    load();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', load);
    return () => {
      current = false;
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', load);
    };
  }, [owner,attempt]);
  const retry = () => { setState(null); setAttempt(n => n+1); };
  if (loading || (owner && state?.owner !== owner)) return <PageLoader />;
  if (!owner || state.error) return <MoreLoadError title="Milestones" message="Couldn’t load your milestones. Check your connection and try again." onRetry={retry} />;
  return <Gallery key={owner} artist={beautician} data={state.data} retry={retry} />;
}
