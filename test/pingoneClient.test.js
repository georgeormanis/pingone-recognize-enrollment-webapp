const test = require('node:test');
const assert = require('node:assert/strict');
const { PingoneClient } = require('../src/services/pingoneClient');

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function makeConfig() {
  return {
    envId: 'env-123',
    regionBaseUrl: 'https://api.pingone.com',
    authBaseUrl: 'https://auth.pingone.com',
    clientId: 'client-id',
    clientSecret: 'client-secret',
    populationId: '',
    verifyPolicyId: 'policy-1',
    verifyRedirectUrl: ''
  };
}

test('ensureUserExists returns existing PingOne user when found', async () => {
  const email = 'existing@example.com';
  const calls = [];

  const client = new PingoneClient(makeConfig(), async (url, init) => {
    calls.push({ url, init });

    if (url.includes('/as/token')) {
      return jsonResponse({ access_token: 'token', expires_in: 300 });
    }

    if (url.includes('/users?filter=')) {
      return jsonResponse({ _embedded: { users: [{ id: 'user-1', username: email }] } });
    }

    return jsonResponse({ error: 'unexpected call' }, 500);
  });

  const result = await client.ensureUserExists(email);
  assert.deepEqual(result, { pingoneUserId: 'user-1', created: false });
  assert.equal(calls.filter((entry) => entry.url.includes('/users?filter=')).length, 1);
  assert.equal(calls.filter((entry) => entry.init?.method === 'POST' && entry.url.includes('/users')).length, 0);
});

test('ensureUserExists creates user when missing', async () => {
  const email = 'new@example.com';
  const calls = [];

  const client = new PingoneClient(makeConfig(), async (url, init = {}) => {
    calls.push({ url, init });

    if (url.includes('/as/token')) {
      return jsonResponse({ access_token: 'token', expires_in: 300 });
    }

    if (url.includes('/users?filter=')) {
      return jsonResponse({ _embedded: { users: [] } });
    }

    if (url.endsWith('/users') && init.method === 'POST') {
      return jsonResponse({ id: 'user-created' }, 201);
    }

    return jsonResponse({ error: 'unexpected call' }, 500);
  });

  const result = await client.ensureUserExists(email);
  assert.deepEqual(result, { pingoneUserId: 'user-created', created: true });

  const createCall = calls.find((entry) => entry.url.endsWith('/users') && entry.init.method === 'POST');
  assert.ok(createCall);
  assert.deepEqual(JSON.parse(createCall.init.body), { username: email, email });
});

test('ensureUserExists includes population id when configured', async () => {
  const email = 'pop@example.com';
  const config = makeConfig();
  config.populationId = 'population-123';

  const calls = [];
  const client = new PingoneClient(config, async (url, init = {}) => {
    calls.push({ url, init });

    if (url.includes('/as/token')) {
      return jsonResponse({ access_token: 'token', expires_in: 300 });
    }

    if (url.includes('/users?filter=')) {
      return jsonResponse({ _embedded: { users: [] } });
    }

    if (url.endsWith('/users') && init.method === 'POST') {
      return jsonResponse({ id: 'user-with-pop' }, 201);
    }

    return jsonResponse({ error: 'unexpected call' }, 500);
  });

  const result = await client.ensureUserExists(email);
  assert.deepEqual(result, { pingoneUserId: 'user-with-pop', created: true });

  const createCall = calls.find((entry) => entry.url.endsWith('/users') && entry.init.method === 'POST');
  assert.ok(createCall);
  assert.deepEqual(JSON.parse(createCall.init.body), {
    username: email,
    email,
    population: { id: 'population-123' }
  });
});

test('createVerifyTransaction returns webVerificationUrl and webVerificationCode', async () => {
  const client = new PingoneClient(makeConfig(), async (url) => {
    if (url.includes('/as/token')) {
      return jsonResponse({ access_token: 'token', expires_in: 300 });
    }

    if (url.includes('/verifyTransactions')) {
      return jsonResponse({
        id: 'tx-123',
        webVerificationUrl: 'https://apps.pingone.com/verify?txnid=tx-123',
        webVerificationCode: '387925',
        qrUrl: 'https://api.pingone.com/v1/idValidations/webVerifications/tx-123/qr?code=387925'
      });
    }

    return jsonResponse({ error: 'unexpected call' }, 500);
  });

  const result = await client.createVerifyTransaction('user-1');
  assert.equal(result.verifyTransactionId, 'tx-123');
  assert.equal(result.verifyUrl, 'https://apps.pingone.com/verify?txnid=tx-123');
  assert.equal(result.verifyCode, '387925');
  assert.match(result.qrUrl, /code=387925/);
});

test('getSelfieVerifiedData fetches detailed record by selfie id', async () => {
  const calls = [];

  const client = new PingoneClient(makeConfig(), async (url) => {
    calls.push(url);

    if (url.includes('/as/token')) {
      return jsonResponse({ access_token: 'token', expires_in: 300 });
    }

    if (url.endsWith('/verifiedData')) {
      return jsonResponse({
        _embedded: {
          verifiedData: [
            {
              id: 'selfie-123',
              type: 'SELFIE',
              data: { IMAGE: Buffer.from('from-list').toString('base64') }
            }
          ]
        }
      });
    }

    if (url.endsWith('/verifiedData/selfie-123')) {
      return jsonResponse({
        id: 'selfie-123',
        type: 'SELFIE',
        data: { IMAGE: Buffer.from('from-by-id').toString('base64'), FORMAT: 'JPEG' }
      });
    }

    return jsonResponse({ error: 'unexpected call' }, 500);
  });

  const result = await client.getSelfieVerifiedData('user-1', 'tx-1');
  assert.equal(result.verifiedDataId, 'selfie-123');
  assert.equal(result.imageBase64, Buffer.from('from-by-id').toString('base64'));
  assert.equal(calls.filter((url) => url.endsWith('/verifiedData/selfie-123')).length, 1);
});

test('getSelfieVerifiedData handles image/jpeg detailed response', async () => {
  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

  const client = new PingoneClient(makeConfig(), async (url) => {
    if (url.includes('/as/token')) {
      return jsonResponse({ access_token: 'token', expires_in: 300 });
    }

    if (url.endsWith('/verifiedData')) {
      return jsonResponse({
        _embedded: {
          verifiedData: [{ id: 'selfie-raw', type: 'SELFIE' }]
        }
      });
    }

    if (url.endsWith('/verifiedData/selfie-raw')) {
      return new Response(jpegBytes, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' }
      });
    }

    return jsonResponse({ error: 'unexpected call' }, 500);
  });

  const result = await client.getSelfieVerifiedData('user-1', 'tx-1');
  assert.equal(result.verifiedDataId, 'selfie-raw');
  assert.equal(result.verifiedDataType, 'SELFIE');
  assert.equal(result.format, 'JPEG');
  assert.equal(result.imageBase64, jpegBytes.toString('base64'));
});

test('deleteUser issues DELETE request to PingOne users endpoint', async () => {
  const calls = [];

  const client = new PingoneClient(makeConfig(), async (url, init = {}) => {
    calls.push({ url, init });

    if (url.includes('/as/token')) {
      return jsonResponse({ access_token: 'token', expires_in: 300 });
    }

    if (url.endsWith('/users/user-delete-1') && init.method === 'DELETE') {
      return new Response(null, { status: 204 });
    }

    return jsonResponse({ error: 'unexpected call' }, 500);
  });

  await client.deleteUser('user-delete-1');

  const deleteCall = calls.find((entry) => entry.url.endsWith('/users/user-delete-1'));
  assert.ok(deleteCall);
  assert.equal(deleteCall.init.method, 'DELETE');
});
