const form = document.getElementById('start-form');
const usernameInput = document.getElementById('username');
const startBtn = document.getElementById('start-btn');
const resetBtn = document.getElementById('reset-btn');
const runIdEl = document.getElementById('run-id');
const currentStatusEl = document.getElementById('current-status');
const currentMessageEl = document.getElementById('current-message');
const resultEl = document.getElementById('result');
const phaseListEl = document.getElementById('phase-list');
const errorLineEl = document.getElementById('error-line');
const errorDetailsEl = document.getElementById('error-details');
const messageLineEl = document.getElementById('message-line');
const statusChipEl = document.getElementById('status-chip');
const verifyContainerEl = document.getElementById('verify-container');
const verifyLinkEl = document.getElementById('verify-link');
const verifyCodeWrapEl = document.getElementById('verify-code-wrap');
const verifyCodeEl = document.getElementById('verify-code');
const keylessAuthStatusEl = document.getElementById('keyless-auth-status');
const keylessAuthHostEl = document.getElementById('keyless-auth-host');
const appConsoleEl = document.getElementById('app-console');

const phases = [
  'INIT',
  'PINGONE_USER_READY',
  'VERIFY_PENDING',
  'VERIFY_COMPLETED',
  'SELFIE_RETRIEVED',
  'KEYLESS_ENROLLING',
  'KEYLESS_ENROLLED',
  'CLIENT_STATE_EXPORTING',
  'CLIENT_STATE_EXPORTED',
  'DONE',
  'FAILED'
];

let currentRunId = null;
let pollTimer = null;
let keylessSdkLoadingPromise = null;
let keylessImportMapInstalled = false;
let clientDebugLogs = false;
let lastLoggedStep = null;
const MAX_CONSOLE_LINES = 260;

function stopPolling(reason, meta = undefined) {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  if (reason) {
    logWarn(reason, meta);
  }
}

function renderVerifyAccess(verifyUrl, verifyCode) {
  const hasUrl = Boolean(verifyUrl);
  verifyContainerEl.style.display = hasUrl ? 'block' : 'none';

  if (hasUrl) {
    verifyLinkEl.href = verifyUrl;
    verifyLinkEl.textContent = verifyUrl;
  } else {
    verifyLinkEl.removeAttribute('href');
    verifyLinkEl.textContent = '';
  }

  if (verifyCode) {
    verifyCodeWrapEl.style.display = 'block';
    verifyCodeEl.textContent = verifyCode;
  } else {
    verifyCodeWrapEl.style.display = 'none';
    verifyCodeEl.textContent = '';
  }
}

function renderPhases(activeStep) {
  const activeIndex = phases.indexOf(activeStep);

  phaseListEl.innerHTML = phases
    .map((phase, index) => {
      const state =
        phase === 'FAILED' && activeStep === 'FAILED'
          ? 'err'
          : index <= activeIndex && activeStep !== 'FAILED'
            ? 'ok'
            : '';
      return `<div class="phase ${state}">${phase}</div>`;
    })
    .join('');
}

function setBusy(busy) {
  startBtn.disabled = busy;
  resetBtn.disabled = busy;
  usernameInput.disabled = busy;
}

function normalizeUsername() {
  return usernameInput.value.trim().toLowerCase();
}

function trimString(value, max = 220) {
  const text = String(value ?? '');
  if (text.length <= max) return text;
  return `${text.slice(0, max)}... [trimmed ${text.length - max} chars]`;
}

function sanitizeForLog(value, key = '', depth = 0) {
  if (value === null || typeof value === 'undefined') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (/transactionjwt|transaction_jwt|jwt/i.test(key)) {
      return value;
    }
    if (/authorization|api[-_]?key|secret|image[-_]?key|client[-_]?state[-_]?key/i.test(key)) {
      return `[redacted len=${value.length}]`;
    }
    if (/image|payload|binary|buffer|cipher|client_state/i.test(key)) {
      return `[trimmed payload len=${value.length}]`;
    }
    return trimString(value);
  }
  if (value instanceof Uint8Array) {
    return { type: 'uint8array', bytes: value.length };
  }
  if (value instanceof URLSearchParams) {
    return sanitizeForLog(Object.fromEntries(value.entries()), key, depth + 1);
  }
  if (Array.isArray(value)) {
    if (depth > 4) return `[array len=${value.length}]`;
    const limited = value.slice(0, 10).map((item) => sanitizeForLog(item, key, depth + 1));
    if (value.length > 10) limited.push(`[... ${value.length - 10} more items]`);
    return limited;
  }
  if (typeof value === 'object') {
    if (depth > 4) return `[object keys=${Object.keys(value).length}]`;
    const out = {};
    const entries = Object.entries(value).slice(0, 20);
    for (const [k, v] of entries) {
      out[k] = sanitizeForLog(v, k, depth + 1);
    }
    if (Object.keys(value).length > 20) {
      out.__trimmedKeys = Object.keys(value).length - 20;
    }
    return out;
  }
  return trimString(String(value));
}

function appendConsole(level, message, meta = undefined) {
  const stamp = new Date().toISOString();
  const line = `[${stamp}] [${level}] ${message}`;
  const sanitizedMeta = typeof meta === 'undefined' ? undefined : sanitizeForLog(meta);
  const text = typeof sanitizedMeta === 'undefined' ? line : `${line}\n${JSON.stringify(sanitizedMeta, null, 2)}`;

  if (appConsoleEl) {
    const existing = appConsoleEl.textContent ? appConsoleEl.textContent.split('\n') : [];
    const next = existing.concat(text.split('\n'));
    if (next.length > MAX_CONSOLE_LINES) {
      appConsoleEl.textContent = next.slice(next.length - MAX_CONSOLE_LINES).join('\n');
    } else {
      appConsoleEl.textContent = next.join('\n');
    }
    appConsoleEl.scrollTop = appConsoleEl.scrollHeight;
  }
}

function logInfo(message, meta = undefined) {
  appendConsole('INFO', message, meta);
  if (typeof meta === 'undefined') {
    console.info(`[INFO] ${message}`);
  } else {
    console.info(`[INFO] ${message}`, sanitizeForLog(meta));
  }
}

function logWarn(message, meta = undefined) {
  appendConsole('WARN', message, meta);
  if (typeof meta === 'undefined') {
    console.warn(`[WARN] ${message}`);
  } else {
    console.warn(`[WARN] ${message}`, sanitizeForLog(meta));
  }
}

function logError(message, meta = undefined) {
  appendConsole('ERROR', message, meta);
  if (typeof meta === 'undefined') {
    console.error(`[ERROR] ${message}`);
  } else {
    console.error(`[ERROR] ${message}`, sanitizeForLog(meta));
  }
}

function logDebug(message, meta = undefined) {
  if (!clientDebugLogs) return;
  appendConsole('DEBUG', message, meta);
  if (typeof meta === 'undefined') {
    console.debug(`[DEBUG] ${message}`);
  } else {
    console.debug(`[DEBUG] ${message}`, sanitizeForLog(meta));
  }
}

function parseResponseText(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return trimString(text, 800);
  }
}

async function apiFetchJson(url, options = {}) {
  const method = options.method || 'GET';
  const requestBody =
    typeof options.body === 'string'
      ? parseResponseText(options.body)
      : options.body instanceof URLSearchParams
        ? Object.fromEntries(options.body.entries())
        : options.body || null;

  logInfo('API request', {
    method,
    url,
    headers: options.headers || {},
    body: requestBody
  });

  const startedAt = performance.now();
  const response = await fetch(url, options);
  const text = await response.text();
  const payload = parseResponseText(text);

  logInfo('API response', {
    method,
    url,
    status: response.status,
    ok: response.ok,
    durationMs: Number((performance.now() - startedAt).toFixed(1)),
    body: payload
  });

  return {
    ok: response.ok,
    status: response.status,
    payload
  };
}

function setKeylessStatus(text, tone = 'info') {
  keylessAuthStatusEl.textContent = text;
  keylessAuthStatusEl.classList.remove('err', 'warn');
  if (tone === 'error') keylessAuthStatusEl.classList.add('err');
  if (tone === 'warn') keylessAuthStatusEl.classList.add('warn');
}

function extractKeylessEventPayload(event) {
  return event?.detail || event?.message || event || {};
}

function resolveTransactionJwt(payload) {
  return (
    payload?.transactionJWT ||
    payload?.transactionJwt ||
    payload?.transaction_jwt ||
    payload?.message?.transactionJWT ||
    payload?.message?.transactionJwt ||
    payload?.message?.transaction_jwt ||
    null
  );
}

function sanitizeForResult(value, key = '', depth = 0) {
  if (value === null || typeof value === 'undefined') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (/transactionjwt|transaction_jwt|jwt/i.test(key)) {
      return '[omitted - see App Console]';
    }
    if (/image|payload|binary|buffer|cipher|client_state/i.test(key)) {
      return trimString(value, 180);
    }
    return trimString(value, 300);
  }
  if (Array.isArray(value)) {
    if (depth > 4) return `[array len=${value.length}]`;
    const items = value.slice(0, 12).map((item) => sanitizeForResult(item, key, depth + 1));
    if (value.length > 12) items.push(`[... ${value.length - 12} more items]`);
    return items;
  }
  if (typeof value === 'object') {
    if (depth > 4) return `[object keys=${Object.keys(value).length}]`;
    const out = {};
    const entries = Object.entries(value).slice(0, 30);
    for (const [k, v] of entries) {
      out[k] = sanitizeForResult(v, k, depth + 1);
    }
    if (Object.keys(value).length > 30) {
      out.__trimmedKeys = Object.keys(value).length - 30;
    }
    return out;
  }
  return value;
}

function ensureKeylessImportMap(config) {
  if (keylessImportMapInstalled) return;

  const integrityMap = {};
  if (config.scriptUrl && config.scriptIntegrity) {
    integrityMap[config.scriptUrl] = config.scriptIntegrity;
  }
  if (config.wasmUrl && config.wasmIntegrity) {
    integrityMap[config.wasmUrl] = config.wasmIntegrity;
  }
  if (config.pthreadsWasmUrl && config.pthreadsWasmIntegrity) {
    integrityMap[config.pthreadsWasmUrl] = config.pthreadsWasmIntegrity;
  }

  if (!Object.keys(integrityMap).length) {
    return;
  }

  const importMap = document.createElement('script');
  importMap.type = 'importmap';
  importMap.setAttribute('data-keyless-importmap', 'true');
  importMap.textContent = JSON.stringify({ integrity: integrityMap });
  document.head.appendChild(importMap);
  keylessImportMapInstalled = true;
  logDebug('Installed Keyless importmap integrity entries', {
    entries: Object.keys(integrityMap)
  });
}

function ensureKeylessSdkLoadedWithIntegrity(config) {
  if (window.customElements && window.customElements.get('kl-auth')) {
    return Promise.resolve();
  }

  if (keylessSdkLoadingPromise) {
    return keylessSdkLoadingPromise;
  }

  keylessSdkLoadingPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.type = 'module';
    script.src = config.scriptUrl;
    script.crossOrigin = 'anonymous';
    if (config.scriptIntegrity) {
      script.integrity = config.scriptIntegrity;
    }
    script.onload = () => resolve();
    script.onerror = () => {
      keylessSdkLoadingPromise = null;
      reject(new Error(`Failed to load Keyless Web SDK from ${config.scriptUrl}`));
    };
    document.head.appendChild(script);
  });

  return keylessSdkLoadingPromise;
}

function mountKeylessAuthWidget(config, username) {
  keylessAuthHostEl.innerHTML = '';

  const auth = document.createElement('kl-auth');
  auth.setAttribute('customer', config.customer);
  auth.setAttribute('key-id', config.keyId);
  auth.setAttribute('key', config.publicKey);
  auth.setAttribute('username', username);
  auth.setAttribute('ws-url', config.wsUrl);
  auth.setAttribute('lang', config.lang || 'en');
  auth.setAttribute('theme', config.theme || 'light');
  auth.setAttribute('size', String(config.size || 375));
  auth.setAttribute(
    'transaction-data',
    JSON.stringify({
      source: 'verify-recognize-webapp',
      runId: currentRunId || null,
      ts: new Date().toISOString()
    })
  );

  if (config.enableCameraInstructions) {
    auth.setAttribute('enable-camera-instructions', '');
  }

  auth.addEventListener('finished', (event) => {
    const payload = extractKeylessEventPayload(event);
    const jwt = resolveTransactionJwt(payload);
    const payloadForResult = sanitizeForResult(payload);
    logInfo('Keyless Web SDK finished event', payload);

    currentStatusEl.textContent = 'KEYLESS_AUTH_SUCCEEDED';
    statusChipEl.textContent = 'KEYLESS_AUTH_SUCCEEDED';
    currentMessageEl.textContent = 'Keyless camera authentication succeeded';
    messageLineEl.textContent = 'Keyless camera authentication succeeded';
    setBusy(false);

    resultEl.textContent = JSON.stringify(
      {
        mode: 'KEYLESS_AUTH',
        status: 'KEYLESS_AUTH_SUCCEEDED',
        username,
        occurredAt: new Date().toISOString(),
        transactionJwt: null,
        transactionJwtLength: jwt ? jwt.length : 0,
        payload: payloadForResult
      },
      null,
      2
    );

    if (jwt) {
      setKeylessStatus('Authentication succeeded. transactionJWT logged in App Console.', 'info');
    } else {
      setKeylessStatus('Authentication finished successfully.', 'info');
    }
  });

  auth.addEventListener('error', (event) => {
    const payload = extractKeylessEventPayload(event);
    const payloadForResult = sanitizeForResult(payload);
    logWarn('Keyless Web SDK error event', payload);
    const message =
      payload?.message?.message || payload?.message || payload?.error || 'Keyless Web SDK authentication failed';
    currentStatusEl.textContent = 'KEYLESS_AUTH_FAILED';
    statusChipEl.textContent = 'KEYLESS_AUTH_FAILED';
    currentMessageEl.textContent = message;
    messageLineEl.textContent = message;
    setBusy(false);
    resultEl.textContent = JSON.stringify(
      {
        mode: 'KEYLESS_AUTH',
        status: 'KEYLESS_AUTH_FAILED',
        username,
        occurredAt: new Date().toISOString(),
        payload: payloadForResult
      },
      null,
      2
    );
    setKeylessStatus(String(message), 'error');
  });

  keylessAuthHostEl.appendChild(auth);
}

function clearRunState(message = 'Waiting to start.') {
  currentRunId = null;
  lastLoggedStep = null;
  runIdEl.textContent = '-';
  currentStatusEl.textContent = '-';
  currentMessageEl.textContent = '-';
  messageLineEl.textContent = message;
  statusChipEl.textContent = 'Idle';
  resultEl.textContent = 'No run yet.';
  keylessAuthHostEl.innerHTML = '';
  setKeylessStatus('Keyless Web SDK idle.', 'info');
  renderVerifyAccess(null, null);
  renderPhases('INIT');
  stopPolling();
  logInfo('Run state cleared', { message });
}

async function loadClientConfig() {
  try {
    const response = await apiFetchJson('/api/enrollment/client-config');
    if (!response.ok) return;
    const payload = response.payload;
    clientDebugLogs = Boolean(payload?.debugLogs);
    logInfo('Client config loaded', { debugLogs: clientDebugLogs });
  } catch {
    logWarn('Client config request failed');
  }
}

function clearError() {
  errorLineEl.style.display = 'none';
  errorLineEl.textContent = '';
  errorDetailsEl.style.display = 'none';
  errorDetailsEl.textContent = '';
}

function showError(text, details = null) {
  logError(text, details ? { details } : undefined);
  errorLineEl.style.display = 'block';
  errorLineEl.textContent = text;
  if (details) {
    errorDetailsEl.style.display = 'block';
    errorDetailsEl.textContent =
      typeof details === 'string' ? details : JSON.stringify(details, null, 2);
  }
}

function makeError(responsePayload, fallbackMessage) {
  const message = responsePayload?.message || fallbackMessage;
  const details = responsePayload?.details || null;
  const combinedMessage =
    details && typeof details === 'object' && details?.message
      ? `${message}: ${details.message}`
      : message;
  return { message: combinedMessage, details };
}

async function loadResult() {
  const response = await apiFetchJson(`/api/enrollment/${encodeURIComponent(currentRunId)}/result`);
  if (!response.ok) return;
  const payload = response.payload;
  resultEl.textContent = JSON.stringify(payload, null, 2);
}

async function pollStatus() {
  logDebug('Polling status', { runId: currentRunId });
  const response = await apiFetchJson(`/api/enrollment/${encodeURIComponent(currentRunId)}/status`);
  const payload = response.payload;

  if (!response.ok) {
    const err = makeError(payload, 'Failed to fetch status');
    const error = new Error(err.message);
    error.details = err.details;
    throw error;
  }

  currentStatusEl.textContent = payload.status;
  currentMessageEl.textContent = payload.message;
  messageLineEl.textContent = payload.message;
  statusChipEl.textContent = payload.status;
  renderVerifyAccess(payload.verifyUrl, payload.verifyCode);
  renderPhases(payload.step);
  if (payload.step && payload.step !== lastLoggedStep) {
    lastLoggedStep = payload.step;
    logInfo('Workflow step transition', {
      runId: currentRunId,
      step: payload.step,
      status: payload.status,
      message: payload.message
    });
  }

  if (payload.error) {
    showError(payload.error);
  } else {
    clearError();
  }

  if (payload.status === 'DONE' || payload.status === 'FAILED') {
    stopPolling('Polling stopped at terminal status', {
      runId: currentRunId,
      status: payload.status
    });
    await loadResult();
    setBusy(false);
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearError();

  setBusy(true);
  resultEl.textContent = 'Running...';
  logInfo('Sign In clicked', { username: normalizeUsername() });

  try {
    const response = await apiFetchJson('/api/enrollment/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: normalizeUsername() })
    });

    const payload = response.payload;
    if (!response.ok) {
      const error = makeError(payload, 'Failed to start enrollment');
      showError(error.message, error.details);
      setBusy(false);
      return;
    }

    currentRunId = payload.runId;
    if (payload.mode === 'KEYLESS_AUTH') {
      logDebug('Sign-in selected KEYLESS_AUTH mode', payload);
      logInfo('Sign-in mode selected', {
        mode: 'KEYLESS_AUTH',
        pingoneUserId: payload.pingoneUserId || null
      });
      runIdEl.textContent = '-';
      currentRunId = null;
      currentStatusEl.textContent = payload.status;
      currentMessageEl.textContent = 'Existing PingOne user found; starting Keyless camera sign in';
      messageLineEl.textContent = 'Starting Keyless camera authentication';
      statusChipEl.textContent = payload.status;
      renderVerifyAccess(null, null);
      renderPhases('INIT');
      resultEl.textContent = JSON.stringify(
        {
          mode: 'KEYLESS_AUTH',
          status: 'KEYLESS_AUTH_PENDING',
          username: normalizeUsername(),
          pingoneUserId: payload.pingoneUserId || null,
          message: 'Waiting for camera authentication result'
        },
        null,
        2
      );
      setBusy(false);
      await startKeylessCameraLogin(normalizeUsername());
      return;
    }

    logDebug('Sign-in selected VERIFY_ENROLL mode', payload);
    logInfo('Sign-in mode selected', {
      mode: 'VERIFY_ENROLL',
      runId: payload.runId,
      resumed: Boolean(payload.resumed),
      resumedFromRunId: payload.resumedFromRunId || null
    });
    runIdEl.textContent = payload.runId;
    currentStatusEl.textContent = payload.status;
    currentMessageEl.textContent = payload.resumed
      ? 'Reusing previous PingOne verified data'
      : 'Verify transaction started';
    messageLineEl.textContent = payload.resumed
      ? `Reusing previous PingOne verified data (from run ${payload.resumedFromRunId || 'unknown'})`
      : 'Verify transaction started';
    statusChipEl.textContent = payload.status;
    renderPhases(payload.status);
    renderVerifyAccess(payload.verifyUrl, payload.verifyCode);
    if (payload.verifyUrl && !payload.resumed) {
      logInfo('Opening PingOne Verify URL in new tab', { runId: payload.runId, verifyUrl: payload.verifyUrl });
      window.open(payload.verifyUrl, '_blank', 'noopener,noreferrer');
    }

    stopPolling();

    await pollStatus();
    pollTimer = setInterval(() => {
      pollStatus().catch((error) => {
        stopPolling('Polling stopped after status request error', {
          runId: currentRunId,
          message: error.message || null
        });
        showError(error.message, error.details);
        logError('Status polling failed', {
          runId: currentRunId,
          message: error.message || null,
          details: error.details || null
        });
      });
    }, 3000);
  } catch (error) {
    showError(error.message || 'Failed to start enrollment', error.details);
    logError('Sign In flow failed', {
      message: error.message || null,
      details: error.details || null
    });
    setBusy(false);
  }
});

resetBtn.addEventListener('click', async () => {
  clearError();
  const username = normalizeUsername();

  if (!username) {
    showError('Enter an email before resetting');
    return;
  }

  setBusy(true);
  try {
    const response = await apiFetchJson('/api/enrollment/reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username })
    });

    const payload = response.payload;
    if (!response.ok) {
      const error = makeError(payload, 'Failed to reset user state');
      showError(error.message, error.details);
      setBusy(false);
      return;
    }

    clearRunState(`Local run history reset for ${username} (${payload.deletedRuns} run(s) removed).`);
    logInfo('Reset / Logout completed', { username, deletedRuns: payload.deletedRuns });
    setBusy(false);
  } catch (error) {
    showError(error.message || 'Failed to reset user state', error.details);
    logError('Reset / Logout failed', {
      message: error.message || null,
      details: error.details || null
    });
    setBusy(false);
  }
});

async function startKeylessCameraLogin(username) {
  if (!username) {
    showError('Enter an email before starting Keyless camera login');
    return false;
  }

  startBtn.disabled = true;
  setKeylessStatus('Loading Keyless Web SDK...', 'info');
  logInfo('Starting Keyless camera login', { username });

  try {
    const response = await apiFetchJson('/api/enrollment/keyless-websdk-config');
    const config = response.payload;
    if (!response.ok) {
      const error = makeError(config, 'Failed to load Keyless Web SDK config');
      throw Object.assign(new Error(error.message), { details: error.details });
    }

    if (!config.enabled) {
      const missing = Array.isArray(config.missing) ? config.missing.join(', ') : 'unknown fields';
      setKeylessStatus(`Keyless Web SDK is not configured. Missing: ${missing}`, 'error');
      logWarn('Keyless Web SDK config incomplete', { missing: config.missing || [] });
      return false;
    }

    logDebug('Loaded Keyless Web SDK config', {
      scriptUrl: config.scriptUrl,
      wsUrl: config.wsUrl,
      hasPublicKey: Boolean(config.publicKey)
    });
    ensureKeylessImportMap(config);
    await ensureKeylessSdkLoadedWithIntegrity(config);
    setKeylessStatus('Web SDK loaded. Follow camera prompts below.', 'info');
    mountKeylessAuthWidget(config, username);
    return true;
  } catch (error) {
    showError(error.message || 'Failed to start Keyless camera login', error.details);
    setKeylessStatus(error.message || 'Failed to start Keyless camera login', 'error');
    logError('Keyless camera login bootstrap failed', {
      message: error.message || null,
      details: error.details || null
    });
    return false;
  } finally {
    startBtn.disabled = false;
  }
}

clearRunState('Waiting to start.');
loadClientConfig();
