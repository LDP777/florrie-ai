import { useClientPrivacy, PrivateText, PrivateSection } from '../contexts/ClientPrivacyContext.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from './ui/Icon.jsx';

const CATEGORIES = ['faq', 'policy', 'treatment', 'aftercare', 'prep', 'arrival', 'general'];

function Lesson({ suggestion, entries, request, onSaved, onDismissed }) {
  const { hidden } = useClientPrivacy();
  const [title, setTitle] = useState(suggestion.title || '');
  const [content, setContent] = useState(suggestion.content || '');
  const [category, setCategory] = useState(suggestion.category || 'faq');
  const [replace, setReplace] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const previous = entries.find(entry => entry.id === replace);
  async function decide(event, action) {
    event.preventDefault(); if (hidden || busy) return;
    setBusy(true); setError('');
    try {
      const result = await request(`/api/knowledge/learning/${suggestion.id}/${action}`, {
        method: 'POST', body: JSON.stringify({ title, content, category, replace_entry_id: replace || null }),
      });
      if (action === 'approve') onSaved(result.entry, suggestion);
      else onDismissed(suggestion.id);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <PrivateSection placeholder="Learned answer hidden"><form className="fl-knowledge-lesson" onSubmit={event => decide(event, 'approve')} aria-label="Review a learned answer">
    <details className="fl-knowledge-evidence"><summary>View your original reply</summary><blockquote>{suggestion.evidence}</blockquote></details>
    <label htmlFor={`lesson-title-${suggestion.id}`}>Question or topic</label>
    <input id={`lesson-title-${suggestion.id}`} value={title} maxLength={120} required onChange={e => setTitle(e.target.value)} />
    <label htmlFor={`lesson-answer-${suggestion.id}`}>Answer for future clients</label>
    <textarea id={`lesson-answer-${suggestion.id}`} value={content} maxLength={5000} rows={4} required onChange={e => setContent(e.target.value)} />
    <label htmlFor={`lesson-category-${suggestion.id}`}>Category</label>
    <select id={`lesson-category-${suggestion.id}`} value={category} onChange={e => setCategory(e.target.value)}>{CATEGORIES.map(value => <option key={value} value={value}>{({ faq: 'Common questions', policy: 'Policies', treatment: 'Treatments', aftercare: 'Aftercare', prep: 'Preparation', arrival: 'Arriving', general: 'General' })[value]}</option>)}</select>
    {entries.length > 0 && <><label htmlFor={`lesson-replace-${suggestion.id}`}>Save as</label>
      <select id={`lesson-replace-${suggestion.id}`} value={replace} onChange={e => setReplace(e.target.value)}><option value="">A new approved answer</option>{entries.map(entry => <option key={entry.id} value={entry.id}>Update: {entry.title}{!entry.is_active ? ' (paused)' : ''}</option>)}</select>
      {previous && <p className="fl-knowledge-help">Replaces: {previous.content}{!previous.is_active && ' This answer will stay paused.'}</p>}
    </>}
    <p className="fl-knowledge-help">Check the conditions and remove private details before approving this for other clients.</p>
    {error && <p role="alert" className="fl-knowledge-error">{error}</p>}
    <button type="submit" className="fl-knowledge-primary" disabled={busy || !title.trim() || !content.trim()}>{busy ? 'Saving…' : 'Approve for future replies'}</button>
    <button type="button" className="fl-knowledge-text-button" disabled={hidden || busy} onClick={event => decide(event, 'dismiss')}>Keep this just in the conversation</button>
  </form></PrivateSection>;
}

export default function ReplyLearning({ request, entries, onSaved, onPendingChange }) {
  const { hidden } = useClientPrivacy();
  const [suggestions, setSuggestions] = useState([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [watching, setWatching] = useState(false);
  const [loading, setLoading] = useState(true);
  const alive = useRef(true);
  const expiry = useRef(0);
  const initial = useRef(false);
  const refresh = useCallback(async () => {
    try {
      const body = await request('/api/knowledge/learning');
      if (!alive.current) return;
      setSuggestions(body.suggestions || []); setError('');
    } catch (err) { if (alive.current) setError(err.message); }
    finally { if (alive.current) setLoading(false); }
  }, [request]);
  const watch = () => { expiry.current = Date.now() + 150000; setWatching(true); };
  const checkReply = useCallback(async id => {
    setBusy(true); setError(''); setNotice('Looking for an answer in your reply…');
    try {
      const { suggestion } = await request(`/api/knowledge/learning/from-reply/${id}`, { method: 'POST' });
      if (!alive.current) return;
      const messages = { not_reusable: 'This reply is too personal or incomplete to reuse. You can add general guidance in Your answers.', dismissed: 'You kept this reply just in its conversation.', approved: 'This is already saved in Your answers.', processing: 'Checking this reply. It is not saved as an answer yet.', pending: 'Open the suggestion to review it before Florrie uses it.' };
      setNotice(messages[suggestion?.status] || 'Try this reply again in a moment.');
      await refresh(); watch();
    } catch (err) { if (alive.current) setError(err.message); }
    finally { if (alive.current) setBusy(false); }
  }, [refresh, request]);
  useEffect(() => {
    alive.current = true; refresh();
    const id = new URLSearchParams(window.location.search).get('reply');
    if (!hidden && !initial.current && /^[0-9a-f-]{36}$/i.test(id || '')) { initial.current = true; checkReply(id); }
    return () => { alive.current = false; };
  }, [refresh, checkReply, hidden]);
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => { if (Date.now() > expiry.current) setWatching(false); else refresh(); }, 4000);
    return () => clearInterval(timer);
  }, [watching, refresh]);
  async function discover() {
    if (hidden) return;
    setBusy(true); setError('');
    try {
      const body = await request('/api/knowledge/learning/discover', { method: 'POST' });
      if (!alive.current) return;
      setNotice(body.reviewing ? `Checking ${body.reviewing} recent ${body.reviewing === 1 ? 'reply' : 'replies'} for useful answers.` : 'Recent replies checked. Suggestions will appear here.');
      await refresh(); watch();
    } catch (err) { if (alive.current) setError(err.message); }
    finally { if (alive.current) setBusy(false); }
  }
  const pending = suggestions.filter(s => s.status === 'pending');
  useEffect(() => { onPendingChange?.(pending.length); }, [pending.length, onPendingChange]);
  return <section className="fl-knowledge-learning" aria-labelledby="reply-learning-heading">
    <h2 id="reply-learning-heading">From your replies</h2>
    <p className="fl-knowledge-help">Useful answers from your chats. Florrie only uses them after you approve.</p>
    <button type="button" className="fl-knowledge-discover" onClick={discover} disabled={hidden || busy}><Icon name="refresh" size={17} />{busy ? 'Checking…' : 'Check my recent replies'}</button>
    {notice && <p role="status" className="fl-knowledge-notice"><PrivateText>{notice}</PrivateText></p>}
    {error && <p role="alert" className="fl-knowledge-error"><PrivateText>{error}</PrivateText> <button type="button" onClick={refresh}>Retry loading suggestions</button></p>}
    {suggestions.some(s => s.status === 'processing') && <p className="fl-knowledge-help">Some replies are still being checked. <button className="fl-knowledge-text-button" onClick={refresh}>Refresh</button></p>}
    {suggestions.filter(s => s.status === 'retry').map(s => <button type="button" className="fl-knowledge-text-button" key={s.id} disabled={hidden || busy} onClick={() => checkReply(s.source_message_id)}>Retry a reply that could not be checked</button>)}
    {pending.map(suggestion => <details key={suggestion.id} className="fl-knowledge-suggestion"><summary><span><span className="fl-knowledge-entry-meta">Needs your approval</span><strong><PrivateText>{suggestion.title}</PrivateText></strong></span><Icon name="chevron-down" size={18} /></summary><Lesson suggestion={suggestion} entries={entries} request={request}
      onDismissed={id => setSuggestions(rows => rows.filter(row => row.id !== id))}
      onSaved={(entry, source) => { setSuggestions(rows => rows.filter(row => row.id !== source.id)); setNotice(entry.is_active ? 'Answer saved. Use Try a question to check her reply.' : 'Answer updated. It is still paused.'); onSaved(entry, source.title); }} /></details>)}
    {!pending.length && !error && <div className="fl-knowledge-review-empty"><Icon name={loading ? 'refresh' : 'check'} size={24} /><h3>{loading ? 'Loading suggestions…' : 'You’re all caught up'}</h3>{!loading && <p>Choose “Teach Florrie” on a reply in your inbox, or check your recent replies above.</p>}</div>}
  </section>;
}
