import { useAiPermission } from '../contexts/AiPermissionContext.jsx';
import { useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import { useEffect, useRef, useState } from 'react';
import { isVoiceEnabled } from '../lib/voicePref.js';
import { useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import logger from '../lib/logger.js';
import Icon, { iconName } from './ui/Icon';

// Speech recognition supplies text. On devices without it, open the same
// editable Commander input used for typing or keyboard dictation.
const SpeechRecognition = typeof window !== 'undefined'
  ? (window.SpeechRecognition || window.webkitSpeechRecognition)
  : null;

// Limit how long a tap can leave recognition listening in silence.
const MAX_TAP_SECONDS = 12;
const LONG_PRESS_MS = 350;

function shouldHide(pathname) {
  if (!pathname) return false;
  // Inbox conversation: ?client=... is set as a search param, but pathname stays /inbox.
  // We check for the param at render time.
  if (pathname === '/voice') return true;
  if (pathname === '/login' || pathname === '/update-password') return true;
  if (pathname.startsWith('/book/') || pathname.startsWith('/form/')) return true;
  if (pathname === '/onboarding') return true;
  return false;
}

// True when an element looks like an open modal / bottom sheet / dialog that
// the mic must not float over. We catch two shapes:
//   1. Explicit a11y modals: role="dialog" or aria-modal="true".
//   2. Dimmed full-screen backdrops: a position:fixed element pinned to all
//      four edges (the rgba(0,0,0,0.4) overlays the calendar + suggestion
//      sheets use). These carry no role but are exactly what blocks Ellie.
// The mic's own result card is a role="dialog"; we tag it and skip it here so
// the mic never hides itself.
function isBlockingOverlay(el) {
  if (!el || el.nodeType !== 1) return false;
  if (el.closest?.('[data-floating-mic]')) return false; // our own result card
  const role = el.getAttribute?.('role');
  const ariaModal = el.getAttribute?.('aria-modal');
  if (role === 'dialog' || role === 'alertdialog' || ariaModal === 'true') return true;
  // Full-screen dimmed backdrop heuristic.
  try {
    const cs = window.getComputedStyle(el);
    if (cs.position !== 'fixed') return false;
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    const pinnedTop = cs.top === '0px';
    const pinnedBottom = cs.bottom === '0px';
    const pinnedLeft = cs.left === '0px';
    const pinnedRight = cs.right === '0px';
    const fullInset = pinnedTop && pinnedBottom && pinnedLeft && pinnedRight;
    if (!fullInset) return false;
    // A real dimming backdrop has a translucent dark/colour wash. Plain
    // transparent full-screen wrappers (e.g. a layout root) are ignored.
    const bg = cs.backgroundColor || '';
    const m = bg.match(/rgba?\(([^)]+)\)/);
    if (!m) return false;
    const parts = m[1].split(',').map(s => parseFloat(s.trim()));
    const alpha = parts.length >= 4 ? parts[3] : 1;
    return alpha > 0.05;
  } catch {
    return false;
  }
}

function anyModalOpen() {
  if (typeof document === 'undefined') return false;
  const explicit = document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"]');
  for (const el of explicit) {
    if (isBlockingOverlay(el)) return true;
  }
  // Scan direct-ish fixed backdrops on body. We keep this cheap by only
  // looking at body's element children and one level down (overlays mount
  // shallow), rather than the whole tree.
  const candidates = document.body ? document.body.children : [];
  for (const el of candidates) {
    if (isBlockingOverlay(el)) return true;
    for (const child of el.children || []) {
      if (isBlockingOverlay(child)) return true;
    }
  }
  return false;
}

function getToken() {
  const key = Object.keys(localStorage).find(k => /^sb-.+-auth-token$/.test(k));
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    const parsed = JSON.parse(raw);
    return parsed?.access_token || parsed?.session?.access_token || raw;
  } catch { return null; }
}

export default function FloatingMic() {
  const aiPermission = useAiPermission();
  const { hidden } = useClientPrivacy();
  const allowedRef = useRef(false);
  const generation = useRef(0);
  const finishingRef = useRef(false);
  const location = useLocation();
  const navigate = useNavigate();

  const [recording, setRecording] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [interim, setInterim] = useState('');
  const [result, setResult] = useState(null); // { transcript, reply, actions }
  const [error, setError] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [voiceOn, setVoiceOn] = useState(isVoiceEnabled());

  const recognitionRef = useRef(null);
  const longPressTimerRef = useRef(null);
  const isLongPressRef = useRef(false);
  const stopTimeoutRef = useRef(null);

  // Hide on inbox thread view too. The conversation route is /inbox?client=…
  const isInboxThread = location.pathname === '/inbox' && /[?&]client=/.test(location.search || '');
  const hide = hidden || shouldHide(location.pathname) || isInboxThread;
  const allowed = !hide && !modalOpen && voiceOn && (!aiPermission || aiPermission.permission?.granted === true);
  allowedRef.current = allowed;

  // Voice button is opt-in. Keep it in sync with the Settings toggle live so
  // switching it on/off never needs an app reload.
  useEffect(() => {
    const sync = () => setVoiceOn(isVoiceEnabled());
    window.addEventListener('florrie:voice-pref', sync);
    return () => window.removeEventListener('florrie:voice-pref', sync);
  }, []);

  // Watch the DOM for any open modal / sheet / dialog and hide the mic while
  // one is up, so it never floats over the price editor, daily brief, or the
  // New Appointment sheet. A MutationObserver on body keeps this live as
  // sheets open and close. Cleaned up on unmount.
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    let raf = 0;
    const check = () => {
      raf = 0;
      const open = anyModalOpen();
      setModalOpen(prev => (prev === open ? prev : open));
    };
    const schedule = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(check);
    };
    schedule();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['role', 'aria-modal', 'style', 'class'],
    });
    return () => {
      observer.disconnect();
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, []);

  // Leaving a page or withdrawing access invalidates delayed speech events
  // and pending session lookups. Never surface a previous request on return.
  useEffect(() => {
    setResult(null);
    setError(null);
    setProcessing(false);
    const onVisibility = () => {
      if (document.hidden) hardReset();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      generation.current++;
      hardReset();
    };
  }, [allowed, location.key]);

  // Fully tear down any in-flight recording and clear every transient state
  // flag. Safe to call from anywhere, any number of times.
  function clearRecognition() {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    finishingRef.current = false;
    if (stopTimeoutRef.current) clearTimeout(stopTimeoutRef.current);
    stopTimeoutRef.current = null;
    setRecording(false);
    setInterim('');
    return rec;
  }

  function hardReset() {
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
    isLongPressRef.current = false;
    const rec = clearRecognition();
    try { rec?.abort(); } catch {}
  }

  function openKeyboard(denied = false) {
    // Never put a partial utterance in navigation history or send it as a command.
    hardReset();
    setError(null);
    setResult(null);
    if (allowedRef.current) navigate('/voice', { state: { keyboardFallback: denied ? 'denied' : 'unavailable' } });
  }

  function finishRecognition() {
    const rec = recognitionRef.current;
    if (!rec || finishingRef.current) return;
    finishingRef.current = true;
    // stop() can still return a final transcript. abort() would discard it.
    clearTimeout(stopTimeoutRef.current);
    stopTimeoutRef.current = setTimeout(() => {
      if (recognitionRef.current === rec) openKeyboard();
    }, 3500);
    try { rec.stop(); } catch { openKeyboard(); }
  }

  function startRecognition({ continuous }) {
    if (!allowedRef.current) return;
    if (!SpeechRecognition) return openKeyboard();
    try {
      const rec = new SpeechRecognition();
      rec.lang = 'en-GB';
      rec.interimResults = true;
      rec.continuous = continuous;
      rec.maxAlternatives = 1;
      let finalText = '';
      const current = () => recognitionRef.current === rec && allowedRef.current;
      const complete = () => {
        if (!current()) return;
        clearRecognition();
        if (finalText) submitCommand(finalText);
        else setError("I didn’t catch that. Try again.");
      };
      rec.onresult = event => {
        if (!current()) return;
        const results = Array.from(event.results);
        finalText = results.filter(r => r.isFinal).map(r => r[0].transcript).join(' ').trim();
        setInterim(results.map(r => r[0].transcript).join(' ').trim());
        if (!continuous && finalText) {
          complete();
          try { rec.stop(); } catch {}
        }
      };
      rec.onerror = event => {
        if (!current()) return;
        if (event.error === 'aborted') { clearRecognition(); return; }
        if (event.error === 'no-speech') { clearRecognition(); setError("I didn’t catch that. Try again."); return; }
        openKeyboard(['not-allowed','service-not-allowed'].includes(event.error));
      };
      rec.onend = complete;
      recognitionRef.current = rec;
      setRecording(true);
      setInterim('');
      setError(null);
      stopTimeoutRef.current = setTimeout(finishRecognition, MAX_TAP_SECONDS * 1000);
      rec.start();
    } catch (error) {
      openKeyboard(error?.name === 'NotAllowedError');
    }
  }

  async function submitCommand(text) {
    const request = generation.current;
    const current = () => allowedRef.current && generation.current === request;
    if (!current() || !text) return;
    setProcessing(true);
    try {
      const token = (await supabase?.auth.getSession())?.data?.session?.access_token || getToken();
      if (!current()) return;
      if (!token) {
        setError("You're not signed in. Sign in to use voice.");
        return;
      }
      const res = await fetch(`${API_BASE}/api/voice/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (!current()) return;
        setError(err.error || "Voice didn't go through. Try again.");
        return;
      }
      const data = await res.json();
      if (!current()) return;
      setResult({
        transcript: text,
        reply: data.reply || 'Done.',
        actions: data.actions || [],
      });
    } catch (err) {
      if (!current()) return;
      logger.error('submitCommand failed:', err);
      setError("Voice didn't go through. Try again.");
    } finally {
      if (current()) setProcessing(false);
    }
  }

  // ---- Press handlers ----
  function beginPress(e) {
    e.preventDefault();
    if (processing || recognitionRef.current || !e.isPrimary) return;
    if (aiPermission && !aiPermission.permission?.granted) { aiPermission.review(); return; }
    isLongPressRef.current = false;
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      isLongPressRef.current = true;
      startRecognition({ continuous: true });
    }, LONG_PRESS_MS);
  }

  function endPress(e) {
    if (!e.isPrimary || processing || hidden) return;
    if (isLongPressRef.current || recognitionRef.current) {
      isLongPressRef.current = false;
      finishRecognition();
      return;
    }
    if (longPressTimerRef.current === null) return;
    clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
    if (aiPermission && !aiPermission.permission?.granted) return;
    startRecognition({ continuous: false });
  }

  function keyboardPress(e) {
    if (e.detail !== 0 || processing || hidden) return;
    if (aiPermission && !aiPermission.permission?.granted) { aiPermission.review(); return; }
    if (recognitionRef.current) finishRecognition();
    else startRecognition({ continuous: false });
  }

  function cancelPress() {
    if (longPressTimerRef.current || isLongPressRef.current) hardReset();
  }

  // ---- Result card actions ----
  function dismissResult() {
    setResult(null);
  }

  function continueWithFlorrie() {
    // Voice commands often need a follow-up (e.g. "move appointments" -> which
    // client, what time). Send them to the conversational /voice page rather
    // than a dead-end empty Inbox.
    setResult(null);
    navigate('/voice');
  }

  // Hide on excluded routes, and whenever a modal / sheet / dialog is open so
  // the mic never overlaps its content or buttons.
  if (hide || modalOpen || !voiceOn) return null;

  // The mic sits bottom-right, hovering above the bottom nav. Bottom nav is
  // ~58px tall on iOS notch devices, plus safe-area. We push the mic above
  // it. The FloatingMore lives top-right, so they don't collide.
  return (
    <>
      {/* Live transcript preview */}
      {interim && recording && (
        <div style={S.interimBar}>
          <span style={S.interimText}>{interim}</span>
        </div>
      )}

      {/* Result card, ephemeral suggestion */}
      {result && !recording && !processing && (
        <div style={S.resultCard} data-floating-mic="result" role="dialog" aria-label="Voice result">
          <div style={S.resultTranscript}>"{result.transcript}"</div>
          <div style={S.resultReply}>{result.reply}</div>
          <div style={S.resultActions}>
            <button onClick={continueWithFlorrie} style={S.resultBtnPrimary}>Continue with Florrie</button>
            <button onClick={dismissResult} style={S.resultBtnGhost}>Dismiss</button>
          </div>
        </div>
      )}

      {/* Error toast */}
      {error && !recording && (
        <div style={S.errorBar} role="alert">
          <span style={S.errorText}>{error}</span>
          <button onClick={() => setError(null)} style={S.errorClose} aria-label="Dismiss">×</button>
        </div>
      )}

      {/* Mic button */}
      <button
        type="button"
        aria-label={recording ? 'Stop recording' : SpeechRecognition ? 'Tap to speak, hold to dictate' : 'Type or dictate a request'}
        {...(SpeechRecognition ? {
          onClick: keyboardPress, onPointerDown: beginPress, onPointerUp: endPress,
          onPointerLeave: cancelPress, onPointerCancel: cancelPress,
        } : {
          // Opening an empty text box needs no microphone or provider access.
          // Commander checks the salon's permission when the artist taps Send.
          onClick: () => navigate('/voice', { state: { keyboardFallback: 'unavailable' } }),
        })}
        disabled={processing}
        style={{ ...S.mic,
          background: recording
            ? 'linear-gradient(135deg, #D4605C 0%, #b04540 100%)'
            : processing
              ? 'linear-gradient(135deg, #b5879a 0%, #8a5d70 100%)'
              : 'linear-gradient(135deg, #B9466D 0%, #92405e 100%)',
          boxShadow: recording
            ? '0 0 0 8px rgba(212,96,92,0.18), 0 4px 16px rgba(212,96,92,0.35)'
            : '0 4px 14px rgba(146,64,94,0.32)',
        }}
      >
        {recording && <span aria-hidden style={S.ripple} />}
        <Icon name={iconName(processing ? 'hourglass_empty' : 'mic')} size={26} inline style={{ color: '#fff',
            position: 'relative',
            zIndex: 1 }} />
      </button>
    </>
  );
}

const S = {
  mic: {
    position: 'fixed',
    bottom: 'calc(env(safe-area-inset-bottom, 0px) + 78px)',
    right: 16,
    width: 52,
    height: 52,
    borderRadius: 22,
    border: 'none',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    WebkitTapHighlightColor: 'transparent',
    zIndex: 850,
    transition: 'transform 0.12s ease, box-shadow 0.2s ease, background 0.2s ease',
    touchAction: 'manipulation',
  },
  ripple: {
    position: 'absolute',
    inset: -8,
    borderRadius: '50%',
    border: '2px solid rgba(212,96,92,0.45)',
    animation: 'micRipple 1.4s ease-out infinite',
    pointerEvents: 'none',
    zIndex: 0,
  },
  interimBar: {
    position: 'fixed',
    bottom: 'calc(env(safe-area-inset-bottom, 0px) + 142px)',
    left: 16,
    right: 84,
    background: 'rgba(255, 217, 226, 0.96)',
    padding: '10px 14px',
    borderRadius: 16,
    boxShadow: 'var(--elev-2)',
    fontFamily: "'Plus Jakarta Sans', sans-serif",
    fontStyle: 'italic',
    fontSize: 13,
    color: '#534247',
    zIndex: 845,
    maxHeight: 90,
    overflow: 'hidden',
  },
  interimText: { lineHeight: 1.4 },
  resultCard: {
    position: 'fixed',
    bottom: 'calc(env(safe-area-inset-bottom, 0px) + 142px)',
    left: 14,
    right: 14,
    background: '#fff',
    padding: '14px 16px',
    borderRadius: 16,
    boxShadow: 'var(--elev-3)',
    border: '1px solid rgba(146,64,94,0.1)',
    fontFamily: "'Plus Jakarta Sans', sans-serif",
    zIndex: 845,
    maxWidth: 460,
    margin: '0 auto',
    animation: 'micRise 0.22s cubic-bezier(0.16,1,0.3,1)',
  },
  resultTranscript: {
    fontSize: 12,
    color: '#92405e',
    fontStyle: 'italic',
    marginBottom: 6,
    lineHeight: 1.4,
  },
  resultReply: {
    fontSize: 14,
    color: '#1d1b19',
    fontWeight: 500,
    lineHeight: 1.45,
    marginBottom: 10,
  },
  resultActions: { display: 'flex', gap: 8, justifyContent: 'flex-end' },
  resultBtnPrimary: {
    padding: '7px 14px',
    borderRadius: 999,
    border: 'none',
    background: '#92405e',
    color: '#fff',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  resultBtnGhost: {
    padding: '7px 12px',
    borderRadius: 999,
    border: '1px solid #f0d2dd',
    background: '#fff',
    color: '#92405e',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  errorBar: {
    position: 'fixed',
    bottom: 'calc(env(safe-area-inset-bottom, 0px) + 142px)',
    left: 16,
    right: 84,
    background: '#fff3f0',
    border: '1px solid rgba(212,96,92,0.25)',
    padding: '9px 12px',
    borderRadius: 10,
    boxShadow: 'var(--elev-2)',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    fontFamily: "'Plus Jakarta Sans', sans-serif",
    fontSize: 12,
    color: '#9a3a36',
    zIndex: 845,
  },
  errorText: { flex: 1, lineHeight: 1.4 },
  errorClose: {
    background: 'none',
    border: 'none',
    color: '#9a3a36',
    fontSize: 18,
    cursor: 'pointer',
    padding: 0,
    lineHeight: 1,
  },
};

// Inject keyframes once.
if (typeof document !== 'undefined' && !document.getElementById('floating-mic-keyframes')) {
  const s = document.createElement('style');
  s.id = 'floating-mic-keyframes';
  s.textContent = `
    @keyframes micRipple {
      0%   { transform: scale(0.9);  opacity: 0.7; }
      100% { transform: scale(1.45); opacity: 0; }
    }
    @keyframes micRise {
      from { opacity: 0; transform: translateY(8px); }
      to   { opacity: 1; transform: translateY(0); }
    }
  `;
  document.head.appendChild(s);
}
