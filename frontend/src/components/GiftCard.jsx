import './GiftCard.css';

export const voucherMoney = value => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', maximumFractionDigits: value % 100 ? 2 : 0 }).format((value || 0) / 100);
export default function GiftCard({ business, recipient, from, message, amount, treatment, code, expiry, balance, status, preview = false }) {
  return <article className={`gift-card ${preview ? 'gift-card--preview' : ''}`} aria-label={preview ? 'Gift card preview' : 'Your gift card'}>
    <div className="gift-card__flower" aria-hidden="true"><svg viewBox="0 0 200 200"><g fill="currentColor">{[0,72,144,216,288].map(angle => <ellipse key={angle} cx="100" cy="67" rx="30" ry="48" transform={`rotate(${angle} 100 100)`} />)}</g><circle cx="100" cy="100" r="16" fill="#dbbb91" /></svg></div>
    <p className="gift-card__brand">{business}</p>
    <p className="gift-card__eyebrow">A gift for {recipient || 'someone special'}</p>
    <div className={`gift-card__value ${amount > 0 ? '' : 'gift-card__value--empty'}`}>{amount > 0 ? <><span className="gift-card__currency">£</span><span>{voucherMoney(amount).slice(1)}</span></> : 'For you'}</div>
    {treatment ? <p className="gift-card__treatment">{treatment}</p> : <p className="gift-card__treatment">A little time, just for you.</p>}
    {message && <p className="gift-card__message">{message}</p>}
    {(!preview || from) && <p className="gift-card__from">From {from || 'you'}</p>}
    {(code || expiry || (status && status !== 'active')) && <footer className="gift-card__footer">
      {code && <span className="gift-card__code">{code}</span>}
      {typeof balance === 'number' && balance < amount && <span className="gift-print-balance">{voucherMoney(balance)} remaining</span>}
      {expiry && <span>Valid until {new Date(expiry).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'Europe/London' })}</span>}
      <span>{status && status !== 'active' ? 'This gift is no longer available to use.' : 'Use online or show this card at your appointment.'}</span>
    </footer>}
    {preview && <span className="gift-card__preview-label">YOUR GIFT CARD</span>}
  </article>;
}
