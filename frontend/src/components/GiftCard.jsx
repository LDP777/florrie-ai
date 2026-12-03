import './GiftCard.css';

export const voucherMoney = value => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', maximumFractionDigits: value % 100 ? 2 : 0 }).format((value || 0) / 100);
export default function GiftCard({ business, recipient, from, message, amount, treatment, code, expiry, balance, status, checkedAt, preview = false, compact = false }) {
  const remaining = !preview && typeof balance === 'number' ? balance : amount;
  const partiallyUsed = !preview && typeof balance === 'number' && balance < amount;
  return <article className={'gift-card' + (preview ? ' gift-card--preview' : '') + (compact ? ' gift-card--compact' : '')} aria-label={preview ? 'Gift card preview' : 'Your gift card'}>
    <div className="gift-card__flower" aria-hidden="true"><svg viewBox="0 0 200 200"><g fill="currentColor">{[0,72,144,216,288].map(angle => <ellipse key={angle} cx="100" cy="67" rx="30" ry="48" transform={'rotate(' + angle + ' 100 100)'} />)}</g></svg></div>
    <p className="gift-card__eyebrow">{business} · Gift card</p>
    {compact ? <div className="gift-card__compact-row">
      <span className="gift-card__value">{amount > 0 ? voucherMoney(amount) : 'For you'}</span>
      <span className="gift-card__compact-note">{recipient ? 'For ' + recipient : treatment ? 'Towards ' + treatment : 'A little time for you.'}</span>
    </div> : <>
      <p className="gift-card__treatment">{treatment ? 'Towards ' + treatment : 'A little time for yourself.'}</p>
      <p className="gift-card__balance-label">{partiallyUsed ? 'Left to spend' : 'To spend'}</p>
      <div className="gift-card__value">{typeof remaining === 'number' ? voucherMoney(remaining) : 'For you'}</div>
      {partiallyUsed && <p className="gift-card__original">Original gift {voucherMoney(amount)}</p>}
      {message && <p className="gift-card__message">{message}</p>}
      {(!preview || from) && <p className="gift-card__from">From {from || 'you'}</p>}
      {(expiry || (status && status !== 'active')) && <footer className="gift-card__footer">
        {expiry && <span>Valid until {new Date(expiry).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'Europe/London' })}</span>}
        {status && status !== 'active' && <span>This gift is no longer available to use.</span>}
      </footer>}
      {!preview && <div className="gift-print-only">
        <p>A gift for {recipient}</p>
        {code && <><p className="gift-card__code">{code}</p><p>Use online or show this card at your appointment.</p></>}
        <p>{voucherMoney(balance)} remaining · Checked {new Date(checkedAt || Date.now()).toLocaleDateString('en-GB', { timeZone: 'Europe/London' })}.</p>
        <p>Open the gift link from your email to check the current balance. Anyone with the code can use the remaining credit.</p>
      </div>}
    </>}
  </article>;
}
