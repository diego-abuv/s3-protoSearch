import { describe, it, expect, vi, beforeAll } from 'vitest';
import request from 'supertest';

// Sem mock de express-rate-limit: este teste prova que o limite de downloads
// nao vaza para o painel admin (montado depois do router de download).
vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-jwt-secret';
  process.env.API_KEY = 'test-api-key';
});

vi.mock('../../src/db/sqlite.js', () => ({
  initDatabase: vi.fn().mockResolvedValue(undefined),
  get: vi.fn(),
  all: vi.fn(),
  run: vi.fn(),
  save: vi.fn(),
  logAudit: vi.fn(),
}));

import { createApp } from '../../src/app.js';

describe('limite de downloads', () => {
  let app;

  beforeAll(async () => {
    app = await createApp({ findFileAndGetSignedUrl: vi.fn() });
  });

  it('nao limita rotas fora de /download-*', async () => {
    const statuses = [];
    for (let i = 0; i < 40; i++) {
      const res = await request(app).get('/admin/stats');
      statuses.push(res.status);
    }
    expect(statuses).not.toContain(429);
  });

  it('limita /download-s3 apos 30 requisicoes por minuto', async () => {
    const statuses = [];
    for (let i = 0; i < 35; i++) {
      const res = await request(app).get('/download-s3');
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 30)).not.toContain(429);
    expect(statuses.slice(30)).toContain(429);
  });
});
