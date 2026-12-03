import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import GiftCard, { voucherMoney } from '../components/GiftCard.jsx';
import Icon from '../components/ui/Icon';
import { API_BASE } from '../lib/config.js';
import { saveBookingGift } from '../lib/gift-booking.js';

export default function GiftVoucherCard() {
  const { slug } = useParams();
  const token = new URLSearchParams(window.location.hash.slice(1)).get('gift');
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [gift, setGift] = useState(null), [error, setError] = useState(''), [notice, setNotice] = useState(''), [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); let live = true;
    const timer = setTimeout(() => controller.abort(), 20000);
    setError(''); setGift(null);
    async function load() {
      try {
        if (!/^[a-f0-9-]{36}$/i.test(token || '')) throw new Error('Open the full gift link you were sent. The private part of the link is missing.');
        const response = await fetch(`${API_BASE}/api/voucher-commerce/public/${encodeURIComponent(slug)}/gift`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }), signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not open this gift. Try again.');
        if (live) setGift(data);
      } catch (err) { if (live) setError(err.name === 'AbortError' ? 'This is taking a little longer. Please try again.' : err.message); }
      finally { clearTimeout(timer); }
    }
    load(); return () => { live = false; controller.abort(); clearTimeout(timer); };
  }, [slug, token, refresh]);
  // Refresh after returning from a booking so the balance never looks frozen.
  useEffect(() => { const onFocus = () => setRefresh(n => n + 1); window.addEventListener('focus', onFocus); return () => window.removeEventListener('focus', onFocus); }, []);
  async function share() {
    try {
      if (navigator.share) await navigator.share({ title: `A gift from ${gift.business_name}`, text: `A gift for ${gift.recipient_name}`, url: gift.gift_url });
      else { await navigator.clipboard.writeText(gift.gift_url); setNotice('Gift link copied. You can paste it into a message.'); }
    } catch (err) { if (err.name !== 'AbortError') setNotice('Could not share automatically. Copy the full address from your browser.'); }
  }
  function book(event) {
    if (!saveBookingGift(slug, gift.code)) {
      event.preventDefault(); setNotice(`Keep your code ${gift.code} and enter it in the gift voucher box when booking.`);
      setStorageUnavailable(true);
    }
  }
  return <main className="gift-page gift-recipient">
    <div className="gift-brand"><Icon name="gift" size={18}/>{gift?.business_name || 'A gift, sent with Florrie'}</div>
    <h1 className="gift-heading">A little time <em>for you.</em></h1>
    <p className="gift-subtitle">Something lovely to look forward to.</p>
    {error ? <div role="alert" className="gift-error">{error}<br/><button className="gift-quiet" onClick={() => setRefresh(n => n + 1)}>Try again</button></div> : !gift ? <p role="status">Opening your gift…</p> : <>
      <GiftCard business={gift.business_name} recipient={gift.recipient_name} from={gift.purchaser_name} message={gift.message} amount={gift.amount_cents} treatment={gift.treatment_name} code={gift.code} expiry={gift.expires_at} balance={gift.remaining_cents} status={gift.status}/>
      <div className="gift-no-print">
        {gift.status === 'active' ? <>
          <div className="gift-balance"><span>{gift.remaining_cents < gift.amount_cents ? 'Credit left to enjoy' : 'Ready when you are'}</span><strong>{voucherMoney(gift.remaining_cents)}</strong></div>
          <a className="gift-primary" href={`/book/${encodeURIComponent(slug)}`} onClick={storageUnavailable ? undefined : book}>{storageUnavailable ? 'Continue to booking' : 'Book with my gift'} <Icon name="arrow-right" size={16}/></a>
          <div className="gift-actions"><button className="gift-secondary" onClick={share}><Icon name="share" size={16}/> Share gift</button><button className="gift-secondary" onClick={() => window.print()}><Icon name="download" size={16}/> Print gift card</button></div>
          <p className="gift-hint" style={{ textAlign: 'center' }}>Your code comes with you when you book. You can also show this card at your appointment. Any unspent credit stays on the voucher.</p>
          <p className="gift-hint" style={{ textAlign: 'center' }}>Keep the link safe. Anyone with it can use this gift.</p>
        </> : <div className="gift-error" role="status"><strong>{gift.status === 'redeemed' ? 'This gift has been used.' : gift.status === 'expired' ? 'This gift has expired.' : 'This gift is no longer available.'}</strong><br/>Contact {gift.business_name} if you need help.</div>}
        {notice && <p className="gift-hint" role="status">{notice}</p>}
        <button className="gift-quiet" onClick={() => setRefresh(n => n + 1)}>Refresh balance</button>
      </div>
    </>}
    <p className="gift-footer">Sent with Florrie</p>
  </main>;
}
