function isValidEmail(value) {
  if (typeof value !== 'string') return false;
  const email = value.trim();
  if (!email) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

module.exports = {
  isValidEmail
};
