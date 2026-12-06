import { useUpdateHistory } from '../lib/use-update-history.js';

export default function UpdatesDot({ owner }) {
  const { unread } = useUpdateHistory(owner);
  return <span id="more-release-hint" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>{unread && <>
    <span className="sr-only">Open More to see new updates</span>
    <span aria-hidden="true" className="fl-release-dot" style={{
      position: 'absolute', right: 1, top: 0, width: 11, height: 11,
      borderRadius: '50%', background: 'var(--accent, #92405e)', border: '2px solid white',
      pointerEvents: 'none',
    }} />
  </>}</span>;
}
