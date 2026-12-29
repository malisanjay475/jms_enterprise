'use strict';

const os = require('os');
const { isDerivedAsset } = require('./derivedAssets');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
// fetch is available globally in Node.js 18+ — no require needed

const packageJson = require(path.resolve(__dirname, '..', '..', 'package.json'));

const DEFAULT_INTERVAL_MS = 60 * 1000;

let state = {
  started: false,
  timer: null,
  inFlight: false
};

function normalizeBool(value) {
  if (value === undefined || value === null || value === '') return null;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return null;
}

function normalizeIp(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  return raw.replace(/^::ffff:/, '');
}

function getPrimaryLanIp() {
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (!entry || entry.internal || entry.family !== 'IPv4') continue;
      return normalizeIp(entry.address);
    }
  }
  return null;
}

function buildUrl(baseUrl, pathname) {
  return new URL(pathname, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
}

// Bounded fetch — aborts if the remote (MAIN/VPS) never responds, so a
// half-open socket can never park the event loop or leak a pending request.
async function fetchOnce(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// "fetch failed" hides the real reason in error.cause (ECONNRESET, ETIMEDOUT,
// ENOTFOUND, UND_ERR_SOCKET, ...). factory-1 logged 7-20 of these per hour
// ("[Local Node Agent] Cycle failed: fetch failed") with no way to tell why.
function networkErrorDetail(error) {
  const cause = error && error.cause;
  const code = cause && (cause.code || cause.name);
  return code ? `${error.message} (${code})` : String((error && error.message) || error);
}

const NETWORK_RETRY_DELAY_MS = 2000;

// One retry after a short pause when no response arrived at all (network-level
// failure or timeout) — a transient blip then no longer fails the whole cycle.
// HTTP error responses are returned as-is, never retried. The heartbeat, register
// and sync-status calls only record state, so repeating one is harmless.
async function fetchWithTimeout(url, options = {}, timeoutMs = 20000, { retryDelayMs = NETWORK_RETRY_DELAY_MS } = {}) {
  try {
    return await fetchOnce(url, options, timeoutMs);
  } catch (firstError) {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    try {
      return await fetchOnce(url, options, timeoutMs);
    } catch (secondError) {
      const error = new Error(`${networkErrorDetail(secondError)} [first attempt: ${networkErrorDetail(firstError)}]`);
      error.cause = secondError.cause || secondError;
      throw error;
    }
  }
}

async function fetchJson(url, options = {}) {
  const response = await fetchWithTimeout(url, options, options.timeoutMs || 20000);
  const text = await response.text();
  let json = null;

  if (text) {
    try {
      json = JSON.parse(text);
    } catch (_) {
      json = null;
    }
  }

  if (!response.ok) {
    const error = new Error((json && json.error) || text || `Request failed with ${response.status}`);
    error.statusCode = response.status;
    throw error;
  }

  return json || {};
}

async function getServerConfigMap(pool) {
  const result = await pool.query(
    `SELECT key, value
       FROM server_config
      WHERE key = ANY($1::text[])`,
    [[
      'LOCAL_SERVER_NODE_ID',
      'LOCAL_SERVER_NODE_KEY',
      'LOCAL_SERVER_PUBLIC_IP',
      'LOCAL_SERVER_HEARTBEAT_INTERVAL_MS',
      'LAST_SYNC',
      'LAST_PUSH',
      'LAST_PULL',
      'SERVER_TYPE',
      'MAIN_SERVER_URL',
      'LOCAL_FACTORY_ID',
      'LOCAL_UPDATE_CURRENT_RELEASE',
      'LOCAL_UPDATE_TARGET_RELEASE',
      'LOCAL_UPDATE_PENDING',
      'LOCAL_UPDATE_LAST_SUCCESS_AT',
      'LOCAL_UPDATE_LAST_FAILURE_REASON',
      'LOCAL_UPDATE_LAST_CHECK_AT',
      'LAST_SYNC_CREATED_COUNT',
      'LAST_SYNC_UPDATED_COUNT',
      'LAST_SYNC_DELETED_COUNT',
      'LAST_SYNC_FAILED_COUNT',
      'LAST_SYNC_PENDING_COUNT',
      'LAST_SYNC_CYCLE_AT',
      'LOCAL_ONLY_ACCESS',
      'LAST_PULL_FAILURES'
    ]]
  );

  return result.rows.reduce((acc, row) => {
    acc[row.key] = row.value;
    return acc;
  }, {});
}

function parseInteger(value, fallback = 0) {
  const parsed = Number.parseInt(String(value || ''), 10);
  return Number.isInteger(parsed) ? parsed : fallback;
}

// Summarize WHY rows are stuck: group the sync outbox (sync_failed_rows) by
// table and surface a sample last_error + attempt count. This is what turns the
// bare "FAILED 1501" counter in the admin card into an actionable reason.
// Safe on old servers where the outbox table doesn't exist yet (returns []).
async function getSyncFailureSummary(pool) {
  try {
    const result = await pool.query(`
      SELECT table_name,
             COUNT(*)::int          AS row_count,
             MAX(attempts)::int     AS max_attempts,
             MAX(updated_at)        AS last_attempt_at,
             (ARRAY_AGG(last_error ORDER BY updated_at DESC NULLS LAST))[1] AS sample_error
        FROM sync_failed_rows
       GROUP BY table_name
       ORDER BY row_count DESC
       LIMIT 12
    `);
    return result.rows.map((r) => ({
      table: r.table_name,
      count: Number.parseInt(String(r.row_count || '0'), 10) || 0,
      attempts: Number.parseInt(String(r.max_attempts || '0'), 10) || 0,
      lastAttemptAt: r.last_attempt_at || null,
      // Cap the error text so a giant Postgres message can't bloat the heartbeat.
      error: String(r.sample_error || '').slice(0, 400) || null
    }));
  } catch (e) {
    // relation "sync_failed_rows" does not exist, or any transient DB error —
    // never let diagnostics collection break the heartbeat.
    return [];
  }
}

// Access rows that exist only on this server (sync.service checkLocalOnlyAccess), shown with
// the sync failures on MAIN's Settings page.
function localOnlyAccessEntry(raw) {
  try {
    const found = JSON.parse(raw || 'null');
    if (!found || !(found.count > 0)) return [];
    return [{
      table: 'user_factories (only on this server)',
      count: found.count,
      attempts: 0,
      lastAttemptAt: found.checkedAt || null,
      error: `Not on the main site: ${(found.users || []).join(', ')}`.slice(0, 400)
    }];
  } catch (_) {
    return [];
  }
}

// Tables whose rows from MAIN could not be saved in the last pull (sync.service pullChanges).
function pullFailureEntries(raw) {
  try {
    const report = JSON.parse(raw || 'null');
    return ((report && report.tables) || []).map((t) => ({
      table: `${t.table} (pull)`,
      count: t.count,
      attempts: 0,
      lastAttemptAt: report.at || null,
      error: String(t.error || '').slice(0, 400) || null
    }));
  } catch (_) {
    return [];
  }
}

// Everything shown under "Sync Failure Reasons" on MAIN's Settings page.
async function collectSyncFailures(pool, serverConfig) {
  return [
    ...await getSyncFailureSummary(pool),
    ...pullFailureEntries(serverConfig.LAST_PULL_FAILURES),
    ...localOnlyAccessEntry(serverConfig.LOCAL_ONLY_ACCESS)
  ];
}

function pickFirst(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim();
    }
  }
  return '';
}

function buildAgentConfig(config, serverConfig) {
  const enabledFlag = normalizeBool(config.localServer?.agentEnabled);
  const serverType = pickFirst(config.serverType, serverConfig.SERVER_TYPE);
  const nodeId = pickFirst(config.localServer?.nodeId, serverConfig.LOCAL_SERVER_NODE_ID);
  const nodeKey = pickFirst(config.localServer?.nodeKey, serverConfig.LOCAL_SERVER_NODE_KEY);
  const mainServerUrl = pickFirst(config.mainServerUrl, serverConfig.MAIN_SERVER_URL);
  const localFactoryId = pickFirst(config.localFactoryId, serverConfig.LOCAL_FACTORY_ID);
  const publicIp = pickFirst(config.localServer?.publicIp, serverConfig.LOCAL_SERVER_PUBLIC_IP);
  const heartbeatRaw = pickFirst(
    config.localServer?.heartbeatIntervalMs,
    serverConfig.LOCAL_SERVER_HEARTBEAT_INTERVAL_MS
  );
  const heartbeatIntervalMs = Number.parseInt(heartbeatRaw || `${DEFAULT_INTERVAL_MS}`, 10);

  return {
    enabled:
      enabledFlag === true ||
      (enabledFlag !== false && String(serverType).toUpperCase() === 'LOCAL' && !!mainServerUrl && !!nodeId && !!nodeKey),
    serverType: String(serverType || '').toUpperCase(),
    nodeId,
    nodeKey,
    mainServerUrl,
    localFactoryId: localFactoryId || null,
    publicIp: publicIp || null,
    heartbeatIntervalMs: Number.isInteger(heartbeatIntervalMs) && heartbeatIntervalMs > 0
      ? heartbeatIntervalMs
      : DEFAULT_INTERVAL_MS
  };
}

function buildLocalMetadata(config, agentConfig, serverConfig = {}) {
  return {
    hostname: os.hostname(),
    serverType: agentConfig.serverType || config.serverType || '',
    localFactoryId: agentConfig.localFactoryId,
    databaseName: config.db?.database || null,
    nodeEnv: config.nodeEnv,
    appVersion: packageJson.version || null,
    autoUpdate: {
      currentRelease: serverConfig.LOCAL_UPDATE_CURRENT_RELEASE || null,
      targetRelease: serverConfig.LOCAL_UPDATE_TARGET_RELEASE || null,
      updatePending: normalizeBool(serverConfig.LOCAL_UPDATE_PENDING) === true,
      lastSuccessfulAutoUpdateAt: serverConfig.LOCAL_UPDATE_LAST_SUCCESS_AT || null,
      failedUpdateReason: serverConfig.LOCAL_UPDATE_LAST_FAILURE_REASON || null,
      lastCheckedAt: serverConfig.LOCAL_UPDATE_LAST_CHECK_AT || null
    },
    syncAudit: {
      created: parseInteger(serverConfig.LAST_SYNC_CREATED_COUNT, 0),
      updated: parseInteger(serverConfig.LAST_SYNC_UPDATED_COUNT, 0),
      deleted: parseInteger(serverConfig.LAST_SYNC_DELETED_COUNT, 0),
      failed: parseInteger(serverConfig.LAST_SYNC_FAILED_COUNT, 0),
      pending: parseInteger(serverConfig.LAST_SYNC_PENDING_COUNT, 0),
      lastCycleAt: serverConfig.LAST_SYNC_CYCLE_AT || serverConfig.LAST_SYNC || null
    }
  };
}

async function getSyncStatus(pool) {
  const serverConfig = await getServerConfigMap(pool);
  return {
    lastSyncAt: serverConfig.LAST_SYNC || null,
    lastPushAt: serverConfig.LAST_PUSH || null,
    lastPullAt: serverConfig.LAST_PULL || null
  };
}

async function registerNode(pool, config, agentConfig) {
  const serverConfig = await getServerConfigMap(pool);
  const syncStatus = {
    lastSyncAt: serverConfig.LAST_SYNC || null,
    lastPushAt: serverConfig.LAST_PUSH || null,
    lastPullAt: serverConfig.LAST_PULL || null
  };
  const payload = {
    localIp: getPrimaryLanIp(),
    publicIp: agentConfig.publicIp,
    currentVersion: packageJson.version || '',
    lastSeenCommit: config.appGitSha || '',
    metadata: {
      ...buildLocalMetadata(config, agentConfig, serverConfig),
      lastSyncAt: syncStatus.lastSyncAt
    }
  };

  const response = await fetchJson(
    buildUrl(agentConfig.mainServerUrl, `/api/local-servers/${agentConfig.nodeId}/register`),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-node-key': agentConfig.nodeKey
      },
      body: JSON.stringify(payload)
    }
  );

  if (response.heartbeatIntervalSeconds) {
    const suggestedMs = Number.parseInt(String(response.heartbeatIntervalSeconds), 10) * 1000;
    if (Number.isInteger(suggestedMs) && suggestedMs > 0) {
      agentConfig.heartbeatIntervalMs = suggestedMs;
    }
  }

  if (response.targetVersion && response.targetVersion !== packageJson.version) {
    console.log(
      `[Local Node Agent] Target version ${response.targetVersion} differs from current ${packageJson.version}`
    );
  }
}

async function sendHeartbeat(pool, config, agentConfig) {
  const serverConfig = await getServerConfigMap(pool);
  const syncStatus = {
    lastSyncAt: serverConfig.LAST_SYNC || null,
    lastPushAt: serverConfig.LAST_PUSH || null,
    lastPullAt: serverConfig.LAST_PULL || null
  };
  const syncFailures = await collectSyncFailures(pool, serverConfig);
  await fetchJson(
    buildUrl(agentConfig.mainServerUrl, `/api/local-servers/${agentConfig.nodeId}/heartbeat`),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-node-key': agentConfig.nodeKey
      },
      body: JSON.stringify({
        status: 'online',
        localIp: getPrimaryLanIp(),
        publicIp: agentConfig.publicIp,
        currentVersion: packageJson.version || '',
        lastSeenCommit: config.appGitSha || '',
        lastPushAt: syncStatus.lastPushAt,
        lastPullAt: syncStatus.lastPullAt,
        syncStatus: 'connected',
        metadata: {
          ...buildLocalMetadata(config, agentConfig, serverConfig),
          lastSyncAt: syncStatus.lastSyncAt,
          syncFailures
        }
      })
    }
  );
}

async function sendSyncStatus(pool, config, agentConfig) {
  const serverConfig = await getServerConfigMap(pool);
  const syncStatus = {
    lastSyncAt: serverConfig.LAST_SYNC || null,
    lastPushAt: serverConfig.LAST_PUSH || null,
    lastPullAt: serverConfig.LAST_PULL || null
  };
  const syncFailures = await collectSyncFailures(pool, serverConfig);
  await fetchJson(
    buildUrl(agentConfig.mainServerUrl, `/api/local-servers/${agentConfig.nodeId}/sync-status`),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-node-key': agentConfig.nodeKey
      },
      body: JSON.stringify({
        status: 'online',
        localIp: getPrimaryLanIp(),
        publicIp: agentConfig.publicIp,
        currentVersion: packageJson.version || '',
        lastSeenCommit: config.appGitSha || '',
        lastPushAt: syncStatus.lastPushAt,
        lastPullAt: syncStatus.lastPullAt,
        syncStatus: syncStatus.lastPushAt || syncStatus.lastPullAt ? 'active' : 'waiting_initial_sync',
        metadata: {
          ...buildLocalMetadata(config, agentConfig, serverConfig),
          lastSyncAt: syncStatus.lastSyncAt,
          syncFailures
        }
      })
    }
  );
}

// ── Auto-update: pull changed files from main server ─────────────────────────
// Runs inside the backend process (works even with the old supervisor).
// Every AUTO_UPDATE_INTERVAL_MS it fetches a file manifest, compares SHA-256
// hashes with local files, downloads anything different, then exits so the
// supervisor restarts the backend with the updated code.

const AUTO_UPDATE_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

// __dirname = BACKEND/src/local-servers  →  resolve up 2 levels = BACKEND root
const BACKEND_ROOT = path.resolve(__dirname, '..', '..');

function sha256File(filePath) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch (_) { return null; }
}

async function fetchWithNodeKey(url, nodeKey) {
  // 30s allows for larger file downloads during auto-update, but never hangs forever.
  const res = await fetchWithTimeout(url, { headers: { 'x-node-key': nodeKey } }, 30000);
  return res;
}

async function runAutoUpdate(agentConfig) {
  const { mainServerUrl, nodeId, nodeKey } = agentConfig;
  if (!mainServerUrl || !nodeId || !nodeKey) return;

  const base = mainServerUrl.replace(/\/+$/, '');
  const manifestUrl = `${base}/api/local-servers/${nodeId}/file-manifest`;

  let manifestRes;
  try {
    manifestRes = await fetchWithNodeKey(manifestUrl, nodeKey);
  } catch (err) {
    console.error('[AutoUpdate] Manifest fetch failed:', err.message);
    return;
  }

  if (!manifestRes.ok) return;

  let data;
  try { data = await manifestRes.json(); } catch (_) { return; }
  if (!data.ok || !data.manifest) return;

  const manifest = data.manifest;
  return applyManifest(manifest, {
    download: (relPath, dest) => downloadToFile(`${base}/api/local-servers/${nodeId}/file?p=${encodeURIComponent(relPath)}`, nodeKey, dest),
  });
}

// ── App update feeds (PUBLIC/qc-app/**): phone APKs and the Label Printer exe ──
// They are 30-80 MB and the factory internet can be ~30 KB/s, so a feed file can take
// most of an hour. Before 1.284.4 the 30 s fetch, the next 5-minute round starting on
// top, and any round's restart cut it off every time, while the tiny version.json got
// through: the LOCAL then offered a new version with the old installer behind it.
// Now: one round at a time, installers stream to a .part file with an idle timeout and
// are renamed when complete, a feed's version.json is written only once its installer
// matches, and app feed files alone never restart the backend (they are static files).
const FEED_PREFIX = 'PUBLIC/qc-app/';
const FEED_BINARY_RE = /\.(apk|exe)$/i;
const FEED_IDLE_TIMEOUT_MS = 2 * 60 * 1000;    // no bytes for 2 minutes = give up
const FEED_MAX_MS = 3 * 60 * 60 * 1000;        // hard stop after 3 hours
let autoUpdateRunning = false;

const isFeedFile = rel => rel.startsWith(FEED_PREFIX);
const feedDir = rel => rel.slice(0, rel.lastIndexOf('/') + 1);

/** Stream one file from MAIN to `dest` (via dest.part); resolves when it is complete. */
async function downloadToFile(url, nodeKey, dest) {
  const controller = new AbortController();
  const hard = setTimeout(() => controller.abort(new Error('took longer than 3 hours')), FEED_MAX_MS);
  let idle = null;
  const poke = () => { clearTimeout(idle); idle = setTimeout(() => controller.abort(new Error('no data for 2 minutes')), FEED_IDLE_TIMEOUT_MS); };
  const part = dest + '.part';
  try {
    poke();
    const res = await fetch(url, { headers: { 'x-node-key': nodeKey }, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const out = fs.createWriteStream(part);
    try {
      for await (const chunk of res.body) {
        poke();
        if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
      }
    } finally {
      await new Promise(r => out.end(r));
    }
    fs.renameSync(part, dest);
  } catch (err) {
    try { fs.unlinkSync(part); } catch (_) { /* nothing to clean */ }
    throw err;
  } finally {
    clearTimeout(hard);
    clearTimeout(idle);
  }
}

/**
 * Download every file whose hash differs from MAIN's manifest. App feed installers go
 * first; a feed's version.json waits until its installer matches. Exits (restart) only
 * when something other than an app feed file changed. Returns what it did (tests).
 */
async function applyManifest(manifest, { download, root = BACKEND_ROOT, exit = () => process.exit(0) }) {
  const inManifest = (rel) => Object.prototype.hasOwnProperty.call(manifest, rel);
  const matches = rel => sha256File(path.join(root, rel)) === manifest[rel];
  const toUpdate = Object.keys(manifest).filter(relPath => {
    if (isDerivedAsset(relPath, inManifest)) return false;
    return !matches(relPath);
  });
  if (toUpdate.length === 0) return { updated: [], skipped: [], restart: false };

  console.log(`[AutoUpdate] ${toUpdate.length} file(s) changed — downloading...`);
  // installers first, then everything else
  toUpdate.sort((a, b) => (isFeedFile(b) && FEED_BINARY_RE.test(b)) - (isFeedFile(a) && FEED_BINARY_RE.test(a)));

  const updated = [];
  const skipped = [];
  for (const relPath of toUpdate) {
    if (isFeedFile(relPath) && !FEED_BINARY_RE.test(relPath)) {
      // version.json & co. only once every installer in the same feed folder is in place
      const dir = feedDir(relPath);
      const waiting = Object.keys(manifest).filter(r => feedDir(r) === dir && FEED_BINARY_RE.test(r) && !matches(r));
      if (waiting.length) {
        console.warn(`[AutoUpdate] Wait with ${relPath}: ${waiting.join(', ')} not complete yet`);
        skipped.push(relPath);
        continue;
      }
    }
    try {
      await download(relPath, path.join(root, relPath));
      if (isFeedFile(relPath) && FEED_BINARY_RE.test(relPath) && !matches(relPath)) {
        throw new Error('downloaded file does not match MAIN (changed again?)');
      }
      console.log(`[AutoUpdate] Updated: ${relPath}`);
      updated.push(relPath);
    } catch (err) {
      console.warn(`[AutoUpdate] Failed to update ${relPath}:`, err.message);
      skipped.push(relPath);
    }
  }

  const restart = updated.some(rel => !isFeedFile(rel));
  if (restart) {
    console.log('[AutoUpdate] Restarting backend to apply updates...');
    // Supervisor will restart us automatically
    exit();
  }
  return { updated, skipped, restart };
}

async function runAutoUpdateOnce(agentConfig) {
  // A slow installer download can outlast the 5-minute timer: never run two rounds.
  if (autoUpdateRunning) return;
  autoUpdateRunning = true;
  try { await runAutoUpdate(agentConfig); } finally { autoUpdateRunning = false; }
}

async function runCycle(pool, config, agentConfig) {
  if (state.inFlight) return;
  state.inFlight = true;

  try {
    await registerNode(pool, config, agentConfig);
    await sendHeartbeat(pool, config, agentConfig);
    await sendSyncStatus(pool, config, agentConfig);
  } catch (error) {
    console.error('[Local Node Agent] Cycle failed:', error.message);
  } finally {
    state.inFlight = false;
  }
}

async function init({ pool, config }) {
  const serverConfig = await getServerConfigMap(pool);
  const agentConfig = buildAgentConfig(config, serverConfig);

  if (!agentConfig.enabled) {
    console.log('[Local Node Agent] Disabled');
    return;
  }

  if (!agentConfig.mainServerUrl || !agentConfig.nodeId || !agentConfig.nodeKey) {
    console.warn('[Local Node Agent] Missing MAIN_SERVER_URL, LOCAL_SERVER_NODE_ID, or LOCAL_SERVER_NODE_KEY');
    return;
  }

  if (state.started) return;
  state.started = true;

  console.log(
    `[Local Node Agent] Started for node ${agentConfig.nodeId} -> ${agentConfig.mainServerUrl} every ${agentConfig.heartbeatIntervalMs}ms`
  );

  await runCycle(pool, config, agentConfig);

  state.timer = setInterval(() => {
    runCycle(pool, config, agentConfig).catch(error => {
      console.error('[Local Node Agent] Unexpected interval failure:', error.message);
    });
  }, agentConfig.heartbeatIntervalMs);

  if (typeof state.timer.unref === 'function') {
    state.timer.unref();
  }

  // Auto-update: check for code changes from main server every 5 minutes.
  // Works with both old and new supervisors — exits so supervisor restarts with new code.
  console.log(`[AutoUpdate] Scheduled — checking every ${AUTO_UPDATE_INTERVAL_MS / 60000} min`);
  const updateTimer = setInterval(() => {
    runAutoUpdateOnce(agentConfig).catch(err => {
      console.error('[AutoUpdate] Unexpected error:', err.message);
    });
  }, AUTO_UPDATE_INTERVAL_MS);
  // Also run once after 60 seconds (give backend time to fully start first)
  setTimeout(() => {
    runAutoUpdateOnce(agentConfig).catch(err => {
      console.error('[AutoUpdate] Initial check error:', err.message);
    });
  }, 60 * 1000);

  if (typeof updateTimer.unref === 'function') {
    updateTimer.unref();
  }
}

module.exports = {
  init,
  __test: { fetchWithTimeout, networkErrorDetail, localOnlyAccessEntry, getServerConfigMap, collectSyncFailures, applyManifest, downloadToFile }
};
