const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { KeylessClient } = require('../src/services/keylessClient');

const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function binaryResponse(buffer, status = 200) {
  return new Response(buffer, {
    status,
    headers: { 'content-type': 'application/octet-stream' }
  });
}

function makeConfig() {
  return {
    baseUrl: 'https://authentication-service-sandbox.eks.core-production.keyless.technology',
    customer: 'ping_customer',
    publicKeyPem,
    apiKey: 'test-api-key',
    apiKeyHeader: 'KL-Api-Key',
    scenario: 'SELFIE',
    scenarioHeader: 'KL-Scenario',
    keyId: 'alias/test-key',
    keyIdHeader: 'KL-Key-Id',
    keyAlgorithm: 'RSAES-OAEP-SHA-256',
    keyAlgorithmHeader: 'KL-Key-Algorithm',
    imageKeyHeader: 'KL-Image-Key',
    imageAlgorithmHeader: 'KL-Image-Algorithm',
    enrollmentUserMode: 'local-part',
    enrollmentUserId: '',
    clientStateKeyHeader: 'KL-Client-State-Key',
    clientStateAlgorithmHeader: 'KL-Client-State-Algorithm',
    clientStateTypeHeader: 'KL-Client-State-Type',
    clientStateType: 'BACKUP'
  };
}

test('enrollImage builds absolute keyless URL and applies KL headers', async () => {
  const calls = [];
  const client = new KeylessClient(makeConfig(), async (url, init) => {
    calls.push({ url, init });
    return jsonResponse({ user_id: 'keyless-user-1' });
  });

  const result = await client.enrollImage({
    username: 'person@example.com',
    imageBuffer: Buffer.from('jpeg-bytes')
  });

  assert.equal(result.alreadyExists, false);
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    'https://authentication-service-sandbox.eks.core-production.keyless.technology/v1/users/ping_customer/person'
  );
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['KL-Scenario'], 'SELFIE');
  assert.equal(calls[0].init.headers['KL-Key-Id'], 'alias/test-key');
  assert.equal(calls[0].init.headers['KL-Key-Algorithm'], 'RSAES-OAEP-SHA-256');
  assert.equal(calls[0].init.headers['KL-Api-Key'], 'test-api-key');
  assert.equal(calls[0].init.headers['content-type'], 'application/octet-stream');
  assert.ok(Buffer.isBuffer(calls[0].init.body));
});

test('enrollImage fails clearly when KEYLESS_AUTHENTICATION_SERVICE_URL is missing', async () => {
  const config = makeConfig();
  config.baseUrl = '';

  const client = new KeylessClient(config, async () => jsonResponse({}));
  await assert.rejects(
    () =>
      client.enrollImage({
        username: 'person@example.com',
        imageBuffer: Buffer.from('jpeg-bytes')
      }),
    /KEYLESS_AUTHENTICATION_SERVICE_URL is required/i
  );
});

test('exportClientState calls documented export endpoint and returns ciphertext', async () => {
  const calls = [];
  const client = new KeylessClient(makeConfig(), async (url, init) => {
    calls.push({ url, init });
    return binaryResponse(Buffer.from('client-state-bytes'));
  });

  const result = await client.exportClientState({
    username: 'person@example.com'
  });

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    'https://authentication-service-sandbox.eks.core-production.keyless.technology/v1/users/ping_customer/person/export-client-state'
  );
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.accept, 'application/octet-stream');
  assert.equal(calls[0].init.headers['content-type'], 'application/json');
  assert.equal(calls[0].init.headers['KL-Key-Id'], 'alias/test-key');
  assert.equal(calls[0].init.headers['KL-Key-Algorithm'], 'RSAES-OAEP-SHA-256');
  assert.equal(calls[0].init.headers['KL-Client-State-Type'], 'BACKUP');
  assert.ok(calls[0].init.headers['KL-Client-State-Key']);
  assert.equal(calls[0].init.headers['KL-Client-State-Algorithm'], 'AES-GCM-SIV');
  assert.equal(calls[0].init.headers['KL-Api-Key'], 'test-api-key');
  assert.equal(result.clientStateCiphertextB64, Buffer.from('client-state-bytes').toString('base64'));
});

test('isUserEnrolled returns true when export-client-state succeeds', async () => {
  const client = new KeylessClient(makeConfig(), async () => binaryResponse(Buffer.from('client-state-bytes')));
  const enrolled = await client.isUserEnrolled({ username: 'person@example.com' });
  assert.equal(enrolled, true);
});

test('isUserEnrolled returns false when user is not enrolled in Keyless', async () => {
  const client = new KeylessClient(makeConfig(), async () => jsonResponse({ message: 'user not found' }, 404));
  const enrolled = await client.isUserEnrolled({ username: 'person@example.com' });
  assert.equal(enrolled, false);
});
