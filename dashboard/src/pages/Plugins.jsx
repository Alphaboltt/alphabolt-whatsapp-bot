import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  getPlugins,
  previewPluginInstall,
  confirmPluginInstall,
  removePlugin,
  reloadPlugin,
  setPluginEnabled,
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
  Field,
  Input,
  Loading,
  PageHeader,
  SectionLabel,
  Spinner,
  Toggle,
  cx,
} from '../components/ui.jsx';

function fmtDate(v) {
  if (!v) return 'Unknown date';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric' });
}

const STATUS_TONE = { loaded: 'on', disabled: 'off', failed: 'err' };

/* ══════════════════════════════════════════════════════════════════════════════
   Plugins page: installed plugins, install from a trusted source with a
   preview warning and a confirm step, remove, reload, enable or disable.
   Nothing is downloaded before the owner confirms the preview. The confirm
   token lives only in component state, never on screen.
══════════════════════════════════════════════════════════════════════════════ */
export default function Plugins() {
  const toast = useToast();
  const navigate = useNavigate();

  const [plugins, setPlugins] = useState(null);
  const [sources, setSources] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(true);

  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState('');

  const [busy, setBusy] = useState({});
  const [rowError, setRowError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(null);

  function goLoginIf401(err) {
    if (err && err.status === 401) {
      navigate('/login');
      return true;
    }
    return false;
  }

  function load() {
    setLoading(true);
    getPlugins()
      .then((d) => {
        setPlugins(Array.isArray(d.plugins) ? d.plugins : []);
        setSources(Array.isArray(d.sources) ? d.sources : []);
        setLoadError('');
      })
      .catch((err) => {
        if (goLoginIf401(err)) return;
        setPlugins(null);
        setLoadError('Could not load the plugins.');
      })
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function setBusyFor(pluginName, value) {
    setBusy((prev) => ({ ...prev, [pluginName]: value }));
  }

  async function handlePreview(e) {
    e.preventDefault();
    if (!url.trim()) {
      setPreviewError('Give a plugin source URL.');
      return;
    }
    setPreview(null);
    setPreviewError('');
    setConfirmError('');
    setPreviewing(true);
    try {
      const r = await previewPluginInstall(url.trim(), name.trim() || undefined);
      setPreview(r);
    } catch (err) {
      if (goLoginIf401(err)) return;
      setPreviewError(err.message || 'Could not check that plugin source.');
    } finally {
      setPreviewing(false);
    }
  }

  async function handleConfirmInstall() {
    if (!preview || !preview.token) return;
    setConfirmError('');
    setConfirming(true);
    try {
      const r = await confirmPluginInstall(preview.token);
      toast(`Installed ${r.plugin?.name || preview.name}.`);
      setPreview(null);
      setUrl('');
      setName('');
      load();
    } catch (err) {
      if (goLoginIf401(err)) return;
      setConfirmError(
        `${err.message || 'Install failed.'} Preview the plugin again, then confirm within 60 seconds.`,
      );
    } finally {
      setConfirming(false);
    }
  }

  async function handleToggle(p, enabled) {
    setRowError('');
    setPlugins((prev) => prev.map((x) => (x.name === p.name ? { ...x, enabled } : x)));
    try {
      await setPluginEnabled(p.name, enabled);
      toast(`${p.name} ${enabled ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      if (goLoginIf401(err)) return;
      setPlugins((prev) => prev.map((x) => (x.name === p.name ? { ...x, enabled: !enabled } : x)));
      setRowError(err.message || 'Could not change that plugin.');
    }
  }

  async function handleReload(p) {
    setRowError('');
    setBusyFor(p.name, true);
    try {
      const r = await reloadPlugin(p.name);
      toast(`Reloaded ${p.name} (${(r.commands || []).length} commands).`);
      load();
    } catch (err) {
      if (goLoginIf401(err)) return;
      setRowError(err.message || 'Could not reload that plugin.');
      load();
    } finally {
      setBusyFor(p.name, false);
    }
  }

  async function handleRemove(p) {
    if (confirmRemove !== p.name) {
      setConfirmRemove(p.name);
      return;
    }
    setConfirmRemove(null);
    setRowError('');
    setBusyFor(p.name, true);
    try {
      await removePlugin(p.name);
      toast(`Removed ${p.name}.`);
      load();
    } catch (err) {
      if (goLoginIf401(err)) return;
      setRowError(err.message || 'Could not remove that plugin.');
      load();
    } finally {
      setBusyFor(p.name, false);
    }
  }

  if (loading) return <Loading />;

  return (
    <div>
      <PageHeader title='Plugins' sub='Add-on commands for the bot, from trusted sources only' />

      {rowError && <ErrorBox className='mb-3.5'>{rowError}</ErrorBox>}

      {/* ── Install ──────────────────────────────────────────────────────── */}
      <SectionLabel className='mt-0'>Install a plugin</SectionLabel>
      <Card className='mb-3.5'>
        <form onSubmit={handlePreview} className='flex flex-col gap-3'>
          <Field label='Plugin source URL' hint='must be on the trusted source list below'>
            <Input
              type='url'
              placeholder='https://github.com/.../plugin.js'
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
                setPreviewError('');
              }}
            />
          </Field>
          <Field label='Plugin name' hint='optional, worked out from the URL when left blank'>
            <Input
              type='text'
              placeholder='e.g. my-plugin'
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setPreviewError('');
              }}
              className='max-w-[320px]'
            />
          </Field>
          <div>
            <Btn type='submit' disabled={previewing || !url.trim()}>
              {previewing ? (
                <>
                  <Spinner size='size-3.5' />
                  Checking…
                </>
              ) : (
                'Check plugin'
              )}
            </Btn>
          </div>
        </form>

        {previewError && <ErrorBox className='mt-3.5'>{previewError}</ErrorBox>}

        {preview && (
          <div className='mt-4 border-t border-line pt-4'>
            <p className='text-[0.88rem] font-semibold'>
              Ready to install: {preview.name}
            </p>
            <div className='grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2.5'>
              <div className='bg-s2 rounded-md px-3 py-2.5 min-w-0'>
                <p className='text-[0.66rem] text-muted uppercase tracking-wider'>Source</p>
                <p className='text-[0.78rem] break-all mt-0.5'>{preview.url}</p>
              </div>
              <div className='bg-s2 rounded-md px-3 py-2.5 min-w-0'>
                <p className='text-[0.66rem] text-muted uppercase tracking-wider'>Saved as</p>
                <p className='text-[0.78rem] font-mono break-all mt-0.5'>{preview.file}</p>
              </div>
            </div>
            {preview.warning && (
              <div className='bg-warning/10 border border-warning/30 rounded-md px-3.5 py-2.5 mt-3'>
                <p className='text-[0.68rem] font-bold text-warning uppercase tracking-wider mb-1'>
                  Read before installing
                </p>
                <p className='text-[0.8rem] text-soft leading-relaxed'>{preview.warning}</p>
              </div>
            )}
            <p className='text-[0.78rem] text-warning mt-3'>
              Nothing has been downloaded yet. Confirm within 60 seconds.
            </p>
            {confirmError && <ErrorBox className='mt-2.5'>{confirmError}</ErrorBox>}
            <div className='flex flex-wrap gap-2 mt-3.5'>
              <Btn onClick={handleConfirmInstall} disabled={confirming}>
                {confirming ? (
                  <>
                    <Spinner size='size-3.5' />
                    Installing…
                  </>
                ) : (
                  'Confirm install'
                )}
              </Btn>
              <Btn
                variant='ghost'
                onClick={() => {
                  setPreview(null);
                  setConfirmError('');
                }}
                disabled={confirming}
              >
                Cancel
              </Btn>
            </div>
          </div>
        )}
      </Card>

      {/* ── Installed ────────────────────────────────────────────────────── */}
      <SectionLabel>Installed plugins</SectionLabel>
      {loadError ? (
        <ErrorState>{loadError}</ErrorState>
      ) : !plugins ? (
        <Loading />
      ) : plugins.length === 0 ? (
        <Empty>No plugins installed yet. That is normal.</Empty>
      ) : (
        <div className='flex flex-col gap-2.5'>
          {plugins.map((p) => (
            <div
              key={p.name}
              className='bg-s1 border border-line rounded-[14px] px-4 py-3.5'
            >
              <div className='flex flex-wrap items-start justify-between gap-3'>
                <div className='min-w-0 flex-1'>
                  <div className='flex flex-wrap items-center gap-2'>
                    <h3 className='text-[0.9rem] font-semibold break-all'>{p.name}</h3>
                    <Badge tone={STATUS_TONE[p.status] || 'off'}>{p.status || 'unknown'}</Badge>
                    {p.version && (
                      <span className='text-[0.7rem] text-muted'>v{p.version}</span>
                    )}
                  </div>
                  {p.description && (
                    <p className='text-[0.78rem] text-muted leading-relaxed mt-1'>
                      {p.description}
                    </p>
                  )}
                  <p className='text-[0.72rem] text-muted mt-1.5'>
                    {[p.category, p.author ? `by ${p.author}` : '', p.installedAt ? `installed ${fmtDate(p.installedAt)}` : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {Array.isArray(p.commands) && p.commands.length > 0 && (
                    <div className='flex flex-wrap gap-1 mt-2'>
                      {p.commands.map((c) => (
                        <span
                          key={c}
                          className='px-2 py-[3px] rounded-md border border-line bg-s2 text-soft font-mono text-[0.7rem]'
                        >
                          {c}
                        </span>
                      ))}
                    </div>
                  )}
                  {p.status === 'failed' && p.failureReason && (
                    <ErrorBox className='mt-2.5'>
                      Failed to load: {p.failureReason}
                    </ErrorBox>
                  )}
                  {p.sourceUrl && (
                    <p className='text-[0.7rem] text-muted break-all mt-2'>{p.sourceUrl}</p>
                  )}
                </div>

                <div className='flex flex-col items-end gap-2 shrink-0'>
                  <div className='flex items-center gap-2 text-[0.76rem] text-soft'>
                    <span>{p.enabled ? 'Enabled' : 'Disabled'}</span>
                    <Toggle
                      checked={!!p.enabled}
                      onChange={(e) => handleToggle(p, e.target.checked)}
                    />
                  </div>
                  <div className='flex flex-wrap gap-1.5'>
                    <Btn
                      variant='sm'
                      onClick={() => handleReload(p)}
                      disabled={!!busy[p.name]}
                    >
                      Reload
                    </Btn>
                    <Btn
                      variant={confirmRemove === p.name ? 'danger' : 'smDanger'}
                      onClick={() => handleRemove(p)}
                      disabled={!!busy[p.name]}
                      className={cx(confirmRemove === p.name && 'px-2.5 py-1 text-xs')}
                    >
                      {confirmRemove === p.name ? 'Confirm remove' : 'Remove'}
                    </Btn>
                  </div>
                  {confirmRemove === p.name && (
                    <button
                      className='text-[0.72rem] text-muted hover:text-ink'
                      onClick={() => setConfirmRemove(null)}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ── Trusted sources ──────────────────────────────────────────────── */}
      <SectionLabel>Trusted sources</SectionLabel>
      <Card>
        {sources.length === 0 ? (
          <p className='text-[0.8rem] text-muted leading-relaxed'>
            No trusted sources listed. A plugin can only be installed from a source on this
            list.
          </p>
        ) : (
          <ul className='flex flex-col gap-1.5'>
            {sources.map((s) => (
              <li key={typeof s === 'string' ? s : s.origin || s.url} className='text-[0.8rem] break-all'>
                {typeof s === 'string' ? s : s.origin || s.url || JSON.stringify(s)}
              </li>
            ))}
          </ul>
        )}
        <p className='text-[0.74rem] text-muted leading-relaxed mt-3'>
          Only install code you trust. Ask the bot owner to add a new source with the plugins
          allow command before installing from it.
        </p>
      </Card>
    </div>
  );
}
