const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

class SqliteStore {
  constructor(dbPath) {
    const parent = path.dirname(dbPath);
    fs.mkdirSync(parent, { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.initialize();
  }

  initialize() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS enrollment_runs (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        status TEXT NOT NULL,
        step TEXT NOT NULL,
        message TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pingone_artifacts (
        run_id TEXT PRIMARY KEY,
        pingone_user_id TEXT,
        verify_transaction_id TEXT,
        verify_url TEXT,
        verify_code TEXT,
        verify_qr_url TEXT,
        verified_data_id TEXT,
        verified_data_type TEXT,
        verified_data_reused INTEGER NOT NULL DEFAULT 0,
        reused_from_run_id TEXT,
        FOREIGN KEY(run_id) REFERENCES enrollment_runs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS keyless_artifacts (
        run_id TEXT PRIMARY KEY,
        keyless_user_id TEXT,
        image_algorithm TEXT,
        client_state_exported INTEGER NOT NULL DEFAULT 0,
        client_state_ciphertext_b64 TEXT,
        notes TEXT,
        FOREIGN KEY(run_id) REFERENCES enrollment_runs(id) ON DELETE CASCADE
      );
    `);

    this.ensureColumn('pingone_artifacts', 'verify_url', 'TEXT');
    this.ensureColumn('pingone_artifacts', 'verify_code', 'TEXT');
    this.ensureColumn('pingone_artifacts', 'verify_qr_url', 'TEXT');
    this.ensureColumn('pingone_artifacts', 'verified_data_reused', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('pingone_artifacts', 'reused_from_run_id', 'TEXT');
  }

  ensureColumn(tableName, columnName, columnType) {
    const columns = this.db.prepare(`PRAGMA table_info(${tableName})`).all();
    const exists = columns.some((column) => column.name === columnName);
    if (!exists) {
      this.db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnType}`);
    }
  }

  close() {
    this.db.close();
  }

  createRun(username) {
    const now = new Date().toISOString();
    const runId = randomUUID();

    this.db
      .prepare(
        `
        INSERT INTO enrollment_runs (id, username, status, step, message, error, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
      `
      )
      .run(runId, username, 'INIT', 'INIT', 'Enrollment created', now, now);

    this.db.prepare(`INSERT INTO pingone_artifacts (run_id) VALUES (?)`).run(runId);
    this.db.prepare(`INSERT INTO keyless_artifacts (run_id) VALUES (?)`).run(runId);

    return runId;
  }

  updateRun(runId, fields) {
    const current = this.getRun(runId);
    if (!current) return;

    const status = fields.status || current.status;
    const step = fields.step || current.step;
    const message = fields.message || current.message;
    const error = Object.prototype.hasOwnProperty.call(fields, 'error')
      ? fields.error
      : current.error;

    this.db
      .prepare(
        `
        UPDATE enrollment_runs
        SET status = ?, step = ?, message = ?, error = ?, updated_at = ?
        WHERE id = ?
      `
      )
      .run(status, step, message, error, new Date().toISOString(), runId);
  }

  upsertPingoneArtifacts(runId, updates) {
    const columns = [];
    const values = [];

    for (const [key, value] of Object.entries(updates)) {
      if (typeof value === 'undefined') continue;
      columns.push(`${key} = ?`);
      values.push(value);
    }

    if (!columns.length) return;

    values.push(runId);
    this.db
      .prepare(`UPDATE pingone_artifacts SET ${columns.join(', ')} WHERE run_id = ?`)
      .run(...values);
  }

  upsertKeylessArtifacts(runId, updates) {
    const columns = [];
    const values = [];

    for (const [key, value] of Object.entries(updates)) {
      if (typeof value === 'undefined') continue;
      columns.push(`${key} = ?`);
      values.push(value);
    }

    if (!columns.length) return;

    values.push(runId);
    this.db
      .prepare(`UPDATE keyless_artifacts SET ${columns.join(', ')} WHERE run_id = ?`)
      .run(...values);
  }

  getRun(runId) {
    return (
      this.db
        .prepare(
          `
          SELECT id, username, status, step, message, error, created_at, updated_at
          FROM enrollment_runs
          WHERE id = ?
        `
        )
        .get(runId) || null
    );
  }

  getStatus(runId) {
    return (
      this.db
        .prepare(
          `
          SELECT
            r.id,
            r.username,
            r.status,
            r.step,
            r.message,
            r.error,
            p.pingone_user_id,
            p.verify_transaction_id,
            p.verify_url,
            p.verify_code,
            p.verify_qr_url,
            p.verified_data_reused,
            p.reused_from_run_id,
            k.keyless_user_id,
            k.client_state_exported
          FROM enrollment_runs r
          LEFT JOIN pingone_artifacts p ON p.run_id = r.id
          LEFT JOIN keyless_artifacts k ON k.run_id = r.id
          WHERE r.id = ?
        `
        )
        .get(runId) || null
    );
  }

  getResult(runId) {
    return (
      this.db
        .prepare(
          `
          SELECT
            r.id,
            r.username,
            r.status,
            r.step,
            r.message,
            r.error,
            r.created_at,
            r.updated_at,
            p.pingone_user_id,
            p.verify_transaction_id,
            p.verify_url,
            p.verify_code,
            p.verify_qr_url,
            p.verified_data_id,
            p.verified_data_type,
            p.verified_data_reused,
            p.reused_from_run_id,
            k.keyless_user_id,
            k.image_algorithm,
            k.client_state_exported,
            k.notes
          FROM enrollment_runs r
          LEFT JOIN pingone_artifacts p ON p.run_id = r.id
          LEFT JOIN keyless_artifacts k ON k.run_id = r.id
          WHERE r.id = ?
        `
        )
        .get(runId) || null
    );
  }

  findLatestReusableVerifiedData(username) {
    return (
      this.db
        .prepare(
          `
          SELECT
            r.id AS run_id,
            r.username,
            r.status,
            r.updated_at,
            p.pingone_user_id,
            p.verify_transaction_id,
            p.verify_url,
            p.verify_code,
            p.verify_qr_url,
            p.verified_data_id,
            p.verified_data_type
          FROM enrollment_runs r
          INNER JOIN pingone_artifacts p ON p.run_id = r.id
          WHERE
            r.username = ?
            AND p.pingone_user_id IS NOT NULL
            AND p.verify_transaction_id IS NOT NULL
            AND p.verified_data_id IS NOT NULL
          ORDER BY r.updated_at DESC
          LIMIT 1
        `
        )
        .get(username) || null
    );
  }

  deleteRunsByUsername(username) {
    const result = this.db.prepare(`DELETE FROM enrollment_runs WHERE username = ?`).run(username);
    return Number(result?.changes || 0);
  }
}

module.exports = {
  SqliteStore
};
