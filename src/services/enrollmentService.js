class EnrollmentService {
  constructor({ db, pingoneClient, keylessClient, config, logger = null }) {
    this.db = db;
    this.pingoneClient = pingoneClient;
    this.keylessClient = keylessClient;
    this.config = config;
    this.logger = logger;
    this.activeRuns = new Set();
  }

  setRunState(runId, fields, details = {}) {
    this.db.updateRun(runId, fields);
    this.logger?.info('Enrollment step', {
      runId,
      status: fields?.status || null,
      step: fields?.step || null,
      message: fields?.message || null,
      ...details
    });
  }

  isVerifiedDataExpiredError(error) {
    const status = Number(error?.status || 0);
    if (status === 404 || status === 410) return true;

    const raw = (() => {
      if (typeof error?.details === 'string') return error.details;
      if (error?.details) return JSON.stringify(error.details);
      return error?.message || '';
    })().toLowerCase();

    if (status === 400 || status === 422) {
      return raw.includes('expired') || raw.includes('not found') || raw.includes('invalid');
    }

    return raw.includes('verified data') && (raw.includes('expired') || raw.includes('not found'));
  }

  isVerifyCancellationError(error) {
    const state = String(error?.verifyState || '').toUpperCase();
    if (state === 'CANCELLED' || state === 'CANCELED') return true;

    const raw = (() => {
      if (typeof error?.details === 'string') return `${error?.message || ''} ${error.details}`;
      if (error?.details) return `${error?.message || ''} ${JSON.stringify(error.details)}`;
      return error?.message || '';
    })().toUpperCase();

    return raw.includes('STATE: CANCELLED') || raw.includes('STATE: CANCELED');
  }

  async tryReuseSelfieFromPreviousRun(username) {
    const candidate = this.db.findLatestReusableVerifiedData(username);
    if (!candidate) return null;

    try {
      const detailed = await this.pingoneClient.getVerifiedDataById(
        candidate.pingone_user_id,
        candidate.verify_transaction_id,
        candidate.verified_data_id
      );

      if (!detailed?.data?.IMAGE) {
        return null;
      }

      return {
        sourceRunId: candidate.run_id,
        pingoneUserId: candidate.pingone_user_id,
        verifyTransactionId: candidate.verify_transaction_id,
        verifyUrl: candidate.verify_url || null,
        verifyCode: candidate.verify_code || null,
        verifyQrUrl: candidate.verify_qr_url || null,
        selfie: {
          verifiedDataId: detailed.id || candidate.verified_data_id,
          verifiedDataType: detailed.type || candidate.verified_data_type || 'SELFIE',
          imageBase64: detailed.data.IMAGE,
          format: detailed.data.FORMAT || 'JPEG'
        }
      };
    } catch (error) {
      if (this.isVerifiedDataExpiredError(error)) {
        return null;
      }
      throw error;
    }
  }

  async startEnrollment(username) {
    const runId = this.db.createRun(username);
    this.logger?.debug('Enrollment run created', { runId, username });

    try {
      this.setRunState(runId, {
        status: 'PINGONE_USER_READY',
        step: 'PINGONE_USER_READY',
        message: 'Checking for reusable PingOne verified data'
      });

      const reusable = await this.tryReuseSelfieFromPreviousRun(username);
      if (reusable) {
        this.logger?.debug('Reusing previous verified data', {
          runId,
          sourceRunId: reusable.sourceRunId,
          pingoneUserId: reusable.pingoneUserId,
          verifiedDataId: reusable.selfie.verifiedDataId
        });
        this.db.upsertPingoneArtifacts(runId, {
          pingone_user_id: reusable.pingoneUserId,
          verify_transaction_id: reusable.verifyTransactionId,
          verify_url: reusable.verifyUrl,
          verify_code: reusable.verifyCode,
          verify_qr_url: reusable.verifyQrUrl,
          verified_data_id: reusable.selfie.verifiedDataId,
          verified_data_type: reusable.selfie.verifiedDataType,
          verified_data_reused: 1,
          reused_from_run_id: reusable.sourceRunId
        });

        this.continueEnrollment({
          runId,
          username,
          pingoneUserId: reusable.pingoneUserId,
          verifyTransactionId: reusable.verifyTransactionId,
          selfie: reusable.selfie,
          pingoneUserCreated: false
        });

        return {
          runId,
          verifyUrl: reusable.verifyUrl,
          verifyCode: reusable.verifyCode,
          verifyQrUrl: reusable.verifyQrUrl,
          status: 'SELFIE_RETRIEVED',
          resumed: true,
          resumedFromRunId: reusable.sourceRunId
        };
      }

      this.setRunState(runId, {
        status: 'PINGONE_USER_READY',
        step: 'PINGONE_USER_READY',
        message: 'Ensuring PingOne user exists'
      });

      const user = await this.pingoneClient.ensureUserExists(username);
      this.logger?.debug('PingOne user resolved', {
        runId,
        username,
        pingoneUserId: user.pingoneUserId
      });
      this.db.upsertPingoneArtifacts(runId, {
        pingone_user_id: user.pingoneUserId,
        verified_data_reused: 0,
        reused_from_run_id: null
      });

      this.setRunState(runId, {
        status: 'VERIFY_PENDING',
        step: 'VERIFY_PENDING',
        message: 'Creating PingOne Verify transaction'
      });

      const verify = await this.pingoneClient.createVerifyTransaction(user.pingoneUserId);
      this.logger?.debug('Verify transaction created', {
        runId,
        verifyTransactionId: verify.verifyTransactionId,
        hasVerifyUrl: Boolean(verify.verifyUrl),
        hasVerifyCode: Boolean(verify.verifyCode)
      });
      this.db.upsertPingoneArtifacts(runId, {
        verify_transaction_id: verify.verifyTransactionId,
        verify_url: verify.verifyUrl || null,
        verify_code: verify.verifyCode || null,
        verify_qr_url: verify.qrUrl || null
      });

      this.setRunState(runId, {
        status: 'VERIFY_PENDING',
        step: 'VERIFY_PENDING',
        message: 'Waiting for user to complete PingOne Verify'
      });

      this.continueEnrollment({
        runId,
        username,
        pingoneUserId: user.pingoneUserId,
        verifyTransactionId: verify.verifyTransactionId,
        pingoneUserCreated: Boolean(user.created)
      });

      return {
        runId,
        verifyUrl: verify.verifyUrl,
        verifyCode: verify.verifyCode || null,
        verifyQrUrl: verify.qrUrl || null,
        status: 'VERIFY_PENDING',
        resumed: false,
        resumedFromRunId: null
      };
    } catch (error) {
      this.markFailed(runId, error);
      throw error;
    }
  }

  async startSignIn(username) {
    const existing = await this.pingoneClient.findExistingUser(username);
    if (existing?.id) {
      const enrolledInKeyless = await this.keylessClient.isUserEnrolled({ username });
      if (!enrolledInKeyless) {
        this.logger?.info('Sign-in path selected: VERIFY_ENROLL (existing PingOne user not enrolled in Keyless)', {
          username,
          pingoneUserId: existing.id
        });
        const enrollment = await this.startEnrollment(username);
        return {
          mode: 'VERIFY_ENROLL',
          ...enrollment
        };
      }

      this.logger?.debug('Sign-in path selected: KEYLESS_AUTH', {
        username,
        pingoneUserId: existing.id
      });
      return {
        mode: 'KEYLESS_AUTH',
        status: 'KEYLESS_AUTH_PENDING',
        username,
        pingoneUserId: existing.id
      };
    }

    const enrollment = await this.startEnrollment(username);
    this.logger?.debug('Sign-in path selected: VERIFY_ENROLL', {
      username,
      runId: enrollment.runId
    });
    return {
      mode: 'VERIFY_ENROLL',
      ...enrollment
    };
  }

  async continueEnrollment(context) {
    const {
      runId,
      username,
      pingoneUserId,
      verifyTransactionId,
      selfie: providedSelfie,
      pingoneUserCreated = false
    } = context;

    if (this.activeRuns.has(runId)) return;
    this.activeRuns.add(runId);

    try {
      let selfie = providedSelfie || null;
      if (selfie) {
        this.setRunState(runId, {
          status: 'VERIFY_COMPLETED',
          step: 'VERIFY_COMPLETED',
          message: 'Reused previously verified PingOne selfie'
        });

        this.setRunState(runId, {
          status: 'SELFIE_RETRIEVED',
          step: 'SELFIE_RETRIEVED',
          message: 'Selfie image reused from existing PingOne verified data'
        });
      } else {
        await this.pingoneClient.waitForVerifyCompletion({
          userId: pingoneUserId,
          verifyTransactionId,
          intervalMs: this.config.verifyPolling.intervalMs,
          timeoutMs: this.config.verifyPolling.timeoutMs,
          onTick: ({ state }) => {
            this.setRunState(runId, {
              status: 'VERIFY_PENDING',
              step: 'VERIFY_PENDING',
              message: `Waiting for PingOne Verify completion (state: ${state || 'PENDING'})`
            });
          }
        });

        this.setRunState(runId, {
          status: 'VERIFY_COMPLETED',
          step: 'VERIFY_COMPLETED',
          message: 'PingOne Verify completed'
        });

        selfie = await this.pingoneClient.getSelfieVerifiedData(pingoneUserId, verifyTransactionId);
        this.db.upsertPingoneArtifacts(runId, {
          verified_data_id: selfie.verifiedDataId,
          verified_data_type: selfie.verifiedDataType
        });

        this.setRunState(runId, {
          status: 'SELFIE_RETRIEVED',
          step: 'SELFIE_RETRIEVED',
          message: 'Selfie image retrieved from PingOne verified data'
        });
      }

      this.setRunState(runId, {
        status: 'KEYLESS_ENROLLING',
        step: 'KEYLESS_ENROLLING',
        message: 'Encrypting selfie and enrolling user in Keyless'
      });

      const imageBuffer = Buffer.from(selfie.imageBase64, 'base64');
      const enrollment = await this.keylessClient.enrollImage({
        username,
        imageBuffer
      });
      this.logger?.debug('Keyless enrollment response received', {
        runId,
        alreadyExists: enrollment.alreadyExists,
        hasKeylessUserId: Boolean(enrollment.keylessUserId),
        hasTransactionJwt: Boolean(enrollment.transactionJwt),
        hasSeedEntropy: Boolean(enrollment.seedEntropy)
      });

      let notes = '';
      if (enrollment.fallbackReason) {
        notes += `Encryption fallback used: ${enrollment.fallbackReason}`;
      }
      if (enrollment.alreadyExists) {
        notes += `${notes ? ' | ' : ''}Keyless user already exists; treated as success`;
      }

      this.db.upsertKeylessArtifacts(runId, {
        keyless_user_id: enrollment.keylessUserId || null,
        image_algorithm: enrollment.imageAlgorithm,
        notes: notes || null
      });

      this.setRunState(runId, {
        status: 'KEYLESS_ENROLLED',
        step: 'KEYLESS_ENROLLED',
        message: enrollment.alreadyExists
          ? 'Keyless enrollment skipped: user already exists'
          : 'Keyless image enrollment completed'
      });

      this.setRunState(runId, {
        status: 'CLIENT_STATE_EXPORTING',
        step: 'CLIENT_STATE_EXPORTING',
        message: 'Exporting Keyless client state'
      });

      try {
        const exported = await this.keylessClient.exportClientState({
          username
        });
        this.logger?.debug('Keyless client state export completed', {
          runId,
          ciphertextLength: exported.clientStateCiphertextB64?.length || 0
        });

        this.db.upsertKeylessArtifacts(runId, {
          client_state_exported: 1,
          client_state_ciphertext_b64: exported.clientStateCiphertextB64
        });

        this.setRunState(runId, {
          status: 'CLIENT_STATE_EXPORTED',
          step: 'CLIENT_STATE_EXPORTED',
          message: 'Keyless client state exported'
        });

        this.setRunState(runId, {
          status: 'DONE',
          step: 'DONE',
          message: 'Enrollment flow completed successfully'
        });
      } catch (exportError) {
        this.logger?.warn('Keyless client state export failed', {
          runId,
          message: exportError?.message || 'Unknown error',
          status: exportError?.status || null
        });

        const exportMessage = (exportError?.message || 'Unknown error').slice(0, 1000);
        this.db.upsertKeylessArtifacts(runId, {
          client_state_exported: 0,
          notes: `${notes ? `${notes} | ` : ''}Client-state export failed: ${exportMessage}`
        });

        this.setRunState(runId, {
          status: 'DONE',
          step: 'DONE',
          message: 'Enrollment completed; client-state export failed'
        });
      }
    } catch (error) {
      let failureError = error;

      if (pingoneUserCreated && pingoneUserId && this.isVerifyCancellationError(error)) {
        let cleanupMessage = null;
        try {
          await this.pingoneClient.deleteUser(pingoneUserId);
          this.db.upsertPingoneArtifacts(runId, { pingone_user_id: null });
          cleanupMessage = 'Temporary PingOne user deleted after Verify cancellation';
          this.logger?.info('PingOne user cleanup completed', {
            runId,
            pingoneUserId
          });
        } catch (cleanupError) {
          cleanupMessage = `Failed to delete temporary PingOne user after Verify cancellation: ${
            cleanupError?.message || 'Unknown error'
          }`;
          this.logger?.warn('PingOne user cleanup failed', {
            runId,
            pingoneUserId,
            message: cleanupError?.message || 'Unknown error'
          });
        }

        const mergedError = new Error(`${error?.message || 'Unknown error'} | ${cleanupMessage}`);
        if (Object.prototype.hasOwnProperty.call(error || {}, 'status')) {
          mergedError.status = error.status;
        }
        if (Object.prototype.hasOwnProperty.call(error || {}, 'details')) {
          mergedError.details = error.details;
        }
        failureError = mergedError;
      }

      this.logger?.error('Enrollment flow failed', {
        runId,
        message: failureError?.message || 'Unknown error',
        status: failureError?.status || null
      });
      this.markFailed(runId, failureError);
    } finally {
      this.activeRuns.delete(runId);
    }
  }

  markFailed(runId, error) {
    const details = error?.details ? ` ${JSON.stringify(error.details)}` : '';
    const message = (error?.message || 'Unknown error') + details;

    this.setRunState(runId, {
      status: 'FAILED',
      step: 'FAILED',
      message: 'Enrollment failed',
      error: message.slice(0, 8000)
    });
  }
}

module.exports = {
  EnrollmentService
};
