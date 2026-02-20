const express = require('express');
const { isValidEmail } = require('../utils/validation');

function createEnrollmentRouter({ db, enrollmentService, logger = null, config = null }) {
  const router = express.Router();

  function parseUsername(body) {
    const username = String(body?.username || '')
      .trim()
      .toLowerCase();

    if (!isValidEmail(username)) {
      return null;
    }

    return username;
  }

  router.post('/start', async (req, res, next) => {
    try {
      const username = parseUsername(req.body);
      if (!username) {
        return res.status(400).json({
          error: 'Validation error',
          message: 'username must be a valid email address'
        });
      }

      logger?.debug('Sign-in request accepted', { username });
      const result = await enrollmentService.startSignIn(username);
      logger?.debug('Sign-in result generated', {
        username,
        mode: result.mode || 'VERIFY_ENROLL',
        runId: result.runId || null,
        status: result.status || null
      });
      return res.status(202).json(result);
    } catch (error) {
      return next(error);
    }
  });

  router.get('/client-config', (_req, res) => {
    const debugLogs = Boolean(config?.app?.debugLogs);
    return res.json({
      debugLogs
    });
  });

  router.get('/keyless-websdk-config', (_req, res) => {
    const keyless = enrollmentService?.config?.keyless || {};
    const webSdk = keyless.webSdk || {};

    const missing = [];
    if (!webSdk.scriptUrl) missing.push('KEYLESS_WEB_SDK_SCRIPT_URL');
    if (!keyless.authenticationServiceUrl) missing.push('KEYLESS_AUTHENTICATION_SERVICE_URL');
    if (!keyless.customer) missing.push('KEYLESS_CUSTOMER');
    if (!webSdk.publicKey) missing.push('KEYLESS_PUBLIC_KEY_PEM or KEYLESS_WEB_SDK_PUBLIC_KEY');
    if (!keyless.keyId) missing.push('KEYLESS_KEY_ID');
    if (!webSdk.scriptIntegrity) missing.push('KEYLESS_WEB_SDK_SCRIPT_INTEGRITY');
    if (!webSdk.wasmUrl || !webSdk.wasmIntegrity) {
      missing.push('KEYLESS_WEB_SDK_WASM_URL/KEYLESS_WEB_SDK_WASM_INTEGRITY');
    }
    if (!webSdk.pthreadsWasmUrl || !webSdk.pthreadsWasmIntegrity) {
      missing.push('KEYLESS_WEB_SDK_PTHREADS_WASM_URL/KEYLESS_WEB_SDK_PTHREADS_WASM_INTEGRITY');
    }

    return res.json({
      enabled: missing.length === 0,
      missing,
      scriptUrl: webSdk.scriptUrl || null,
      scriptIntegrity: webSdk.scriptIntegrity || null,
      wasmUrl: webSdk.wasmUrl || null,
      wasmIntegrity: webSdk.wasmIntegrity || null,
      pthreadsWasmUrl: webSdk.pthreadsWasmUrl || null,
      pthreadsWasmIntegrity: webSdk.pthreadsWasmIntegrity || null,
      customer: keyless.customer || null,
      keyId: keyless.keyId || null,
      publicKey: webSdk.publicKey || null,
      wsUrl: webSdk.wsUrl || null,
      lang: webSdk.lang || 'en',
      theme: webSdk.theme || 'light',
      size: Number(webSdk.size || 375),
      enableCameraInstructions: Boolean(webSdk.enableCameraInstructions)
    });
  });

  router.get('/:runId/status', (req, res) => {
    const status = db.getStatus(req.params.runId);

    if (!status) {
      return res.status(404).json({ error: 'Not found', message: 'runId does not exist' });
    }

    return res.json({
      runId: status.id,
      username: status.username,
      status: status.status,
      step: status.step,
      message: status.message,
      error: status.error || null,
      pingOneUserId: status.pingone_user_id || null,
      verifyTransactionId: status.verify_transaction_id || null,
      verifyUrl: status.verify_url || null,
      verifyCode: status.verify_code || null,
      verifyQrUrl: status.verify_qr_url || null,
      verifiedDataReused: Boolean(status.verified_data_reused),
      reusedFromRunId: status.reused_from_run_id || null,
      keylessUserId: status.keyless_user_id || null,
      clientStateExported: Boolean(status.client_state_exported)
    });
  });

  router.get('/:runId/result', (req, res) => {
    const result = db.getResult(req.params.runId);

    if (!result) {
      return res.status(404).json({ error: 'Not found', message: 'runId does not exist' });
    }

    return res.json({
      runId: result.id,
      username: result.username,
      status: result.status,
      step: result.step,
      message: result.message,
      error: result.error || null,
      createdAt: result.created_at,
      updatedAt: result.updated_at,
      pingOne: {
        userId: result.pingone_user_id || null,
        verifyTransactionId: result.verify_transaction_id || null,
        verifyUrl: result.verify_url || null,
        verifyCode: result.verify_code || null,
        verifyQrUrl: result.verify_qr_url || null,
        verifiedDataId: result.verified_data_id || null,
        verifiedDataType: result.verified_data_type || null,
        verifiedDataReused: Boolean(result.verified_data_reused),
        reusedFromRunId: result.reused_from_run_id || null
      },
      keyless: {
        userId: result.keyless_user_id || null,
        imageAlgorithm: result.image_algorithm || null,
        clientStateExported: Boolean(result.client_state_exported),
        notes: result.notes || null
      }
    });
  });

  router.post('/reset', (req, res) => {
    const username = parseUsername(req.body);
    if (!username) {
      return res.status(400).json({
        error: 'Validation error',
        message: 'username must be a valid email address'
      });
    }

    const deletedRuns = db.deleteRunsByUsername(username);
    logger?.debug('Reset completed', { username, deletedRuns });
    return res.json({
      ok: true,
      username,
      deletedRuns
    });
  });

  return router;
}

module.exports = {
  createEnrollmentRouter
};
