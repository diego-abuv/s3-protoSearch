import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-jwt-secret';
  process.env.API_KEY = 'test-api-key';
});

vi.mock('express-rate-limit', () => ({
  default: () => (req, res, next) => next(),
}));

vi.mock('../src/db/sqlite.js', () => ({
  initDatabase: vi.fn().mockResolvedValue(undefined),
  get: vi.fn(),
  all: vi.fn(),
  run: vi.fn(),
  save: vi.fn(),
  logAudit: vi.fn(),
}));

import { createApp } from '../src/app.js';

describe('createApp', () => {
  const OLD_NODE_ENV = process.env.NODE_ENV;

  beforeEach(() => {
    process.env.NODE_ENV = OLD_NODE_ENV;
  });

  it('desabilita /api-docs em producao', async () => {
    process.env.NODE_ENV = 'production';
    const app = await createApp({ findFileAndGetSignedUrl: vi.fn() });
    const res = await request(app).get('/api-docs');
    expect(res.status).toBe(404);
  });

  it('retorna 404 para JS protegido sem cookie refresh_token', async () => {
    const app = await createApp({ findFileAndGetSignedUrl: vi.fn() });
    const res = await request(app).get('/js/search.js');
    expect(res.status).toBe(404);
    expect(res.text).toBe('Not found');
  });

  it('serve JS protegido quando ha cookie refresh_token', async () => {
    const app = await createApp({ findFileAndGetSignedUrl: vi.fn() });
    const res = await request(app).get('/js/search.js').set('Cookie', 'refresh_token=token-valido');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('javascript');
  });

  it('serve JS nao protegido sem cookie refresh_token', async () => {
    const app = await createApp({ findFileAndGetSignedUrl: vi.fn() });
    const res = await request(app).get('/js/app.js');
    expect(res.status).toBe(200);
  });

  it('mantem /api-docs fora de producao', async () => {
    process.env.NODE_ENV = 'test';
    const app = await createApp({ findFileAndGetSignedUrl: vi.fn() });
    const res = await request(app).get('/api-docs');
    expect(res.status).not.toBe(404);
  });
});
