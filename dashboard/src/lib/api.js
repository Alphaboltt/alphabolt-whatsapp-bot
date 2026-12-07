const call = async (method, path, body) => {
  const r = await fetch(path, {
    method,
    credentials: 'include',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    // Keep the HTTP status on the error so pages can send a 401 to login.
    const err = new Error(e.error || r.statusText);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

export const api = {
  get: (path) => call('GET', path),
  post: (path, body) => call('POST', path, body),
  patch: (path, body) => call('PATCH', path, body),
};

// Auth
export const getMe = () => api.get('/api/admin/me');
export const login = (password) => api.post('/api/admin/login', { password });
export const logout = () => api.post('/api/admin/logout');

// Stats
export const getStats = () => api.get('/api/admin/stats');

// Commands
export const getCommands = () => api.get('/api/admin/commands');
export const toggleCommand = (cmd, disabled, aliases) =>
  api.patch(`/api/admin/commands/${encodeURIComponent(cmd)}`, { disabled, aliases });

// Groups
export const getGroups = () => api.get('/api/admin/groups');
export const updateGroup = (jid, update) =>
  api.patch(`/api/admin/groups/${encodeURIComponent(jid)}`, update);
export const getGroupChatHistory = (jid, hours = 24) =>
  api.get(`/api/admin/groups/${encodeURIComponent(jid)}/chat-history?hours=${hours}`);

// Members
export const getMembers = (params) => api.get(`/api/admin/members?${new URLSearchParams(params)}`);
export const memberAction = (jid, action) =>
  api.patch(`/api/admin/members/${encodeURIComponent(jid)}`, { action });

// Analytics
export const getAnalytics = () => api.get('/api/admin/analytics');

// Health
export const getHealth = () => api.get('/api/admin/bot/health');

// Public bot status (no admin login needed): connection, db store, session counts
export const getStatus = () => api.get('/api/status');

// Broadcast
export const broadcast = (message, targetJids) =>
  api.post('/api/admin/broadcast', { message, targetJids });

// Pairing code login
export const requestPair = (phoneNumber) => api.post('/api/admin/request-pair', { phoneNumber });

// Session ID export (builds the ALPHABOLT~ string from the live session)
export const getSessionId = () => api.get('/api/admin/session-id');

// Clear WhatsApp auth (forces re-login)
export const clearAuth = () => api.post('/api/admin/clear-auth');

// Logout bot from WhatsApp (sends proper logout signal)
export const logoutBot = () => api.post('/api/admin/logout-bot');

// Reconnect — spins up a fresh socket (use after logout or clear-auth)
export const reconnectBot = () => api.post('/api/admin/reconnect');

// Full process restart (last resort — use when reconnect alone isn't enough)
export const restartBot = () => api.post('/api/admin/restart');

// Logs
export const getLogs = (params) => api.get(`/api/admin/logs?${new URLSearchParams(params)}`);

// Activity
export const getActivity = () => api.get('/api/admin/activity');

// Command usage stats
export const getCommandStats = () => api.get('/api/admin/command-stats');

// Direct message
export const sendDirect = (jid, message) => api.post('/api/admin/dm', { jid, message });

// Session backups: list, make a new one, restore with a confirm step
export const getSessionBackups = () => api.get('/api/admin/session/backups');
export const createSessionBackup = () => api.post('/api/admin/session/backups');
export const previewSessionRestore = (fileName) =>
  api.post('/api/admin/session/restore/preview', { fileName });
export const confirmSessionRestore = (token) =>
  api.post('/api/admin/session/restore/confirm', { token });

// Plugins: list, install with a confirm step, remove, reload, enable/disable
export const getPlugins = () => api.get('/api/admin/plugins');
export const previewPluginInstall = (url, name) =>
  api.post('/api/admin/plugins/install/preview', { url, name });
export const confirmPluginInstall = (token) =>
  api.post('/api/admin/plugins/install/confirm', { token });
export const removePlugin = (name) =>
  api.post(`/api/admin/plugins/${encodeURIComponent(name)}/remove`);
export const reloadPlugin = (name) =>
  api.post(`/api/admin/plugins/${encodeURIComponent(name)}/reload`);
export const setPluginEnabled = (name, enabled) =>
  api.post(`/api/admin/plugins/${encodeURIComponent(name)}/enabled`, { enabled });

// Languages the bot can reply in
export const getLanguages = () => api.get('/api/admin/languages');

// YT Cookies
export const getYtCookies = () => api.get('/api/admin/yt-cookies');
export const saveYtCookies = (content) => api.post('/api/admin/yt-cookies', { content });

// Helpers
export function fmtUptime(secs) {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function fmtBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}
