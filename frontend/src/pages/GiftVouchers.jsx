import { useState, useEffect, useRef } from 'react';
import { PrivateAmount, PrivateText, useClientPrivacy } from '../contexts/ClientPrivacyContext.jsx';
import { voucherIsActive } from './more-reliability.js';
import { moneyApi } from '../lib/money-requests.js';
import { parseMoneyInput } from '../lib/money-view.js';
import { API_BASE } from '../lib/config.js';
import { readAllMoney } from '../../../backend/src/lib/read-all-money.js';
import { useBeautician, supabase, fetchRowsStrict } from '../lib/supabase.js';
import logger from '../lib/logger.js';
import PageLoader from '../components/PageLoader.jsx';
import ErrorCard from '../components/ErrorCard.jsx';
import Icon from '../components/ui/Icon.jsx';
import PageHeader from '../components/ui/PageHeader.jsx';
import VoucherOnlineSales, { VoucherShopSettings } from '../components/VoucherOnlineSales.jsx';
import { VoucherGiftDelivery } from '../components/VoucherGiftActions.jsx';
import VoucherSheet from '../components/vouchers/VoucherSheet.jsx';
import { creditLeft, voucherMoney as money, voucherDate, voucherState, matchesVoucher } from '../components/vouchers/voucher-view.js';
import '../components/vouchers/voucher-owner.css';

const AMOUNTS = [2000, 2500, 3000, 4000, 5000, 7500, 10000];
const emptyForm = () => ({ type: 'amount', amount_cents: 5000, treatment_id: '', buyer_name: '', recipient_name: '', recipient_email: '', message: '', expires_months: 6 });
const api = (path, options) => moneyApi({ auth: supabase.auth, url: `${API_BASE}/api/features/gift-vouchers${path}`, options });
const shopApi = path => moneyApi({ auth: supabase.auth, url: `${API_BASE}/api/voucher-commerce/owner${path}` });

export default function GiftVouchers() {
  const { hidden } = useClientPrivacy();
  const { beautician, loading: bLoading } = useBeautician();
  const [vouchers, setVouchers] = useState([]), [treatments, setTreatments] = useState([]);
  const [loading, setLoading] = useState(true), [loadFailed, setLoadFailed] = useState(false);
  const [shop, setShop] = useState(null), [shopError, setShopError] = useState('');
  const [tab, setTab] = useState('gifts'), [filter, setFilter] = useState('active'), [search, setSearch] = useState('');
  const [sheet, setSheet] = useState(null), [selectedId, setSelectedId] = useState(null);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [saving, setSaving] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [redeemCode, setRedeemCode] = useState(''), [redeemGift, setRedeemGift] = useState(null), [redeemAmount, setRedeemAmount] = useState('');
  const lock = useRef(false), createId = useRef(null), redemption = useRef(null), sheetOpener = useRef(null);
  const selected = vouchers.find(v => v.id === selectedId);
  const active = vouchers.filter(v => voucherIsActive(v)), past = vouchers.filter(v => !voucherIsActive(v));
  const totalCredit = active.reduce((sum, v) => sum + creditLeft(v), 0);
  const visible = (filter === 'active' ? active : filter === 'past' ? past : vouchers).filter(v => hidden || matchesVoucher(v, search));

  useEffect(() => { if (!bLoading) { loadData(); loadShop(); } }, [beautician, bLoading]);
  useEffect(() => { if (hidden) setSearch(''); }, [hidden]);
  async function loadShop() {
    if (!beautician) return;
    setShopError('');
    try { const result = await shopApi('/settings'); setShop(result.settings); }
    catch { setShopError('Could not load the gift shop. Tap to try again.'); }
  }
  async function loadData(showLoading = true) {
    if (showLoading) setLoading(true);
    setLoadFailed(false); setError('');
    if (!beautician) { setLoading(false); return; }
    try {
      const [rows, txRows] = await Promise.all([
        readAllMoney(() => supabase.from('gift_vouchers').select('*', { count: 'exact' }).eq('beautician_id', beautician.id).order('created_at', { ascending: false }).order('id')),
        fetchRowsStrict('treatments', beautician.id, { order: 'name', ascending: true }),
      ]);
      setVouchers(rows || []); setTreatments((txRows || []).filter(t => t.is_active));
    } catch (err) { logger.error('Failed to load gift vouchers:', err); setLoadFailed(true); setError('Could not load vouchers. Try again.'); }
    finally { setLoading(false); }
  }
  function open(next, gift) {
    setError(''); setNotice('');
    if (gift) setSelectedId(gift.id);
    else if (next === 'create' || next === 'shop' || next === 'settings') setSelectedId(null);
    setSheet(next);
  }
  function tabKey(event) {
    const target = { ArrowRight: tab === 'gifts' ? 'online' : 'gifts', ArrowLeft: tab === 'gifts' ? 'online' : 'gifts', Home: 'gifts', End: 'online' }[event.key];
    if (!target) return;
    event.preventDefault(); setTab(target); document.getElementById(`voucher-tab-${target}`)?.focus();
  }
  function close() { if (!saving) { setSheet(null); setError(''); } }
  function beginRedeem(gift) {
    if (hidden) return;
    if (!redemption.current) { setRedeemGift(gift || null); setRedeemCode(gift?.code || ''); setRedeemAmount(gift ? (creditLeft(gift) / 100).toFixed(2) : ''); }
    setSelectedId((redemption.current ? redeemGift?.id : gift?.id) || null);
    open('redeem');
  }
  function findRedeem(event) {
    event.preventDefault();
    const found = vouchers.find(v => String(v.code).toUpperCase() === redeemCode.trim().toUpperCase() && voucherIsActive(v));
    if (found) { setRedeemGift(found); setSelectedId(found.id); setRedeemAmount((creditLeft(found) / 100).toFixed(2)); }
    else setRedeemGift('not_found');
  }
  async function handleCreate(event) {
    event.preventDefault();
    if (lock.current || hidden || !beautician) return;
    if (!form.buyer_name.trim() || !form.recipient_name.trim()) { setError('Add the buyer and recipient names.'); return; }
    if (form.type === 'treatment' && !form.treatment_id) { setError('Choose a treatment.'); return; }
    lock.current = true; setSaving(true); setError('');
    try {
      const { giftVoucher } = await api('', { method: 'POST', body: JSON.stringify({
        id: createId.current ||= crypto.randomUUID(), type: form.type, amount_cents: form.amount_cents,
        treatment_id: form.type === 'treatment' ? form.treatment_id : null,
        purchaser_name: form.buyer_name.trim(), recipient_name: form.recipient_name.trim(),
        recipient_email: form.recipient_email.trim(), message: form.message.trim(), expires_months: form.expires_months,
      }) });
      if (!giftVoucher?.id) throw new Error('The voucher save was not confirmed. Try again.');
      setVouchers(prev => [giftVoucher, ...prev.filter(v => v.id !== giftVoucher.id)]);
      createId.current = null; setForm(emptyForm()); setFilter('active'); setSearch(''); setTab('gifts');
      setSelectedId(giftVoucher.id); setSheet('detail'); setNotice('Gift created. It is ready to send or print.');
    } catch (err) { setError(err.message || 'Could not create this voucher. Your details are still here.'); }
    finally { lock.current = false; setSaving(false); }
  }
  async function handleRedeem(event) {
    event.preventDefault();
    if (lock.current || hidden || !redeemGift || redeemGift === 'not_found') return;
    lock.current = true; setSaving(true); setError('');
    try {
      const amount = parseMoneyInput(redeemAmount);
      if (amount <= 0) throw new Error('Enter the amount of credit being used.');
      if (amount > creditLeft(redeemGift)) throw new Error('That is more than the remaining credit.');
      const previous = redemption.current;
      if (previous && (previous.voucher !== redeemGift.id || previous.amount !== amount)) throw new Error('Retry the earlier amount before recording another use.');
      const op = redemption.current ||= { voucher: redeemGift.id, amount, id: crypto.randomUUID(), expected: creditLeft(redeemGift) };
      const { giftVoucher } = await api(`/${redeemGift.id}`, { method: 'PATCH', body: JSON.stringify({ action: 'redeem', amount_cents: amount, expected_remaining_cents: op.expected, request_id: op.id }) });
      if (!giftVoucher?.id) throw new Error('Voucher use was not confirmed. Retry with the same amount.');
      setVouchers(prev => prev.map(v => v.id === giftVoucher.id ? giftVoucher : v));
      redemption.current = null; setRedeemCode(''); setRedeemGift(null); setRedeemAmount(''); setSelectedId(giftVoucher.id); setSheet('detail'); setNotice('Voucher use recorded.');
    } catch (err) { setError(err.message || 'Could not record this voucher use.'); }
    finally { lock.current = false; setSaving(false); }
  }
  async function copy(text, success) {
    try { await navigator.clipboard.writeText(text); setNotice(success); }
    catch { setError('Could not copy. Open the gift and copy its address or code.'); }
  }
  async function shareShop() {
    if (!shop?.url) return;
    try {
      if (navigator.share) await navigator.share({ title: `${beautician.business_name || 'Your salon'} gift vouchers`, url: shop.url });
      else await copy(shop.url, 'Shop link copied.');
    } catch (err) { if (err.name !== 'AbortError') setError('Could not share. Use Copy link below.'); }
  }
  let useAmount = null;
  try { useAmount = parseMoneyInput(redeemAmount); } catch { /* Keep unfinished input editable. */ }
  const afterUse = redeemGift && redeemGift !== 'not_found' && useAmount > 0 && useAmount <= creditLeft(redeemGift) ? creditLeft(redeemGift) - useAmount : null;
  const amountChosen = form.type === 'amount' ? form.amount_cents : treatments.find(t => t.id === form.treatment_id)?.price_cents;
  const setField = (field, value) => setForm(prev => ({ ...prev, [field]: value }));
  const title = sheet === 'create' ? 'Create gift' : sheet === 'redeem' ? 'Use a voucher' : sheet === 'send' ? 'Send gift' : sheet === 'settings' ? 'Gift shop settings' : sheet === 'shop' ? 'Share your gift shop' : <>For <PrivateText placeholder="Client">{selected?.recipient_name || 'someone special'}</PrivateText></>;

  if (bLoading || loading) return <PageLoader/>;
  if (loadFailed) return <div className="voucher-workspace"><PageHeader title="Gift vouchers"/><ErrorCard message={error}/><button className="voucher-button" onClick={() => loadData()}>Try again</button></div>;
  return <div className="voucher-workspace" onClickCapture={event => { if (!sheet) sheetOpener.current = event.target.closest('button, a, input, select, [tabindex]'); }}>
    <PageHeader title="Gift vouchers" action={<button className="voucher-icon-button" aria-label="Gift shop settings" onClick={() => open('settings')}><Icon name="settings" size={20}/></button>}/>
    {!sheet && notice && <p className="voucher-notice" role="status">{notice}</p>}
    {!sheet && error && <ErrorCard message={error} onDismiss={() => setError('')}/>}
    <button className="voucher-shop-entry" onClick={() => shopError ? loadShop() : open(shop?.enabled ? 'shop' : 'settings')} disabled={!shop && !shopError}>
      <span className="voucher-shop-mark"><Icon name="gift" size={23}/></span>
      <span><strong>{shopError ? 'Gift shop unavailable' : !shop ? 'Loading your gift shop…' : shop.enabled ? 'Share your gift shop' : 'Set up your gift shop'}</strong><small>{shopError || (shop?.enabled ? 'Buyers choose a gift and pay online' : 'Let people buy a gift for someone special')}</small></span><Icon name="chevron-right" size={17}/>
    </button>
    <div className="voucher-actions">
      <button className="voucher-button voucher-button--primary" disabled={hidden} onClick={() => open('create')}><Icon name="plus" size={17}/>Create gift</button>
      <button className="voucher-button" disabled={hidden} onClick={() => beginRedeem()}><Icon name="tag" size={17}/>Use a voucher</button>
    </div>
    <div className="voucher-tabs" role="tablist" aria-label="Voucher sections">
      <button id="voucher-tab-gifts" role="tab" aria-controls="voucher-panel-gifts" tabIndex={tab === 'gifts' ? 0 : -1} onKeyDown={tabKey} aria-selected={tab === 'gifts'} onClick={() => setTab('gifts')}>Your vouchers</button>
      <button id="voucher-tab-online" role="tab" aria-controls="voucher-panel-online" tabIndex={tab === 'online' ? 0 : -1} onKeyDown={tabKey} aria-selected={tab === 'online'} onClick={() => setTab('online')}>Online sales</button>
    </div>
    {tab === 'gifts' ? <section id="voucher-panel-gifts" role="tabpanel" aria-labelledby="voucher-tab-gifts">
      <div className="voucher-list-heading"><div><h2>{active.length} ready to use</h2><p><PrivateAmount>{money(totalCredit)}</PrivateAmount> credit left to spend</p></div>
        <select aria-label="Show vouchers" value={filter} onChange={event => setFilter(event.target.value)}><option value="active">Ready to use</option><option value="past">Past vouchers</option><option value="all">All vouchers</option></select>
      </div>
      <label className="voucher-search"><Icon name="search" size={17}/><input aria-label="Search vouchers" type="search" placeholder={hidden ? 'Client details are hidden' : 'Search name or code'} value={hidden ? '' : search} disabled={hidden} onChange={event => setSearch(event.target.value)}/></label>
      {visible.length ? <div className="voucher-list">{visible.map(v => <button className="voucher-row" key={v.id} onClick={() => open('detail', v)}>
        <span className="voucher-row__icon"><Icon name={v.type === 'treatment' ? 'sparkles' : 'gift'} size={18}/></span>
        <span className="voucher-row__person"><strong>For <PrivateText placeholder="Client">{v.recipient_name}</PrivateText></strong><small>From <PrivateText placeholder="Client">{v.purchaser_name}</PrivateText></small></span>
        <span className="voucher-row__amount"><strong><PrivateAmount>{money(creditLeft(v))}</PrivateAmount></strong><small>{voucherIsActive(v) ? 'left to spend' : voucherState(v)}</small></span><Icon name="chevron-right" size={15}/>
      </button>)}</div> : <div className="voucher-empty"><Icon name="gift" size={26}/><strong>{search ? 'No matching vouchers' : filter === 'past' ? 'No past vouchers' : 'No vouchers here yet'}</strong>{search ? 'Try the recipient, buyer or voucher code.' : filter === 'past' ? 'Used, expired and cancelled gifts appear here.' : 'Share your shop to sell online, or create a gift above.'}</div>}
    </section> : <section id="voucher-panel-online" role="tabpanel" aria-labelledby="voucher-tab-online"><VoucherOnlineSales mode="orders" vouchers={vouchers} onChanged={() => loadData(false)}/></section>}
    {sheet && <VoucherSheet title={title} focusKey={sheet} returnFocusTo={sheetOpener.current} busy={saving} onClose={close} onBack={sheet === 'send' || (sheet === 'redeem' && selected) ? () => open('detail') : undefined}
      footer={sheet === 'create' ? <button className="voucher-button voucher-button--primary voucher-button--full" type="submit" form="create-gift-form" disabled={hidden || saving || !amountChosen}>{saving ? 'Creating…' : 'Create gift'}</button> : sheet === 'redeem' && redeemGift && redeemGift !== 'not_found' ? <button className="voucher-button voucher-button--primary voucher-button--full" type="submit" form="use-gift-form" disabled={hidden || saving || afterUse === null}>{saving ? 'Saving…' : 'Confirm voucher use'}</button> : null}>
      {error && <p className="voucher-error" role="alert">{error}</p>}
      {notice && <p className="voucher-notice" role="status">{notice}</p>}
      {sheet === 'settings' && <VoucherShopSettings embedded onBusyChange={setSaving} onSaved={settings => { setShop(settings); setNotice('Gift shop settings saved.'); }}/>}
      {sheet === 'shop' && shop?.url && <>
        <p className="voucher-help">Buyers choose their gift, pay online and decide who receives it.</p>
        <div className="voucher-code" style={{fontSize:12,letterSpacing:0}}>{shop.url}</div>
        <div className="voucher-actions"><button className="voucher-button voucher-button--primary" onClick={shareShop}><Icon name="share" size={17}/>Share shop</button><button className="voucher-button" onClick={() => copy(shop.url, 'Shop link copied.')}><Icon name="copy" size={16}/>Copy link</button></div>
        <a className="voucher-button voucher-button--quiet" href={shop.url} target="_blank" rel="noreferrer">Preview the buyer’s page<Icon name="arrow-up-right" size={15}/></a>
      </>}
      {sheet === 'detail' && selected && <>
        <div className={`voucher-detail-hero${voucherIsActive(selected) ? '' : ' voucher-detail-hero--past'}`}><span>{voucherState(selected)}</span><strong><PrivateAmount>{money(creditLeft(selected))}</PrivateAmount></strong><p>{voucherIsActive(selected) ? 'credit left to spend' : selected.status === 'redeemed' ? 'fully used' : 'unused credit'}</p><p>From <strong><PrivateText placeholder="Client">{selected.purchaser_name}</PrivateText></strong>{selected.treatment_name && <> · {selected.treatment_name}</>}</p></div>
        {voucherIsActive(selected) && <div className="voucher-detail-actions"><button className="voucher-button voucher-button--primary" disabled={hidden} onClick={() => open('send')}><Icon name="send" size={16}/>Send gift</button><button className="voucher-button" disabled={hidden} onClick={() => beginRedeem(selected)}><Icon name="tag" size={16}/>Use credit</button></div>}
        <p className="voucher-help">{selected.expires_at ? `Valid until ${voucherDate(selected.expires_at)}` : 'No expiry date'}</p>
        <details className="voucher-details"><summary>Gift details & code</summary>
          <div className="voucher-code"><PrivateText placeholder="Code hidden">{selected.code}</PrivateText></div>
          <button className="voucher-button voucher-button--quiet" disabled={hidden} onClick={() => copy(selected.code, 'Voucher code copied.')}>Copy code</button>
          <dl className="voucher-meta"><div><dt>Original value</dt><dd><PrivateAmount>{money(selected.amount_cents)}</PrivateAmount></dd></div><div><dt>Created</dt><dd>{voucherDate(selected.created_at)}</dd></div><div><dt>Source</dt><dd>{selected.purchase_order_id ? 'Online purchase' : 'Created in the app'}</dd></div>{selected.recipient_email && <div><dt>Email</dt><dd><PrivateText>{selected.recipient_email}</PrivateText></dd></div>}{selected.redeemed_at && <div><dt>Used</dt><dd>{voucherDate(selected.redeemed_at)}</dd></div>}</dl>
          {selected.message && <p className="voucher-message"><PrivateText placeholder="Message hidden">{selected.message}</PrivateText></p>}
        </details>
      </>}
      {sheet === 'send' && selected && <><p className="voucher-help">For <PrivateText placeholder="Client">{selected.recipient_name}</PrivateText> · <PrivateAmount>{money(creditLeft(selected))}</PrivateAmount> left to spend</p><VoucherGiftDelivery voucher={selected} onBusyChange={setSaving}/></>}
      {sheet === 'create' && <form id="create-gift-form" onSubmit={handleCreate}>
        <p className="voucher-form-note"><strong>Already taken payment?</strong>Create the gift here. This step does not charge the buyer.</p>
        <fieldset disabled={saving || hidden} style={{border:0,padding:0,margin:0,minWidth:0}}>
          <div className="voucher-type">{['amount','treatment'].map(type => <button type="button" key={type} aria-pressed={form.type === type} onClick={() => setField('type',type)}>{type === 'amount' ? 'An amount' : 'A treatment'}</button>)}</div>
          {form.type === 'amount' ? <div className="voucher-amounts">{AMOUNTS.map(amount => <button type="button" key={amount} aria-pressed={form.amount_cents === amount} onClick={() => setField('amount_cents',amount)}><PrivateAmount>{money(amount)}</PrivateAmount></button>)}</div> : <label className="voucher-field">Treatment<select aria-label="Treatment" className="voucher-input" required value={form.treatment_id} onChange={event => setField('treatment_id',event.target.value)}><option value="">Choose a treatment</option>{treatments.map(t => <option key={t.id} value={t.id}>{t.name} · {hidden ? '••••' : money(t.price_cents)}</option>)}</select></label>}
          <PrivateText placeholder="Client fields hidden"><label className="voucher-field">For<input className="voucher-input" aria-label="Recipient name" placeholder="Who's it for?" required maxLength={200} autoComplete="off" value={form.recipient_name} onChange={event => setField('recipient_name',event.target.value)}/></label><label className="voucher-field">From<input className="voucher-input" aria-label="Buyer name" placeholder="Who's buying?" required maxLength={200} autoComplete="off" value={form.buyer_name} onChange={event => setField('buyer_name',event.target.value)}/></label></PrivateText>
          <label className="voucher-setting-row">Valid for<select aria-label="Voucher expiry" value={form.expires_months} onChange={event => setField('expires_months',Number(event.target.value))}>{[3,6,12].map(n => <option key={n} value={n}>{n} months</option>)}</select></label>
          <details className="voucher-details"><summary>Add a message or email</summary><PrivateText placeholder="Client fields hidden"><label className="voucher-field">Personal message<textarea className="voucher-input" aria-label="Personal message" maxLength={5000} rows={3} value={form.message} onChange={event => setField('message',event.target.value)} placeholder="A note to go with their gift"/></label><label className="voucher-field">Email for later (optional)<input className="voucher-input" type="email" aria-label="Recipient email" maxLength={254} value={form.recipient_email} onChange={event => setField('recipient_email',event.target.value)}/></label><p className="voucher-help">You choose when to send the gift after creating it.</p></PrivateText></details>
        </fieldset>
      </form>}
      {sheet === 'redeem' && <>
        {!redeemGift || redeemGift === 'not_found' ? <><p className="voucher-help">Enter the code from the gift card.</p><form onSubmit={findRedeem}><PrivateText placeholder="Voucher code hidden"><label className="voucher-field">Voucher code<input aria-label="Voucher code" className="voucher-input" value={redeemCode} onChange={event => setRedeemCode(event.target.value.toUpperCase())} placeholder="GIFT-…" autoComplete="off" required/></label></PrivateText><button className="voucher-button voucher-button--primary voucher-button--full" disabled={hidden} type="submit">Find voucher</button></form>{redeemGift === 'not_found' && <p className="voucher-error" role="alert">No ready-to-use voucher matches that code.</p>}</> : <form id="use-gift-form" onSubmit={handleRedeem}>
          <div className="voucher-detail-hero"><span>For <PrivateText placeholder="Client">{redeemGift.recipient_name}</PrivateText></span><strong><PrivateAmount>{money(creditLeft(redeemGift))}</PrivateAmount></strong><p>available to use</p>{redeemGift.treatment_name && <p>{redeemGift.treatment_name}</p>}</div>
          <PrivateText placeholder="Amount hidden"><label className="voucher-field">Amount to use (£)<input className="voucher-input" aria-label="Amount to use (£)" type="text" inputMode="decimal" required value={redeemAmount} disabled={saving || !!redemption.current} onChange={event => setRedeemAmount(event.target.value)}/></label></PrivateText>
          <p className="voucher-help">Record the credit used for this appointment. This does not charge a card.</p>
          {afterUse !== null && <div className="voucher-credit-result"><span>Left after this</span><strong><PrivateAmount>{money(afterUse)}</PrivateAmount></strong></div>}
        </form>}
      </>}
    </VoucherSheet>}
  </div>;
}
