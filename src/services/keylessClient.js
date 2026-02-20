const { HttpError } = require('../utils/errors');
const { encryptImageForKeyless, createClientStateProtectionHeaders } = require('./keylessCrypto');
const { sanitizeForLog, sanitizeHeaders, trimString } = require('../utils/logSanitizer');

function parseJsonMaybe(buffer) {
  const text = buffer.toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function looksLikeUserExists(status, payload) {
  if (status === 409) return true;
  if (!payload) return false;

  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const normalized = raw.toLowerCase();
  return normalized.includes('already exists') || normalized.includes('user exists');
}

function pickAny(obj, keys) {
  if (!obj) return null;
  for (const key of keys) {
    if (obj[key]) return obj[key];
  }
  return null;
}

function payloadToText(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function joinUrl(baseUrl, path) {
  if (!baseUrl) {
    throw new Error('KEYLESS_AUTHENTICATION_SERVICE_URL is required');
  }

  try {
    return new URL(path, `${baseUrl}/`).toString();
  } catch (error) {
    throw new Error(`Invalid Keyless URL configuration: ${error.message}`);
  }
}

function firstSegmentFromEmail(value) {
  const str = String(value || '');
  const index = str.indexOf('@');
  if (index <= 0) return str;
  return str.slice(0, index);
}

class KeylessClient {
  constructor(config, fetchImpl = fetch, logger = null) {
    this.config = config;
    this.fetch = fetchImpl;
    this.logger = logger;
  }

  resolveEnrollmentUserId(username) {
    if (this.config.enrollmentUserId) {
      return this.config.enrollmentUserId;
    }

    const mode = String(this.config.enrollmentUserMode || 'email').toLowerCase();
    if (mode === 'local-part') {
      return firstSegmentFromEmail(username);
    }

    return username;
  }

  baseHeaders(extra = {}) {
    const headers = {
      accept: 'application/json',
      ...extra
    };

    if (this.config.apiKey) {
      headers[this.config.apiKeyHeader] = this.config.apiKey;
    }

    return headers;
  }

  async call(path, init = {}) {
    const method = init.method || 'GET';
    const url = joinUrl(this.config.baseUrl, path);
    const headers = this.baseHeaders(init.headers);

    this.logger?.info('Keyless request', {
      method,
      path
    });
    this.logger?.debug('Keyless request details', {
      method,
      path,
      url,
      headers: sanitizeHeaders(headers),
      body: sanitizeForLog(init.body)
    });

    const startedAt = Date.now();
    const response = await this.fetch(url, {
      ...init,
      headers
    });

    const contentType = response.headers.get('content-type') || '';
    const rawBuffer = Buffer.from(await response.arrayBuffer());

    const json = contentType.includes('application/json') ? parseJsonMaybe(rawBuffer) : null;
    const text = json ? null : rawBuffer.toString('utf8');
    const responseBody = json
      ? sanitizeForLog(json)
      : {
          contentType: contentType || null,
          bytes: rawBuffer.length,
          textPreview: contentType.includes('application/octet-stream') ? null : trimString(text, 600)
        };

    this.logger?.debug('Keyless response details', {
      method,
      path,
      url,
      status: response.status,
      ok: response.ok,
      durationMs: Date.now() - startedAt,
      contentType: contentType || null,
      body: responseBody
    });

    return {
      ok: response.ok,
      status: response.status,
      headers: response.headers,
      json,
      text,
      rawBuffer
    };
  }

  async enrollImage({ username, imageBuffer }) {
    if (!this.config.customer) {
      throw new Error('KEYLESS_CUSTOMER is required');
    }

    const encrypted = await encryptImageForKeyless(imageBuffer, this.config.publicKeyPem);
    const enrollmentUserId = this.resolveEnrollmentUserId(username);

    const path = `/v1/users/${encodeURIComponent(this.config.customer)}/${encodeURIComponent(enrollmentUserId)}`;
    const imageKeyHeader = this.config.imageKeyHeader || 'KL-Image-Key';
    const imageAlgorithmHeader = this.config.imageAlgorithmHeader || 'KL-Image-Algorithm';
    const scenarioHeader = this.config.scenarioHeader || 'KL-Scenario';
    const keyIdHeader = this.config.keyIdHeader || 'KL-Key-Id';
    const keyAlgorithmHeader = this.config.keyAlgorithmHeader || 'KL-Key-Algorithm';
    const response = await this.call(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        [imageKeyHeader]: encrypted.klImageKeyHex,
        [imageAlgorithmHeader]: encrypted.klImageAlgorithm,
        [scenarioHeader]: this.config.scenario || 'SELFIE',
        ...(this.config.keyId ? { [keyIdHeader]: this.config.keyId } : {}),
        ...(this.config.keyAlgorithm
          ? { [keyAlgorithmHeader]: this.config.keyAlgorithm }
          : { [keyAlgorithmHeader]: 'RSAES-OAEP-SHA-256' })
      },
      body: encrypted.binaryPayload
    });

    const payload = response.json || response.text;

    if (!response.ok) {
      if (looksLikeUserExists(response.status, payload)) {
        return {
          alreadyExists: true,
          imageAlgorithm: encrypted.klImageAlgorithm,
          fallbackReason: encrypted.fallbackReason,
          keylessUserId: pickAny(response.json, ['user_id', 'userId', 'id'])
        };
      }

      throw new HttpError(response.status, 'Keyless image enrollment failed', payload);
    }

    this.logger?.info('Keyless image enrollment completed', {
      username,
      enrollmentUserId,
      keylessUserId: pickAny(response.json, ['user_id', 'userId', 'id']) || null
    });

    return {
      alreadyExists: false,
      imageAlgorithm: encrypted.klImageAlgorithm,
      fallbackReason: encrypted.fallbackReason,
      keylessUserId: pickAny(response.json, ['user_id', 'userId', 'id']),
      transactionJwt: pickAny(response.json, ['transaction_jwt', 'transactionJwt']),
      seedEntropy: pickAny(response.json, ['seed_entropy', 'seedEntropy']),
      raw: response.json || response.text
    };
  }

  async exportClientState({ username }) {
    const encryptionHeaders = await createClientStateProtectionHeaders(this.config.publicKeyPem, {
      keyHeader: this.config.clientStateKeyHeader,
      algorithmHeader: this.config.clientStateAlgorithmHeader,
      algorithm: this.config.clientStateAlgorithm
    });

    const enrollmentUserId = this.resolveEnrollmentUserId(username);
    const path = `/v1/users/${encodeURIComponent(
      this.config.customer
    )}/${encodeURIComponent(enrollmentUserId)}/export-client-state`;
    const keyIdHeader = this.config.keyIdHeader || 'KL-Key-Id';
    const keyAlgorithmHeader = this.config.keyAlgorithmHeader || 'KL-Key-Algorithm';
    const clientStateTypeHeader = this.config.clientStateTypeHeader || 'KL-Client-State-Type';

    const response = await this.call(path, {
      method: 'POST',
      headers: {
        accept: 'application/octet-stream',
        'content-type': 'application/json',
        ...encryptionHeaders,
        ...(this.config.keyId ? { [keyIdHeader]: this.config.keyId } : {}),
        ...(this.config.keyAlgorithm
          ? { [keyAlgorithmHeader]: this.config.keyAlgorithm }
          : { [keyAlgorithmHeader]: 'RSAES-OAEP-SHA-256' }),
        [clientStateTypeHeader]: this.config.clientStateType || 'BACKUP'
      },
      body: JSON.stringify({})
    });

    if (!response.ok) {
      throw new HttpError(response.status, 'Keyless client-state export failed', response.json || response.text);
    }

    this.logger?.info('Keyless client-state export completed', {
      username,
      enrollmentUserId,
      responseContentType: response.headers.get('content-type') || null,
      bytes: response.rawBuffer.length
    });

    if (response.json) {
      const value =
        pickAny(response.json, ['client_state', 'clientState', 'ciphertext', 'encrypted_client_state']) ||
        Buffer.from(JSON.stringify(response.json)).toString('base64');

      return {
        clientStateCiphertextB64: value,
        raw: response.json
      };
    }

    return {
      clientStateCiphertextB64: response.rawBuffer.toString('base64'),
      raw: null
    };
  }

  isUserNotEnrolledError(error) {
    const status = Number(error?.status || 0);
    const raw = payloadToText(error?.details || error?.message || '').toLowerCase();

    if (status === 404) return true;
    if (status === 400 || status === 422) {
      return raw.includes('not found') || raw.includes('unknown user') || raw.includes('user does not exist');
    }

    return (
      raw.includes('user not found') ||
      raw.includes('user does not exist') ||
      raw.includes('unknown user') ||
      raw.includes('not enrolled')
    );
  }

  async isUserEnrolled({ username }) {
    try {
      await this.exportClientState({ username });
      this.logger?.info('Keyless enrollment check: user enrolled', { username });
      return true;
    } catch (error) {
      if (this.isUserNotEnrolledError(error)) {
        this.logger?.info('Keyless enrollment check: user not enrolled', {
          username,
          status: error?.status || null
        });
        return false;
      }
      throw error;
    }
  }
}

module.exports = {
  KeylessClient
};
