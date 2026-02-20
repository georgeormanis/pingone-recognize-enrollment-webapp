const test = require('node:test');
const assert = require('node:assert/strict');
const { isValidEmail } = require('../src/utils/validation');

test('isValidEmail validates expected formats', () => {
  assert.equal(isValidEmail('user@example.com'), true);
  assert.equal(isValidEmail('not-an-email'), false);
  assert.equal(isValidEmail(''), false);
});
