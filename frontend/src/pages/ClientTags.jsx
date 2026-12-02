import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { PrivateText, useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import { supabase, useBeautician, fetchAllRowsStrict, insertRow, updateRow, deleteRow } from '../lib/supabase.js';
import { readAllMoney } from '../../../backend/src/lib/read-all-money.js';
import PageLoader from '../components/PageLoader.jsx';
import PageHeader from '../components/ui/PageHeader.jsx';
import Button from '../components/ui/Button.jsx';
import ErrorCard from '../components/ErrorCard.jsx';

export default function ClientTags() {
  const { beautician, loading: ownerLoading } = useBeautician();
  const { hidden } = useClientPrivacy();
  const [tags, setTags] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ name: '', color: '#92405e' });
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const createId = useRef(null);
  async function load() {
    if (!beautician) return;
    setLoading(true); setError('');
    try {
      const rows = await fetchAllRowsStrict('client_tags', beautician.id, { order: 'name' });
      const links = rows.length ? await readAllMoney(() => ({ async range(start, end) {
        const result = await supabase.from('client_tag_assignments').select('client_id,tag_id,clients(first_name,last_name)', { count: 'exact' }).in('tag_id', rows.map(t => t.id)).order('client_id').order('tag_id').range(start, end);
        return { ...result, data: result.data?.map(r => ({ ...r, id: r.client_id + ':' + r.tag_id })) };
      } })) : [];
      setTags(rows.map(tag => ({ ...tag, clients: links.filter(r => r.tag_id === tag.id).map(r => ({ id: r.client_id, name: [r.clients?.first_name, r.clients?.last_name].filter(Boolean).join(' ') || 'Client' })) })));
    } catch { setError('Could not load client tags. Try again.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, [beautician]);
  function open(tag) { createId.current = crypto.randomUUID(); setEditing(tag?.id || 'new'); setForm({ name: tag?.name || '', color: tag?.color || '#92405e' }); }
  async function save() {
    if (!beautician || hidden || lock.current || !form.name.trim()) return;
    lock.current = true; setSaving(true); setError('');
    try {
      const fields = { name: form.name.trim(), color: form.color };
      if (editing === 'new') {
        try { await insertRow('client_tags', { id: createId.current, beautician_id: beautician.id, ...fields }); }
        catch (err) {
          if (err.code !== '23505') throw err;
          const found = await supabase.from('client_tags').select('name,color').eq('id', createId.current).eq('beautician_id', beautician.id).maybeSingle();
          if (found.error || found.data?.name !== fields.name || found.data?.color !== fields.color) throw err;
        }
      } else await updateRow('client_tags', editing, fields);
      setEditing(null); await load();
    } catch { setError('Could not save the tag. Your changes are still here.'); }
    finally { lock.current = false; setSaving(false); }
  }
  async function remove(tag) {
    if (hidden || lock.current || !confirm(`Delete the “${tag.name}” tag? Clients will stay in your list.`)) return;
    lock.current = true; setSaving(true);
    try { await deleteRow('client_tags', tag.id); await load(); }
    catch { setError('Could not delete the tag.'); }
    finally { lock.current = false; setSaving(false); }
  }
  if (ownerLoading || loading) return <PageLoader />;
  return <div style={S.page}>
    <PageHeader title="Client tags" />
    {error && <><ErrorCard message={error} /><Button onClick={load}>Try again</Button></>}
    <p style={{ color: 'var(--text-muted)', fontSize: 14 }}>The labels used on your client profiles.</p>
    <Button disabled={hidden || saving} onClick={() => open(null)}>Add tag</Button>
    <div style={{ ...S.list, marginTop: 16 }}>{tags.map(tag => <section key={tag.id} style={S.card}>
      <div style={S.cardHeader}><strong><span aria-hidden="true" style={{ color: tag.color }}>● </span><PrivateText>{tag.name}</PrivateText></strong><span style={S.cardMeta}>{tag.clients.length} clients</span></div>
      {!!tag.clients.length && <p style={{ fontSize: 13 }}><PrivateText>{tag.clients.map(c => c.name).join(', ')}</PrivateText></p>}
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}><Button size="sm" variant="secondary" disabled={hidden || saving} onClick={() => open(tag)}>Edit</Button><Button size="sm" variant="quiet" disabled={hidden || saving} onClick={() => remove(tag)}>Delete</Button></div>
    </section>)}</div>
    {!tags.length && !error && <p>No tags yet.</p>}
    <details style={{ marginTop: 24 }}><summary>Client groups</summary><p style={{ color: 'var(--text-muted)', fontSize: 14 }}>Saved segments and automatic tag rules aren’t available yet.</p><Link to="/clients">Open clients</Link></details>
    {editing && <div style={S.overlay}><div role="dialog" aria-modal="true" aria-label="Edit client tag" style={S.modal}>
      <h2 style={S.modalTitle}>{editing === 'new' ? 'Add tag' : 'Edit tag'}</h2>
      <PrivateText><input aria-label="Tag name" maxLength={100} style={S.input} value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} /></PrivateText>
      <label style={{ display: 'flex', gap: 12, alignItems: 'center', margin: '16px 0' }}>Colour<input type="color" aria-label="Tag colour" value={/^#[0-9a-f]{6}$/i.test(form.color) ? form.color : '#92405e'} onChange={e => setForm(f => ({ ...f, color: e.target.value }))} style={{ minWidth: 44, minHeight: 44 }} /></label>
      {error && <ErrorCard message={error} />}
      <div style={{ display: 'flex', gap: 12 }}><Button disabled={hidden || saving || !form.name.trim()} onClick={save}>{saving ? 'Saving…' : 'Save tag'}</Button><Button variant="quiet" disabled={saving} onClick={() => setEditing(null)}>Cancel</Button></div>
    </div></div>}
  </div>;
}

const S = {
  page: { padding: '20px 16px 100px', fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif", maxWidth: 480, margin: '0 auto' },

  overviewRow: { display: 'flex', gap: 8, marginBottom: 16 },
  overviewCard: { flex: 1, background: 'var(--card, #FFFCF9)', borderRadius: 10, padding: '14px 8px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 },
  overviewNum: { fontSize: 22, fontWeight: 700, color: 'var(--accent, #92405e)' },
  overviewLabel: { fontSize: 11, color: 'var(--text-muted, #6B5D54)', fontWeight: 500 },

  tabs: { display: 'flex', gap: 8, marginBottom: 16 },

  list: { display: 'flex', flexDirection: 'column', gap: 10 },
  card: { background: 'var(--card, #FFFCF9)', borderRadius: 16, padding: 14, cursor: 'pointer' },
  cardHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
  cardLeft: { display: 'flex', gap: 10, alignItems: 'center' },
  tagDot: { width: 36, height: 36, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16, flexShrink: 0 },
  segIcon: { fontSize: 20 },
  cardInfo: { display: 'flex', flexDirection: 'column', gap: 2 },
  cardName: { fontSize: 14, fontWeight: 600, color: 'var(--text, #241B17)' },
  cardMeta: { fontSize: 12, color: 'var(--text-muted, #6B5D54)' },
  cardRight: { display: 'flex', alignItems: 'center', gap: 8 },
  autoBadge: { padding: '3px 8px', borderRadius: 'var(--radius-xs)', background: '#FFF8E1', color: 'var(--warning, #79581C)', fontSize: 10, fontWeight: 600 },
  chevron: { fontSize: 10, color: 'var(--text-muted, #6B5D54)' },

  expandedSection: { marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border, #E8DDD4)' },
  ruleBox: { background: 'var(--bg-hover, var(--bg-subtle, #ede7e3))', borderRadius: 10, padding: 10, marginBottom: 10, display: 'flex', flexDirection: 'column', gap: 4 },
  ruleLabel: { fontSize: 10, fontWeight: 600, color: 'var(--text-muted, #6B5D54)', textTransform: 'uppercase' },
  ruleValue: { fontSize: 13, color: 'var(--text, #241B17)', fontWeight: 500 },
  clientChips: { display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 },
  clientChip: { padding: '5px 12px', borderRadius: 22, background: 'var(--accent-light, #F6E7EC)', color: 'var(--accent, #92405e)', fontSize: 12, fontWeight: 500 },
  clientChipSelect: { padding: '5px 12px', borderRadius: 22, background: 'var(--border, #E8DDD4)', color: 'var(--text-secondary, #574A42)', fontSize: 12, fontWeight: 500, cursor: 'pointer' },
  actionRow: { display: 'flex', gap: 8, marginTop: 8 },

  segDesc: { fontSize: 13, color: 'var(--text-secondary, #574A42)', margin: '0 0 10px', lineHeight: 1.4 },
  segTags: { display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10, alignItems: 'center' },
  segTagChip: { padding: '4px 10px', borderRadius: 10, fontSize: 12, fontWeight: 600 },
  matchLabel: { fontSize: 11, color: 'var(--text-muted, #6B5D54)', fontStyle: 'italic' },

  fab: { position: 'fixed', bottom: 'calc(env(safe-area-inset-bottom, 0px) + 80px)', left: 20, width: 52, height: 52, borderRadius: 22, background: 'var(--accent, #92405e)', color: 'var(--bg-card, #FFFCF9)', fontSize: 26, border: 'none', cursor: 'pointer', boxShadow: 'var(--elev-2)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'inherit', zIndex: 50 },

  overlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 960, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' },
  modal: { background: 'var(--bg-card, #FFFCF9)', borderRadius: '18px 18px 0 0', width: '100%', maxWidth: 480, maxHeight: '85vh', overflow: 'auto', padding: '20px 16px 32px', paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 20px)' },
  modalHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  modalTitle: { fontSize: 18, fontWeight: 700, color: 'var(--text, #241B17)', margin: 0 },

  typeToggle: { display: 'flex', gap: 8, marginBottom: 14 },

  formBody: { display: 'flex', flexDirection: 'column', gap: 10 },
  label: { fontSize: 12, fontWeight: 600, color: 'var(--text-muted, #6B5D54)', marginTop: 4 },
  input: { padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border, #E8DDD4)', fontSize: 14, fontFamily: 'inherit', color: 'var(--text, #241B17)', background: 'var(--card, #FFFCF9)' },
  colourRow: { display: 'flex', gap: 10 },
  colourDot: { width: 28, height: 28, borderRadius: 16, cursor: 'pointer', border: '2px solid transparent' },

};
