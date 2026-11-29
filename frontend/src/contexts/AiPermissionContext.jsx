import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { createAiPermissionClient } from '../lib/ai-permission.js';
import { ContentDialog } from '../components/content/ContentSheet.jsx';
import AiDataPermission from '../components/AiDataPermission.jsx';

const Context = createContext(null);
export const useAiPermission = () => useContext(Context);

export function AiPermissionProvider({ owner, children }) {
  // App keys this provider by the verified account. Late work cannot cross owners.
  const active = useRef(true);
  const [permission, setPermission] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const work = useRef(false);
  const location = useLocation();
  const onSettings = location.pathname === '/settings' && new URLSearchParams(location.search).get('section') === 'ai';
  const onboarding = location.pathname === '/onboarding';
  const ownerId = owner?.auth_id;
  const request = useCallback((...args) => createAiPermissionClient({
    auth: supabase.auth, authId: ownerId, isCurrent: () => active.current,
    url: `${API_BASE}/api/auth/ai-permission`,
  })(...args), [ownerId]);
  const load = useCallback(async () => {
    if (work.current) return null;
    work.current = true; setBusy(true); setError('');
    try { const current = await request(); if (active.current) { setPermission(current); if (!current.decided) setOpen(true); } return current; }
    catch (err) { if (active.current) setError(err.message || 'Could not check AI permission. Try again.'); return null; }
    finally { work.current = false; if (active.current) setBusy(false); }
  }, [request]);
  useEffect(() => {
    active.current = true; void load();
    const refresh = () => { if (document.visibilityState === 'visible') void load(); };
    window.addEventListener('focus', refresh); document.addEventListener('visibilitychange', refresh);
    return () => { active.current = false; window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, [load]);
  const choose = async (granted, source = 'prompt') => {
    if (work.current) return false;
    work.current = true; setBusy(true); setError('');
    try {
      const current = await request('PUT', granted, source);
      if (current.granted !== granted) throw new Error('Your choice changed on another device. Please check again.');
      if (active.current) { setPermission(current); setOpen(false); }
      return true;
    } catch (err) { if (active.current) setError(err.message || 'Could not save your choice. Try again.'); return false; }
    finally { work.current = false; if (active.current) setBusy(false); }
  };
  const requirePermission = async () => {
    const current = await load();
    if (current?.granted) return true;
    if (active.current) setOpen(true);
    return false;
  };
  const value = { permission, busy, error, load, choose, requirePermission, review: () => setOpen(true) };
  return <Context.Provider value={value}>
    {children}
    {open && !onSettings && !onboarding && <ContentDialog labelId="ai-permission-heading" className="ai-permission-layer" onClose={() => { if (!busy) setOpen(false); }}>
      <div className="ai-permission-scrim" aria-hidden="true" />
      <div className="ai-permission-panel"><AiDataPermission source="prompt" headingId="ai-permission-heading" />
        {!permission && <button type="button" className="ai-permission-later" onClick={() => setOpen(false)}>Continue without AI for now</button>}
      </div>
    </ContentDialog>}
  </Context.Provider>;
}
