const { HttpError } = require('../utils/errors');
const { sanitizeForLog, sanitizeHeaders, trimString } = require('../utils/logSanitizer');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseJsonSafe(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function getImageFormatFromContentType(contentType) {
  const normalized = String(contentType || '').toLowerCase();
  if (!normalized.startsWith('image/')) return null;
  const subtype = normalized.split('/')[1]?.split(';')[0]?.trim();
  if (!subtype) return 'JPEG';
  return subtype.toUpperCase();
}

function getAuthBaseUrl(regionBaseUrl) {
  const fromRegion = regionBaseUrl.replace('://api.', '://auth.');
  return fromRegion;
}

function extractUsers(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload._embedded?.users)) return payload._embedded.users;
  if (Array.isArray(payload.users)) return payload.users;
  if (Array.isArray(payload._embedded?.resources)) return payload._embedded.resources;
  return [];
}

function extractVerifiedDataItems(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload._embedded?.verifiedData)) return payload._embedded.verifiedData;
  if (Array.isArray(payload.verifiedData)) return payload.verifiedData;
  if (Array.isArray(payload._embedded?.resources)) return payload._embedded.resources;
  return [];
}

function getVerifyUrl(tx) {
  return (
    tx?.webVerificationUrl ||
    tx?.redirectUrl ||
    tx?.verificationUrl ||
    tx?.url ||
    tx?._links?.start?.href ||
    tx?._links?.self?.href ||
    null
  );
}

function getTxState(tx) {
  const value =
    tx?.transactionStatus?.status ||
    tx?.status ||
    tx?.state ||
    tx?.result?.status ||
    tx?.result?.outcome ||
    tx?.verificationStatus ||
    '';

  return String(value).toUpperCase();
}

function isSuccessState(state) {
  return ['DONE', 'COMPLETED', 'SUCCESS', 'APPROVED', 'VERIFIED', 'PASSED'].includes(state);
}

function isFailureState(state) {
  return ['FAILED', 'REJECTED', 'DECLINED', 'CANCELLED', 'CANCELED', 'EXPIRED', 'ERROR'].includes(state);
}

class PingoneClient {
  constructor(config, fetchImpl = fetch, logger = null) {
    this.config = config;
    this.fetch = fetchImpl;
    this.logger = logger;
    this.tokenCache = null;
  }

  async getAccessToken() {
    const now = Date.now();
    if (this.tokenCache && now < this.tokenCache.expiresAtMs) {
      return this.tokenCache.token;
    }

    const authBase = this.config.authBaseUrl || getAuthBaseUrl(this.config.regionBaseUrl);
    const tokenUrl = `${authBase}/${this.config.envId}/as/token`;
    const body = new URLSearchParams({
      grant_type: 'client_credentials'
    });

    this.logger?.debug('PingOne token request', {
      method: 'POST',
      url: tokenUrl,
      headers: sanitizeHeaders({
        'content-type': 'application/x-www-form-urlencoded',
        authorization: 'Basic ***'
      }),
      body: sanitizeForLog(body)
    });
    const startedAt = Date.now();
    const response = await this.fetch(tokenUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization:
          'Basic ' + Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString('base64')
      },
      body
    });

    const raw = await response.text();
    const payload = parseJsonSafe(raw);

    this.logger?.debug('PingOne token response', {
      method: 'POST',
      url: tokenUrl,
      status: response.status,
      ok: response.ok,
      durationMs: Date.now() - startedAt,
      body: sanitizeForLog(payload || trimString(raw, 400))
    });

    if (!response.ok || !payload?.access_token) {
      throw new HttpError(response.status || 500, 'Failed to obtain PingOne access token', payload || raw);
    }

    this.tokenCache = {
      token: payload.access_token,
      expiresAtMs: now + (Math.max(30, Number(payload.expires_in || 60)) - 10) * 1000
    };

    return this.tokenCache.token;
  }

  async request(path, init = {}) {
    const token = await this.getAccessToken();
    const url = `${this.config.regionBaseUrl}${path}`;
    const method = init.method || 'GET';

    const headers = {
      accept: 'application/json',
      authorization: `Bearer ${token}`,
      ...(init.headers || {})
    };

    this.logger?.info('PingOne request', {
      method,
      path
    });
    this.logger?.debug('PingOne request details', {
      method,
      url,
      headers: sanitizeHeaders(headers),
      body: sanitizeForLog(init.body)
    });

    const startedAt = Date.now();
    const response = await this.fetch(url, { ...init, headers });
    const text = await response.text();
    const payload = parseJsonSafe(text);

    this.logger?.debug('PingOne response details', {
      method,
      url,
      path,
      status: response.status,
      ok: response.ok,
      durationMs: Date.now() - startedAt,
      contentType: response.headers.get('content-type') || null,
      body: sanitizeForLog(payload || trimString(text, 800))
    });

    if (!response.ok) {
      this.logger?.error('PingOne request failed', {
        method,
        path,
        status: response.status,
        payload: sanitizeForLog(payload || trimString(text, 800) || null)
      });
      throw new HttpError(response.status, `PingOne request failed (${path})`, payload || text);
    }

    return payload;
  }

  async requestRaw(path, init = {}) {
    const token = await this.getAccessToken();
    const url = `${this.config.regionBaseUrl}${path}`;
    const method = init.method || 'GET';

    const headers = {
      authorization: `Bearer ${token}`,
      ...(init.headers || {})
    };

    this.logger?.info('PingOne request', {
      method,
      path
    });
    this.logger?.debug('PingOne request details', {
      method,
      url,
      headers: sanitizeHeaders(headers),
      body: sanitizeForLog(init.body)
    });

    const startedAt = Date.now();
    const response = await this.fetch(url, { ...init, headers });
    const rawBuffer = Buffer.from(await response.arrayBuffer());
    const contentType = response.headers.get('content-type') || '';
    const text = rawBuffer.toString('utf8');
    const payload = contentType.includes('application/json') ? parseJsonSafe(text) : null;
    const responseBodySummary = payload
      ? sanitizeForLog(payload)
      : {
          type: contentType.startsWith('image/') ? 'image' : 'raw',
          contentType,
          bytes: rawBuffer.length,
          textPreview: contentType.startsWith('image/') ? null : trimString(text, 200)
        };

    this.logger?.debug('PingOne response details', {
      method,
      url,
      path,
      status: response.status,
      ok: response.ok,
      durationMs: Date.now() - startedAt,
      contentType: contentType || null,
      body: responseBodySummary
    });

    if (!response.ok) {
      this.logger?.error('PingOne request failed', {
        method,
        path,
        status: response.status,
        payload: sanitizeForLog(payload || trimString(text, 800) || null)
      });
      throw new HttpError(response.status, `PingOne request failed (${path})`, payload || text);
    }

    return {
      contentType,
      rawBuffer,
      json: payload,
      text
    };
  }

  async findUserByFilter(filter) {
    const query = encodeURIComponent(filter);
    const usersPayload = await this.request(`/v1/environments/${this.config.envId}/users?filter=${query}`);
    return extractUsers(usersPayload);
  }

  async findExistingUser(email) {
    const candidateFilters = [`username eq "${email}"`, `email eq "${email}"`];

    for (const filter of candidateFilters) {
      const users = await this.findUserByFilter(filter);
      const found = users.find((user) => user.username === email || user.email === email);
      if (found?.id) {
        this.logger?.info('Found existing PingOne user', { filter, pingoneUserId: found.id });
        return found;
      }
    }

    return null;
  }

  isAlreadyExistsError(error) {
    const status = Number(error?.status || 0);
    if (status === 409) return true;
    const raw = typeof error?.details === 'string' ? error.details : JSON.stringify(error?.details || {});
    return raw.toLowerCase().includes('already exists');
  }

  async ensureUserExists(email) {
    const existing = await this.findExistingUser(email);

    if (existing) {
      return { pingoneUserId: existing.id, created: false };
    }

    const createBody = { username: email, email };
    if (this.config.populationId) {
      createBody.population = { id: this.config.populationId };
    }

    let created;
    try {
      created = await this.request(`/v1/environments/${this.config.envId}/users`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json'
        },
        body: JSON.stringify(createBody)
      });
    } catch (error) {
      if (!this.isAlreadyExistsError(error)) {
        throw error;
      }

      const discovered = await this.findExistingUser(email);
      if (discovered?.id) {
        return { pingoneUserId: discovered.id, created: false };
      }

      throw error;
    }

    if (!created?.id) {
      throw new Error('PingOne create-user response did not include an id');
    }

    return { pingoneUserId: created.id, created: true };
  }

  async createVerifyTransaction(userId) {
    const body = {};

    if (this.config.verifyPolicyId) {
      body.policy = { id: this.config.verifyPolicyId };
    }

    if (this.config.verifyRedirectUrl) {
      body.redirectUrl = this.config.verifyRedirectUrl;
    }

    const payload = await this.request(
      `/v1/environments/${this.config.envId}/users/${userId}/verifyTransactions`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json'
        },
        body: JSON.stringify(body)
      }
    );

    if (!payload?.id) {
      throw new Error('Verify transaction response did not include an id');
    }

    return {
      verifyTransactionId: payload.id,
      verifyUrl: getVerifyUrl(payload),
      verifyCode: payload.webVerificationCode || payload.code || null,
      qrUrl: payload.qrUrl || null,
      raw: payload
    };
  }

  async deleteUser(userId) {
    if (!userId) {
      throw new Error('deleteUser requires a userId');
    }

    await this.request(`/v1/environments/${this.config.envId}/users/${userId}`, {
      method: 'DELETE'
    });

    this.logger?.info('Deleted PingOne user', { pingoneUserId: userId });
  }

  async getVerifyTransaction(userId, verifyTransactionId) {
    return this.request(
      `/v1/environments/${this.config.envId}/users/${userId}/verifyTransactions/${verifyTransactionId}`
    );
  }

  async waitForVerifyCompletion({ userId, verifyTransactionId, intervalMs, timeoutMs, onTick }) {
    const startedAt = Date.now();

    while (Date.now() - startedAt < timeoutMs) {
      const tx = await this.getVerifyTransaction(userId, verifyTransactionId);
      const state = getTxState(tx);

      if (onTick) {
        onTick({ state, tx });
      }

      if (isSuccessState(state)) {
        return tx;
      }

      if (isFailureState(state)) {
        const error = new Error(`Verify transaction failed with state: ${state}`);
        error.verifyState = state;
        throw error;
      }

      await delay(intervalMs);
    }

    throw new Error('Timed out waiting for PingOne Verify completion');
  }

  async listVerifiedData(userId, verifyTransactionId) {
    const payload = await this.request(
      `/v1/environments/${this.config.envId}/users/${userId}/verifyTransactions/${verifyTransactionId}/verifiedData`
    );

    return extractVerifiedDataItems(payload);
  }

  async getVerifiedDataById(userId, verifyTransactionId, verifiedDataId) {
    const path = `/v1/environments/${this.config.envId}/users/${userId}/verifyTransactions/${verifyTransactionId}/verifiedData/${verifiedDataId}`;
    const response = await this.requestRaw(path, {
      headers: {
        accept: 'application/json, image/jpeg;q=0.9, image/*;q=0.8, */*;q=0.7'
      }
    });

    if (response.json) {
      return response.json;
    }

    const format = getImageFormatFromContentType(response.contentType);
    if (format) {
      return {
        id: verifiedDataId,
        type: 'SELFIE',
        data: {
          IMAGE: response.rawBuffer.toString('base64'),
          FORMAT: format
        }
      };
    }

    const parsedText = parseJsonSafe(response.text);
    if (parsedText) {
      return parsedText;
    }

    throw new Error(
      `Unsupported verified data payload for id ${verifiedDataId}. Content-Type: ${response.contentType || 'unknown'}`
    );
  }

  async getSelfieVerifiedData(userId, verifyTransactionId) {
    const items = await this.listVerifiedData(userId, verifyTransactionId);

    for (const item of items) {
      const type = String(item?.type || '').toUpperCase();
      if (type !== 'SELFIE') continue;

      const selfieId = item?.id;
      if (!selfieId) {
        if (item?.data?.IMAGE) {
          return {
            verifiedDataId: null,
            verifiedDataType: item.type || 'SELFIE',
            imageBase64: item.data.IMAGE,
            format: item.data.FORMAT || 'JPEG'
          };
        }
        continue;
      }

      const detailed = await this.getVerifiedDataById(userId, verifyTransactionId, selfieId);
      if (detailed?.data?.IMAGE) {
        return {
          verifiedDataId: detailed.id || selfieId,
          verifiedDataType: detailed.type || item.type || 'SELFIE',
          imageBase64: detailed.data.IMAGE,
          format: detailed.data.FORMAT || 'JPEG'
        };
      }
    }

    throw new Error('No SELFIE verified data with IMAGE payload was found');
  }
}

module.exports = {
  PingoneClient
};
