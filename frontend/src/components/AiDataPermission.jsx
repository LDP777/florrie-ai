import { useId } from 'react';
import { useAiPermission } from '../contexts/AiPermissionContext.jsx';
import Button from './ui/Button.jsx';
import { FlorrieOrb } from './ui/FlorrieEffects.jsx';

export default function AiDataPermission({ source = 'settings', headingId }) {
  const id = useId();
  const state = useAiPermission();
  if (!state) return null;
  const { permission, busy, error, load, choose } = state;
  const allowed = permission?.granted === true;
  return <section className="ai-permission-card" aria-labelledby={headingId || id}>
    <FlorrieOrb state="idle" size={44} />
    <h2 id={headingId || id} tabIndex={-1} data-dialog-heading>{allowed ? 'AI is allowed' : 'Let Florrie help?'}</h2>
    <p>Allow Florrie to share relevant client messages, salon information and files with <strong>Anthropic</strong> for AI replies, suggestions and content.</p>
    <details>
      <summary>What is shared?</summary>
      <div className="ai-permission-details">
        <p>Depending on the feature, this can include your instructions, message history, client and booking details, notes, photos, receipts or audio. Share only information you have permission to use.</p>
        <p>Your chosen automations can prepare replies, suggestions and writing-style guidance while the app is closed. Allowing AI keeps your existing reply and sending settings.</p>
        <p>Voice recognition may also use your device or browser’s speech service, with its separate permissions. This choice covers Anthropic.</p>
        <p>You can turn AI sharing off in Settings. This stops new AI requests; it cannot undo data already processed. Your diary, bookings, reminders, payments and manual messages remain available.</p>
        <p><a href="/privacy#ai" target="_blank" rel="noopener noreferrer">Florrie privacy policy</a> · <a href="https://www.anthropic.com/legal/privacy" target="_blank" rel="noopener noreferrer">Anthropic privacy</a></p>
      </div>
    </details>
    <p className="ai-permission-note">Your choice. Change it any time in Settings.</p>
    {error && <p role="alert" className="ai-permission-error">{error}</p>}
    <div className="ai-permission-actions">
      {!permission ? <Button fullWidth variant="secondary" disabled={busy} onClick={load}>{busy ? 'Checking…' : 'Try again'}</Button>
        : allowed ? <Button fullWidth variant="secondary" disabled={busy} onClick={() => choose(false, source)}>{busy ? 'Saving…' : 'Turn off AI sharing'}</Button>
        : <><Button fullWidth disabled={busy} onClick={() => choose(true, source)}>{busy ? 'Saving…' : 'Allow AI'}</Button>
          <Button fullWidth variant="quiet" disabled={busy} onClick={() => choose(false, source)}>Not now</Button></>}
    </div>
    {permission?.decided && <span className="ai-permission-status" role="status">{allowed ? 'Your permission is saved.' : 'AI sharing is off.'}</span>}
  </section>;
}
