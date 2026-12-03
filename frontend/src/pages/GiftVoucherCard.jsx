import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import GiftCard from '../components/GiftCard.jsx';
import { GiftHeader, GiftHelp } from '../components/GiftJourney.jsx';
import Icon from '../components/ui/Icon';
import { API_BASE } from '../lib/config.js';
import { clearBookingGift, saveBookingGift } from '../lib/gift-booking.js';

export default function GiftVoucherCard() {
  const { slug } = useParams();
  return <RecipientGift key={slug} slug={slug}/>;
}
function RecipientGift({ slug }) {
  const hash = new URLSearchParams(window.location.hash.slice(1)), token = hash.get('gift');
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [gift, setGift] = useState(null), [error, setError] = useState(''), [notice, setNotice] = useState(''), [refresh, setRefresh] = useState(0);
  const checkedAt = useRef(null), printed = useRef(false);
  useEffect(() => {
    const controller = new AbortController(); let live = true;
    const timer = setTimeout(() => controller.abort(), 20000);
    setError(''); setGift(null); setStorageUnavailable(false); setNotice('');
    async function load() {
      try {
        if (!/^[a-f0-9-]{36}$/i.test(token || '')) throw new Error('Open the full gift link you were sent. The private part of the link is missing.');
        const response = await fetch(API_BASE + '/api/voucher-commerce/public/' + encodeURIComponent(slug) + '/gift', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }), signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not open this gift. Try again.');
        if (live) { checkedAt.current = new Date(); setGift(data); }
      } catch (err) { if (live) setError(err.name === 'AbortError' ? 'This is taking a little longer. Please try again.' : err.message); }
      finally { clearTimeout(timer); }
    }
    load(); return () => { live = false; controller.abort(); clearTimeout(timer); };
  }, [slug, token, refresh]);
  useEffect(() => {
    const onFocus = () => setRefresh(n => n + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
  useEffect(() => {
    if (!gift || hash.get('print') !== '1' || printed.current) return;
    let cancelled = false;
    Promise.resolve(document.fonts?.ready).then(() => requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!cancelled) { printed.current = true; window.print(); }
    })));
    return () => { cancelled = true; };
  }, [gift]);
  async function share() {
    try {
      if (navigator.share) await navigator.share({ title: 'A gift from ' + gift.business_name, text: 'A gift for ' + gift.recipient_name, url: gift.gift_url });
      else { await navigator.clipboard.writeText(gift.gift_url); setNotice('Gift link copied. Paste it into a message to share it.'); }
    } catch (err) { if (err.name !== 'AbortError') setNotice('Could not share automatically. Copy the full address from your browser.'); }
  }
  async function copyCode() {
    try { await navigator.clipboard.writeText(gift.code); setNotice('Gift code copied.'); }
    catch { setNotice('Copy the gift code shown below and enter it when booking.'); }
  }
  function book(event) {
    if (!saveBookingGift(slug, gift.code)) {
      event.preventDefault(); setNotice('Keep your code and enter it in the gift voucher box when booking.');
      setStorageUnavailable(true);
    }
  }
  const usable = gift?.status === 'active' && gift.remaining_cents > 0;
  return <main className="gift-page gift-recipient">
    <GiftHeader business={gift?.business_name || 'A gift with Florrie'} presentation={gift?.presentation} recipient/>
    <h1 className="gift-heading">{gift?.recipient_name ? <>{gift.recipient_name}, this is<br/><em>for you.</em></> : <>A little time <em>for you.</em></>}</h1>
    {error ? <div role="alert" className="gift-error">{error}<button className="gift-quiet" onClick={() => setRefresh(n => n + 1)}>Try again</button></div>
      : !gift ? <p role="status">Opening your gift…</p> : <>
      <GiftCard business={gift.business_name} recipient={gift.recipient_name} from={gift.purchaser_name} message={gift.message} amount={gift.amount_cents} treatment={gift.treatment_name} code={gift.code} expiry={gift.expires_at} balance={gift.remaining_cents} status={gift.status} checkedAt={checkedAt.current}/>
      <div className="gift-no-print">
        {usable ? <>
          <a className="gift-primary" href={'/book/' + encodeURIComponent(slug)} onClick={storageUnavailable ? undefined : book}>{storageUnavailable ? 'Continue to booking' : 'Book with my gift'} <Icon name="arrow-right" size={16}/></a>
          <p className="gift-hint gift-link-warning">{storageUnavailable ? 'Enter your gift code when you book.' : 'Your gift credit comes with you.'}</p>
          {storageUnavailable && <div className="gift-status-panel" role="status"><p className="gift-code">{gift.code}</p><button className="gift-secondary" onClick={copyCode}>Copy gift code</button></div>}
          <details className="gift-details">
            <summary>Show gift code</summary>
            <p className="gift-code">{gift.code}</p>
            <button className="gift-quiet" onClick={copyCode}>Copy gift code</button>
            <p className="gift-hint">Use online or show this code at your appointment. Anyone with it can use the remaining credit.</p>
          </details>
          <div className="gift-actions">
            <button className="gift-quiet" onClick={() => window.print()}><Icon name="download" size={15}/>Print gift</button>
            <button className="gift-quiet" onClick={share}><Icon name="share" size={15}/>Share gift</button>
            <button className="gift-quiet" onClick={() => setRefresh(n => n + 1)}>Refresh balance</button>
          </div>
          <p className="gift-hint gift-link-warning">Anyone with the gift link can use its remaining credit.</p>
        </> : <>
          <div className="gift-status-panel" role="status">{gift.status === 'redeemed' ? 'This gift has been used.' : gift.status === 'expired' ? 'This gift has expired.' : 'This gift is no longer available.'}</div>
          <a className="gift-primary" href={'/book/' + encodeURIComponent(slug)} onClick={() => clearBookingGift(slug)}>Book another visit <Icon name="arrow-right" size={16}/></a>
          <p className="gift-hint gift-link-warning">Your next booking uses your usual payment method.</p>
          <button className="gift-quiet" onClick={() => setRefresh(n => n + 1)}>Refresh balance</button>
        </>}
        {notice && <p className="gift-hint" role="status">{notice}</p>}
        <GiftHelp business={gift.business_name} presentation={gift.presentation} slug={slug}/>
      </div>
    </>}
    <p className="gift-footer">Sent with <em>Florrie</em></p>
  </main>;
}
