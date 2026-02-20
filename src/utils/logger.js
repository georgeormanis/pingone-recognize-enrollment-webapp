function createLogger({ enabled = true } = {}) {
  function write(level, message, meta) {
    if (!enabled) return;

    const stamp = new Date().toISOString();
    if (typeof meta === 'undefined') {
      console.log(`[${stamp}] [${level}] ${message}`);
      return;
    }

    try {
      console.log(`[${stamp}] [${level}] ${message}`, JSON.stringify(meta));
    } catch {
      console.log(`[${stamp}] [${level}] ${message}`);
    }
  }

  return {
    debug(message, meta) {
      write('DEBUG', message, meta);
    },
    info(message, meta) {
      write('INFO', message, meta);
    },
    warn(message, meta) {
      write('WARN', message, meta);
    },
    error(message, meta) {
      write('ERROR', message, meta);
    }
  };
}

module.exports = {
  createLogger
};
