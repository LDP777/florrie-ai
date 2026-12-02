import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { getVisibleCategories } from '../pages/more-catalog.js';
import { isIOSNative } from '../lib/platform.js';
import Button from './ui/Button.jsx';
import Icon from './ui/Icon.jsx';
import { useBeautician } from '../lib/supabase.js';
import { useMorePreferences, ToolPreferenceSwitch } from './MorePreferences.jsx';
import { ALWAYS_SHOWN } from '../pages/more-preferences.js';

// Every More destination uses the same catalogue and a route back to its peers.
export default function MoreSectionNav() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const categories = useMemo(() => getVisibleCategories(isIOSNative()), []);
  useEffect(() => setOpen(false), [pathname]);
  // The diary has its own Today / Calendar / Schedule navigation. Duplicating
  // the More breadcrumb here pushed the calendar controls below the fold.
  if (['/today', '/calendar', '/calendar/week', '/smart-schedule', '/money', '/content', '/updates'].includes(pathname)) return null;
  const category = categories.find(group => group.items.some(item => pathname === item.path || pathname.startsWith(`${item.path}/`)));
  if (!category) return null;
  const item = category.items.find(item => pathname === item.path || pathname.startsWith(`${item.path}/`));
  if (item && !ALWAYS_SHOWN.has(item.path)) return <nav aria-label="More section" style={S.wrap}>
    <div className="more-page-tools"><Link to={`/more?group=${category.id}`} style={S.back}><Icon name="chevron-left" size={16} /> All tools</Link><PagePreference item={item} categories={categories} /></div>
  </nav>;
  return <nav aria-label="More section" style={S.wrap}>
    <div style={S.bar}><Link to={`/more?group=${category.id}`} style={S.back}><Icon name="grid" size={15} /> All tools</Link><span aria-hidden style={{ color: 'var(--text-muted)' }}>/</span>
      <Button variant="quiet" aria-expanded={open} aria-controls="more-related-pages" onClick={() => setOpen(value => !value)} style={S.toggle}>{category.label}<Icon name={open ? 'chevron-up' : 'chevron-down'} size={15} /></Button>
    </div>
    {open && <div id="more-related-pages" style={S.links}>{category.items.map(item => <Link key={item.path} to={item.path} aria-current={pathname === item.path ? 'page' : undefined} style={{ ...S.link, background: pathname === item.path ? 'var(--accent-light)' : 'var(--bg-card)' }}>{item.label}<Icon name="chevron-right" size={14} /></Link>)}</div>}
  </nav>;
}
function PagePreference({ item, categories }) {
  const { beautician } = useBeautician();
  const preferences = useMorePreferences(beautician?.id, categories);
  const shown = !preferences.hidden.includes(item.path);
  return <div className="more-personalise more-page-preference">
    <label className="more-page-switch"><span>Keep in my tools</span><ToolPreferenceSwitch item={item} preferences={preferences} /></label>
    <p className="more-page-switch-status" role="status">{preferences.saving ? 'Saving…' : !preferences.loading && !shown ? 'In Other tools. Activity stays on.' : ''}</p>
    {preferences.error && <p className="more-page-switch-error" role="alert">{preferences.error} <button type="button" onClick={preferences.retry}>Reload choices</button></p>}
  </div>;
}
const S = {
  wrap: { maxWidth: 1040, margin: '0 auto', padding: '4px 20px 0', fontFamily: 'var(--font-body)' },
  bar: { display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, flexWrap: 'wrap' },
  back: { display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', textDecoration: 'none' },
  toggle: { minHeight: 44, padding: '6px 0', gap: 6, color: 'var(--accent)', fontSize: 12, whiteSpace: 'normal' },
  links: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 6, background: 'var(--bg-subtle)', borderRadius: 16, padding: 10, margin: '4px 0 12px' },
  link: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, minHeight: 44, padding: '8px 12px', borderRadius: 10, color: 'var(--text-primary)', fontSize: 13, textDecoration: 'none' },
};
