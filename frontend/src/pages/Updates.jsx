import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../components/ui/Icon.jsx';
import PageHeader from '../components/ui/PageHeader.jsx';
import { useBeautician } from '../lib/supabase.js';
import { isNativeApp } from '../lib/platform.js';
import { findUpdates, formatDate } from '../lib/update-history.js';
import { useUpdateHistory } from '../lib/use-update-history.js';
import './updates.css';

export default function Updates() {
  const { beautician } = useBeautician();
  const { releases, status, refresh, newer, newIds } = useUpdateHistory(beautician?.id, true);
  const [query, setQuery] = useState('');
  const [checked, setChecked] = useState(false);
  const search = useRef(null);
  const visible = useMemo(() => findUpdates(releases, query), [releases, query]);
  const count = visible.reduce((n, day) => n + day.changes.length, 0);

  function clear() {
    setQuery('');
    search.current?.focus();
  }

  return <div className="updates-page">
    <div className="updates-topbar">
      <Link to="/more"><Icon name="chevron-left" size={18} />Back to More</Link>
    </div>
    <PageHeader title="What’s new" action={
      <button type="button" className="updates-refresh" aria-label="Check for new updates"
        disabled={status === 'checking'} onClick={() => { setChecked(true); refresh(); }}>
        <Icon name="refresh" size={19} />
      </button>
    } />
    <div className="updates-search" role="search">
      <Icon name="search" size={19} />
      <input ref={search} type="search" aria-label="Search updates" placeholder="Search updates" value={query}
        onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') clear(); }} />
      {query && <button type="button" aria-label="Clear search" onClick={clear}><Icon name="x" size={18} /></button>}
    </div>
    <div role="status" className="updates-status">
      {status === 'offline' ? 'Showing saved updates. Tap refresh to check again.'
        : checked && (status === 'checking' ? 'Checking for updates…' : 'Checked just now.')}
    </div>
    {newer && <p className="updates-notice">{isNativeApp()
      ? 'Some changes are newer than your app. If a tool looks different, check for an app update.'
      : 'Some changes are newer than this tab. Reload Florrie to see the latest tools.'}</p>}
    {query.trim() && <p className="updates-count" role="status">{count
      ? count + (count === 1 ? ' update' : ' updates')
      : 'No matching updates. Try another word or clear your search.'}</p>}
    {visible.map(({ date, changes }) => <section key={date} className="updates-release" aria-labelledby={'release-' + date}>
      <h2 id={'release-' + date}><time dateTime={date}>{formatDate(date)}</time> <span className="updates-day-count">· {changes.length} {changes.length === 1 ? 'update' : 'updates'}</span></h2>
      <div className="updates-changes">
        {changes.map(change => <article key={change.id} id={change.id} aria-labelledby={'title-' + change.id}>
          {newIds.has(change.id) && <span className="updates-fresh">New</span>}
          <h3 id={'title-' + change.id}>{change.title}</h3>
          <p>{change.description}</p>
          {change.to && <Link to={change.to} aria-describedby={'title-' + change.id}>
            {change.linkLabel}<Icon name="arrow-right" size={15} />
          </Link>}
        </article>)}
      </div>
    </section>)}
  </div>;
}
