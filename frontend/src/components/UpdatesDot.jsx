import { useUpdateHistory } from '../lib/use-update-history.js';

export default function UpdatesDot({ owner }) {
  const { unread } = useUpdateHistory(owner);
  // The button references the hidden description directly. This also works
  // before any page-specific accessibility styles have loaded.
  return <>
    <span id="more-release-hint" hidden>{unread ? 'Open More to see new updates' : ''}</span>
    {unread &&
    <span aria-hidden="true" className="fl-release-dot" style={{
      position: 'absolute', right: 1, top: 0, width: 11, height: 11,
      borderRadius: '50%', background: 'var(--accent, #92405e)', border: '2px solid white',
      pointerEvents: 'none',
    }} />}
  </>;
}
