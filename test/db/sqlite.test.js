import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import initSqlJs from 'sql.js';

vi.mock('fs', () => {
  const mockFs = {
    existsSync: vi.fn(() => false),
    readFileSync: vi.fn(),
    writeFileSync: vi.fn(),
    renameSync: vi.fn(),
    rmSync: vi.fn(),
    mkdirSync: vi.fn(),
  };
  return { ...mockFs, default: mockFs };
});

import { initDatabase, getDb, get, all, run, save, logAudit } from '../../src/db/sqlite.js';

describe('sem initDatabase', () => {
  it('getDb() lanca erro antes de init', () => {
    expect(() => getDb()).toThrow('Database not initialized');
  });

  it('save() nao crasha sem db', () => {
    expect(() => save()).not.toThrow();
  });
});

describe('com initDatabase', () => {
  beforeAll(async () => {
    await initDatabase();
  });

  afterEach(() => {
    run('DELETE FROM users');
    run('DELETE FROM refresh_tokens');
    run('DELETE FROM audit_log');
  });

  it('get() retorna unica linha', () => {
    run('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)', ['test', 'hash', 'user']);
    const row = get('SELECT * FROM users WHERE username = ?', ['test']);
    expect(row).toEqual({
      id: 1,
      username: 'test',
      password_hash: 'hash',
      role: 'user',
      blocked: 0,
      created_at: expect.any(String),
    });
  });

  it('get() retorna undefined sem resultado', () => {
    const row = get('SELECT * FROM users WHERE username = ?', ['nonexistent']);
    expect(row).toBeUndefined();
  });

  it('all() retorna array', () => {
    run('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)', ['a', 'h', 'u']);
    run('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)', ['b', 'h', 'u']);
    run('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)', ['c', 'h', 'u']);
    const rows = all('SELECT * FROM users ORDER BY username');
    expect(rows).toHaveLength(3);
    expect(rows[0].username).toBe('a');
    expect(rows[2].username).toBe('c');
  });

  it('all() retorna array vazio', () => {
    const rows = all('SELECT * FROM users WHERE username = ?', ['nonexistent']);
    expect(rows).toEqual([]);
  });

  it('run() executa INSERT', () => {
    run('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)', ['inserted', 'hash', 'user']);
    const row = get('SELECT username FROM users WHERE username = ?', ['inserted']);
    expect(row.username).toBe('inserted');
  });

  it('run() executa UPDATE', () => {
    run('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)', ['target', 'hash', 'user']);
    run('UPDATE users SET role = ? WHERE username = ?', ['admin', 'target']);
    const row = get('SELECT role FROM users WHERE username = ?', ['target']);
    expect(row.role).toBe('admin');
  });

  it('run() executa DELETE', () => {
    run('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)', ['todelete', 'hash', 'user']);
    run('DELETE FROM users WHERE username = ?', ['todelete']);
    const row = get('SELECT * FROM users WHERE username = ?', ['todelete']);
    expect(row).toBeUndefined();
  });

  it('logAudit() insere em audit_log', () => {
    run('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)', ['logger', 'hash', 'user']);
    const user = get('SELECT id FROM users WHERE username = ?', ['logger']);
    logAudit({ user_id: user.id, username: 'logger', action: 'login', target: null, details: null, ip: '127.0.0.1' });
    const log = get('SELECT * FROM audit_log WHERE username = ?', ['logger']);
    expect(log).toBeDefined();
    expect(log.action).toBe('login');
    expect(log.ip).toBe('127.0.0.1');
  });

  it('logAudit() nao crasha com campos vazios', () => {
    expect(() => logAudit({ user_id: null, username: 'system', action: 'test' })).not.toThrow();
  });

  it('prepared statement protege contra SQL injection', () => {
    run('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)', [
      "malicious'; DROP TABLE users; --",
      'hash',
      'user',
    ]);
    expect(() => all('SELECT * FROM users')).not.toThrow();
    const row = get('SELECT username FROM users WHERE username = ?', ["malicious'; DROP TABLE users; --"]);
    expect(row).toBeDefined();
  });

  it('save() grava em arquivo temporario e renomeia (escrita atomica)', async () => {
    const fsMock = await import('fs');
    vi.clearAllMocks();
    save();
    expect(fsMock.writeFileSync).toHaveBeenCalledWith('/db/app.db.tmp', expect.any(Buffer));
    expect(fsMock.renameSync).toHaveBeenCalledWith('/db/app.db.tmp', '/db/app.db');
  });

  it('all() propaga erro em SQL invalido', () => {
    expect(() => all('SELECT * FROM nonexistent_table')).toThrow();
  });

  it('getDb() retorna a instancia inicializada', () => {
    const db = getDb();
    expect(db).toBeDefined();
    expect(typeof db.prepare).toBe('function');
  });

  it('initDatabase() carrega banco existente do disco e migra refresh_tokens sem created_at', async () => {
    const SQL = await initSqlJs();
    const oldDb = new SQL.Database();
    oldDb.run(`CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      created_at TEXT DEFAULT (datetime('now')),
      blocked INTEGER DEFAULT 0
    )`);
    oldDb.run("INSERT INTO users (username, password_hash, role, blocked) VALUES ('legado', 'hash', 'admin', 0)");
    oldDb.run(`CREATE TABLE refresh_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked INTEGER DEFAULT 0
    )`);
    const buffer = Buffer.from(oldDb.export());
    oldDb.close();

    const fsMock = await import('fs');
    fsMock.existsSync.mockImplementation((p) => p === '/db/app.db');
    fsMock.readFileSync.mockReturnValue(buffer);
    try {
      await initDatabase();
      expect(fsMock.readFileSync).toHaveBeenCalledWith('/db/app.db');
    } finally {
      fsMock.existsSync.mockImplementation(() => false);
      fsMock.readFileSync.mockReset();
    }

    const user = get('SELECT username, role FROM users WHERE username = ?', ['legado']);
    expect(user).toEqual({ username: 'legado', role: 'admin' });
    const refreshCols = all('PRAGMA table_info(refresh_tokens)').map((row) => row.name);
    expect(refreshCols).toContain('created_at');
  });

  it('save() nao cria o diretorio quando ele ja existe', async () => {
    const fsMock = await import('fs');
    vi.clearAllMocks();
    fsMock.existsSync.mockImplementation((p) => p === '/db');
    try {
      save();
      expect(fsMock.mkdirSync).not.toHaveBeenCalled();
      expect(fsMock.writeFileSync).toHaveBeenCalledWith('/db/app.db.tmp', expect.any(Buffer));
      expect(fsMock.renameSync).toHaveBeenCalledWith('/db/app.db.tmp', '/db/app.db');
    } finally {
      fsMock.existsSync.mockImplementation(() => false);
    }
  });

  it('save() limpa o temporario e loga o erro quando a escrita falha', async () => {
    const fsMock = await import('fs');
    vi.clearAllMocks();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fsMock.writeFileSync.mockImplementation(() => {
      throw new Error('disco cheio');
    });
    try {
      expect(() => save()).not.toThrow();
      expect(fsMock.rmSync).toHaveBeenCalledWith('/db/app.db.tmp', { force: true });
      expect(errorSpy).toHaveBeenCalledWith('[DB] Falha ao salvar app.db:', 'disco cheio');
    } finally {
      fsMock.writeFileSync.mockReset();
      errorSpy.mockRestore();
    }
  });

  it('save() nao lanca nem quando a limpeza do temporario tambem falha', async () => {
    const fsMock = await import('fs');
    vi.clearAllMocks();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fsMock.writeFileSync.mockImplementation(() => {
      throw new Error('disco cheio');
    });
    fsMock.rmSync.mockImplementation(() => {
      throw new Error('sem permissao');
    });
    try {
      expect(() => save()).not.toThrow();
      expect(errorSpy).toHaveBeenCalledWith('[DB] Falha ao salvar app.db:', 'disco cheio');
    } finally {
      fsMock.writeFileSync.mockReset();
      fsMock.rmSync.mockReset();
      errorSpy.mockRestore();
    }
  });
});
