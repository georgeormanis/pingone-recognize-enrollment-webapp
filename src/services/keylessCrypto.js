const crypto = require('node:crypto');

function toBuffer(data, label) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data);
  throw new Error(`${label} must be a Buffer or Uint8Array`);
}

function wrapKeyWithRsa(publicKeyPem, keyBuffer) {
  if (!publicKeyPem) {
    throw new Error('KEYLESS_PUBLIC_KEY_PEM is required');
  }

  return crypto.publicEncrypt(
    {
      key: publicKeyPem,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
      mgf1Hash: 'sha256'
    },
    keyBuffer
  );
}

function encryptWithAesGcm(plaintext, key, iv) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { ciphertext, tag, algorithm: 'AES-GCM' };
}

function normalizeGcmSivOutput(output) {
  if (!output) {
    throw new Error('GCM-SIV encryptor returned no output');
  }

  if (output.ciphertext && output.tag) {
    return {
      ciphertext: toBuffer(output.ciphertext, 'ciphertext'),
      tag: toBuffer(output.tag, 'tag')
    };
  }

  const raw = toBuffer(output, 'GCM-SIV output');
  if (raw.length <= 16) {
    throw new Error('GCM-SIV output is too short to include a tag');
  }

  return {
    ciphertext: raw.subarray(0, raw.length - 16),
    tag: raw.subarray(raw.length - 16)
  };
}

async function loadGcmSivEncryptor() {
  const moduleCandidates = [
    '@noble/ciphers/unstable',
    '@noble/ciphers/unstable.js',
    '@noble/ciphers/aes',
    '@noble/ciphers/aes.js'
  ];

  for (const modName of moduleCandidates) {
    try {
      const mod = await import(modName);
      if (typeof mod.gcmSivEncrypt === 'function') {
        return mod.gcmSivEncrypt;
      }

      if (typeof mod.gcmsiv === 'function') {
        return ({ key, iv, plaintext, aad }) => {
          const cipher = mod.gcmsiv(key, iv, aad || new Uint8Array());
          return cipher.encrypt(plaintext);
        };
      }

      if (typeof mod.gcmSiv === 'function') {
        return ({ key, iv, plaintext, aad }) => {
          const cipher = mod.gcmSiv(key, iv, aad || new Uint8Array());
          return cipher.encrypt(plaintext);
        };
      }
    } catch {
      // Try the next candidate and fallback to AES-GCM if none resolve.
    }
  }

  return null;
}

async function tryEncryptWithGcmSiv(plaintext, key, iv, options) {
  const encryptor = options.gcmSivEncryptor || (await loadGcmSivEncryptor());
  if (!encryptor) return null;

  const output = await encryptor({
    key,
    iv,
    nonce: iv,
    plaintext,
    aad: new Uint8Array()
  });

  const { ciphertext, tag } = normalizeGcmSivOutput(output);
  return { ciphertext, tag, algorithm: 'AES-GCM-SIV' };
}

async function encryptImageForKeyless(imageBuffer, publicKeyPem, options = {}) {
  const plaintext = toBuffer(imageBuffer, 'imageBuffer');
  const aesKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);

  let encryption;
  let fallbackReason = null;

  try {
    encryption = await tryEncryptWithGcmSiv(plaintext, aesKey, iv, options);
  } catch (error) {
    fallbackReason = `AES-GCM-SIV failed: ${error.message}`;
  }

  if (!encryption) {
    if (!fallbackReason) {
      fallbackReason = 'AES-GCM-SIV provider unavailable at runtime';
    }
    encryption = encryptWithAesGcm(plaintext, aesKey, iv);
  }

  const binaryPayload = Buffer.concat([iv, encryption.ciphertext, encryption.tag]);
  const encryptedKey = wrapKeyWithRsa(publicKeyPem, aesKey);

  return {
    binaryPayload,
    klImageKeyHex: encryptedKey.toString('hex'),
    klImageAlgorithm: encryption.algorithm,
    fallbackReason
  };
}

async function createClientStateProtectionHeaders(publicKeyPem, options = {}) {
  const aesKey = crypto.randomBytes(32);
  const encryptedKey = wrapKeyWithRsa(publicKeyPem, aesKey).toString('hex');

  const algorithm = String(options.algorithm || 'AES-GCM-SIV').trim() || 'AES-GCM-SIV';

  return {
    [options.keyHeader || 'Kl-Client-State-Key']: encryptedKey,
    [options.algorithmHeader || 'Kl-Client-State-Algorithm']: algorithm
  };
}

module.exports = {
  encryptImageForKeyless,
  createClientStateProtectionHeaders
};
