import initSqlJs from 'sql.js';
import fs from 'fs';
import path from 'path';

const DB_PATH = '/db/app.db';

let db;

export async function initDatabase() {
  const SQL = await initSqlJs();

  if (fs.existsSync(DB_PATH)) {
    const buffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(buffer);
  } else {
    db = new SQL.Database();
  }

  db.run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    created_at TEXT DEFAULT (datetime('now'))
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS refresh_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id)
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    username TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    details TEXT,
    ip TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id)
  )`);

  const [refreshCols] = db.exec('PRAGMA table_info(refresh_tokens)');
  if (!refreshCols?.values?.some((r) => r[1] === 'created_at')) {
    db.run('ALTER TABLE refresh_tokens ADD COLUMN created_at TEXT');
  }

  const [userCols] = db.exec('PRAGMA table_info(users)');
  if (!userCols?.values?.some((r) => r[1] === 'blocked')) {
    db.run('ALTER TABLE users ADD COLUMN blocked INTEGER DEFAULT 0');
  }

  db.run('CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_log(created_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_audit_user_id ON audit_log(user_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action)');
  db.run('CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON refresh_tokens(user_id)');

  db.run("DELETE FROM refresh_tokens WHERE expires_at < datetime('now')");
  db.run("DELETE FROM audit_log WHERE created_at < datetime('now', '-90 days')");

  save();
  return db;
}

export function getDb() {
  if (!db) throw new Error('Database not initialized');
  return db;
}

export function save() {
  if (!db) return;
  try {
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const data = db.export();
    const buffer = Buffer.from(data);
    // Escrita atomica: grava num arquivo temporario e renomeia. Sem isso,
    // uma queda durante a escrita podia corromper o app.db inteiro.
    const tmpPath = `${DB_PATH}.tmp`;
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, DB_PATH);
  } catch (err) {
    try {
      fs.rmSync(`${DB_PATH}.tmp`, { force: true });
    } catch {
      /* limpeza do temporario falhou, nao critico */
    }
    console.error('[DB] Falha ao salvar app.db:', err.message);
  }
}

export function get(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  if (stmt.step()) {
    const row = stmt.getAsObject();
    stmt.free();
    return row;
  }
  stmt.free();
  return undefined;
}

export function all(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

export function logAudit({ user_id, username, action, target, details, ip }) {
  run(
    `INSERT INTO audit_log (user_id, username, action, target, details, ip) 
    VALUES (?, ?, ?, ?, ?, ?)`,
    [user_id, username, action, target ?? null, details ?? null, ip ?? null],
  );

  try {
    run("DELETE FROM refresh_tokens WHERE expires_at < datetime('now')");
    run("DELETE FROM audit_log WHERE created_at < datetime('now', '-90 days')");
  } catch {
    /* cleanup falhou, não crítico */
  }

  save();
}

export function run(sql, params = []) {
  db.run(sql, params);
}
