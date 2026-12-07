import { useNavigate } from 'react-router-dom';
import { appointmentPath, needsTestRecord, recordPath, visitTime } from '../lib/brief-care.js';
import { PATCH_TEST_LEAD_HOURS } from '../lib/patch-test-policy.js';
import Icon from './ui/Icon.jsx';

const date = (value) =>
  new Date(value.slice(0, 10) + 'T12:00Z').toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

function Choice({ icon, children, hint, onClick, disabled }) {
  return (
    <button type="button" className="vc-choice" onClick={onClick} disabled={disabled}>
      <Icon name={icon} size={20} />
      <span className="vc-label">
        <strong>{children}</strong>
        {hint && <small>{hint}</small>}
      </span>
      <Icon name="chevron-right" size={16} />
    </button>
  );
}

export function VisitFacts({ row }) {
  return (
    <>
      {row.tests?.map((t) => (
        <p key={t.id}>
          <strong>{t.name}</strong> ·{' '}
          {t.date ? date(t.date) + (t.result ? ' · ' + t.result : '') : 'No earlier result shown'}
        </p>
      ))}
      {row.forms?.map((f, i) => (
        <p key={i}>
          {f.name} · {f.review ? 'Read answers' : f.status === 'received' ? 'Received' : 'Awaiting answers'}
        </p>
      ))}
      {row.phone && <small>{row.phone}</small>}
    </>
  );
}

// Always use the refreshed preview for decisions. A visit can move, be
// cancelled, receive answers or become too close while Today is on screen.
export default function VisitCheck({ row, step, setStep, busy, editor, recorder }) {
  const go = useNavigate();
  const inbox = '/inbox?client=' + encodeURIComponent(row.client);
  const tests = '/patch-tests?clientId=' + encodeURIComponent(row.client);
  const flagged = row.forms?.filter((f) => f.review) || [];
  const reviewTest = row.reviewTest || row.patch === 'review';
  const need = needsTestRecord(row);
  const timing = row.patch === 'timing_review' || (need && row.canArrange === false);
  const waiting = row.patch === 'waiting' || row.patch === 'booked';
  const pending = row.forms?.filter((f) => f.status === 'pending').length || 0;
  const first = row.name?.split(' ')[0] || 'the client';
  const openVisit = () => go(appointmentPath(row));
  const openRecord = (f) => go(recordPath(row, f));
  const openInbox = () => go(inbox);
  const ask = () =>
    go(inbox, {
      state: {
        preparedDraft: {
          clientId: row.client,
          text:
            'Hi, I’m checking the patch test for your appointment on ' +
            visitTime(row.when) +
            '. If you’ve already had one with us for this treatment, could you let me know when?',
        },
      },
    });
  const arrange = () => go(inbox, { state: { patchDraft: { clientId: row.client, appointment: row.id } } });
  const choice = (icon, text, click, key = text, hint) => (
    <Choice key={key} hint={hint} icon={icon} disabled={busy} onClick={click}>
      {text}
    </Choice>
  );
  const focus = () => {
    if (row.outcome)
      return (
        <p className="vc-note" role="status">
          {row.outcome}
        </p>
      );
    if (!row.when)
      return (
        <>
          <p role="status">{row.reason || 'Reopen the brief to check this visit.'}</p>
          {choice('calendar', 'Open diary', openVisit)}
        </>
      );
    if (reviewTest || flagged.length)
      return (
        <>
          <h3>Before treatment</h3>
          {reviewTest && (
            <>
              <p>Check the recorded test result with the client before going ahead.</p>
              {choice('shield', 'Review patch tests', () => go(tests))}
            </>
          )}
          {flagged.length > 0 && <p>Some answers need your review.</p>}
          {flagged.map((f, i) => choice('file', 'Read ' + f.name, () => openRecord(f), i))}
        </>
      );
    if (need)
      return (
        <>
          <h3>Has {first} had a patch test?</h3>
          <p>
            {timing
              ? 'This visit is within ' +
                PATCH_TEST_LEAD_HOURS +
                ' hours. If there’s no valid earlier test, agree a later time with ' +
                first +
                '.'
              : pending
                ? 'Florrie can’t confirm a current test. Check this before sending a form reminder.'
                : 'Florrie can’t find a current test for this visit.'}
          </p>
          {row.tests
            .filter((t) => t.date)
            .map((t) => (
              <p className="vc-last" key={t.id}>
                Last record · {t.name} · {date(t.date)}
                {t.result ? ' · ' + t.result : ''}
              </p>
            ))}
          {row.reason && !timing && <p className="vc-note">{row.reason}</p>}
          <div className="vc-options">
            {choice('shield', 'Add an earlier result', () => setStep('record'))}
            {timing
              ? choice('calendar', 'Open appointment', openVisit)
              : row.approval
                ? choice(
                    'mail',
                    'Ask ' + first + ' by email',
                    () => setStep('email'),
                    'ask',
                    'Edit the message before sending',
                  )
                : choice('message', 'Check conversation', openInbox)}
          </div>
        </>
      );
    if (waiting)
      return (
        <>
          <h3>{row.patch === 'booked' ? 'Patch test booked' : 'Wait for the test period to end'}</h3>
          <p>
            {row.readyAt && row.patch === 'waiting'
              ? 'Check again after ' +
                new Date(row.readyAt).toLocaleString('en-GB', {
                  timeZone: row.zone,
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }) +
                '.'
              : row.reason}
          </p>
        </>
      );
    if (timing)
      return (
        <>
          <h3>Check the gap before treatment</h3>
          <p>{row.reason}</p>
          {choice('calendar', 'Open appointment', openVisit)}
        </>
      );
    if (row.approval)
      return (
        <>
          <h3>{pending > 1 ? 'Waiting for forms' : 'Waiting for a form'}</h3>
          <p>
            {first} can finish {pending > 1 ? 'these forms' : 'the form'} from the booking link.
          </p>
          {pending > 0 && (
            <p className="vc-last">
              {row.forms
                .filter((f) => f.status === 'pending')
                .map((f) => f.name)
                .join(' · ')}
            </p>
          )}
          {choice('mail', 'Review reminder', () => setStep('email'))}
        </>
      );
    return (
      <>
        <p className="vc-note">{row.reason || 'Open the record to check this visit.'}</p>
        {row.purpose === 'form'
          ? choice('message', 'Check conversation', openInbox)
          : choice('file', 'View client record', () => openRecord())}
      </>
    );
  };
  return (
    <section className="br-recipient vc">
      {row.when && (
        <div className="vc-visit">
          {step !== 'visit' && <strong>{row.name}</strong>}
          <strong>{row.service || 'Appointment'}</strong>
          <span>{visitTime(row.when)}</span>
        </div>
      )}
      {step === 'record' ? (
        recorder
      ) : step === 'email' && !row.outcome ? (
        editor
      ) : (
        <>
          {focus()}
          {row.confirmation && !timing && !row.outcome && (
            <div className="vc-confirm">
              <p>No confirmation is recorded.</p>
              {choice('calendar', 'Check confirmation', openVisit)}
            </div>
          )}
          {row.when && (
            <details className="vc-details">
              <summary>
                Visit details <Icon name="chevron-down" size={16} />
              </summary>
              <VisitFacts row={row} />
              <div className="br-links">
                {need && !row.outcome && (
                  <>
                    <button type="button" disabled={busy} onClick={ask}>
                      Draft a question in Inbox
                    </button>
                    {row.canArrange && (
                      <button type="button" disabled={busy} onClick={arrange}>
                        Draft a test booking link
                      </button>
                    )}
                  </>
                )}
                {(!timing || reviewTest || flagged.length > 0 || row.outcome) && (
                  <button type="button" disabled={busy} onClick={openVisit}>
                    Open appointment
                  </button>
                )}
                <button type="button" disabled={busy} onClick={openInbox}>
                  Open conversation
                </button>
                <button type="button" disabled={busy} onClick={() => go(tests)}>
                  Patch tests
                </button>
                <button type="button" disabled={busy} onClick={() => openRecord()}>
                  Full record
                </button>
              </div>
            </details>
          )}
        </>
      )}
    </section>
  );
}
