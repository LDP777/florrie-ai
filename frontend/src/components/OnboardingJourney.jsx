import { useEffect, useRef, useState } from 'react';
import './booking-journey.css';
import Icon from './ui/Icon.jsx';
import { PrivateAmount } from '../contexts/ClientPrivacyContext.jsx';

const steps = ['Your salon', 'Treatments', 'Working hours', 'Booking link'];

export default function OnboardingJourney({ step, businessName, firstName, treatments, hours, slug, hasSavedTreatments, children }) {
  const named = treatments.filter(t => t.name.trim());
  const openDays = Object.values(hours).filter(day => day.enabled).length;
  const [wide, setWide] = useState(false), [previewOpen, setPreviewOpen] = useState(step === 4);
  const journey = useRef(null), lastStep = useRef(step);
  useEffect(() => {
    const media = window.matchMedia('(min-width:800px)');
    const update = () => setWide(media.matches);
    update(); media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    setPreviewOpen(step === 4);
    if (lastStep.current !== step) {
      journey.current?.scrollIntoView({ block: 'start' });
      const heading = journey.current?.querySelector('h1');
      heading?.setAttribute('tabindex', '-1');
      heading?.focus({ preventScroll: true });
    }
    lastStep.current = step;
  }, [step]);
  return <main ref={journey} className="onboarding-journey"><style>{css}</style>
    <header className="oj-header"><span className="oj-brand"><Icon name="flower" size={26}/>florrie<span>.ai</span></span><span>{step>4?'Your salon':'Booking setup'}</span></header>
    <nav className="oj-progress" aria-label="Setup progress">
      <div><span>{steps[step - 1] || (step===5?'Import clients':'Check your page')}</span><span>{step>4?(step===5?'Optional':'Link saved'):'Step '+step+' of '+steps.length}</span></div>
      <ol>{steps.map((label, index) => <li key={label} aria-label={`${label}${index + 1 < step ? ', visited' : index + 1 === step ? ', current step' : ''}`} aria-current={index + 1 === step ? 'step' : undefined} className={index + 1 <= step ? 'oj-progress-visited' : ''}/>)}</ol>
    </nav>
    <div className="oj-layout">
      <section className="oj-form" aria-label={steps[step - 1]||'Finish setup'}>{children}</section>
      <aside className={"oj-preview"+(step>4?" oj-finished":"")} aria-label="Your salon preview">
        <div className="oj-preview-intro"><span className="oj-eyebrow">BOOKING PREVIEW</span><h2>{firstName.trim() ? `${firstName.trim()}, make it yours.` : 'A home for your salon.'}</h2><p>Check the treatments, prices and hours as you go.</p></div>
        <details className="oj-preview-details" open={wide || previewOpen} onToggle={e=>{if(!wide)setPreviewOpen(e.currentTarget.open);}}>
          <summary>See your booking page take shape <Icon name="chevron-down" size={16}/></summary>
          <div className="oj-preview-content">
            <div className="oj-preview-card">
              <span className="oj-salon-mark" aria-hidden="true">{businessName.trim().slice(0,1).toUpperCase() || <Icon name="flower" size={26}/>}</span>
              <h3>{businessName.trim() || 'Your salon name'}</h3>
              <p>Book an appointment</p>
              <div className="oj-preview-treatments">{named.length ? named.slice(0,3).map(t => <div key={t.id}><span><strong>{t.name}</strong><small>{Number(t.duration_minutes) > 0 ? `${t.duration_minutes} minutes` : 'Choose a duration'}</small></span><PrivateAmount><b>{Number(t.price_cents) > 0 ? `£${Number(t.price_cents).toFixed(2)}` : 'Set a price'}</b></PrivateAmount></div>) : <div className="oj-preview-empty"><Icon name="scissors" size={18}/><span>{hasSavedTreatments ? 'Your saved treatments are on your booking page.' : 'Your treatments will appear here as you add them.'}</span></div>}</div>
              {step > 2 && <p className="oj-hours"><Icon name="calendar" size={14}/>{openDays ? `${openDays} opening ${openDays===1?'day':'days'} selected` : 'Opening hours to choose'}</p>}
              <div className="oj-preview-url">florrie.ai/book/{slug || 'your-salon'}</div>
            </div>
            <p className="oj-preview-caption">Layout preview from your entries. Check your live page before sharing.</p>
          </div>
        </details>
        <div className="oj-reassurance"><Icon name="check" size={17}/><p>Your salon stays yours. Change your details in Settings whenever you need to.</p></div>
      </aside>
    </div>
    <footer className="oj-footer">You can come back on this device. Completed steps save to your salon.</footer>
  </main>;
}

const css = `
.onboarding-journey{max-width:1080px;margin:0 auto;padding:24px 28px max(32px,env(safe-area-inset-bottom));color:var(--text-primary);font-family:var(--font-body)}
.oj-header{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:0 0 34px}.oj-header>span:last-child{font-size:12px;color:var(--text-secondary)}.oj-brand{display:flex;align-items:center;gap:8px;font-family:var(--font-display);font-size:27px;letter-spacing:-.04em}.oj-brand>svg,.oj-brand>span{color:var(--accent)}.oj-brand>span{margin-left:-7px}
.oj-progress{max-width:480px;margin-bottom:30px}.oj-progress>div{display:flex;justify-content:space-between;gap:12px;font-size:12px;color:var(--text-secondary)}.oj-progress>div>span:first-child{font-weight:650;color:var(--accent)}.oj-progress ol{display:flex;list-style:none;gap:5px;padding:0;margin:12px 0 0}.oj-progress li{height:4px;background:var(--border-light);flex:1;border-radius:3px}.oj-progress li.oj-progress-visited{background:var(--accent)}.oj-progress li[aria-current]{opacity:.55}
.oj-layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,.85fr);gap:48px;align-items:start}.oj-form{min-width:0}.oj-preview{position:sticky;top:32px;padding:30px;border-radius:28px;background:var(--tone-1);border:1px solid var(--border-light)}.oj-eyebrow{font-size:10px;letter-spacing:.14em;color:var(--accent);font-weight:700}.oj-preview-intro h2{font-family:var(--font-display);font-size:32px;line-height:1.2;overflow-wrap:anywhere;font-weight:500;letter-spacing:-.035em;margin:12px 0}.oj-preview-intro p{font-size:13px;line-height:1.65;color:var(--text-secondary);margin:0 0 28px}.oj-preview-details>summary{font-size:12px;display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;min-height:44px;color:var(--accent)}.oj-preview-card{background:var(--bg-card);padding:24px 20px 0;border:1px solid var(--border-light);border-radius:22px;box-shadow:var(--elev-2);text-align:center;overflow:hidden}.oj-salon-mark{display:grid;place-items:center;margin:0 auto 14px;width:48px;height:48px;border-radius:50%;background:var(--accent-wash);color:var(--accent);font-family:var(--font-display);font-size:23px}.oj-preview-card h3{font-family:var(--font-display);font-size:24px;font-weight:500;margin:0;overflow-wrap:anywhere}.oj-preview-card>p{font-size:11px;color:var(--text-secondary);margin:8px 0 24px}.oj-preview-treatments{text-align:left}.oj-preview-treatments>div{display:flex;justify-content:space-between;gap:12px;padding:15px 0;border-top:1px solid var(--border-light);font-size:12px}.oj-preview-treatments strong{display:block;font-weight:600;overflow-wrap:anywhere}.oj-preview-treatments small{display:block;color:var(--text-secondary);margin-top:5px}.oj-preview-treatments b{white-space:nowrap;font-weight:600;color:var(--accent)}.oj-preview-treatments>div>span:first-child{min-width:0}.oj-preview-empty{align-items:center;font-size:12px;color:var(--text-secondary);line-height:1.6}.oj-preview-empty>svg{flex-shrink:0}.oj-preview-card .oj-hours{display:flex;align-items:center;justify-content:center;gap:6px;margin:18px 0}.oj-preview-url{font-size:10px;padding:14px 8px;border-top:1px solid var(--border-light);color:var(--text-secondary);overflow-wrap:anywhere}.oj-preview-caption{font-size:11px;line-height:1.6;color:var(--text-secondary);margin:14px 8px 0;text-align:center}.oj-reassurance{display:flex;gap:8px;align-items:flex-start;margin-top:24px;color:var(--text-secondary)}.oj-reassurance>svg{flex-shrink:0;margin-top:2px;color:var(--accent)}.oj-reassurance p{font-size:12px;line-height:1.6;margin:0}.oj-footer{font-size:11px;line-height:1.6;color:var(--text-secondary);margin-top:28px;max-width:480px;text-align:center}.oj-form input:focus-visible,.oj-form select:focus-visible,.oj-form button:focus-visible,.oj-form summary:focus-visible,.oj-preview summary:focus-visible{outline:2px solid var(--accent)!important;outline-offset:3px}.oj-form input[type=checkbox]{width:19px;height:19px;accent-color:var(--accent)}.oj-form input[type=file]{max-width:100%;font:inherit;font-size:13px}.oj-form input::file-selector-button{font:inherit;padding:12px 16px;border:1px solid var(--border);border-radius:10px;color:var(--accent);background:var(--bg-card);cursor:pointer}.oj-disclosure{padding:18px 20px;border:1px solid var(--border-light);background:var(--bg-card);border-radius:18px;margin:12px 0}.oj-disclosure>summary{display:flex;align-items:center;justify-content:space-between;font-size:14px;font-weight:600;cursor:pointer;min-height:44px;gap:10px}.oj-disclosure>summary:after{content:'+';color:var(--accent);font-size:20px;font-weight:400}.oj-disclosure[open]>summary:after{content:'−'}.oj-disclosure p{font-size:13px;line-height:1.65;color:var(--text-secondary)}.oj-disclosure .fl-btn{margin-top:8px}.oj-complete{display:flex;align-items:center;gap:8px;color:var(--accent);font-size:12px;font-weight:600;margin-bottom:12px}.oj-next-note{font-size:12px;line-height:1.6;color:var(--text-secondary);text-align:center;margin:10px 0 20px}
@media(min-width:800px){.oj-preview-details>summary{display:none}}
@media(max-width:799px){.onboarding-journey{max-width:520px;padding:22px 20px 40px}.oj-header{margin-bottom:28px}.oj-header>span:last-child{font-size:11px}.oj-progress{margin-bottom:28px}.oj-layout{display:flex;flex-direction:column;gap:24px}.oj-form,.oj-preview{width:100%;box-sizing:border-box}.oj-preview{position:static;padding:12px 18px;border-radius:18px}.oj-preview-intro,.oj-reassurance{display:none}.oj-preview-details[open] .oj-preview-content{padding:8px 0}.oj-preview-caption{margin-bottom:4px}.oj-footer{margin-top:24px}.oj-form input[type=time]{min-width:0;max-width:88px;box-sizing:border-box}.oj-form input[type=time]::-webkit-calendar-picker-indicator{margin:0;padding:0}.oj-form .mc-onboarding{margin-bottom:10px}}
@media(prefers-reduced-motion:no-preference){.oj-form{animation:oj-enter .25s ease-out}@keyframes oj-enter{from{opacity:.7;transform:translateY(5px)}to{opacity:1;transform:none}}}
`;
