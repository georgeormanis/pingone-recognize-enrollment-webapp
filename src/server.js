const express = require('express');
const path = require('node:path');
const { config } = require('./config');
const { SqliteStore } = require('./db/sqlite');
const { PingoneClient } = require('./services/pingoneClient');
const { KeylessClient } = require('./services/keylessClient');
const { EnrollmentService } = require('./services/enrollmentService');
const { createEnrollmentRouter } = require('./routes/enrollmentRoutes');
const { createLogger } = require('./utils/logger');
const { sanitizeForLog } = require('./utils/logSanitizer');

const db = new SqliteStore(config.sqlitePath);
const logger = createLogger({ enabled: config.app.debugLogs });
const pingoneClient = new PingoneClient(config.pingone, fetch, logger);
const keylessClient = new KeylessClient(config.keyless, fetch, logger);
const enrollmentService = new EnrollmentService({ db, pingoneClient, keylessClient, config, logger });

const app = express();

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(process.cwd(), 'public')));
app.use((req, res, next) => {
  const startedAt = Date.now();
  const shouldTrace = req.path.startsWith('/api/') || req.path === '/health';
  let responseBody = null;

  const originalJson = res.json.bind(res);
  res.json = (body) => {
    responseBody = body;
    return originalJson(body);
  };

  const originalSend = res.send.bind(res);
  res.send = (body) => {
    if (responseBody === null) responseBody = body;
    return originalSend(body);
  };

  if (shouldTrace) {
    logger.info('HTTP request', { method: req.method, path: req.path });
    logger.debug('HTTP request details', {
      method: req.method,
      path: req.path,
      query: sanitizeForLog(req.query || {}),
      body: sanitizeForLog(req.body || null)
    });
  }

  res.on('finish', () => {
    if (!shouldTrace) return;
    logger.info('HTTP response', {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs: Date.now() - startedAt
    });
    logger.debug('HTTP response details', {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs: Date.now() - startedAt,
      body: sanitizeForLog(responseBody)
    });
  });

  next();
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, status: 'healthy' });
});

app.use('/api/enrollment', createEnrollmentRouter({ db, enrollmentService, logger, config }));

app.use((error, _req, res, _next) => {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  logger.error('Unhandled request error', {
    status,
    message: error?.message || 'Unknown error',
    details: error?.details || null
  });

  const payload = {
    error: status >= 500 ? 'Internal Server Error' : 'Request Failed',
    message: error?.message || 'Unknown error'
  };

  if (error?.details && (status < 500 || config.app.exposeErrorDetails)) {
    payload.details = error.details;
  }

  res.status(status).json(payload);
});

const server = app.listen(config.port, () => {
  logger.info(`Server listening on http://localhost:${config.port}`);
  logger.info('Runtime config', {
    pingoneRegionBaseUrl: config.pingone.regionBaseUrl,
    pingoneEnvId: config.pingone.envId,
    pingoneVerifyPolicyId: config.pingone.verifyPolicyId || null,
    pingonePopulationId: config.pingone.populationId || null,
    pingoneRedirectUrl: config.pingone.verifyRedirectUrl || null,
    keylessAuthenticationServiceUrl: config.keyless.authenticationServiceUrl,
    keylessCustomer: config.keyless.customer,
    keylessWebSdkWsUrlDerived: config.keyless.webSdk.wsUrl,
    sqlitePath: config.sqlitePath
  });
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
