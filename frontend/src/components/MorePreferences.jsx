import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import Icon, { iconName } from './ui/Icon.jsx';
import ControlGlass from './glass/ControlGlass';
import { normaliseHiddenTools, ALWAYS_SHOWN } from '../pages/more-preferences.js';

export function useMorePreferences(ownerId, categories) {
  const [hidden, setHidden] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(null);
  const [retry, setRetry] = useState(0);
  const lock = useRef(false);
  const owner = useRef(ownerId); owner.current = ownerId;
  useEffect(() => {
    let active = true;
    setHidden([]); setError(null); setLoading(true); setReady(false);
    if (!ownerId) { setLoading(false); return; }
    supabase.from('more_tool_preferences').select('hidden_tools').eq('beautician_id', ownerId).maybeSingle()
      .then(({ data, error }) => { if (error) throw error; if (active) { setHidden(normaliseHiddenTools(data?.hidden_tools, categories)); setReady(true); } })
      .catch(() => { if (active) setError('Could not load your tool choices.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [ownerId, categories, retry]);
  async function change(path, shown) {
    if (!ownerId || !ready || loading || lock.current || ALWAYS_SHOWN.has(path)) return;
    const requestOwner = ownerId;
    const next = normaliseHiddenTools(shown ? hidden.filter(p => p !== path) : [...hidden, path], categories);
    lock.current = true; setSaving(true); setError(null);
    try {
      const { data, error } = await supabase.from('more_tool_preferences')
        .upsert({ beautician_id: ownerId, hidden_tools: next }, { onConflict: 'beautician_id' }).select('hidden_tools').single();
      if (error || !Array.isArray(data?.hidden_tools)) throw error || new Error('Save not confirmed');
      if (owner.current === requestOwner) setHidden(normaliseHiddenTools(data.hidden_tools, categories));
    } catch { if (owner.current === requestOwner) setError('Could not save that choice. Try again.'); }
    finally { lock.current = false; setSaving(false); }
  }
  return { hidden, loading: loading || !ready, saving, error, change, retry: () => setRetry(n => n + 1) };
}

export default function MorePreferences({ categories, preferences }) {
  return <section className="more-personalise" aria-label="Customise More">
    <p className="more-personalise-note">Switch off tools you use less. They stay in Other tools and keep running.</p>
    {preferences.error && <p role="alert" className="more-personalise-note">{preferences.error} <button type="button" className="more-text-button" onClick={preferences.retry}>Reload choices</button></p>}
    {categories.map(group => {
      const items = group.items.filter(item => !ALWAYS_SHOWN.has(item.path));
      return items.length > 0 && <div key={group.id} className="more-personalise-group"><h3>{group.label}</h3>{items.map(item => {
        return <label key={item.path} className="more-switch-row">
          <span className="more-shortcut-icon"><Icon name={iconName(item.matIcon)} size={20} /></span>
          <span className="more-switch-label">{item.label}</span>
          <ToolPreferenceSwitch item={item} preferences={preferences} />
        </label>;
      })}</div>;
    })}
  </section>;
}

export function ToolPreferenceSwitch({ item, preferences }) {
  const shown = !preferences.hidden.includes(item.path);
  return <span className="more-switch-control"><input type="checkbox" role="switch" aria-label={`Keep ${item.label} in my tools`} aria-checked={shown} checked={shown} disabled={preferences.loading || preferences.saving} onChange={e => preferences.change(item.path, e.target.checked)} /><span className="more-switch-track" aria-hidden="true"><span /></span><ControlGlass kind="switch" value={shown} /></span>;
}
