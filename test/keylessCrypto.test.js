const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { encryptImageForKeyless, createClientStateProtectionHeaders } = require('../src/services/keylessCrypto');

function makePublicKey() {
  const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return publicKey.export({ type: 'spki', format: 'pem' });
}

test('encryptImageForKeyless uses AES-GCM-SIV when provider exists', async () => {
  const publicKeyPem = makePublicKey();
  const input = Buffer.from('test-image-bytes');

  const result = await encryptImageForKeyless(input, publicKeyPem, {
    gcmSivEncryptor: async ({ plaintext }) => ({
      ciphertext: Buffer.from(plaintext),
      tag: Buffer.alloc(16, 0xaa)
    })
  });

  assert.equal(result.klImageAlgorithm, 'AES-GCM-SIV');
  assert.equal(result.fallbackReason, null);
  assert.equal(result.binaryPayload.length, 12 + input.length + 16);
  assert.equal(result.klImageKeyHex.length, 512);
});

test('encryptImageForKeyless falls back to AES-GCM if GCM-SIV fails', async () => {
  const publicKeyPem = makePublicKey();
  const input = Buffer.from('another-image-bytes');

  const result = await encryptImageForKeyless(input, publicKeyPem, {
    gcmSivEncryptor: async () => {
      throw new Error('provider unavailable');
    }
  });

  assert.equal(result.klImageAlgorithm, 'AES-GCM');
  assert.match(result.fallbackReason, /provider unavailable/);
  assert.equal(result.binaryPayload.subarray(0, 12).length, 12);
  assert.equal(result.klImageKeyHex.length, 512);
});

test('createClientStateProtectionHeaders defaults to AES-GCM-SIV', async () => {
  const publicKeyPem = makePublicKey();
  const headers = await createClientStateProtectionHeaders(publicKeyPem, {
    keyHeader: 'KL-Client-State-Key',
    algorithmHeader: 'KL-Client-State-Algorithm'
  });

  assert.ok(headers['KL-Client-State-Key']);
  assert.equal(headers['KL-Client-State-Algorithm'], 'AES-GCM-SIV');
});
