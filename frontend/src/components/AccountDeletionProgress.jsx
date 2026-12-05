import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import Button from './ui/Button.jsx';
import { savedDeletionReceipt, forgetDeletionReceipt } from '../lib/deletion-receipt.js';

export default function AccountDeletionProgress({ initial = null }) {
  const [deletion, setDeletion] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function read(retry = false) {
    setBusy(true); setError('');
    try {
      const statusToken = savedDeletionReceipt();
      if (retry && (!statusToken || !deletion || deletion.completed)) throw new Error('Check progress to see the latest status.');
      const token = statusToken ? null : (await supabase.auth.getSession()).data.session?.access_token;
      const path = statusToken ? `/deletion-status${retry ? '/retry' : ''}` : '';
      const response = await fetch(`${API_BASE}/api/auth/account${path}`, {
        method: retry ? 'POST' : 'GET',
        headers: statusToken ? { 'X-Deletion-Token': statusToken } : { Authorization: `Bearer ${token}` },
      });
      const body = await response.json();
      if (response.status === 404 || (response.ok && !body.deletion)) {
        throw new Error('We can’t confirm a deletion request yet. Check again in a moment. If you can still sign in, check Settings before trying again.');
      }
      if (!response.ok || !body.deletion) throw new Error('Could not read deletion progress. Try again or contact hello@florrie.ai.');
      if (initial?.id && body.deletion.id !== initial.id) {
        forgetDeletionReceipt(statusToken);
        throw new Error('This receipt belongs to another request. Check progress again for your signed-in account.');
      }
      setDeletion(body.deletion);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  useEffect(() => { read(); }, []);
  return <main style={{ maxWidth:480, margin:'0 auto', padding:'calc(32px + env(safe-area-inset-top)) 20px calc(32px + env(safe-area-inset-bottom))', color:'var(--text-primary)', fontFamily:'var(--font-body)' }}>
    <h1 style={{ fontFamily:'var(--font-display)', fontSize:28 }}>{deletion?.completed ? 'Account deleted' : 'Account deletion'}</h1>
    <p>{deletion?.message || (busy ? 'Checking your request…' : '')}</p>
    {deletion && <p style={{ overflowWrap:'anywhere', fontSize:13 }}>Reference: {deletion.id}</p>}
    {deletion && !deletion.completed && <p>Cleanup continues in the background. Until it is complete, any unfinished billing or provider step remains open. You can check progress here or contact support.</p>}
    {deletion?.provider_action?.provider === 'apple' && <section aria-label="Apple connection">
      <h2 style={{ fontSize:18 }}>{deletion.provider_action.title}</h2>
      <p>{deletion.provider_action.instructions}</p>
      <a href="https://support.apple.com/102571" target="_blank" rel="noopener noreferrer">Apple’s instructions</a>
    </section>}
    {deletion?.completed && <p>Limited payment-provider records and backups may remain under their retention policies. This confirmation covers the account cleanup steps recorded by Florrie.</p>}
    {error && <p role="alert">{error}</p>}
    <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
      {!deletion?.completed && <Button disabled={busy} onClick={() => read()}>{busy ? 'Checking…' : 'Check progress'}</Button>}
      {deletion && !deletion.completed && savedDeletionReceipt() && <Button variant="quiet" disabled={busy} onClick={() => read(true)}>Retry cleanup</Button>}
      <Button variant="quiet" onClick={async () => { if (deletion?.completed) forgetDeletionReceipt(savedDeletionReceipt()); await supabase.auth.signOut({ scope: 'local' }); window.location.assign('/login'); }}>Sign out</Button>
    </div>
  </main>;
}
