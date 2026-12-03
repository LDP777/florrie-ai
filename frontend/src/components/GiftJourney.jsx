import { useEffect, useState } from 'react';
import Icon from './ui/Icon';
import { voucherMoney } from './GiftCard.jsx';

export function GiftHeader({ business, presentation, recipient = false }) {
  const [failedLogo, setFailedLogo] = useState(false);
  return <header className={'gift-shop-header' + (recipient ? ' gift-shop-header--recipient' : '')}>
    <div className="gift-brand">{presentation?.logo_url && !failedLogo
      ? <img src={presentation.logo_url} alt={business} referrerPolicy="no-referrer" onError={() => setFailedLogo(true)}/>
      : business || 'Gift vouchers'}</div>
    {!recipient && <span className="gift-shop-label">Gift cards</span>}
  </header>;
}

export function GiftHelp({ business, presentation, slug }) {
  return <div className="gift-help">
    {presentation?.support_url ? <a className="gift-quiet" href={presentation.support_url} target="_blank" rel="noreferrer">
      {presentation.support_label || ('Contact ' + business)} <Icon name="external-link" size={13}/>
    </a> : <><p className="gift-hint">Contact {business || 'the business'} using the details they shared with you for help with this gift.</p>
      <a className="gift-quiet" href={'/book/' + encodeURIComponent(slug)}>View the booking page</a></>}
  </div>;
}

export function GiftLinks({ url, business, recipient, primaryShare = false }) {
  const [notice, setNotice] = useState('');
  async function share() {
    try {
      if (navigator.share) await navigator.share({ title: 'A gift from ' + business, text: 'A gift for ' + (recipient || 'you'), url });
      else { await navigator.clipboard.writeText(url); setNotice('Gift link copied. Paste it into a message to give them the gift.'); }
    } catch (error) { if (error.name !== 'AbortError') setNotice('Sharing is unavailable. Open the gift and copy its full address from your browser.'); }
  }
  return <>
    {primaryShare && <button className="gift-primary" onClick={share}><Icon name="share" size={16}/>Share {recipient ? recipient + '’s' : 'the'} gift</button>}
    {!primaryShare && <a className="gift-primary" href={url}>View the gift <Icon name="arrow-right" size={16}/></a>}
    <div className="gift-actions">
      {!primaryShare && <button className="gift-quiet" onClick={share}><Icon name="share" size={15}/>Share gift</button>}
      {primaryShare && <a className="gift-secondary" href={url}>View gift</a>}
      <a className="gift-secondary" href={url + '&print=1'} target="_blank" rel="noreferrer">Print gift</a>
    </div>
    <p className="gift-hint gift-link-warning">Anyone with the gift link can use its remaining credit.</p>
    {notice && <p className="gift-hint" role="status">{notice}</p>}
  </>;
}

export function useGiftKeyboard() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    const check = () => setOpen(!!viewport && viewport.height < window.innerHeight * .75);
    check(); viewport?.addEventListener('resize', check);
    return () => viewport?.removeEventListener('resize', check);
  }, []);
  return open;
}

export function GiftReceipt({ order, slug, refresh, cancel, busy }) {
  const [showReceipt, setShowReceipt] = useState(false);
  const business = order.business_name || 'Your artist';
  const recipient = order.recipient_name;
  const voucher = order.voucher;
  const expired = voucher?.expires_at && Date.parse(voucher.expires_at) <= Date.now();
  const usable = ['paid', 'partially_refunded'].includes(order.status) && voucher?.status === 'active' && !expired && voucher.remaining_cents > 0;
  const paid = ['paid', 'partially_refunded'].includes(order.status);
  const title = order.status === 'refunded' ? 'Payment refunded' : order.status === 'refund_pending' ? 'Refund in progress'
    : voucher?.status === 'cancelled' ? 'Gift unavailable' : voucher?.status === 'redeemed' ? 'Gift used'
      : expired ? 'Gift expired' : paid && voucher ? 'Your gift is ready.' : order.status === 'expired' ? 'Checkout expired' : 'Payment not completed';
  const delivery = order.delivery?.find(d => d.kind === 'recipient');
  const buyerDelivery = order.delivery?.find(d => d.kind === 'buyer');
  const sentToSelf = order.delivery_mode === 'self';
  const statusText = delivery?.status === 'sent'
    ? sentToSelf ? 'Gift emailed to you' : recipient ? 'Gift email sent to ' + recipient : 'Gift email sent'
    : delivery?.status === 'needs_review' || delivery?.status === 'skipped' ? 'Gift email needs checking' : 'We’re sending the gift email';
  const giftUrl = voucher?.gift_url;
  const date = value => value ? new Date(value).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'Europe/London' }) : null;
  return <section className="gift-receipt" aria-labelledby="gift-receipt-title">
    {paid && <p className="gift-paid-status"><Icon name="check" size={16}/>Payment confirmed</p>}
    <h1 className="gift-heading" id="gift-receipt-title">{title}</h1>
    {order.status === 'pending' && <div className="gift-status-panel">
      <p>If you have paid, check again in a moment before trying another payment.</p>
      {order.checkout_url && <a className="gift-primary" href={order.checkout_url}>Continue to payment <Icon name="arrow-right" size={16}/></a>}
      <button className="gift-quiet" disabled={busy} onClick={cancel}>Cancel this checkout</button>
    </div>}
    {order.status === 'expired' && <p>This unpaid checkout has expired. You can start a new gift below.</p>}
    {order.status === 'refund_pending' && <p>The business is refunding this payment. The gift cannot be used while the refund is in progress.</p>}
    {order.status === 'refunded' && <p>The business refunded {voucherMoney(order.refunded_cents)}. Your bank may take a few days to show it. This gift cannot be used.</p>}
    {paid && voucher && <>
      <div className="gift-card gift-card--compact gift-receipt-summary">
        <p className="gift-card__eyebrow">{business} · Gift card</p>
        <div className="gift-card__compact-row"><span className="gift-card__value">{voucherMoney(voucher.remaining_cents)}</span>
          <span className="gift-card__compact-note">{recipient ? 'For ' + recipient : 'Your gift'}</span></div>
      </div>
      <p className="gift-hint">{voucher.remaining_cents < order.amount_cents ? voucherMoney(voucher.remaining_cents) + ' left from the original ' + voucherMoney(order.amount_cents) + ' gift.' : ''}
        {voucher.treatment_name && <> Towards {voucher.treatment_name}.</>}</p>
      {order.status === 'partially_refunded' && <p className="gift-hint">The business refunded {voucherMoney(order.refunded_cents)}. The balance above includes that refund.</p>}
      {usable ? <>
        <div className="gift-delivery-status" role="status">
          <strong><Icon name="mail" size={18}/>{statusText}</strong>
          {order.gift_destination && <span>{order.gift_destination}</span>}
          <span>{delivery?.status === 'sent' ? 'Check your spam folder if it has not arrived.' : 'Your gift is available below while we check the email.'}</span>
          {!sentToSelf && order.receipt_destination && <span>{buyerDelivery?.status === 'sent' ? 'Receipt emailed to ' : 'Receipt for '}{order.receipt_destination}</span>}
        </div>
        {giftUrl ? <GiftLinks url={giftUrl} business={business} recipient={recipient} primaryShare={sentToSelf}/>
          : <a className="gift-primary" href={'/book/' + encodeURIComponent(slug)}>Book with your voucher</a>}
      </> : <p role="status">This gift cannot be used. Contact {business} if you need help.</p>}
      <details className="gift-details" open={showReceipt} onToggle={event => setShowReceipt(event.currentTarget.open)}>
        <summary>Payment &amp; gift details</summary>
        <dl className="gift-review-list">
          <div><dt>Amount paid</dt><dd>{voucherMoney(order.amount_cents)}</dd></div>
          {order.paid_at && <div><dt>Payment date</dt><dd>{date(order.paid_at)}</dd></div>}
          {voucher.expires_at && <div><dt>Valid until</dt><dd>{date(voucher.expires_at)}</dd></div>}
          {usable && voucher.code && <div><dt>Gift code</dt><dd className="gift-code">{voucher.code}</dd></div>}
        </dl>
      </details>
    </>}
    <button className="gift-quiet" disabled={busy} onClick={refresh}>Refresh payment and delivery</button>
    {['expired', 'refunded'].includes(order.status) && <a className="gift-primary" href={'/gift-vouchers/' + encodeURIComponent(slug)}>Choose a new gift</a>}
    <GiftHelp business={business} presentation={order.presentation} slug={slug}/>
  </section>;
}
