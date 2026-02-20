const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SqliteStore } = require('../src/db/sqlite');
const { EnrollmentService } = require('../src/services/enrollmentService');

function createTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-recognize-test-'));
  return {
    dbPath: path.join(dir, 'app.db'),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  };
}

async function waitForTerminalState(db, runId, timeoutMs = 2000) {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const status = db.getStatus(runId);
    if (status && (status.status === 'DONE' || status.status === 'FAILED')) {
      return status;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  throw new Error('Timed out waiting for terminal state');
}

function defaultConfig(dbPath) {
  return {
    sqlitePath: dbPath,
    verifyPolling: {
      intervalMs: 1,
      timeoutMs: 20
    }
  };
}

test('EnrollmentService completes happy path including client-state export', async () => {
  const temp = createTempDb();
  const db = new SqliteStore(temp.dbPath);

  const pingoneClient = {
    ensureUserExists: async () => ({ pingoneUserId: 'p-user-1', created: false }),
    createVerifyTransaction: async () => ({ verifyTransactionId: 'tx-1', verifyUrl: 'https://verify-url' }),
    waitForVerifyCompletion: async () => ({ id: 'tx-1', status: 'COMPLETED' }),
    getSelfieVerifiedData: async () => ({
      verifiedDataId: 'selfie-1',
      verifiedDataType: 'SELFIE',
      imageBase64: Buffer.from('image-bytes').toString('base64')
    })
  };

  const keylessClient = {
    enrollImage: async () => ({
      alreadyExists: false,
      imageAlgorithm: 'AES-GCM-SIV',
      keylessUserId: 'k-user-1',
      transactionJwt: 'jwt-token',
      seedEntropy: 'seed-value'
    }),
    exportClientState: async () => ({ clientStateCiphertextB64: 'ZXhwb3J0ZWQ=' })
  };

  const service = new EnrollmentService({
    db,
    pingoneClient,
    keylessClient,
    config: defaultConfig(temp.dbPath)
  });

  const started = await service.startEnrollment('happy@example.com');
  assert.equal(started.status, 'VERIFY_PENDING');
  assert.equal(started.verifyUrl, 'https://verify-url');

  const finalStatus = await waitForTerminalState(db, started.runId);
  assert.equal(finalStatus.status, 'DONE');

  const result = db.getResult(started.runId);
  assert.equal(result.status, 'DONE');
  assert.equal(result.image_algorithm, 'AES-GCM-SIV');
  assert.equal(result.client_state_exported, 1);
  assert.equal(result.keyless_user_id, 'k-user-1');

  db.close();
  temp.cleanup();
});

test('EnrollmentService marks run failed when verify polling times out', async () => {
  const temp = createTempDb();
  const db = new SqliteStore(temp.dbPath);

  const pingoneClient = {
    ensureUserExists: async () => ({ pingoneUserId: 'p-user-2', created: false }),
    createVerifyTransaction: async () => ({ verifyTransactionId: 'tx-2', verifyUrl: 'https://verify-url' }),
    waitForVerifyCompletion: async () => {
      throw new Error('Timed out waiting for PingOne Verify completion');
    },
    getSelfieVerifiedData: async () => {
      throw new Error('should not be called');
    }
  };

  const keylessClient = {
    enrollImage: async () => {
      throw new Error('should not be called');
    },
    exportClientState: async () => {
      throw new Error('should not be called');
    }
  };

  const service = new EnrollmentService({
    db,
    pingoneClient,
    keylessClient,
    config: defaultConfig(temp.dbPath)
  });

  const started = await service.startEnrollment('timeout@example.com');
  const finalStatus = await waitForTerminalState(db, started.runId);
  assert.equal(finalStatus.status, 'FAILED');
  assert.match(finalStatus.error, /Timed out/i);

  db.close();
  temp.cleanup();
});

test('EnrollmentService deletes newly created PingOne user when Verify is cancelled', async () => {
  const temp = createTempDb();
  const db = new SqliteStore(temp.dbPath);

  let deletedUserId = null;

  const pingoneClient = {
    ensureUserExists: async () => ({ pingoneUserId: 'p-user-cancel', created: true }),
    createVerifyTransaction: async () => ({
      verifyTransactionId: 'tx-cancel',
      verifyUrl: 'https://verify-url'
    }),
    waitForVerifyCompletion: async () => {
      const error = new Error('Verify transaction failed with state: CANCELLED');
      error.verifyState = 'CANCELLED';
      throw error;
    },
    deleteUser: async (userId) => {
      deletedUserId = userId;
    },
    getSelfieVerifiedData: async () => {
      throw new Error('should not be called');
    }
  };

  const keylessClient = {
    enrollImage: async () => {
      throw new Error('should not be called');
    },
    exportClientState: async () => {
      throw new Error('should not be called');
    }
  };

  const service = new EnrollmentService({
    db,
    pingoneClient,
    keylessClient,
    config: defaultConfig(temp.dbPath)
  });

  const started = await service.startEnrollment('cancelled@example.com');
  const finalStatus = await waitForTerminalState(db, started.runId);

  assert.equal(finalStatus.status, 'FAILED');
  assert.equal(deletedUserId, 'p-user-cancel');
  assert.equal(finalStatus.pingone_user_id, null);
  assert.match(finalStatus.error || '', /temporary pingone user deleted/i);

  db.close();
  temp.cleanup();
});

test('EnrollmentService exports client state even when Keyless user already exists', async () => {
  const temp = createTempDb();
  const db = new SqliteStore(temp.dbPath);

  let exportCalled = false;

  const pingoneClient = {
    ensureUserExists: async () => ({ pingoneUserId: 'p-user-3', created: false }),
    createVerifyTransaction: async () => ({ verifyTransactionId: 'tx-3', verifyUrl: 'https://verify-url' }),
    waitForVerifyCompletion: async () => ({ id: 'tx-3', status: 'COMPLETED' }),
    getSelfieVerifiedData: async () => ({
      verifiedDataId: 'selfie-2',
      verifiedDataType: 'SELFIE',
      imageBase64: Buffer.from('image-bytes').toString('base64')
    })
  };

  const keylessClient = {
    enrollImage: async () => ({
      alreadyExists: true,
      imageAlgorithm: 'AES-GCM',
      keylessUserId: 'k-existing'
    }),
    exportClientState: async () => {
      exportCalled = true;
      return { clientStateCiphertextB64: 'unused' };
    }
  };

  const service = new EnrollmentService({
    db,
    pingoneClient,
    keylessClient,
    config: defaultConfig(temp.dbPath)
  });

  const started = await service.startEnrollment('exists@example.com');
  const finalStatus = await waitForTerminalState(db, started.runId);

  assert.equal(finalStatus.status, 'DONE');
  assert.equal(exportCalled, true);

  const result = db.getResult(started.runId);
  assert.equal(result.client_state_exported, 1);
  assert.match(result.notes, /already exists/i);
  assert.doesNotMatch(result.notes || '', /export failed|export skipped/i);

  db.close();
  temp.cleanup();
});

test('EnrollmentService completes run when client-state export fails', async () => {
  const temp = createTempDb();
  const db = new SqliteStore(temp.dbPath);

  const pingoneClient = {
    ensureUserExists: async () => ({ pingoneUserId: 'p-user-3b', created: false }),
    createVerifyTransaction: async () => ({ verifyTransactionId: 'tx-3b', verifyUrl: 'https://verify-url' }),
    waitForVerifyCompletion: async () => ({ id: 'tx-3b', status: 'COMPLETED' }),
    getSelfieVerifiedData: async () => ({
      verifiedDataId: 'selfie-3b',
      verifiedDataType: 'SELFIE',
      imageBase64: Buffer.from('image-bytes').toString('base64')
    })
  };

  const keylessClient = {
    enrollImage: async () => ({
      alreadyExists: false,
      imageAlgorithm: 'AES-GCM-SIV',
      keylessUserId: 'k-user-3b'
    }),
    exportClientState: async () => {
      const error = new Error('Export endpoint rejected request');
      error.status = 400;
      throw error;
    }
  };

  const service = new EnrollmentService({
    db,
    pingoneClient,
    keylessClient,
    config: defaultConfig(temp.dbPath)
  });

  const started = await service.startEnrollment('exportfail@example.com');
  const finalStatus = await waitForTerminalState(db, started.runId);

  assert.equal(finalStatus.status, 'DONE');
  assert.equal(finalStatus.message, 'Enrollment completed; client-state export failed');

  const result = db.getResult(started.runId);
  assert.equal(result.client_state_exported, 0);
  assert.match(result.notes || '', /client-state export failed/i);

  db.close();
  temp.cleanup();
});

test('EnrollmentService marks run failed when selfie is missing from verified data', async () => {
  const temp = createTempDb();
  const db = new SqliteStore(temp.dbPath);

  const pingoneClient = {
    ensureUserExists: async () => ({ pingoneUserId: 'p-user-4', created: false }),
    createVerifyTransaction: async () => ({ verifyTransactionId: 'tx-4', verifyUrl: 'https://verify-url' }),
    waitForVerifyCompletion: async () => ({ id: 'tx-4', status: 'COMPLETED' }),
    getSelfieVerifiedData: async () => {
      throw new Error('No SELFIE verified data with IMAGE payload was found');
    }
  };

  const keylessClient = {
    enrollImage: async () => {
      throw new Error('should not be called');
    },
    exportClientState: async () => {
      throw new Error('should not be called');
    }
  };

  const service = new EnrollmentService({
    db,
    pingoneClient,
    keylessClient,
    config: defaultConfig(temp.dbPath)
  });

  const started = await service.startEnrollment('noselfie@example.com');
  const finalStatus = await waitForTerminalState(db, started.runId);

  assert.equal(finalStatus.status, 'FAILED');
  assert.match(finalStatus.error, /no selfie verified data/i);

  db.close();
  temp.cleanup();
});

test('EnrollmentService reuses previously verified selfie when still available in PingOne', async () => {
  const temp = createTempDb();
  const db = new SqliteStore(temp.dbPath);

  const previousRunId = db.createRun('reuse@example.com');
  db.upsertPingoneArtifacts(previousRunId, {
    pingone_user_id: 'p-user-reuse',
    verify_transaction_id: 'tx-reuse',
    verified_data_id: 'selfie-reuse',
    verified_data_type: 'SELFIE'
  });
  db.updateRun(previousRunId, {
    status: 'DONE',
    step: 'DONE',
    message: 'previous run complete'
  });

  let ensureUserCalled = false;
  let createVerifyCalled = false;

  const pingoneClient = {
    ensureUserExists: async () => {
      ensureUserCalled = true;
      return { pingoneUserId: 'should-not-run', created: false };
    },
    createVerifyTransaction: async () => {
      createVerifyCalled = true;
      return { verifyTransactionId: 'should-not-run', verifyUrl: 'https://verify-url' };
    },
    waitForVerifyCompletion: async () => ({ id: 'unused', status: 'COMPLETED' }),
    getSelfieVerifiedData: async () => ({
      verifiedDataId: 'unused',
      verifiedDataType: 'SELFIE',
      imageBase64: Buffer.from('unused').toString('base64')
    }),
    getVerifiedDataById: async () => ({
      id: 'selfie-reuse',
      type: 'SELFIE',
      data: { IMAGE: Buffer.from('reused-image').toString('base64'), FORMAT: 'JPEG' }
    })
  };

  const keylessClient = {
    enrollImage: async () => ({
      alreadyExists: false,
      imageAlgorithm: 'AES-GCM',
      keylessUserId: 'k-user-reuse'
    }),
    exportClientState: async () => ({ clientStateCiphertextB64: 'unused' })
  };

  const service = new EnrollmentService({
    db,
    pingoneClient,
    keylessClient,
    config: defaultConfig(temp.dbPath)
  });

  const started = await service.startEnrollment('reuse@example.com');
  assert.equal(started.resumed, true);
  assert.equal(started.status, 'SELFIE_RETRIEVED');

  const finalStatus = await waitForTerminalState(db, started.runId);
  assert.equal(finalStatus.status, 'DONE');
  assert.equal(ensureUserCalled, false);
  assert.equal(createVerifyCalled, false);
  assert.equal(finalStatus.verified_data_reused, 1);
  assert.equal(finalStatus.reused_from_run_id, previousRunId);

  db.close();
  temp.cleanup();
});

test('EnrollmentService falls back to fresh Verify when previous verified selfie is expired', async () => {
  const temp = createTempDb();
  const db = new SqliteStore(temp.dbPath);

  const previousRunId = db.createRun('expired@example.com');
  db.upsertPingoneArtifacts(previousRunId, {
    pingone_user_id: 'p-user-old',
    verify_transaction_id: 'tx-old',
    verified_data_id: 'selfie-old',
    verified_data_type: 'SELFIE'
  });
  db.updateRun(previousRunId, {
    status: 'DONE',
    step: 'DONE',
    message: 'previous run complete'
  });

  let verifyCreated = false;

  const pingoneClient = {
    ensureUserExists: async () => ({ pingoneUserId: 'p-user-new', created: false }),
    createVerifyTransaction: async () => {
      verifyCreated = true;
      return { verifyTransactionId: 'tx-new', verifyUrl: 'https://verify-url' };
    },
    waitForVerifyCompletion: async () => ({ id: 'tx-new', status: 'COMPLETED' }),
    getSelfieVerifiedData: async () => ({
      verifiedDataId: 'selfie-new',
      verifiedDataType: 'SELFIE',
      imageBase64: Buffer.from('fresh-image').toString('base64')
    }),
    getVerifiedDataById: async () => {
      const error = new Error('verified data not found');
      error.status = 404;
      throw error;
    }
  };

  const keylessClient = {
    enrollImage: async () => ({
      alreadyExists: false,
      imageAlgorithm: 'AES-GCM',
      keylessUserId: 'k-user-new'
    }),
    exportClientState: async () => ({ clientStateCiphertextB64: 'unused' })
  };

  const service = new EnrollmentService({
    db,
    pingoneClient,
    keylessClient,
    config: defaultConfig(temp.dbPath)
  });

  const started = await service.startEnrollment('expired@example.com');
  assert.equal(started.resumed, false);
  assert.equal(started.status, 'VERIFY_PENDING');
  assert.equal(verifyCreated, true);

  const finalStatus = await waitForTerminalState(db, started.runId);
  assert.equal(finalStatus.status, 'DONE');
  assert.equal(finalStatus.verified_data_reused, 0);
  assert.equal(finalStatus.reused_from_run_id, null);
  assert.notEqual(started.runId, previousRunId);

  db.close();
  temp.cleanup();
});

test('EnrollmentService startSignIn routes existing PingOne users to KEYLESS_AUTH mode', async () => {
  const temp = createTempDb();
  const db = new SqliteStore(temp.dbPath);

  let startEnrollmentCalled = false;

  const pingoneClient = {
    findExistingUser: async () => ({ id: 'p-existing-1' })
  };

  const keylessClient = {
    isUserEnrolled: async () => true
  };
  const service = new EnrollmentService({
    db,
    pingoneClient,
    keylessClient,
    config: defaultConfig(temp.dbPath)
  });

  service.startEnrollment = async () => {
    startEnrollmentCalled = true;
    return { runId: 'should-not-happen' };
  };

  const result = await service.startSignIn('existing@example.com');
  assert.equal(result.mode, 'KEYLESS_AUTH');
  assert.equal(result.status, 'KEYLESS_AUTH_PENDING');
  assert.equal(result.pingoneUserId, 'p-existing-1');
  assert.equal(startEnrollmentCalled, false);

  db.close();
  temp.cleanup();
});

test('EnrollmentService startSignIn routes existing PingOne users without Keyless enrollment to VERIFY_ENROLL mode', async () => {
  const temp = createTempDb();
  const db = new SqliteStore(temp.dbPath);

  const pingoneClient = {
    findExistingUser: async () => ({ id: 'p-existing-2' })
  };

  let startEnrollmentCalled = false;
  const keylessClient = {
    isUserEnrolled: async () => false
  };
  const service = new EnrollmentService({
    db,
    pingoneClient,
    keylessClient,
    config: defaultConfig(temp.dbPath)
  });

  service.startEnrollment = async () => {
    startEnrollmentCalled = true;
    return {
      runId: 'run-existing-not-enrolled',
      verifyUrl: 'https://verify-url',
      status: 'VERIFY_PENDING'
    };
  };

  const result = await service.startSignIn('existing-not-enrolled@example.com');
  assert.equal(result.mode, 'VERIFY_ENROLL');
  assert.equal(result.runId, 'run-existing-not-enrolled');
  assert.equal(result.status, 'VERIFY_PENDING');
  assert.equal(startEnrollmentCalled, true);

  db.close();
  temp.cleanup();
});

test('EnrollmentService startSignIn routes new users to VERIFY_ENROLL mode', async () => {
  const temp = createTempDb();
  const db = new SqliteStore(temp.dbPath);

  const pingoneClient = {
    findExistingUser: async () => null
  };

  const keylessClient = {
    isUserEnrolled: async () => false
  };
  const service = new EnrollmentService({
    db,
    pingoneClient,
    keylessClient,
    config: defaultConfig(temp.dbPath)
  });

  service.startEnrollment = async () => ({
    runId: 'run-123',
    verifyUrl: 'https://verify-url',
    status: 'VERIFY_PENDING'
  });

  const result = await service.startSignIn('newuser@example.com');
  assert.equal(result.mode, 'VERIFY_ENROLL');
  assert.equal(result.runId, 'run-123');
  assert.equal(result.status, 'VERIFY_PENDING');

  db.close();
  temp.cleanup();
});
