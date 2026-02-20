const DEFAULT_MAX_STRING = 240;
const DEFAULT_MAX_ARRAY = 12;
const DEFAULT_MAX_OBJECT_KEYS = 24;
const DEFAULT_MAX_DEPTH = 4;

const SENSITIVE_KEY_RE =
  /(authorization|api[-_]?key|client[-_]?secret|secret|password|token|jwt|seed_entropy|image[-_]?key|client[-_]?state[-_]?key)/i;
const BINARYISH_KEY_RE =
  /(image|photo|selfie|binary|buffer|payload|cipher|ciphertext|client_state|raw|file|blob)/i;

function trimString(value, max = DEFAULT_MAX_STRING) {
  const text = String(value || '');
  if (text.length <= max) return text;
  return `${text.slice(0, max)}... [trimmed ${text.length - max} chars]`;
}

function isPlainObject(value) {
  return Object.prototype.toString.call(value) === '[object Object]';
}

function sanitizeHeaders(headers) {
  if (!headers) return null;

  if (typeof headers.entries === 'function') {
    return sanitizeForLog(Object.fromEntries(headers.entries()));
  }

  return sanitizeForLog(headers);
}

function sanitizeBuffer(buffer) {
  const bytes = buffer.length;
  const preview = buffer.subarray(0, Math.min(16, bytes)).toString('hex');
  return {
    type: 'buffer',
    bytes,
    previewHex: preview
  };
}

function sanitizeForLog(value, options = {}, depth = 0, keyPath = '') {
  const maxDepth = Number.isFinite(options.maxDepth) ? options.maxDepth : DEFAULT_MAX_DEPTH;
  const maxArray = Number.isFinite(options.maxArray) ? options.maxArray : DEFAULT_MAX_ARRAY;
  const maxString = Number.isFinite(options.maxString) ? options.maxString : DEFAULT_MAX_STRING;
  const maxObjectKeys = Number.isFinite(options.maxObjectKeys)
    ? options.maxObjectKeys
    : DEFAULT_MAX_OBJECT_KEYS;

  if (value === null || typeof value === 'undefined') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();

  if (typeof value === 'string') {
    if (SENSITIVE_KEY_RE.test(keyPath)) {
      return `[redacted len=${value.length}]`;
    }
    if (BINARYISH_KEY_RE.test(keyPath)) {
      return `[trimmed binary-like string len=${value.length}]`;
    }
    return trimString(value, maxString);
  }

  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return sanitizeBuffer(Buffer.from(value));
  }

  if (value instanceof URLSearchParams) {
    return sanitizeForLog(Object.fromEntries(value.entries()), options, depth + 1, keyPath);
  }

  if (Array.isArray(value)) {
    if (depth >= maxDepth) return `[array len=${value.length}]`;
    const subset = value.slice(0, maxArray).map((item, index) =>
      sanitizeForLog(item, options, depth + 1, `${keyPath}[${index}]`)
    );
    if (value.length > maxArray) {
      subset.push(`[... ${value.length - maxArray} more items]`);
    }
    return subset;
  }

  if (!isPlainObject(value)) {
    return trimString(String(value), maxString);
  }

  if (depth >= maxDepth) {
    return `[object keys=${Object.keys(value).length}]`;
  }

  const output = {};
  const entries = Object.entries(value);
  const limited = entries.slice(0, maxObjectKeys);

  for (const [key, val] of limited) {
    output[key] = sanitizeForLog(val, options, depth + 1, key);
  }

  if (entries.length > maxObjectKeys) {
    output.__trimmedKeys = entries.length - maxObjectKeys;
  }

  return output;
}

module.exports = {
  sanitizeForLog,
  sanitizeHeaders,
  trimString
};
