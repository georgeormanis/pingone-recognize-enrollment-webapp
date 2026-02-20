const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config();

function toInt(value, fallback) {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toBool(value, fallback) {
  if (typeof value === 'undefined' || value === null || value === '') return fallback;
  return String(value).toLowerCase() === 'true';
}

function normalizePem(value) {
  if (!value) return '';
  return value.replace(/\\n/g, '\n');
}

function normalizeKeylessWebSdkPublicKey(value) {
  const normalized = String(value || '').trim();
  if (!normalized) return '';

  if (normalized.includes('-----BEGIN PUBLIC KEY-----')) {
    return normalized
      .replace('-----BEGIN PUBLIC KEY-----', '')
      .replace('-----END PUBLIC KEY-----', '')
      .replace(/\s+/g, '');
  }

  return normalized.replace(/\s+/g, '');
}

function deriveWsUrl(baseUrl) {
  const raw = String(baseUrl || '').trim();
  if (!raw) return '';
  if (raw.startsWith('ws://') || raw.startsWith('wss://')) return raw.replace(/\/$/, '');
  if (raw.startsWith('https://')) return raw.replace('https://', 'wss://').replace(/\/$/, '');
  if (raw.startsWith('http://')) return raw.replace('http://', 'ws://').replace(/\/$/, '');
  return raw.replace(/\/$/, '');
}

function deriveSiblingUrl(baseUrl, replacement) {
  const raw = String(baseUrl || '').trim();
  if (!raw) return '';
  if (!raw.endsWith('/index.js')) return '';
  return raw.replace(/\/index\.js$/, replacement);
}

const keylessAuthenticationServiceUrl = (
  process.env.KEYLESS_AUTHENTICATION_SERVICE_URL || ''
).replace(/\/$/, '');

const defaultWebSdkScriptUrl = 'https://d3hz8ozgrmhn4r.cloudfront.net/sdk-web-components/2.2.1/index.js';
const resolvedWebSdkScriptUrl = process.env.KEYLESS_WEB_SDK_SCRIPT_URL || defaultWebSdkScriptUrl;
const resolvedWebSdkWasmUrl =
  process.env.KEYLESS_WEB_SDK_WASM_URL || deriveSiblingUrl(resolvedWebSdkScriptUrl, '/wasm.js');
const resolvedWebSdkPthreadsWasmUrl =
  process.env.KEYLESS_WEB_SDK_PTHREADS_WASM_URL ||
  deriveSiblingUrl(resolvedWebSdkScriptUrl, '/pthreads/wasm.js');
const resolvedPublicKeyPem = normalizePem(process.env.KEYLESS_PUBLIC_KEY_PEM || '');
const resolvedWebSdkPublicKey = normalizeKeylessWebSdkPublicKey(
  process.env.KEYLESS_WEB_SDK_PUBLIC_KEY || resolvedPublicKeyPem
);

const config = {
  port: toInt(process.env.PORT, 3000),
  app: {
    debugLogs: String(process.env.APP_DEBUG_LOGS || 'true').toLowerCase() === 'true',
    exposeErrorDetails: String(process.env.APP_EXPOSE_ERROR_DETAILS || 'true').toLowerCase() === 'true'
  },
  sqlitePath: path.resolve(process.cwd(), process.env.SQLITE_PATH || './data/app.db'),
  verifyPolling: {
    intervalMs: toInt(process.env.VERIFY_POLL_INTERVAL_MS, 3000),
    timeoutMs: toInt(process.env.VERIFY_POLL_TIMEOUT_MS, 600000)
  },
  pingone: {
    envId: process.env.PINGONE_ENV_ID || '',
    regionBaseUrl: (process.env.PINGONE_REGION_BASE_URL || 'https://api.pingone.com').replace(/\/$/, ''),
    authBaseUrl: (process.env.PINGONE_AUTH_BASE_URL || '').replace(/\/$/, ''),
    clientId: process.env.PINGONE_CLIENT_ID || '',
    clientSecret: process.env.PINGONE_CLIENT_SECRET || '',
    populationId: process.env.PINGONE_POPULATION_ID || '',
    verifyPolicyId: process.env.PINGONE_VERIFY_POLICY_ID || '',
    verifyRedirectUrl: process.env.PINGONE_VERIFY_REDIRECT_URL || ''
  },
  keyless: {
    authenticationServiceUrl: keylessAuthenticationServiceUrl,
    baseUrl: keylessAuthenticationServiceUrl,
    customer: process.env.KEYLESS_CUSTOMER || '',
    publicKeyPem: resolvedPublicKeyPem,
    apiKey: process.env.KEYLESS_API_KEY || '',
    apiKeyHeader: process.env.KEYLESS_API_KEY_HEADER || 'KL-Api-Key',
    scenario: process.env.KEYLESS_SCENARIO || 'SELFIE',
    scenarioHeader: process.env.KEYLESS_SCENARIO_HEADER || 'KL-Scenario',
    keyId: process.env.KEYLESS_KEY_ID || '',
    keyIdHeader: process.env.KEYLESS_KEY_ID_HEADER || 'KL-Key-Id',
    keyAlgorithm: process.env.KEYLESS_KEY_ALGORITHM || 'RSAES-OAEP-SHA-256',
    keyAlgorithmHeader: process.env.KEYLESS_KEY_ALGORITHM_HEADER || 'KL-Key-Algorithm',
    imageKeyHeader: process.env.KEYLESS_IMAGE_KEY_HEADER || 'KL-Image-Key',
    imageAlgorithmHeader: process.env.KEYLESS_IMAGE_ALGORITHM_HEADER || 'KL-Image-Algorithm',
    enrollmentUserMode: (process.env.KEYLESS_ENROLLMENT_USER_MODE || 'email').toLowerCase(),
    enrollmentUserId: process.env.KEYLESS_ENROLLMENT_USER_ID || '',
    clientStateKeyHeader: process.env.KEYLESS_CLIENT_STATE_KEY_HEADER || 'KL-Client-State-Key',
    clientStateAlgorithmHeader:
      process.env.KEYLESS_CLIENT_STATE_ALGORITHM_HEADER || 'KL-Client-State-Algorithm',
    clientStateTypeHeader: process.env.KEYLESS_CLIENT_STATE_TYPE_HEADER || 'KL-Client-State-Type',
    clientStateType: process.env.KEYLESS_CLIENT_STATE_TYPE || 'BACKUP',
    clientStateAlgorithm: process.env.KEYLESS_CLIENT_STATE_ALGORITHM || 'AES-GCM-SIV',
    webSdk: {
      scriptUrl: resolvedWebSdkScriptUrl,
      scriptIntegrity:
        process.env.KEYLESS_WEB_SDK_SCRIPT_INTEGRITY ||
        'sha512-dPboUje5e67vTByN5i1hIM8w3b+aNK0VAZhw4R30ecf0pNdWm27KiHbRbetw8aYLgkDOu6qyKICT/yBoE0/+Sw==',
      wasmUrl: resolvedWebSdkWasmUrl,
      wasmIntegrity:
        process.env.KEYLESS_WEB_SDK_WASM_INTEGRITY ||
        'sha512-LsueqjxEz+v7i69oDnpRUsyo/rnBz+OKK7sbNCRh9glsCfq8ynZBnyZ2TaOCkJNrKjuYX5+Azb/6fzOYDVzwGA==',
      pthreadsWasmUrl: resolvedWebSdkPthreadsWasmUrl,
      pthreadsWasmIntegrity:
        process.env.KEYLESS_WEB_SDK_PTHREADS_WASM_INTEGRITY ||
        'sha512-j3naIap5ZOZjobujyyqNZgvT9kvlxds85o1LsF9yDMPYthitG0ApsBEe9N3QLBhDAbFQ9tzBlLYoGMt5FhUREA==',
      publicKey: resolvedWebSdkPublicKey,
      wsUrl: deriveWsUrl(keylessAuthenticationServiceUrl),
      lang: process.env.KEYLESS_WEB_SDK_LANG || 'en',
      theme: process.env.KEYLESS_WEB_SDK_THEME || 'light',
      size: toInt(process.env.KEYLESS_WEB_SDK_SIZE, 375),
      enableCameraInstructions: toBool(process.env.KEYLESS_WEB_SDK_ENABLE_CAMERA_INSTRUCTIONS, true)
    }
  }
};

module.exports = { config };
