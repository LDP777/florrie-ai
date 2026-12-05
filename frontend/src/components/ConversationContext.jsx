import { useEffect, useState, useRef } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import Button from './ui/Button.jsx';
import './conversation-context.css';

export function LinkedConversation({ clientId }) {
  const [item, setItem] = useState(null);
  useEffect(() => {
    let active = true;
    setItem(null);
    (async () => {
      const { data } = await supabase.auth.getSession();
      if (!data.session) return;
      const r = await fetch(API_BASE + '/api/salon-links/' + encodeURIComponent(clientId), {
        headers: { Authorization: 'Bearer ' + data.session.access_token },
      });
      if (!r.ok) return;
      const { link } = await r.json();
      if (active && link?.state === 'thread') setItem(link);
    })().catch(() => {});
    return () => {
      active = false;
    };
  }, [clientId]);
  return item ? (
    <Link className="linked-thread" to={'/inbox?client=' + encodeURIComponent(item.thread)}>
      Instagram conversation · {item.name} →
    </Link>
  ) : null;
}

export default function ConversationContext({ book, checking, client, channel, messages, request, onDraft, open, setOpen }) {
  const base = '/api/salon-links/' + encodeURIComponent(client.id);
  const active = useRef(false),
    saving = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const [link, setLink] = useState(null),
    [posts, setPosts] = useState([]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0),
    [post, setPost] = useState(''),
    [message, setMessage] = useState('');
  const incoming = messages
    .filter((m) => m.direction === 'inbound' && m.id)
    .slice(-30)
    .reverse();
  const selected = posts.find((p) => p.id === post);
  const chosen = incoming.find((m) => m.id === message) || incoming[0];
  useEffect(() => {
    if (!open) return;
    let active = true;
    setError('');
    setLink(null);
    setPosts([]);
    setBusy(true);
    Promise.allSettled([
      client.has_instagram ? request(base) : Promise.resolve({ link: null }),
      request(base + '/sources'),
    ]).then(([profile, sources]) => {
      if (!active) return;
      if (profile.status === 'fulfilled') setLink(profile.value.link);
      if (sources.status === 'fulfilled') setPosts(sources.value.posts);
      if (profile.status === 'rejected' || sources.status === 'rejected')
        setError('Some details could not load. Refresh to check.');
      setBusy(false);
    });
    return () => {
      active = false;
    };
  }, [open, base, client.has_instagram, request, revision]);
  async function save(path, body, done) {
    if (busy || saving.current) return;
    saving.current = true;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const result = await request(base + '/' + path, { method: 'POST', body: JSON.stringify(body) });
      if (!active.current) return;
      setNotice(done(result));
      setRevision((v) => v + 1);
    } catch (e) {
      setError(e.message || 'Please try again.');
      setBusy(false);
    } finally {
      saving.current = false;
    }
  }
  const invite = () =>
    save('invite', {}, ({ url }) => {
      onDraft(
        'Here’s my booking link. If you’d like me to keep this chat with your salon record, you can choose that when you verify your email. The link to connect the two lasts 48 hours. ' +
          url,
      );
      return 'Added to your reply. Check it before sending.';
    });
  const decide = (decision) =>
    save('decision', { id: link.id, decision }, () =>
      decision === 'approve'
        ? 'Linked. You can disconnect at any time.'
        : 'Link removed. Both records are unchanged.',
    );
  if (!open || (!client.has_instagram && !incoming.length)) return null;
  return (
    <div className="conversation-context">
      {open && (
        <div className="cc-body">
          {busy && <p role="status">Checking…</p>}
          {error && <p role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          {client.has_instagram && (
            <>
              {!link && !busy && !error && (
                <>
                  <strong>Connect this chat to their visits</strong>
                  <p>
                    They verify their booking email and choose to link. You check the match. Records and
                    marketing permissions stay separate.
                  </p>
                  <Button disabled={channel !== 'instagram'} onClick={invite}>
                    Draft a private booking link
                  </Button>
                  {channel !== 'instagram' && <p>Select Instagram to draft the invitation.</p>}
                </>
              )}
              {link?.state === 'invited' && (
                <p>Waiting for the client. If you need a fresh link, remove this one first.</p>
              )}
              {link?.state === 'review' && (
                <>
                  <strong>Does this record belong to them?</strong>
                  <p>
                    They verified {link.email} and asked to link with {link.name}. Check the person before
                    approving.
                  </p>
                  <Link to="/clients" state={{ clientId: link.client }}>
                    Check this client’s record →
                  </Link>
                  <Button disabled={busy} onClick={() => decide('approve')}>
                    Approve match
                  </Button>
                </>
              )}
              {link?.state === 'linked' && (
                <>
                  <strong>{link.name}</strong>
                  {link.next && (
                    <Link
                      to={
                        '/calendar/week?view=day&date=' +
                        link.next.when.slice(0, 10) +
                        '&appt=' +
                        link.next.id
                      }
                    >
                      {link.next.status === 'confirmed' ? 'Confirmed' : 'Pending'} ·{' '}
                      {link.next.treatment || 'Appointment'} ·{' '}
                      {new Date(link.next.when + 'Z').toLocaleDateString('en-GB', {
                        day: 'numeric',
                        month: 'short',
                        timeZone: 'UTC',
                      })}{' '}
                      at {link.next.when.slice(11)}
                      {link.next.payment ? ' · ' + link.next.payment : ''} →
                    </Link>
                  )}
                  <Button disabled={busy || checking} onClick={() => book(link.client, link.next?.id)}>
                    {link.next ? 'Book another visit' : 'Book this client'}
                  </Button>
                  {link.last && (
                    <p>
                      Last visit · {link.last.treatment} on{' '}
                      {new Date(link.last.day + 'T12:00:00').toLocaleDateString('en-GB', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </p>
                  )}
                  {link.usual && (
                    <p>
                      {link.usual.treatment} on {link.usual.count} of their last {link.usual.sample} visits.
                    </p>
                  )}
                  <Link to={'/compliance?tab=records&clientId=' + link.client}>Forms and patch tests →</Link>
                  {!link.next && link.usual && channel === 'instagram' && (
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        onDraft(
                          'Would you like the same ' +
                            link.usual.treatment +
                            ' again, or something different this time?',
                        );
                        setOpen(false);
                      }}
                    >
                      Draft a rebooking reply
                    </Button>
                  )}
                </>
              )}
              {link?.client && (
                <Link to="/clients" state={{ clientId: link.client }}>
                  Open client record →
                </Link>
              )}
              {link && (
                <Button variant="quiet" disabled={busy} onClick={() => decide('remove')}>
                  {link.state === 'review'
                    ? 'Decline match'
                    : link.state === 'linked'
                      ? 'Disconnect records'
                      : 'Remove invitation'}
                </Button>
              )}
            </>
          )}
          {incoming.length > 0 && posts.length > 0 && (
            <>
              <label>
                Did a post bring them here?
                <select
                  value={post}
                  onChange={(e) => {
                    setPost(e.target.value);
                    setNotice('');
                  }}
                >
                  <option value="">Choose a post</option>
                  {posts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.tagged ? '✓ ' : ''}
                      {p.title}
                    </option>
                  ))}
                </select>
              </label>
              {selected && !selected.tagged && (
                <label>
                  Which message?
                  <select value={chosen?.id} onChange={(e) => setMessage(e.target.value)}>
                    {incoming.map((m) => (
                      <option value={m.id} key={m.id}>
                        {new Date(m.created_at).toLocaleDateString('en-GB')} ·{' '}
                        {(m.content || m.body || 'Message').slice(0, 65)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {selected && (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    save('source', { campaign: post, message: chosen.id, remove: selected.tagged }, () =>
                      selected.tagged ? 'Removed from Results.' : 'Counted once in Content → Results.',
                    )
                  }
                >
                  {selected.tagged ? 'Remove enquiry from Results' : 'Count this enquiry'}
                </Button>
              )}
            </>
          )}
          <Button variant="quiet" disabled={busy} onClick={() => setRevision((v) => v + 1)}>
            Refresh
          </Button>
        </div>
      )}
    </div>
  );
}
