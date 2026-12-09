import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase.js';
import { API_BASE } from '../lib/config.js';
import { dateRange, validDateRange, founderQuery, formatCount, formatMoney, formatDate, downloadCsvText, readFounderJson } from '../lib/founder-dashboard.js';
import Button from '../components/ui/Button.jsx';
import '../styles/founder-dashboard.css';

const SECTIONS = ['Overview', 'Accounts', 'Waitlist', 'Activity', 'Revenue', 'Operations'];
const ACCOUNT_TYPES = { artist: 'Approved artist', pending: 'Awaiting approval', booking_client: 'Booking client', incomplete: 'Unfinished setup', unassigned: 'Other login' };
const ACTIVITY_NOTE = 'Recorded business activity includes automations. It does not measure app opens, time spent or whether an artist was online.';
const known = value => typeof value === 'number' && Number.isFinite(value);
const titleCase = value => value ? String(value).replaceAll('_', ' ') : 'Unknown';

function useSession(supplied) {
  const [state, setState] = useState({ session: null, loading: supplied === undefined });
  useEffect(() => {
    if (supplied !== undefined) return undefined;
    let current = true, eventSeen = false;
    const subscription = supabase?.auth.onAuthStateChange((_event, session) => {
      eventSeen = true;
      if (current) setState({ session, loading: false });
    });
    Promise.resolve(supabase?.auth.getSession()).then(result => {
      if (current && !eventSeen) setState({ session: result?.data?.session || null, loading: false });
    }).catch(() => { if (current) setState({ session: null, loading: false }); });
    return () => { current = false; subscription?.data?.subscription?.unsubscribe(); };
  }, [supplied]);
  return supplied === undefined ? state : { session: supplied, loading: false };
}

function Status({ value, children }) {
  return <span className={`founder-status founder-status--${['available', 'active', 'healthy', 'success', 'succeeded', 'connected', 'last_run_succeeded'].includes(value) ? 'good' : ['critical', 'failed', 'error', 'past_due'].includes(value) ? 'bad' : ['partial', 'warning', 'pending', 'unavailable', 'needs_review', 'not_confirmed', 'running_or_unconfirmed'].includes(value) ? 'warning' : 'neutral'}`}>{children || titleCase(value)}</span>;
}
function Empty({ title, children }) { return <div className="founder-empty"><h3>{title}</h3><p>{children}</p></div>; }
function ErrorState({ error, retry }) { return <div className="founder-error" role="alert"><p>{error}</p><Button variant="secondary" onClick={retry}>Try again</Button></div>; }
function Loading({ label = 'Loading current data' }) { return <div className="founder-loading" role="status"><span className="founder-loading-dot" />{label}…</div>; }
function Panel({ title, eyebrow, action, className = '', children }) {
  return <section className={`founder-panel ${className}`}><header className="founder-panel-heading"><div>{eyebrow && <p className="founder-eyebrow">{eyebrow}</p>}<h2>{title}</h2></div>{action}</header>{children}</section>;
}
function Metric({ label, value, note, previous, onClick, accent = false }) {
  const change = known(value) && known(previous) ? value - previous : null;
  const body = <><span className="founder-metric-label">{label}</span><strong>{typeof value === 'string' ? value : formatCount(value)}</strong><span className="founder-metric-note">{change !== null ? `${change > 0 ? '+' : ''}${formatCount(change)} vs previous period` : note}</span></>;
  return onClick ? <Button variant="quiet" className={`founder-metric ${accent ? 'founder-metric--accent' : ''}`} onClick={onClick}>{body}<span className="founder-metric-arrow" aria-hidden="true">↗</span></Button> : <div className={`founder-metric ${accent ? 'founder-metric--accent' : ''}`}>{body}</div>;
}
function Coverage({ items = [], definitions = [] }) {
  return <details className="founder-coverage"><summary>Sources &amp; definitions</summary><div className="founder-coverage-grid">{items.map(item => <div key={item.key}><h3>{item.label} <Status value={item.status} /></h3><p>{item.detail}</p></div>)}{definitions.map(item => <div key={item.key}><h3>{item.label}</h3><p>{item.description}</p></div>)}{!items.length && !definitions.length && <p>Source coverage is unavailable.</p>}</div></details>;
}

function Trend({ daily = [], initial = 'active_accounts', onDay }) {
  const [metric, setMetric] = useState(initial);
  const id = useId();
  const options = { active_accounts: 'Accounts with recorded activity', signups: 'New artist accounts', appointments_created: 'Bookings created', messages_sent: 'Messages sent', ai_actions: 'AI actions', content_published: 'Content published' };
  const points = daily.filter(row => known(row[metric]));
  const max = Math.max(1, ...points.map(row => row[metric]));
  const total = points.length ? points.reduce((sum, row) => sum + row[metric], 0) : null;
  const width = 700, height = 180, step = daily.length > 1 ? width / (daily.length - 1) : width;
  // Null observations leave gaps. They are not converted into a zero baseline.
  const paths = []; let path = '';
  daily.forEach((row, index) => {
    if (!known(row[metric])) { if (path) paths.push(path); path = ''; return; }
    path += `${path ? ' L' : 'M'}${daily.length === 1 ? width / 2 : index * step},${height - (row[metric] / max) * (height - 20)}`;
  });
  if (path) paths.push(path);
  return <div className="founder-trend">
    <div className="founder-chart-toolbar"><label htmlFor={id}>Show<select id={id} value={metric} onChange={event => setMetric(event.target.value)}>{Object.entries(options).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label><span>{metric === 'active_accounts' ? 'Daily distinct accounts' : `${formatCount(total)} in period`}</span></div>
    {!points.length ? <Empty title="No chart data available">Check source coverage for this period.</Empty> : <figure>
      <div className="founder-chart"><div className="founder-chart-axis"><span>{formatCount(max)}</span><span>0</span></div><svg viewBox={`-4 -6 ${width + 8} ${height + 12}`} role="img" aria-label={`${options[metric]} from ${daily[0]?.date} to ${daily.at(-1)?.date}. Daily figures are available below.`}>
        {[0, 0.5, 1].map(fraction => <line key={fraction} x1="0" x2={width} y1={height * fraction} y2={height * fraction} className="founder-chart-grid" />)}
        {paths.map((d, index) => <path key={index} d={d} className="founder-chart-line" />)}
        {daily.length === 1 && <circle cx={width / 2} cy={height - daily[0][metric] / max * (height - 20)} r="4" className="founder-chart-point" />}
      </svg></div><figcaption><span>{formatDate(daily[0]?.date)}</span><span>{formatDate(daily.at(-1)?.date)}</span></figcaption>
    </figure>}
    {daily.length > 0 && <details className="founder-chart-data"><summary>View daily figures</summary><div className="founder-table-scroll"><table><caption className="founder-sr-only">{options[metric]} by UTC date</caption><thead><tr><th scope="col">Date</th><th scope="col">{options[metric]}</th>{onDay && <th scope="col">Explore</th>}</tr></thead><tbody>{daily.map(row => <tr key={row.date}><th scope="row">{formatDate(row.date)}</th><td>{formatCount(row[metric])}</td>{onDay && <td><Button variant="quiet" onClick={() => onDay(row.date)}>View {row.date}</Button></td>}</tr>)}</tbody></table></div></details>}
  </div>;
}

function IssueList({ issues = [], onAccounts }) {
  return issues.length ? <div className="founder-issues">{issues.map(issue => <article key={issue.key}><div className="founder-issue-heading"><Status value={issue.severity}>{titleCase(issue.severity)}</Status>{known(issue.count) && <span>{formatCount(issue.count)}</span>}</div><h3>{issue.title}</h3><p>{issue.detail}</p>{issue.account_filter && <Button variant="quiet" onClick={() => onAccounts(issue.account_filter)}>View matching accounts <span aria-hidden="true">↗</span></Button>}</article>)}</div> : <p className="founder-subtle">No issues returned for this scope. Check source coverage before treating this as a complete health check.</p>;
}

function SetupCheck({ item, onAccounts }) {
  return <div className="founder-setup-check"><div><span>{item.label}</span><strong>{formatCount(item.count)}<small> / {formatCount(item.denominator)}</small></strong></div><div className="founder-meter" aria-hidden="true"><span style={{ width: known(item.count) && item.denominator > 0 ? `${Math.min(100, item.count / item.denominator * 100)}%` : '0%' }} /></div>{item.filter && <Button variant="quiet" onClick={() => onAccounts(item.filter)}>View approved artists</Button>}</div>;
}

function Definitions({ items, label }) {
  return <details className="founder-inline-definitions"><summary>{label}</summary>{items.map(item => <div key={item.key}><strong>{item.label}</strong><p>{item.description}</p></div>)}</details>;
}

function Overview({ data, onAccounts, onSection, onDay }) {
  const a = data.accounts || {}, revenue = data.revenue || {};
  return <>
    <div className="founder-metrics">
      <Metric label="Approved artists" value={a.approved} note="Current account status" onClick={() => onAccounts('approved')} accent />
      <Metric label="New artist accounts" value={a.new} previous={a.previous_new} note="During this period" />
      <Metric label="Launch waitlist" value={data.waitlist?.active} note="Active email subscribers" onClick={() => onSection('Waitlist')} />
      <Metric label="Florrie subscription MRR" value={formatMoney(revenue.mrr_cents, revenue.currency, { minor: true })} note="Current Stripe subscriptions" onClick={() => onSection('Revenue')} />
    </div>
    <div className="founder-population"><p><strong>{formatCount(a.artists)}</strong> artist accounts</p><Button variant="quiet" onClick={() => onAccounts('pending')}><strong>{formatCount(a.pending_approval)}</strong> awaiting approval</Button><Button variant="quiet" onClick={() => onAccounts('booking_clients')}><strong>{formatCount(a.booking_clients)}</strong> booking logins</Button><Button variant="quiet" onClick={() => onAccounts('incomplete')}><strong>{formatCount(a.incomplete)}</strong> unfinished setups</Button><span>Booking logins are not artist registrations.</span></div>
    <div className="founder-grid">
      <Panel title="A view of activity" eyebrow="Across the selected period" className="founder-span-8" action={<Button variant="quiet" onClick={() => onSection('Activity')}>Explore activity <span aria-hidden="true">↗</span></Button>}><Trend daily={data.daily} onDay={onDay} /><p className="founder-caption">{ACTIVITY_NOTE}</p></Panel>
      <Panel title="Getting started" eyebrow="Current setup" className="founder-span-4"><div className="founder-onboarding">{data.onboarding?.length ? <>{data.onboarding.slice(0, 3).map(item => <SetupCheck key={item.key} item={item} onAccounts={onAccounts} />)}{data.onboarding.length > 3 && <details className="founder-setup-more"><summary>Show {data.onboarding.length - 3} more setup checks</summary><div className="founder-onboarding">{data.onboarding.slice(3).map(item => <SetupCheck key={item.key} item={item} onAccounts={onAccounts} />)}</div></details>}</> : <Empty title="Setup data unavailable">Source coverage lists what we could check.</Empty>}</div></Panel>
      {data.operations?.replySignals?.[0]?.current > 0 && <Panel title="Replies to review" eyebrow="Most frequent pattern" className="founder-span-12"
        action={<Button variant="quiet" onClick={() => onSection('Operations')}>See patterns <span aria-hidden="true">→</span></Button>}>
        <p>{data.operations.replySignals[0].label} · {formatCount(data.operations.replySignals[0].current)} {data.operations.replySignals[0].current === 1 ? 'chat' : 'chats'}</p>
      </Panel>}
      <Panel title="Worth a closer look" eyebrow="Operations" className="founder-span-12" action={<Button variant="quiet" onClick={() => onSection('Operations')}>View operations <span aria-hidden="true">↗</span></Button>}><IssueList issues={data.operations?.issues} onAccounts={onAccounts} /></Panel>
    </div>
  </>;
}

function Activity({ data, onDay }) {
  return <div className="founder-grid">
    <Panel title="Recorded business activity" className="founder-span-12"><p className="founder-caption">{ACTIVITY_NOTE}</p><Trend daily={data.daily} onDay={onDay} /></Panel>
    <Panel title="Feature use" eyebrow="During this period" className="founder-span-7">{data.features?.length ? <><div className="founder-table-scroll"><table><thead><tr><th scope="col">Feature</th><th scope="col">Artist accounts</th><th scope="col">Recorded events</th></tr></thead><tbody>{data.features.map(item => <tr key={item.key}><th scope="row">{item.label}</th><td>{formatCount(item.accounts)}</td><td>{formatCount(item.events)}</td></tr>)}</tbody></table></div><Definitions items={data.features} label="How feature use is counted" /></> : <Empty title="Feature use unavailable">No measured feature data was returned.</Empty>}</Panel>
    <Panel title="Connections" eyebrow="Current status" className="founder-span-5">{data.connections?.length ? <><ul className="founder-connections">{data.connections.map(item => <li key={item.key}><div><strong>{item.label}</strong></div><p><b>{formatCount(item.connected)}</b> / {formatCount(item.eligible)} connected{known(item.attention) && item.attention > 0 && <small>{formatCount(item.attention)} need attention</small>}</p></li>)}</ul><Definitions items={data.connections} label="How connection status is checked" /></> : <Empty title="Connection status unavailable">No connection records were returned.</Empty>}</Panel>
    <Panel title="Recorded activity by artist cohort" className="founder-span-12"><p className="founder-caption">Artists grouped by their salon profile creation week. Each figure shows the share of eligible artists with recorded activity in that week after setup. Automation can contribute.</p>{data.cohorts?.length ? <div className="founder-table-scroll"><table><thead><tr><th scope="col">Profile creation week</th><th scope="col">Accounts</th><th scope="col">Activity periods</th></tr></thead><tbody>{data.cohorts.map(cohort => <tr key={cohort.cohort}><th scope="row">{cohort.cohort}</th><td>{formatCount(cohort.accounts)}</td><td><div className="founder-cohort-cells">{cohort.periods.map(period => <div key={period.period}><span>{typeof period.period === 'number' ? `Week ${period.period}` : period.period}</span><strong>{known(period.percentage) ? `${formatCount(period.percentage)}%` : 'Unknown'}</strong><small>{formatCount(period.active)} / {formatCount(period.eligible)}</small></div>)}</div></td></tr>)}</tbody></table></div> : <Empty title="Cohort data unavailable">We need sufficient recorded activity to calculate these periods.</Empty>}</Panel>
  </div>;
}

function Revenue({ data }) {
  const revenue = data.revenue || {};
  return <div className="founder-grid">
    <Panel title="Florrie subscription revenue" eyebrow="Revenue paid to Florrie" className="founder-span-12" action={<Status value={revenue.status || 'unavailable'} />}>
      <p className="founder-caption">{revenue.source || 'Stripe source unavailable'}{revenue.checked_at ? ` · Checked ${formatDate(revenue.checked_at, { time: true })} UTC` : ''}</p>
      {revenue.reason && <p className="founder-source-note">{revenue.reason}</p>}
      <div className="founder-revenue-metrics"><Metric label="Current MRR" value={formatMoney(revenue.mrr_cents, revenue.currency, { minor: true })} note="Current recurring subscriptions" /><Metric label="Current paid accounts" value={revenue.paid_accounts} note="Stripe subscription status" /><Metric label="Current trial accounts" value={revenue.trial_accounts} note="Stripe subscription status" /></div>
      <div className="founder-revenue-ledger"><div><span>Collected in period</span><strong>{formatMoney(revenue.collected_cents, revenue.currency, { minor: true })}</strong></div><div><span>Refunded in period</span><strong>{formatMoney(revenue.refunded_cents, revenue.currency, { minor: true })}</strong></div><div><span>Net collected in period</span><strong>{formatMoney(revenue.net_collected_cents, revenue.currency, { minor: true })}</strong></div></div>
    </Panel>
    <Panel title="Salons’ recorded transaction volume" eyebrow="Money earned by salon businesses" className="founder-span-12"><p className="founder-caption">These receipts belong to salon businesses. They are separate from Florrie’s subscription revenue.</p>{data.salon_volume?.length ? <div className="founder-table-scroll"><table><thead><tr><th scope="col">Currency</th><th scope="col">Recorded income</th><th scope="col">Refunds</th><th scope="col">Net receipts</th></tr></thead><tbody>{data.salon_volume.map(item => <tr key={item.currency}><th scope="row">{item.currency}<small>{item.description}</small></th><td>{formatMoney(item.recorded_income_cents, item.currency, { minor: true })}</td><td>{formatMoney(item.refund_cents, item.currency, { minor: true })}</td><td>{formatMoney(item.net_cents, item.currency, { minor: true })}</td></tr>)}</tbody></table></div> : <Empty title="Salon transaction volume unavailable">No currency totals were returned. This is not a confirmed zero.</Empty>}</Panel>
  </div>;
}

function Operations({ data, onAccounts }) {
  const operations = data.operations || {};
  return <div className="founder-grid">
    <Panel title="Needs attention" className="founder-span-12"><IssueList issues={operations.issues} onAccounts={onAccounts} /></Panel>
    <Panel title="Where replies need a look" eyebrow="Inbox" className="founder-span-12">
      {operations.replySignals == null ? <p>Reply patterns are unavailable.</p> : operations.replySignals.length ? <>
        <p className="founder-caption">Each row counts chats once per period. A handover means the client replied within a day and Florrie asked the artist to step in. Some handovers are the right call.</p>
        <ul className="founder-queues">{operations.replySignals.map(row => <li key={row.key}>
          <div><h3>{row.label}</h3><p>{row.hint}</p></div>
          <div><strong>{formatCount(row.current)}</strong><p>{formatCount(row.previous)} previously</p></div>
        </li>)}</ul>
      </> : <p>No matching conversations in either period.</p>}
    </Panel>
    <Panel title="Scheduled jobs" eyebrow="Current operational status" className="founder-span-8">{operations.jobs?.length ? <div className="founder-table-scroll"><table><thead><tr><th scope="col">Job</th><th scope="col">Status</th><th scope="col">Last success, UTC</th><th scope="col">Consecutive failures</th></tr></thead><tbody>{operations.jobs.map(job => <tr key={job.key}><th scope="row">{job.label}<small>Last started: {formatDate(job.last_started_at, { time: true })}</small></th><td><Status value={job.status} /></td><td>{formatDate(job.last_success_at, { time: true })}</td><td>{formatCount(job.consecutive_failures)}</td></tr>)}</tbody></table></div> : <Empty title="Job status unavailable">We could not establish the current state of scheduled jobs.</Empty>}</Panel>
    <Panel title="Work queues" className="founder-span-4">{operations.queues?.length ? <ul className="founder-queues">{operations.queues.map(queue => <li key={queue.key}><div><h3>{queue.label}</h3><Status value={queue.status} /></div><strong>{formatCount(queue.count)}</strong><small>Oldest: {formatDate(queue.oldest_at, { time: true })}</small></li>)}</ul> : <Empty title="Queue data unavailable">Source coverage explains which queues we could check.</Empty>}</Panel>
  </div>;
}

function AccountDirectory({ data, loading, error, retry, search, onSearch, status, onStatus, page, onPage, onOpen, request, query, onForbidden }) {
  const items = data?.items || [];
  const [exporting, setExporting] = useState(false), [exportError, setExportError] = useState('');
  const exportVersion = useRef(0), exportScope = `${query}:${search}`, exportController = useRef(null);
  useEffect(() => { exportVersion.current++; exportController.current?.abort(); setExporting(false); setExportError(''); return () => { exportVersion.current++; exportController.current?.abort(); }; }, [exportScope]);
  async function exportAccounts() {
    const version = ++exportVersion.current;
    const controller = new AbortController(); exportController.current = controller;
    setExporting(true); setExportError('');
    try {
      const csv = await request(`/accounts-export?${query}`, controller.signal, 'csv');
      if (version === exportVersion.current) downloadCsvText('florrie-founder-accounts.csv', csv);
    } catch (failure) {
      if (version !== exportVersion.current) return;
      if ([401, 403].includes(failure.status)) onForbidden(failure);
      else setExportError(failure.message);
    } finally { if (version === exportVersion.current) setExporting(false); }
  }
  return <Panel title="Account directory" eyebrow="Artists and other logins" action={<Button variant="secondary" onClick={exportAccounts} disabled={loading || !items.length || exporting}>{exporting ? 'Preparing export…' : 'Export accounts'}</Button>}>
    <p className="founder-caption">Artist accounts appear first. Booking clients and unfinished setups have their own filters.</p>
    {exportError && <p className="founder-source-note" role="alert">{exportError}</p>}
    <div className="founder-directory-controls"><label className="founder-search">Search accounts<input type="search" maxLength={160} value={search} placeholder="Business, owner or email" onChange={event => onSearch(event.target.value)} /></label><label>Account filter<select value={status} onChange={event => onStatus(event.target.value)}><option value="artists">Artist accounts</option><option value="all">All logins</option><option value="booking_clients">Booking clients</option><option value="incomplete">Unfinished setup</option><option value="approved">Approved artists</option><option value="pending">Awaiting approval</option><option value="unassigned">Other logins</option><option value="active">Recorded activity in period</option><option value="inactive">No recorded activity in period</option><option value="trial">Trial subscription</option><option value="past_due">Past-due subscription</option></select></label></div>
    {loading ? <Loading label="Loading accounts" /> : error ? <ErrorState error={error} retry={retry} /> : !items.length ? <Empty title="No accounts match these filters">Try a different search, account filter or internal account setting.</Empty> : <>
      <div className="founder-table-scroll founder-directory-table"><table><caption className="founder-sr-only">Artist accounts and other logins</caption><thead><tr><th scope="col">Account</th><th scope="col">Account type</th><th scope="col">Subscription</th><th scope="col">Recorded activity</th><th scope="col">Joined</th></tr></thead><tbody>{items.map(item => <tr key={item.auth_id}>
        <th scope="row"><Button variant="quiet" className="founder-account-link" onClick={event => onOpen(item.auth_id, event.currentTarget)}>{item.business_name || item.owner_name || item.email || 'Unnamed account'}<span aria-hidden="true">↗</span></Button><span className="founder-account-email">{item.email || 'Email unavailable'}</span>{item.is_internal && <span className="founder-internal">Internal / test</span>}</th>
        <td data-label="Account type">{ACCOUNT_TYPES[item.account_type] || 'Unknown'}</td><td data-label="Subscription"><Status value={item.subscription_status} /><small>{item.plan || 'Plan unknown'}</small></td><td data-label="Recorded activity">{formatDate(item.last_recorded_activity_at)}</td><td data-label="Joined">{formatDate(item.artist_registered_at || item.created_at)}</td>
      </tr>)}</tbody></table></div>
      <div className="founder-pagination"><p>{formatCount((page - 1) * data.limit + 1)}–{formatCount((page - 1) * data.limit + items.length)} of {formatCount(data.total)} accounts</p><div><Button variant="secondary" onClick={() => onPage(page - 1)} disabled={page <= 1}>Previous</Button><span>Page {page}</span><Button variant="secondary" onClick={() => onPage(page + 1)} disabled={page * data.limit >= data.total}>Next</Button></div></div><p className="founder-caption">Export includes all accounts matching these filters, across all pages.</p>
    </>}
  </Panel>;
}

const WAITLIST_STATUSES = { active: 'Subscribed', no_consent: 'Consent not recorded', unsubscribed: 'Unsubscribed' };
function WaitlistDirectory({ request, query, refresh, onForbidden }) {
  const [search, setSearch] = useState(''), [debounced, setDebounced] = useState('');
  const [status, setStatus] = useState('active'), [page, setPage] = useState(1), [reload, setReload] = useState(0);
  const [state, setState] = useState({}), [exporting, setExporting] = useState(false), [exportError, setExportError] = useState('');
  const exportVersion = useRef(0), exportController = useRef(null);
  const filters = `${query}&${founderQuery({ search: debounced, status })}`;
  const key = `${filters}:${page}:${refresh}:${reload}`;
  const data = state.key === key ? state.data : null;
  const busy = state.key !== key || state.loading || search.trim() !== debounced;
  useEffect(() => { const timer = setTimeout(() => setDebounced(search.trim()), 250); return () => clearTimeout(timer); }, [search]);
  useEffect(() => { setPage(1); }, [query]);
  useEffect(() => {
    const controller = new AbortController(); let active = true;
    setState({ key, loading: true });
    request(`/waitlist?${filters}&page=${page}&limit=20`, controller.signal).then(result => {
      if (active) setState({ key, data: result });
    }).catch(error => {
      if (!active) return;
      if ([401,403].includes(error.status)) onForbidden(error);
      else setState({ key, error: error.message });
    });
    return () => { active = false; controller.abort(); };
  }, [request, filters, page, key, onForbidden]);
  useEffect(() => {
    exportVersion.current++; exportController.current?.abort(); setExporting(false); setExportError('');
    return () => { exportVersion.current++; exportController.current?.abort(); };
  }, [filters, search, refresh]);
  async function exportWaitlist() {
    const version = ++exportVersion.current, controller = new AbortController(); exportController.current = controller;
    setExporting(true); setExportError('');
    try {
      const csv = await request(`/waitlist-export?${filters}`, controller.signal, 'csv');
      if (version === exportVersion.current) downloadCsvText('florrie-launch-waitlist.csv', csv);
    } catch (error) {
      if (version !== exportVersion.current) return;
      if ([401,403].includes(error.status)) onForbidden(error); else setExportError(error.message);
    } finally { if (version === exportVersion.current) setExporting(false); }
  }
  return <>
    <div className="founder-metrics founder-waitlist-metrics">
      <Metric label="Active subscribers" value={data?.summary?.active} note="All time · consent recorded" onClick={() => { setStatus('active'); setPage(1); }} accent />
      <Metric label="Joined in period" value={data?.summary?.new} previous={data?.summary?.previous_new} note="During the selected dates" />
      <Metric label="Consent not recorded" value={data?.summary?.no_consent} note="Kept out of the subscriber list" onClick={() => { setStatus('no_consent'); setPage(1); }} />
      <Metric label="Unsubscribed" value={data?.summary?.unsubscribed} note="Kept out of the subscriber list" onClick={() => { setStatus('unsubscribed'); setPage(1); }} />
    </div>
    <Panel title="Launch waitlist" eyebrow="People interested in Florrie" action={<Button variant="secondary" onClick={exportWaitlist} disabled={busy || !data?.items?.length || exporting}>{exporting ? 'Preparing export…' : 'Export list'}</Button>}>
      <p className="founder-caption">All-time launch signups from florrie.ai. Separate from Ellie’s booking clients.</p>
      {exportError && <p role="alert" className="founder-source-note">{exportError}</p>}
      <div className="founder-directory-controls"><label className="founder-search">Search waitlist<input type="search" maxLength={160} value={search} placeholder="Name or email" onChange={event => { setSearch(event.target.value); setPage(1); }} /></label><label>Subscriber filter<select value={status} onChange={event => { setStatus(event.target.value); setPage(1); }}><option value="active">Active subscribers</option><option value="all">All entries</option><option value="no_consent">Consent not recorded</option><option value="unsubscribed">Unsubscribed</option></select></label></div>
      {busy ? <Loading label="Loading waitlist" /> : state.error ? <ErrorState error={state.error} retry={() => setReload(value => value + 1)} /> : !data?.items?.length ? <Empty title="No waitlist entries match">Try a different search or subscriber filter.</Empty> : <>
        <div className="founder-table-scroll founder-directory-table"><table><caption className="founder-sr-only">Florrie launch waitlist</caption><thead><tr><th scope="col">Subscriber</th><th scope="col">Joined</th><th scope="col">Status</th><th scope="col">Source</th></tr></thead><tbody>{data.items.map(item => <tr key={item.id}>
          <th scope="row">{item.name || 'Name not provided'}<span className="founder-account-email">{item.email}</span>{item.is_test && <span className="founder-internal">Test signup</span>}</th>
          <td data-label="Joined">{formatDate(item.signed_up_at)}</td><td data-label="Status"><Status value={item.status}>{WAITLIST_STATUSES[item.status] || 'Unknown'}</Status></td><td data-label="Source">{item.origin === 'legacy' ? 'Earlier waitlist' : item.source === 'landing_page' ? 'florrie.ai' : item.source || 'Unknown'}</td>
        </tr>)}</tbody></table></div>
        <div className="founder-pagination"><p>{formatCount((page - 1) * data.limit + 1)}–{formatCount((page - 1) * data.limit + data.items.length)} of {formatCount(data.total)} entries</p><div><Button variant="secondary" onClick={() => setPage(page - 1)} disabled={page <= 1}>Previous</Button><span>Page {page}</span><Button variant="secondary" onClick={() => setPage(page + 1)} disabled={page * data.limit >= data.total}>Next</Button></div></div>
      </>}
      <p className="founder-caption">Export includes every page matching your filters.{status !== 'active' ? ' This filter includes entries that are not subscribed to marketing emails.' : ''}</p>
    </Panel>
  </>;
}

function AccountDrawer({ authId, request, query, onClose, onForbidden, trigger }) {
  const dialog = useRef(null), [state, setState] = useState({ loading: true }), [reload, setReload] = useState(0);
  const titleId = useId();
  useEffect(() => { dialog.current?.showModal(); return () => { trigger?.focus(); }; }, [trigger]);
  useEffect(() => {
    const controller = new AbortController(); let active = true;
    setState({ loading: true });
    request(`/accounts/${encodeURIComponent(authId)}?${query}`, controller.signal).then(data => { if (active) setState({ data }); }).catch(error => {
      if (!active) return;
      if ([401, 403].includes(error.status)) onForbidden(error);
      else setState({ error: error.status === 404 ? 'This account is no longer available.' : error.message });
    });
    return () => { active = false; controller.abort(); };
  }, [authId, query, request, reload, onForbidden]);
  const data = state.data, account = data?.account;
  return <dialog ref={dialog} className="founder-drawer" aria-labelledby={titleId} onCancel={onClose} onClick={event => { if (event.target === event.currentTarget) onClose(); }}><div className="founder-drawer-inner">
    <header><div><p className="founder-eyebrow">Account details</p><h2 id={titleId}>{account?.business_name || account?.owner_name || 'Account overview'}</h2></div><Button variant="secondary" onClick={onClose} autoFocus aria-label="Close account details">Close</Button></header>
    {state.loading ? <Loading label="Loading account details" /> : state.error ? <ErrorState error={state.error} retry={() => setReload(value => value + 1)} /> : account && <>
      <div className="founder-drawer-identity"><p>{account.email || 'Email unavailable'}</p><div><Status value={account.account_type}>{ACCOUNT_TYPES[account.account_type] || 'Unknown'}</Status>{account.is_internal && <span className="founder-internal">Internal / test</span>}</div></div>
      <dl className="founder-account-facts"><div><dt>Account owner</dt><dd>{account.owner_name || 'Unknown'}</dd></div><div><dt>{account.artist_registered_at ? 'Artist registered' : 'Login created'}</dt><dd>{formatDate(account.artist_registered_at || account.created_at, { time: true })} UTC</dd></div><div><dt>Last authentication sign-in</dt><dd>{formatDate(account.last_sign_in_at, { time: true })}</dd></div><div><dt>Subscription status</dt><dd>{titleCase(account.subscription_status)}</dd></div><div><dt>Plan</dt><dd>{account.plan || 'Unknown'}</dd></div><div><dt>Onboarding</dt><dd>{account.onboarding_complete === true ? 'Complete' : account.onboarding_complete === false ? 'Incomplete' : 'Unknown'}</dd></div></dl>
      <p className="founder-caption">Authentication sign-ins are not a measure of app opens.</p>
      <section><h3>Recorded business activity</h3><p className="founder-caption">{ACTIVITY_NOTE}</p><div className="founder-detail-counts">{Object.entries(account.counts || {}).map(([key, value]) => <div key={key}><span>{key === 'clients' ? 'Current client records' : `${titleCase(key)} in period`}</span><strong>{formatCount(value)}</strong></div>)}</div></section>
      {data.activity?.length > 0 && <ul className="founder-account-activity">{data.activity.map((item, index) => <li key={`${item.key}-${index}`}><span>{item.label}<small>{formatDate(item.at, { time: true })}</small></span><strong>{formatCount(item.count)}</strong></li>)}</ul>}
      {data.connections?.length > 0 && <section><h3>Connections</h3><ul className="founder-connections">{data.connections.map(item => <li key={item.key}><strong>{item.label}</strong><span>{formatCount(item.connected)} connected · {formatCount(item.attention)} need attention</span></li>)}</ul></section>}
      <Coverage items={data.coverage} />
      <p className="founder-caption">Updated {formatDate(data.generated_at, { time: true })} UTC. This view contains account metadata and aggregate counts.</p>
    </>}
  </div></dialog>;
}

export default function FounderDashboard({ session: suppliedSession }) {
  const navigate = useNavigate();
  const { session, loading: sessionLoading } = useSession(suppliedSession);
  const authId = session?.user?.id || '';
  const [access, setAccess] = useState({ state: 'checking', authId: '' }), [accessAttempt, setAccessAttempt] = useState(0);
  const [section, setSection] = useState('Overview'), [range, setRange] = useState(() => dateRange()), [preset, setPreset] = useState('30');
  const [custom, setCustom] = useState(() => dateRange()), [dateError, setDateError] = useState(''), [includeInternal, setIncludeInternal] = useState(false);
  const [refresh, setRefresh] = useState(0), [snapshot, setSnapshot] = useState({}), [directory, setDirectory] = useState({}), [signingOut, setSigningOut] = useState(false);
  const [search, setSearch] = useState(''), [debouncedSearch, setDebouncedSearch] = useState(''), [status, setStatus] = useState('artists'), [page, setPage] = useState(1), [selected, setSelected] = useState(null);
  const request = useCallback((path, signal, responseType) => readFounderJson(path, { auth: supabase?.auth, authId, apiBase: API_BASE, signal, responseType }), [authId]);
  const forbidden = useCallback(error => { setAccess({ state: 'denied', authId, error: error.message }); setSnapshot({}); setDirectory({}); setSelected(null); }, [authId]);
  const allowed = access.state === 'allowed' && access.authId === authId && Boolean(authId);
  const query = founderQuery({ ...range, include_internal: includeInternal });
  const snapshotKey = `${authId}:${query}:${refresh}`;
  const directoryQuery = founderQuery({ ...range, include_internal: includeInternal, search: debouncedSearch, status, page, limit: 20 });
  const directoryKey = `${authId}:${directoryQuery}:${refresh}`;
  const data = allowed && snapshot.key === snapshotKey ? snapshot.data : null;
  const accounts = allowed && directory.key === directoryKey ? directory.data : null;

  useEffect(() => { const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250); return () => clearTimeout(timer); }, [search]);
  useEffect(() => {
    setSelected(null); setSnapshot({}); setDirectory({});
    if (!authId) { setAccess({ state: 'signed-out', authId }); return undefined; }
    const controller = new AbortController(); let active = true;
    setAccess({ state: 'checking', authId });
    request('/access', controller.signal).then(result => {
      if (active) setAccess({ state: result.authorized === true ? 'allowed' : 'denied', authId, viewer: result.viewer });
    }).catch(error => { if (active) setAccess({ state: [401, 403].includes(error.status) ? 'denied' : 'error', authId, error: error.message }); });
    return () => { active = false; controller.abort(); };
  }, [authId, request, accessAttempt]);
  useEffect(() => {
    if (!allowed) return undefined;
    const controller = new AbortController(); let active = true;
    setSnapshot({ key: snapshotKey, loading: true });
    request(`/dashboard?${query}`, controller.signal).then(result => { if (active) setSnapshot({ key: snapshotKey, data: result }); }).catch(error => {
      if (!active) return;
      if ([401, 403].includes(error.status)) forbidden(error);
      else setSnapshot({ key: snapshotKey, error: error.message });
    });
    return () => { active = false; controller.abort(); };
  }, [allowed, request, query, snapshotKey, forbidden]);
  useEffect(() => {
    if (!allowed || section !== 'Accounts') return undefined;
    const controller = new AbortController(); let active = true;
    setDirectory({ key: directoryKey, loading: true });
    request(`/accounts?${directoryQuery}`, controller.signal).then(result => { if (active) setDirectory({ key: directoryKey, data: result }); }).catch(error => {
      if (!active) return;
      if ([401, 403].includes(error.status)) forbidden(error);
      else setDirectory({ key: directoryKey, error: error.message });
    });
    return () => { active = false; controller.abort(); };
  }, [allowed, section, request, directoryQuery, directoryKey, forbidden]);

  function openAccounts(filter = 'artists') {
    const candidate = typeof filter === 'string' ? filter : filter.status;
    setStatus(['all', 'artists', 'approved', 'pending', 'booking_clients', 'incomplete', 'unassigned', 'active', 'inactive', 'trial', 'past_due'].includes(candidate) ? candidate : 'artists');
    setSearch(''); setDebouncedSearch(''); setPage(1); setSection('Accounts');
  }
  function setPeriod(value) {
    setPreset(value); setDateError(''); setPage(1); setSelected(null);
    if (value !== 'custom') { const next = dateRange(Number(value)); setRange(next); setCustom(next); }
  }
  function applyDates(event) {
    event.preventDefault();
    if (!validDateRange(custom.from, custom.to) || custom.from > dateRange(1).to) { setDateError('Choose valid dates in order, starting today or earlier, with no more than 366 days.'); return; }
    setRange(custom); setDateError(''); setPage(1); setSelected(null);
  }
  async function signOut() {
    setSigningOut(true); setSnapshot({}); setDirectory({}); setSelected(null); setAccess({ state: 'denied', authId, error: 'Signing out…' });
    try {
      const result = await supabase.auth.signOut();
      if (result?.error) throw result.error;
      navigate('/founder/login', { replace: true });
    } catch { setAccess({ state: 'denied', authId, error: 'Could not sign out. Try again.' }); }
    finally { setSigningOut(false); }
  }
  const onDay = date => { setRange({ from: date, to: date }); setCustom({ from: date, to: date }); setPreset('custom'); openAccounts('active'); };
  const currentStamp = section === 'Accounts' ? accounts?.generated_at : data?.generated_at;
  const titles = { Overview: 'A clear view of Florrie.', Accounts: 'The people behind the accounts.', Waitlist: 'Ready for Florrie.', Activity: 'What’s happening in Florrie.', Revenue: 'The business in numbers.', Operations: 'Keep the essentials in view.' };

  if (sessionLoading || (authId && (access.authId !== authId || access.state === 'checking'))) return <div className="founder-shell founder-gate"><p className="founder-wordmark">florrie.</p><Loading label="Checking founder access" /></div>;
  if (!allowed) return <div className="founder-shell founder-gate"><p className="founder-wordmark">florrie.</p><p className="founder-eyebrow">Private founder workspace</p><h1>{!authId ? 'Sign in to continue.' : access.state === 'error' ? 'Access check unavailable.' : 'Founder access required.'}</h1><p>{access.error || (!authId ? 'Use your authorised Florrie account to open this workspace.' : 'This account does not have permission to view founder data.')}</p>{access.state === 'error' && <Button onClick={() => setAccessAttempt(value => value + 1)}>Try again</Button>}{authId ? <Button variant="secondary" onClick={signOut} disabled={signingOut}>{signingOut ? 'Signing out…' : 'Switch account'}</Button> : <Link className="founder-text-link" to="/founder/login">Sign in</Link>}</div>;

  return <div className="founder-shell">
    <aside className="founder-sidebar"><div><Link to="/founder" className="founder-wordmark">florrie.</Link><p className="founder-eyebrow">Founder workspace</p></div><nav aria-label="Founder sections">{SECTIONS.map((name, index) => <Button key={name} variant="quiet" aria-current={section === name ? 'page' : undefined} onClick={() => setSection(name)}><span aria-hidden="true">0{index + 1}</span>{name}</Button>)}</nav><div className="founder-sidebar-footer"><p>Private access</p><span>{access.viewer?.email || session.user?.email || 'Authorised founder'}</span><Link to="/today">Open Florrie <span aria-hidden="true">↗</span></Link></div></aside>
    <main className="founder-main" id="founder-main"><header className="founder-heading"><div><p className="founder-eyebrow">{section}</p><h1>{titles[section]}</h1></div><div className="founder-refresh"><span>{currentStamp ? `Updated ${formatDate(currentStamp, { time: true })} UTC` : 'Awaiting current data'}</span><Button variant="secondary" onClick={() => setRefresh(value => value + 1)} disabled={snapshot.loading || (section === 'Accounts' && directory.loading)}>Refresh</Button></div></header>
      <div className="founder-filter-bar"><div className="founder-date-options" role="group" aria-label="Reporting period">{[['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['custom', 'Custom']].map(([value, label]) => <Button key={value} variant="quiet" aria-pressed={preset === value} onClick={() => setPeriod(value)}>{label}</Button>)}</div><label className="founder-toggle"><input type="checkbox" checked={includeInternal} onChange={event => { setIncludeInternal(event.target.checked); setPage(1); setSelected(null); }} /><span>Include internal &amp; test accounts</span></label></div>
      {preset === 'custom' && <form className="founder-custom-dates" onSubmit={applyDates}><label>From<input type="date" value={custom.from} onChange={event => setCustom(value => ({ ...value, from: event.target.value }))} /></label><label>To<input type="date" value={custom.to} onChange={event => setCustom(value => ({ ...value, to: event.target.value }))} /></label><Button type="submit" variant="secondary">Apply dates</Button>{dateError && <p role="alert">{dateError}</p>}</form>}
      <p className="founder-period-note">{formatDate(range.from)}–{formatDate(range.to)} · UTC{data?.scope?.note ? ` · ${data.scope.note}` : includeInternal ? ' · Internal accounts included' : ' · Internal accounts excluded'}<span>The period end is capped at the current check. Comparisons use the same elapsed time.</span></p>
      {section === 'Waitlist' ? <WaitlistDirectory key={authId} request={request} query={query} refresh={refresh} onForbidden={forbidden} /> : section === 'Accounts' ? <AccountDirectory data={accounts} loading={directory.key !== directoryKey || directory.loading || search.trim() !== debouncedSearch} error={directory.key === directoryKey ? directory.error : null} retry={() => setRefresh(value => value + 1)} search={search} onSearch={value => { setSearch(value); setPage(1); }} status={status} onStatus={value => { setStatus(value); setPage(1); }} page={page} onPage={setPage} onOpen={(id, trigger) => setSelected({ id, trigger })} request={request} query={founderQuery({ ...range, include_internal: includeInternal, search: debouncedSearch, status })} onForbidden={forbidden} /> : snapshot.key !== snapshotKey || snapshot.loading ? <Loading /> : snapshot.error ? <ErrorState error={snapshot.error} retry={() => setRefresh(value => value + 1)} /> : data ? <>
        {section === 'Overview' && <Overview data={data} onAccounts={openAccounts} onSection={setSection} onDay={onDay} />}
        {section === 'Activity' && <Activity data={data} onDay={onDay} />}
        {section === 'Revenue' && <Revenue data={data} />}
        {section === 'Operations' && <Operations data={data} onAccounts={openAccounts} />}
      </> : <Empty title="No dashboard data returned">Refresh to try again.</Empty>}
      {data && <Coverage items={data.coverage} definitions={data.definitions} />}
      <footer className="founder-footer"><span>Florrie founder workspace</span><p>Private account and waitlist data. No client messages.</p><Button variant="quiet" onClick={signOut}>Sign out</Button></footer>
    </main>
    {selected && <AccountDrawer key={`${authId}:${selected.id}`} authId={selected.id} request={request} query={query} onClose={() => setSelected(null)} onForbidden={forbidden} trigger={selected.trigger} />}
  </div>;
}
