import { useEffect, useState, useRef } from 'react';
import {
  getHealth,
  getStatus,
  fmtUptime,
  fmtBytes,
  requestPair,
  getSessionId,
  clearAuth,
  logoutBot,
  reconnectBot,
  restartBot,
} from '../lib/api.js';
import { useToast } from '../App.jsx';
import {
  Btn,
  Card,
  ErrorBox,
  ErrorState,
  Input,
  Textarea,
  Loading,
  PageHeader,
  ProgressBar,
  SectionLabel,
  Spinner,
  cx,
} from '../components/ui.jsx';

const toneFor = (pct) => (pct >= 90 ? 'danger' : pct >= 70 ? 'warning' : null);
const TEXT = { danger: 'text-danger', warning: 'text-warning' };
const FILL = { danger: 'bg-danger', warning: 'bg-warning' };

function HealthCard({ label, value, sub, pct }) {
  const tone = pct === undefined ? null : toneFor(pct);
  return (
    <div className='bg-s1 border border-line rounded-[14px] p-[18px]'>
      <p className='text-[0.7rem] text-muted uppercase tracking-wider font-semibold mb-1.5'>
        {label}
      </p>
      <p className={cx('text-2xl font-bold leading-none', tone && TEXT[tone])}>{value}</p>
      {sub && <p className='text-[0.73rem] text-muted mt-1'>{sub}</p>}
      {pct !== undefined && (
        <ProgressBar pct={pct} tone={tone ? FILL[tone] : 'bg-accent'} className='mt-2.5' />
      )}
    </div>
  );
}

const HealthGrid = ({ children, className }) => (
  <div className={cx('grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3', className)}>
    {children}
  </div>
);

const Divider = () => <div className='h-px bg-line' />;

function ActionRow({ title, children, action }) {
  return (
    <div className='flex flex-wrap items-start justify-between gap-4'>
      <div className='flex-1 min-w-0'>
        <p className='text-[0.88rem] font-semibold mb-1'>{title}</p>
        {children}
      </div>
      {action}
    </div>
  );
}

const Hint = ({ children }) => (
  <p className='text-[0.76rem] text-muted leading-relaxed'>{children}</p>
);

/* ── confirm-button pattern ────────────────────────────────────────────────── */
function DangerAction({
  label,
  confirmLabel,
  description,
  warning,
  loadingLabel,
  onConfirm,
  disabled,
}) {
  const [confirm, setConfirm] = useState(false);
  const [loading, setLoading] = useState(false);
  const timer = useRef(null);

  // auto-cancel confirm after 8 s
  useEffect(() => {
    if (confirm) {
      timer.current = setTimeout(() => setConfirm(false), 8000);
    }
    return () => clearTimeout(timer.current);
  }, [confirm]);

  async function handle() {
    if (!confirm) {
      setConfirm(true);
      return;
    }
    setLoading(true);
    try {
      await onConfirm();
    } finally {
      setLoading(false);
      setConfirm(false);
    }
  }

  return (
    <ActionRow
      title={label}
      action={
        <div className='flex flex-col gap-1.5 shrink-0'>
          <Btn
            variant='danger'
            onClick={handle}
            disabled={loading || disabled}
            className='min-w-[148px]'
          >
            {loading ? (
              <>
                <Spinner size='size-3.5' />
                {loadingLabel || 'Working…'}
              </>
            ) : confirm ? (
              `⚠️ ${confirmLabel || 'Confirm'}`
            ) : (
              label
            )}
          </Btn>
          {confirm && (
            <Btn variant='ghost' onClick={() => setConfirm(false)} className='text-xs'>
              Cancel
            </Btn>
          )}
        </div>
      }
    >
      <Hint>{description}</Hint>
      {confirm && (
        <p className='text-[0.73rem] text-warning mt-1.5'>
          ⚠️ {warning || 'Click again to confirm.'}
        </p>
      )}
    </ActionRow>
  );
}

/* ══════════════════════════════════════════════════════════════════════════════
   Health page
══════════════════════════════════════════════════════════════════════════════ */
export default function Health() {
  const toast = useToast();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);

  // Pairing code
  const [phone, setPhone] = useState('');
  const [pairLoading, setPairLoading] = useState(false);
  const [pairCode, setPairCode] = useState('');
  const [pairErr, setPairErr] = useState('');

  // Session ID export
  const [sessionId, setSessionId] = useState('');
  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionErr, setSessionErr] = useState('');
  const [sessionKeyCount, setSessionKeyCount] = useState(0);

  // Session store from /api/status: 'mongodb' or 'file'. Export needs
  // MongoDB, so on a file store bot the Get Session ID button is disabled.
  const [store, setStore] = useState(null);

  // Reconnect state — show a live "waiting for QR" hint while reconnecting
  const [reconnecting, setReconnecting] = useState(false);

  function load() {
    getHealth()
      .then((d) => {
        setData(d);
        setError('');
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
    // The store is extra info only: a failure here never breaks the page.
    getStatus()
      .then((s) => setStore(s?.db?.store || null))
      .catch(() => {});
  }

  useEffect(() => {
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  /* ── actions ─────────────────────────────────────────────────────────────── */

  async function handleReconnect() {
    setReconnecting(true);
    try {
      await reconnectBot();
      toast('Reconnecting… a new QR code is on its way to the bot page.');
      // Give the socket 15 s to boot, then refresh health
      setTimeout(() => {
        load();
        setReconnecting(false);
      }, 15_000);
    } catch (err) {
      toast(err.message, false);
      setReconnecting(false);
    }
  }

  async function handleRestart() {
    toast('Process restarting — page will be unavailable for a few seconds.');
    try {
      await restartBot();
    } catch {}
    // Poll until the server comes back
    const interval = setInterval(async () => {
      try {
        const r = await fetch('/api/status');
        if (r.ok) {
          clearInterval(interval);
          window.location.reload();
        }
      } catch {}
    }, 1500);
  }

  async function handleLogout() {
    try {
      const r = await logoutBot();
      toast(
        `Bot logged out and session cleared (${r.deleted ?? 0} records removed). Click Reconnect, then pair again.`,
      );
      load();
    } catch (err) {
      toast(err.message, false);
    }
  }

  async function handleClearAuth() {
    try {
      const r = await clearAuth();
      toast(`Auth cleared (${r.deleted} records removed). Click Reconnect, then pair again.`);
      load();
    } catch (err) {
      toast(err.message, false);
    }
  }

  async function handlePair() {
    if (!phone.trim()) return setPairErr('Enter your phone number with country code.');
    setPairErr('');
    setPairCode('');
    setPairLoading(true);
    try {
      const r = await requestPair(phone.trim());
      setPairCode(r.code);
      toast('Pairing code ready!');
    } catch (err) {
      setPairErr(err.message);
    } finally {
      setPairLoading(false);
    }
  }

  async function handleGetSessionId() {
    setSessionErr('');
    setSessionId('');
    setSessionLoading(true);
    try {
      const r = await getSessionId();
      setSessionId(r.sessionId);
      setSessionKeyCount(r.keyCount || 0);
      toast('Session ID ready. Copy it now and keep it private.');
    } catch (err) {
      setSessionErr(err.message);
    } finally {
      setSessionLoading(false);
    }
  }

  function downloadSessionId() {
    const blob = new Blob([sessionId], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'alphabolt-session.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  if (loading) return <Loading />;
  if (error) return <ErrorState>{error}</ErrorState>;
  if (!data) return null;

  const { memory, uptime, connected, registered, nodeVersion, pid, platform } = data;
  // Bun can report heapTotal < heapUsed, so clamp to keep the ratio sane
  const heapPct = Math.min(100, Math.round((memory.heapUsed / memory.heapTotal) * 100));
  const heapTone = toneFor(heapPct);

  // Plain-English connection status, mapped from the real bot state the
  // backend reports (connected + registered booleans). No raw codes.
  // - connected: live WhatsApp link.
  // - registered but not connected: a session exists, the link is down.
  // - not registered: no session at all, the bot needs pairing.
  const connectionStatus = !registered
    ? {
        label: 'Needs pairing',
        detail:
          'No WhatsApp session. Pair below with a code, or scan the QR code on the bot page.',
        tone: 'text-danger',
        dot: 'bg-danger',
      }
    : !connected
      ? {
          label: 'Not connected',
          detail:
            'The bot has a session but lost its WhatsApp link. Try Reconnect below.',
          tone: 'text-warning',
          dot: 'bg-warning',
        }
      : {
          label: 'Connected to WhatsApp',
          detail: 'The bot is logged in and receiving messages.',
          tone: 'text-success',
          dot: 'bg-success animate-glow',
        };

  return (
    <div>
      <PageHeader title='Bot Health' sub='Process stats · auto-refreshes every 10 s'>
        <span className={cx('flex items-center gap-[7px] text-[0.82rem]', connectionStatus.tone)}>
          <span className={cx('size-1.5 rounded-full', connectionStatus.dot)} />
          {connectionStatus.label}
        </span>
      </PageHeader>

      {/* ── Connection status, plain English ────────────────────────────────── */}
      <Card className='mb-3.5'>
        <p className='text-[0.88rem] font-semibold'>{connectionStatus.label}</p>
        <p className='text-[0.8rem] text-muted leading-relaxed mt-1'>
          {connectionStatus.detail}
        </p>
        {!registered && (
          <p className='text-[0.8rem] text-muted leading-relaxed mt-1'>
            Steps: click <strong className='text-soft'>Reconnect</strong> below for a fresh
            socket, then use <strong className='text-soft'>Login with Phone Number</strong> to
            get a pairing code, or scan the new QR code on the{' '}
            <a href='/' target='_blank' className='underline'>
              bot page
            </a>
            . Once paired, Get Session ID works again.
          </p>
        )}
      </Card>

      {/* ── Memory ──────────────────────────────────────────────────────────── */}
      <SectionLabel className='mt-0'>Memory</SectionLabel>
      <HealthGrid className='mb-3.5'>
        <HealthCard label='Heap Used' value={fmtBytes(memory.heapUsed)} pct={heapPct} />
        <HealthCard label='Heap Total' value={fmtBytes(memory.heapTotal)} />
        <HealthCard label='RSS' value={fmtBytes(memory.rss)} sub='Resident set size' />
        <HealthCard label='External' value={fmtBytes(memory.external)} />
      </HealthGrid>
      <Card className='mb-1'>
        <div className='flex justify-between mb-2.5'>
          <span className='text-[0.82rem] font-semibold'>Heap Utilization</span>
          <span className={cx('text-[0.82rem]', heapTone ? TEXT[heapTone] : 'text-success')}>
            {heapPct}%
          </span>
        </div>
        <ProgressBar pct={heapPct} tone={heapTone ? FILL[heapTone] : 'bg-accent'} className='h-2' />
        <div className='flex justify-between mt-1.5 text-[0.7rem] text-muted'>
          <span>{fmtBytes(memory.heapUsed)} used</span>
          <span>{fmtBytes(memory.heapTotal)} total</span>
        </div>
      </Card>

      {/* ── Process ─────────────────────────────────────────────────────────── */}
      <SectionLabel>Process</SectionLabel>
      <HealthGrid className='mb-1'>
        <HealthCard label='Uptime' value={fmtUptime(uptime + tick)} sub='Since last restart' />
        <HealthCard label='PID' value={pid} />
        <HealthCard label='Node.js' value={nodeVersion} />
        <HealthCard label='Platform' value={platform} />
      </HealthGrid>

      {/* ── Commands ──────────────────────────────────────────────────────── */}
      {data.commandCounts && (
        <>
          <SectionLabel>Commands</SectionLabel>
          <HealthGrid className='mb-1'>
            <HealthCard
              label='Command files'
              value={data.commandCounts.files ?? 'Unknown'}
              sub='Registered command files, plugins included'
            />
            <HealthCard
              label='Command names'
              value={data.commandCounts.keys ?? 'Unknown'}
              sub='Total registered command names'
            />
            {data.commandCounts.byBucket &&
              Object.entries(data.commandCounts.byBucket).map(([bucket, count]) => (
                <HealthCard
                  key={bucket}
                  label={bucket.charAt(0).toUpperCase() + bucket.slice(1)}
                  value={count ?? 'Unknown'}
                  sub='Commands in this group'
                />
              ))}
          </HealthGrid>
        </>
      )}

      {/* ── Recent errors ─────────────────────────────────────────────────── */}
      {Array.isArray(data.recentErrors) && (
        <>
          <SectionLabel>Recent Errors</SectionLabel>
          <Card className='mb-1'>
            {data.recentErrors.length === 0 ? (
              <p className='text-[0.82rem] text-muted'>No recent errors.</p>
            ) : (
              <ul className='flex flex-col gap-2'>
                {data.recentErrors.map((e, i) => (
                  <li
                    key={`${e.ts || ''}-${i}`}
                    className='text-[0.78rem] leading-relaxed break-words'
                  >
                    {e.ts && (
                      <span className='text-muted font-mono text-[0.7rem] mr-2'>
                        {new Date(e.ts).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    )}
                    {e.message}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}

      {/* ── Connection Management ───────────────────────────────────────────── */}
      <SectionLabel>Connection Management</SectionLabel>
      <Card className='flex flex-col gap-5'>
        {/* 1. Reconnect */}
        <ActionRow
          title='🔄 Reconnect Bot'
          action={
            <Btn
              onClick={handleReconnect}
              disabled={reconnecting}
              className='shrink-0 min-w-[148px]'
            >
              {reconnecting ? (
                <>
                  <Spinner size='size-3.5' />
                  Reconnecting…
                </>
              ) : (
                '🔄 Reconnect'
              )}
            </Btn>
          }
        >
          <Hint>
            Creates a fresh WhatsApp socket{' '}
            <strong className='text-soft'>without restarting the process</strong>. Use this after
            Logout or Clear Auth — the bot will generate a new QR code on the main page.
          </Hint>
          {reconnecting && (
            <p className='flex items-center gap-1.5 text-[0.73rem] text-accent mt-2'>
              <Spinner size='size-3' />
              Reconnecting… visit the{' '}
              <a href='/' target='_blank' className='underline'>
                bot page
              </a>{' '}
              to scan the new QR code.
            </p>
          )}
        </ActionRow>

        <Divider />

        {/* 2. Pairing code */}
        <div>
          <p className='text-[0.88rem] font-semibold mb-1'>📱 Login with Phone Number</p>
          <Hint>
            After reconnecting (no credentials), use this to get a pairing code instead of scanning
            QR.
          </Hint>
          {!registered && (
            <p className='text-[0.8rem] text-warning leading-relaxed mt-1.5'>
              The bot needs pairing right now. Enter the phone number below to get a code.
            </p>
          )}
          <div className='flex flex-wrap gap-2 mt-2.5'>
            <Input
              type='tel'
              placeholder='e.g. 919876543210'
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                setPairErr('');
                setPairCode('');
              }}
              className='font-mono max-w-[220px]'
            />
            <Btn onClick={handlePair} disabled={pairLoading || !phone.trim()}>
              {pairLoading ? (
                <>
                  <Spinner size='size-3.5' />
                  Requesting…
                </>
              ) : (
                'Get Pairing Code'
              )}
            </Btn>
          </div>
          {pairErr && <ErrorBox className='mt-2.5'>{pairErr}</ErrorBox>}
          {pairCode && (
            <div className='flex flex-wrap items-center justify-between gap-3 mt-2.5 px-[18px] py-3.5 bg-accent/10 border border-accent/30 rounded-[10px]'>
              <div>
                <p className='text-[0.67rem] text-accent font-bold uppercase tracking-widest mb-1'>
                  Pairing Code
                </p>
                <p className='text-[1.9rem] font-extrabold tracking-[0.2em] font-mono leading-none'>
                  {pairCode}
                </p>
                <p className='text-[0.7rem] text-muted mt-1.5'>
                  WhatsApp → Linked Devices → Link a Device → Link with phone number
                </p>
              </div>
              <Btn
                variant='ghost'
                onClick={() => {
                  navigator.clipboard.writeText(pairCode);
                  toast('Copied!');
                }}
              >
                Copy
              </Btn>
            </div>
          )}
        </div>

        <Divider />

        {/* 3. Session ID export */}
        <div>
          <p className='text-[0.88rem] font-semibold mb-1'>🔑 Session Pairing: Get Session ID</p>
          <Hint>
            Builds the session ID string from the live session in the database, so you can paste
            it into another deploy as SESSION_ID. Read-only: it does not change, clear or re-pair
            this bot.
          </Hint>
          {store === 'file' && (
            <p className='text-[0.8rem] text-warning leading-relaxed mt-1.5'>
              Session export needs MongoDB. This bot stores its session in files, so use a
              session backup on the Session page instead.
            </p>
          )}
          {!registered && (
            <p className='text-[0.8rem] text-warning leading-relaxed mt-1.5'>
              No session to export yet. Pair the bot first, then this button works.
            </p>
          )}
          <div className='flex flex-wrap gap-2 mt-2.5'>
            <Btn
              onClick={handleGetSessionId}
              disabled={sessionLoading || !registered || store === 'file'}
            >
              {sessionLoading ? (
                <>
                  <Spinner size='size-3.5' />
                  Building…
                </>
              ) : (
                'Get Session ID'
              )}
            </Btn>
          </div>
          {sessionErr && <ErrorBox className='mt-2.5'>{sessionErr}</ErrorBox>}
          {sessionId && (
            <div className='mt-2.5'>
              <Textarea readOnly value={sessionId} rows={4} className='font-mono text-xs' />
              <div className='flex flex-wrap gap-2 mt-2'>
                <Btn
                  variant='ghost'
                  onClick={() => {
                    navigator.clipboard.writeText(sessionId);
                    toast('Copied!');
                  }}
                >
                  Copy
                </Btn>
                <Btn variant='ghost' onClick={downloadSessionId}>
                  Download session.txt
                </Btn>
              </div>
              <p className='text-[0.7rem] text-muted mt-2'>
                {sessionKeyCount} keys packed. Treat this like a password. Never share it. Anyone
                holding it can act as this WhatsApp number.
              </p>
            </div>
          )}
        </div>

        <Divider />

        {/* 4. Logout bot */}
        <DangerAction
          label='Logout Bot'
          confirmLabel='Confirm Logout'
          loadingLabel='Logging out…'
          description='Logs the bot out of WhatsApp and clears the saved session. The bot will need a fresh pairing before it can connect again. Use Reconnect plus a pairing code or QR afterwards.'
          warning='This disconnects the bot from WhatsApp immediately and clears the saved session.'
          disabled={!connected}
          onConfirm={handleLogout}
        />

        <Divider />

        {/* 5. Clear auth */}
        <DangerAction
          label='Clear Auth Database'
          confirmLabel='Confirm Clear'
          loadingLabel='Clearing…'
          description="Deletes all session credentials from MongoDB. Use when the bot is stuck and won't reconnect. After clearing, click Reconnect to start fresh."
          warning='This permanently deletes session data from the database.'
          onConfirm={handleClearAuth}
        />

        <Divider />

        {/* 6. Restart process */}
        <ActionRow
          title='⚡ Restart Process'
          action={
            <Btn variant='danger' onClick={handleRestart} className='shrink-0 min-w-[148px]'>
              ⚡ Restart Process
            </Btn>
          }
        >
          <Hint>
            Spawns a fresh Node.js process and exits the current one. Use as a last resort — prefer{' '}
            <strong className='text-soft'>Reconnect</strong> for socket issues. The page will reload
            automatically when the server is back.
          </Hint>
        </ActionRow>
      </Card>
    </div>
  );
}
