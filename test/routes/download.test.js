import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Readable } from 'stream';

vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-jwt-secret';
  process.env.PATH_TEST = 'C:\\valid_base';
  process.env.AWS_REGION = 'us-east-1';
  process.env.AWS_ACCESS_KEY_ID = 'test-key';
  process.env.AWS_SECRET_ACCESS_KEY = 'test-secret';
  process.env.AWS_BUCKET_NAME = 'test-bucket';
});

vi.mock('express-rate-limit', () => ({
  default: () => (req, res, next) => next(),
}));

vi.mock('../../src/utils/logger.js', () => ({
  systemLog: { info: vi.fn(), error: vi.fn(), success: vi.fn(), warn: vi.fn(), section: vi.fn(), destaque: vi.fn() },
  createContextLogger: vi.fn(() => ({
    info: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    warn: vi.fn(),
    section: vi.fn(),
    destaque: vi.fn(),
  })),
}));

vi.mock('../../src/db/sqlite.js', () => ({
  initDatabase: vi.fn().mockResolvedValue(undefined),
  get: vi.fn(),
  all: vi.fn(),
  run: vi.fn(),
  save: vi.fn(),
  logAudit: vi.fn(),
}));

const { mockSend } = vi.hoisted(() => {
  const mockSend = vi.fn();
  return { mockSend };
});
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: vi.fn(function () {
    return { send: mockSend };
  }),
  GetObjectCommand: vi.fn(),
}));

import { createApp } from '../../src/app.js';
import { isValidS3Key } from '../../src/routes/download.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function makeToken() {
  return jwt.sign({ id: 1, username: 'downloaduser', role: 'user' }, process.env.JWT_SECRET, { expiresIn: '15m' });
}

describe('Download Routes', () => {
  let app;

  beforeAll(async () => {
    app = await createApp({ findFileAndGetSignedUrl: vi.fn() });
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const sqlite = await import('../../src/db/sqlite.js');
    sqlite.get.mockReturnValue({ token_hash: 'active-session-hash' });
  });

  describe('isValidS3Key', () => {
    it('aceita chave no formato raiz/AAAA/M/D/arquivo', () => {
      expect(isValidS3Key('2024/01/02/test.mp3')).toBe(true);
      expect(isValidS3Key('2024/1/2/test.mp3')).toBe(true);
    });

    it('aceita raiz configurada em AWS_PREFIX_ROOTS', () => {
      process.env.AWS_PREFIX_ROOTS = ',audio';
      expect(isValidS3Key('audio/2024/01/02/test.mp3')).toBe(true);
      expect(isValidS3Key('2024/01/02/test.mp3')).toBe(true);
      delete process.env.AWS_PREFIX_ROOTS;
    });

    it('aceita subpastas dentro do dia', () => {
      expect(isValidS3Key('2024/01/02/14h/test.mp3')).toBe(true);
      expect(isValidS3Key('2024/01/02/14/30/test.mp3')).toBe(true);
    });

    it('rejeita chave fora do formato', () => {
      expect(isValidS3Key('outro-arquivo.mp3')).toBe(false);
      expect(isValidS3Key('2024/01/test.mp3')).toBe(false);
      expect(isValidS3Key('2024/13/02/test.mp3')).toBe(false);
      expect(isValidS3Key('2024/01/02/')).toBe(false);
      expect(isValidS3Key('/2024/01/02/test.mp3')).toBe(false);
      expect(isValidS3Key('2024/01/02/../../etc/passwd')).toBe(false);
      expect(isValidS3Key('2024\\01\\02\\test.mp3')).toBe(false);
      expect(isValidS3Key('')).toBe(false);
      expect(isValidS3Key(null)).toBe(false);
    });

    it('rejeita chave cuja raiz nao esta em AWS_PREFIX_ROOTS', () => {
      process.env.AWS_PREFIX_ROOTS = 'audio';
      try {
        expect(isValidS3Key('audio/2024/01/02/test.mp3')).toBe(true);
        expect(isValidS3Key('video/2024/01/02/test.mp3')).toBe(false);
        expect(isValidS3Key('2024/01/02/test.mp3')).toBe(false);
      } finally {
        delete process.env.AWS_PREFIX_ROOTS;
      }
    });

    it('rejeita dia fora do intervalo 1-31', () => {
      expect(isValidS3Key('2024/01/32/test.mp3')).toBe(false);
      expect(isValidS3Key('2024/01/00/test.mp3')).toBe(false);
      expect(isValidS3Key('2024/01/31/test.mp3')).toBe(true);
    });
  });

  describe('GET /download-local', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).get('/download-local');
      expect(res.status).toBe(401);
    });

    it('retorna 400 quando parametro file ausente', async () => {
      const res = await request(app).get('/download-local').set('Authorization', `Bearer ${makeToken()}`);
      expect(res.status).toBe(400);
    });

    it('retorna 403 para tentativa de path traversal', async () => {
      const res = await request(app)
        .get('/download-local')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ file: '..\\..\\windows\\system32\\config' });
      expect(res.status).toBe(403);
    });

    it('retorna 403 quando symlink dentro da base aponta para fora', async () => {
      const base = fs.mkdtempSync(path.join(os.tmpdir(), 's3-base-'));
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 's3-out-'));
      try {
        const outsideFile = path.join(outside, 'segredo.txt');
        fs.writeFileSync(outsideFile, 'segredo');
        const link = path.join(base, 'atalho.txt');
        fs.symlinkSync(outsideFile, link);
        process.env.PATH_SYMLINK_TEST = base;
        const res = await request(app)
          .get('/download-local')
          .set('Authorization', `Bearer ${makeToken()}`)
          .query({ file: link });
        expect(res.status).toBe(403);
      } finally {
        delete process.env.PATH_SYMLINK_TEST;
        fs.rmSync(base, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    it('retorna 200 para arquivo real dentro da base', async () => {
      const base = fs.mkdtempSync(path.join(os.tmpdir(), 's3-base-'));
      try {
        const file = path.join(base, 'gravacao.mp3');
        fs.writeFileSync(file, 'audio');
        process.env.PATH_SYMLINK_TEST = base;
        const res = await request(app)
          .get('/download-local')
          .set('Authorization', `Bearer ${makeToken()}`)
          .query({ file });
        expect(res.status).toBe(200);
      } finally {
        delete process.env.PATH_SYMLINK_TEST;
        fs.rmSync(base, { recursive: true, force: true });
      }
    });

    it('registra download_denied na auditoria quando traversal e bloqueado', async () => {
      const sqlite = await import('../../src/db/sqlite.js');
      await request(app)
        .get('/download-local')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ file: '..\\..\\windows\\system32\\config' });
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'download_denied', details: 'origem=local' }),
      );
    });

    it('retorna 404 para arquivo inexistente dentro da base', async () => {
      const sqlite = await import('../../src/db/sqlite.js');
      const base = fs.mkdtempSync(path.join(os.tmpdir(), 's3-base-'));
      try {
        process.env.PATH_SYMLINK_TEST = base;
        const res = await request(app)
          .get('/download-local')
          .set('Authorization', `Bearer ${makeToken()}`)
          .query({ file: path.join(base, 'nao-existe.mp3') });
        expect(res.status).toBe(404);
        expect(res.text).toContain('Arquivo nao encontrado');
        expect(sqlite.logAudit).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'download' }));
      } finally {
        delete process.env.PATH_SYMLINK_TEST;
        fs.rmSync(base, { recursive: true, force: true });
      }
    });

    it('retorna 503 quando o realpath do share excede o timeout', async () => {
      const base = fs.mkdtempSync(path.join(os.tmpdir(), 's3-base-'));
      const realpathSpy = vi
        .spyOn(fs.promises, 'realpath')
        .mockRejectedValue(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
      try {
        const file = path.join(base, 'gravacao.mp3');
        fs.writeFileSync(file, 'audio');
        process.env.PATH_SYMLINK_TEST = base;
        const res = await request(app)
          .get('/download-local')
          .set('Authorization', `Bearer ${makeToken()}`)
          .query({ file });
        expect(res.status).toBe(503);
        expect(res.text).toContain('Arquivo indisponivel no momento');
      } finally {
        realpathSpy.mockRestore();
        delete process.env.PATH_SYMLINK_TEST;
        fs.rmSync(base, { recursive: true, force: true });
      }
    });

    it('retorna 403 para arquivo fora das bases mesmo com PATH_ vazio configurado', async () => {
      const sqlite = await import('../../src/db/sqlite.js');
      process.env.PATH_VAZIO_TEST = '';
      try {
        const res = await request(app)
          .get('/download-local')
          .set('Authorization', `Bearer ${makeToken()}`)
          .query({ file: '/etc/hostname' });
        expect(res.status).toBe(403);
        expect(sqlite.logAudit).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'download_denied', details: 'origem=local' }),
        );
      } finally {
        delete process.env.PATH_VAZIO_TEST;
      }
    });
  });

  describe('GET /download-s3', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).get('/download-s3');
      expect(res.status).toBe(401);
    });

    it('retorna 400 quando parametro key ausente', async () => {
      const res = await request(app).get('/download-s3').set('Authorization', `Bearer ${makeToken()}`);
      expect(res.status).toBe(400);
    });

    it('retorna 500 quando S3 falha', async () => {
      mockSend.mockRejectedValue(new Error('S3 error'));
      const res = await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: '2024/01/02/test.mp3' });
      expect(res.status).toBe(500);
    });

    it('faz stream do arquivo quando S3 retorna sucesso', async () => {
      const mockStream = Readable.from(['audio content']);
      mockSend.mockResolvedValue({
        Body: mockStream,
        ContentType: 'audio/mpeg',
      });
      const res = await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: '2024/01/02/test.mp3', nome: 'test.mp3' });
      expect(res.status).toBe(200);
    });

    it('registra download na auditoria quando S3 retorna sucesso', async () => {
      const sqlite = await import('../../src/db/sqlite.js');
      mockSend.mockResolvedValue({ Body: Readable.from(['audio content']), ContentType: 'audio/mpeg' });
      const res = await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: '2024/01/02/test.mp3', nome: 'test.mp3' });
      expect(res.status).toBe(200);
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'download', target: '2024/01/02/test.mp3', details: 'origem=s3' }),
      );
    });

    it('retorna 400 para chave fora do formato permitido', async () => {
      const res = await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: 'qualquer-coisa.mp3' });
      expect(res.status).toBe(400);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('usa fallback ASCII no filename e UTF-8 no filename*', async () => {
      mockSend.mockResolvedValue({ Body: Readable.from(['audio']), ContentType: 'audio/mpeg' });
      const res = await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: '2024/01/02/test.mp3', nome: 'gravação.mp3' });
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toContain('filename="grava__o.mp3"');
      expect(res.headers['content-disposition']).toContain("filename*=UTF-8''grava%C3%A7%C3%A3o.mp3");
    });

    it('remove aspas do nome no Content-Disposition', async () => {
      mockSend.mockResolvedValue({ Body: Readable.from(['audio']), ContentType: 'audio/mpeg' });
      const res = await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: '2024/01/02/test.mp3', nome: 'a"b.mp3' });
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toContain('filename="ab.mp3"');
      expect(res.headers['content-disposition']).not.toContain('a"b.mp3');
    });

    it('loga o download no log do container quando S3 retorna sucesso', async () => {
      const logger = await import('../../src/utils/logger.js');
      mockSend.mockResolvedValue({ Body: Readable.from(['audio content']), ContentType: 'audio/mpeg' });
      const res = await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: '2024/01/02/test.mp3', nome: 'test.mp3' });
      expect(res.status).toBe(200);
      const ctxLoggers = logger.createContextLogger.mock.results.map((r) => r.value);
      expect(ctxLoggers.some((l) => l.info.mock.calls.some(([msg]) => String(msg).includes('Download S3')))).toBe(true);
    });

    it('registra download_error na auditoria quando S3 falha', async () => {
      const sqlite = await import('../../src/db/sqlite.js');
      mockSend.mockRejectedValue(new Error('S3 error'));
      const res = await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: '2024/01/02/test.mp3' });
      expect(res.status).toBe(500);
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'download_error', target: '2024/01/02/test.mp3' }),
      );
    });

    it('usa filename do parametro nome no header Content-Disposition', async () => {
      const mockStream = Readable.from(['audio']);
      mockSend.mockResolvedValue({
        Body: mockStream,
        ContentType: 'audio/mpeg',
      });
      const res = await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: '2024/01/02/test.mp3', nome: 'custom_name.mp3' });
      expect(res.status).toBe(200);
    });

    it('usa o nome do arquivo da chave quando nome nao e informado', async () => {
      mockSend.mockResolvedValue({ Body: Readable.from(['audio']), ContentType: 'audio/mpeg' });
      const res = await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: '2024/01/02/gravacao.mp3' });
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toContain('filename="gravacao.mp3"');
    });

    it('usa application/octet-stream quando o S3 nao informa ContentType', async () => {
      mockSend.mockResolvedValue({ Body: Readable.from(['audio']) });
      const res = await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: '2024/01/02/test.mp3', nome: 'test.mp3' });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/octet-stream');
    });

    it('nao reflete ContentType invalido vindo do S3', async () => {
      mockSend.mockResolvedValue({ Body: Readable.from(['<html>']), ContentType: 'text/html; charset=utf-8' });
      const res = await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: '2024/01/02/test.mp3', nome: 'test.mp3' });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/octet-stream');
      expect(res.headers['content-type']).not.toContain('text/html');
    });

    it('usa filename "download" quando o nome so contem aspas', async () => {
      mockSend.mockResolvedValue({ Body: Readable.from(['audio']), ContentType: 'audio/mpeg' });
      const res = await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: '2024/01/02/test.mp3', nome: '"""' });
      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toContain('filename="download"');
    });

    it('loga aviso quando o stream do S3 cai no meio do download', async () => {
      const logger = await import('../../src/utils/logger.js');
      const brokenStream = new Readable({
        read() {
          this.destroy(new Error('stream caiu'));
        },
      });
      mockSend.mockResolvedValue({ Body: brokenStream, ContentType: 'audio/mpeg' });
      // Os headers ja foram enviados quando o stream quebra, entao o
      // cliente ve a conexao encerrada em vez de uma resposta completa.
      await request(app)
        .get('/download-s3')
        .set('Authorization', `Bearer ${makeToken()}`)
        .query({ key: '2024/01/02/test.mp3', nome: 'test.mp3' })
        .catch(() => null);
      await vi.waitFor(() => {
        const ctxLoggers = logger.createContextLogger.mock.results.map((r) => r.value);
        expect(
          ctxLoggers.some((l) => l.warn.mock.calls.some(([msg]) => String(msg).includes('Download interrompido'))),
        ).toBe(true);
      });
    });
  });
});
