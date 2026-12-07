import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  getStatus,
  getSessionBackups,
  createSessionBackup,
  previewSessionRestore,
  confirmSessionRestore,
} from '../lib/api.js';
import { useToast } from '../App.jsx';
import {
  Badge,
  Btn,
  Card,
  CardTitle,
  Empty,
  ErrorBox,
  ErrorState,
  Loading,
  PageHeader,
  SectionLabel,
  Spinner,
  StatCard,
  StatGrid,
  cx,
} from '../components/ui.jsx';

function fmtDate(v) {
  if (!v) return 'Unknown date';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const TYPE_LABELS = {
  app: 'App state',
  device: 'Devices',
  identity: 'Identities',
  session: 'Sessions',
  pre: 'Pre-keys',
  sender: 'Senders',
  creds: 'Login credentials',
  lid: 'Linked IDs',
  tctoken: 'Tokens',
};

function byTypeRows(byType) {
  if (!byType || typeof byType !== 'object') return [];
  return Object.entries(byType)
    .map(([key, count]) => ({ key, label: TYPE_LABELS[key] || key, count: count || 0 }))
    .sort((a, b) => b.count - a.count);
}

/* ══════════════════════════════════════════════════════════════════════════════
   Session page: live session, store, counts, backups, guarded restore.
   Nothing here ever shows session keys or tokens. The confirm token from
   the preview step lives only in component state, never on screen.
══════════════════════════════════════════════════════════════════════════════ */
export default function Session() {
  const toast = useToast();
  const navigate = useNavigate();

  const [status, setStatus] = useState(null);
  const [statusError, setStatusError] = useState('');
  const [backups, setBackups] = useState(null);
  const [backupsError, setBackupsError] = useState('');
  const [loading, setLoading] = useState(true);

  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  // Guarded restore state: one selected backup at a time.
  const [restoreFile, setRestoreFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const [restoreResult, setRestoreResult] = useState(null);

  function goLoginIf401(err) {
    if (err && err.status === 401) {
      navigate('/login');
      return true;
    }
    return false;
  }

  function loadStatus() {
    return getStatus()
      .then((s) => {
        setStatus(s);
        setStatusError('');
      })
      .catch((err) => {
        if (goLoginIf401(err)) return;
        setStatusError(err.message || 'Could not load the session status.');
      });
  }

  function loadBackups() {
    return getSessionBackups()
      .then((d) => {
        setBackups(Array.isArray(d.backups) ? d.backups : []);
        setBackupsError('');
      })
      .catch((err) => {
        if (goLoginIf401(err)) return;
        setBackups(null);
        setBackupsError('Could not load the backups.');
      });
  }

  useEffect(() => {
    setLoading(true);
    Promise.allSettled([loadStatus(), loadBackups()]).finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleCreateBackup() {
    setCreateError('');
    setCreating(true);
    try {
      const r = await createSessionBackup();
      toast(`Backup saved (${r.documentCount ?? '?'} records).`);
      loadBackups();
    } catch (err) {
      if (goLoginIf401(err)) return;
      setCreateError(err.message || 'Could not make a backup.');
    } finally {
      setCreating(false);
    }
  }

  function resetRestore() {
    setRestoreFile(null);
    setPreview(null);
    setPreviewError('');
    setConfirmError('');
    setRestoreResult(null);
  }

  async function handlePreview(fileName) {
    resetRestore();
    setRestoreFile(fileName);
    setPreviewing(true);
    try {
      const r = await previewSessionRestore(fileName);
      setPreview(r);
    } catch (err) {
      if (goLoginIf401(err)) return;
      setPreviewError(err.message || 'Could not preview that backup.');
    } finally {
      setPreviewing(false);
    }
  }

  async function handleConfirm() {
    if (!preview || !preview.token) return;
    setConfirmError('');
    setConfirming(true);
    try {
      const r = await confirmSessionRestore(preview.token);
      setRestoreResult(r);
      setPreview(null);
      toast('Restore finished.');
      loadBackups();
      loadStatus();
    } catch (err) {
      if (goLoginIf401(err)) return;
      setConfirmError(
        `${err.message || 'Restore failed.'} Preview the backup again, then confirm within 60 seconds.`,
      );
    } finally {
      setConfirming(false);
    }
  }

  if (loading) return <Loading />;

  const db = status?.db || null;
  const authState = db?.authState || null;
  const store = db?.store || null;
  const connectionLabel = !status
    ? 'Unknown'
    : !status.registered
      ? 'Needs pairing'
      : !status.connected
        ? 'Not connected'
        : 'Connected to WhatsApp';
  const newestBackup = backups && backups.length > 0 ? backups[0] : null;

  return (
    <div>
      <PageHeader
        title='Session'
        sub='WhatsApp login session, backups and restore'
      >
        <Btn onClick={handleCreateBackup} disabled={creating}>
          {creating ? (
            <>
              <Spinner size='size-3.5' />
              Saving backup…
            </>
          ) : (
            'Make a backup'
          )}
        </Btn>
      </PageHeader>

      {createError && <ErrorBox className='mb-3.5'>{createError}</ErrorBox>}

      {/* ── Live session ─────────────────────────────────────────────────── */}
      <SectionLabel className='mt-0'>Live session</SectionLabel>
      {statusError ? (
        <ErrorState>{statusError}</ErrorState>
      ) : !status ? (
        <Empty>No session status yet.</Empty>
      ) : (
        <>
          <StatGrid className='mb-4'>
            <StatCard label='Connection' value={connectionLabel} />
            <StatCard
              label='Session store'
              value={store === 'mongodb' ? 'MongoDB' : store === 'file' ? 'Files' : 'Unknown'}
              color={store ? 'text-ink' : 'text-warning'}
            />
            <StatCard
              label='Session records'
              value={authState ? String(authState.total ?? 0) : 'Unknown'}
            />
            <StatCard
              label='Newest backup identity'
              value={
                newestBackup?.identity
                  ? newestBackup.identity.replace('@s.whatsapp.net', '')
                  : 'None yet'
              }
            />
          </StatGrid>

          {!db?.ok && (
            <ErrorBox className='mb-3.5'>
              The session database could not be reached
              {db?.error ? `: ${db.error}` : '.'} Counts below may be out of date.
            </ErrorBox>
          )}
          {!store && (
            <p className='text-[0.78rem] text-muted mb-3.5'>
              This server build did not report where the session is stored. The counts below
              still come from the live session.
            </p>
          )}

          {authState && byTypeRows(authState.byType).length > 0 && (
            <Card className='mb-3.5'>
              <CardTitle sub='Saved session records, by type'>Session records</CardTitle>
              <div className='grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2'>
                {byTypeRows(authState.byType).map(({ key, label, count }) => (
                  <div key={key} className='bg-s2 rounded-md px-2.5 py-2'>
                    <strong className='block text-[0.95rem]'>{count.toLocaleString()}</strong>
                    <span className='text-[0.66rem] text-muted'>{label}</span>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </>
      )}

      {/* ── Guarded restore ──────────────────────────────────────────────── */}
      {(restoreFile || restoreResult) && (
        <Card className='mb-3.5'>
          <CardTitle sub='Nothing is written until you confirm, and only on a matching identity'>
            Restore a backup
          </CardTitle>

          {previewing && (
            <p className='flex items-center gap-2 text-[0.82rem] text-muted py-4'>
              <Spinner size='size-4' /> Checking the backup against the live session…
            </p>
          )}

          {previewError && <ErrorBox>{previewError}</ErrorBox>}

          {preview && preview.matches === false && (
            <div>
              <ErrorBox>
                Restore refused. {preview.message || 'The backup belongs to a different device.'}
              </ErrorBox>
              <div className='grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3'>
                <div className='bg-s2 rounded-md px-3 py-2.5'>
                  <p className='text-[0.66rem] text-muted uppercase tracking-wider'>Backup identity</p>
                  <p className='text-[0.82rem] font-mono break-all mt-0.5'>
                    {preview.backupIdentity || 'Unknown'}
                  </p>
                </div>
                <div className='bg-s2 rounded-md px-3 py-2.5'>
                  <p className='text-[0.66rem] text-muted uppercase tracking-wider'>Live session identity</p>
                  <p className='text-[0.82rem] font-mono break-all mt-0.5'>
                    {preview.liveIdentity || 'Unknown'}
                  </p>
                </div>
              </div>
              <p className='text-[0.78rem] text-muted mt-3'>
                Nothing was written. Pick a backup made from this same device.
              </p>
            </div>
          )}

          {preview && preview.matches !== false && preview.token && (
            <div>
              <p className='text-[0.84rem] leading-relaxed'>
                {preview.message ||
                  'Restore this backup into the live session? Only records missing from the live session will be added.'}
              </p>
              <div className='grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3'>
                <div className='bg-s2 rounded-md px-3 py-2.5'>
                  <p className='text-[0.66rem] text-muted uppercase tracking-wider'>Backup identity</p>
                  <p className='text-[0.82rem] font-mono break-all mt-0.5'>
                    {preview.backupIdentity || 'Unknown'}
                  </p>
                </div>
                <div className='bg-s2 rounded-md px-3 py-2.5'>
                  <p className='text-[0.66rem] text-muted uppercase tracking-wider'>Live session identity</p>
                  <p className='text-[0.82rem] font-mono break-all mt-0.5'>
                    {preview.liveIdentity || 'Unknown'}
                  </p>
                </div>
                <div className='bg-s2 rounded-md px-3 py-2.5'>
                  <p className='text-[0.66rem] text-muted uppercase tracking-wider'>Records in backup</p>
                  <p className='text-[0.82rem] font-semibold mt-0.5'>
                    {(preview.documentCount ?? 0).toLocaleString()}
                  </p>
                </div>
                <div className='bg-s2 rounded-md px-3 py-2.5'>
                  <p className='text-[0.66rem] text-muted uppercase tracking-wider'>Backup made</p>
                  <p className='text-[0.82rem] mt-0.5'>{fmtDate(preview.createdAt)}</p>
                </div>
              </div>
              <p className='text-[0.78rem] text-warning mt-3'>
                Confirm within 60 seconds. After that, preview the backup again.
              </p>
              {confirmError && <ErrorBox className='mt-2.5'>{confirmError}</ErrorBox>}
              <div className='flex flex-wrap gap-2 mt-3.5'>
                <Btn variant='danger' onClick={handleConfirm} disabled={confirming}>
                  {confirming ? (
                    <>
                      <Spinner size='size-3.5' />
                      Restoring…
                    </>
                  ) : (
                    'Confirm restore'
                  )}
                </Btn>
                <Btn variant='ghost' onClick={resetRestore} disabled={confirming}>
                  Cancel
                </Btn>
              </div>
            </div>
          )}

          {restoreResult && (
            <div>
              <p className='text-[0.84rem] leading-relaxed'>
                {restoreResult.message || 'Restore finished.'}
              </p>
              <div className='grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3'>
                <div className='bg-s2 rounded-md px-3 py-2.5'>
                  <strong className='block text-[0.95rem]'>
                    {(restoreResult.insertedCount ?? 0).toLocaleString()}
                  </strong>
                  <span className='text-[0.66rem] text-muted'>Records added</span>
                </div>
                <div className='bg-s2 rounded-md px-3 py-2.5'>
                  <strong className='block text-[0.95rem]'>
                    {(restoreResult.skippedCount ?? 0).toLocaleString()}
                  </strong>
                  <span className='text-[0.66rem] text-muted'>Already saved</span>
                </div>
                <div className='bg-s2 rounded-md px-3 py-2.5'>
                  <strong className='block text-[0.95rem]'>
                    {(restoreResult.liveTotalAfter ?? 0).toLocaleString()}
                  </strong>
                  <span className='text-[0.66rem] text-muted'>Live total now</span>
                </div>
                <div className='bg-s2 rounded-md px-3 py-2.5'>
                  <strong className='block text-[0.95rem]'>
                    {restoreResult.credsUnchanged === false ? 'Changed' : 'Unchanged'}
                  </strong>
                  <span className='text-[0.66rem] text-muted'>Login credentials</span>
                </div>
              </div>
              <div className='mt-3.5'>
                <Btn variant='ghost' onClick={resetRestore}>
                  Done
                </Btn>
              </div>
            </div>
          )}

          {!previewing && !preview && !previewError && !restoreResult && (
            <div className='flex flex-wrap items-center gap-2'>
              <Btn variant='ghost' onClick={resetRestore}>
                Cancel
              </Btn>
              <span className='text-[0.78rem] text-muted'>Backup: {restoreFile}</span>
            </div>
          )}
        </Card>
      )}

      {/* ── Backups ──────────────────────────────────────────────────────── */}
      <SectionLabel>Backups</SectionLabel>
      {backupsError ? (
        <ErrorState>{backupsError}</ErrorState>
      ) : !backups ? (
        <Loading />
      ) : backups.length === 0 ? (
        <Empty>
          No backups yet. Use Make a backup above to save the first one.
        </Empty>
      ) : (
        <div className='flex flex-col gap-2.5'>
          {backups.map((b) => (
            <div
              key={b.fileName}
              className='bg-s1 border border-line rounded-[14px] px-4 py-3.5'
            >
              <div className='flex flex-wrap items-start justify-between gap-3'>
                <div className='min-w-0 flex-1'>
                  <p className='text-[0.86rem] font-semibold font-mono break-all'>
                    {b.fileName}
                  </p>
                  <p className='text-[0.74rem] text-muted mt-1'>
                    {fmtDate(b.createdAt)}
                    {b.identity ? ` · ${b.identity}` : ' · Identity unknown'}
                    {b.documentCount != null
                      ? ` · ${Number(b.documentCount).toLocaleString()} records`
                      : ''}
                    {b.storeType ? ` · ${b.storeType}` : ''}
                  </p>
                </div>
                <div className='flex items-center gap-2 shrink-0'>
                  <Badge tone={b.identity ? 'on' : 'off'}>
                    {b.identity ? 'Readable' : 'Unreadable'}
                  </Badge>
                  <Btn
                    variant='ghost'
                    onClick={() => handlePreview(b.fileName)}
                    disabled={previewing && restoreFile === b.fileName}
                  >
                    Restore
                  </Btn>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
