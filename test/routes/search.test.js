import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import http from 'http';

vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-jwt-secret';
  process.env.API_KEY = 'test-api-key';
});

vi.mock('express-rate-limit', () => ({
  default: () => (req, res, next) => next(),
}));

vi.mock('../../src/db/sqlite.js', () => ({
  initDatabase: vi.fn().mockResolvedValue(undefined),
  get: vi.fn(),
  all: vi.fn(),
  run: vi.fn(),
  save: vi.fn(),
  logAudit: vi.fn(),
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

import { createApp } from '../../src/app.js';
import crypto from 'node:crypto';

function makeToken() {
  return jwt.sign({ id: 1, username: 'searchuser', role: 'user' }, process.env.JWT_SECRET, { expiresIn: '15m' });
}

describe('Search Routes', () => {
  let app;
  let mockService;
  let sqlite;

  beforeAll(async () => {
    mockService = { findFileAndGetSignedUrl: vi.fn() };
    app = await createApp(mockService, { heartbeatMs: 50 });
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    sqlite = await import('../../src/db/sqlite.js');
    sqlite.get.mockReturnValue({ token_hash: 'active-session-hash' });
  });

  describe('POST /buscar-arquivo', () => {
    it('retorna 401 sem token de autenticacao', async () => {
      const res = await request(app).post('/buscar-arquivo').send({ pasta: '2024/01/02', nomeProtocolo: '12345' });
      expect(res.status).toBe(401);
    });

    it('retorna 400 quando pasta ausente', async () => {
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ nomeProtocolo: '12345' });
      expect(res.status).toBe(400);
      expect(res.body.encontrado).toBe(false);
    });

    it('retorna 400 para pasta com traversal', async () => {
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/../..', nomeProtocolo: '12345' });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Data inválida');
      expect(mockService.findFileAndGetSignedUrl).not.toHaveBeenCalled();
    });

    it('retorna 400 para pasta com data impossivel', async () => {
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024-02-30', nomeProtocolo: '12345' });
      expect(res.status).toBe(400);
    });

    it('retorna 400 para pasta nao-string em vez de 500', async () => {
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: ['2024', '01'], nomeProtocolo: '12345' });
      expect(res.status).toBe(400);
    });

    it('retorna 400 para termo de busca muito curto', async () => {
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: 'ab' });
      expect(res.status).toBe(400);
      expect(mockService.findFileAndGetSignedUrl).not.toHaveBeenCalled();
    });

    it('retorna 400 quando o termo efetivo e curto (extensao nao conta)', async () => {
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: 'a.ab' });
      expect(res.status).toBe(400);
      expect(mockService.findFileAndGetSignedUrl).not.toHaveBeenCalled();
    });

    it('loga a rejeicao quando o termo e muito curto', async () => {
      const logger = await import('../../src/utils/logger.js');
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: 'ab' });
      expect(res.status).toBe(400);
      const ctxLoggers = logger.createContextLogger.mock.results.map((r) => r.value);
      expect(
        ctxLoggers.some((l) => l.warn.mock.calls.some(([msg]) => String(msg).includes('Busca rejeitada'))),
      ).toBe(true);
    });

    it('retorna 400 para termo de busca nao-string', async () => {
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: 12345 });
      expect(res.status).toBe(400);
    });

    it('retorna 400 quando nomeProtocolo ausente', async () => {
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02' });
      expect(res.status).toBe(400);
      expect(res.body.encontrado).toBe(false);
    });

    it('retorna 200 com arquivos quando encontrados', async () => {
      const fakeFiles = [{ url: 'https://s3.example.com/file.mp3', nome: '12345.mp3' }];
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: fakeFiles,
        status: { s3: 'sucesso', local: 'nao_consultado' },
      });
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });
      expect(res.status).toBe(200);
      expect(res.body.encontrado).toBe(true);
      expect(res.body.arquivos).toEqual(fakeFiles);
      expect(res.body.status.s3).toBe('sucesso');
    });

    it('substitui hifen por barra na pasta', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: [{ url: 'url', nome: 'file' }],
        status: { s3: 'sucesso', local: 'nao_consultado' },
      });
      await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024-01-02', nomeProtocolo: '12345' });
      expect(mockService.findFileAndGetSignedUrl).toHaveBeenCalledWith(
        '2024/01/02',
        '12345',
        expect.any(Object),
        undefined,
        expect.any(Object),
      );
    });

    it('retorna 404 quando nenhum arquivo encontrado', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: [],
        status: { s3: 'sem_resultados', local: 'nao_consultado' },
      });
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: 'inexistente' });
      expect(res.status).toBe(404);
      expect(res.body.encontrado).toBe(false);
      expect(res.body.arquivos).toBeNull();
    });

    it('retorna 500 quando servico lanca erro', async () => {
      mockService.findFileAndGetSignedUrl.mockRejectedValue(new Error('Falha interna'));
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });
      expect(res.status).toBe(500);
      expect(res.body.encontrado).toBe(false);
    });

    it('registra auditoria na busca', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: [{ url: 'url', nome: 'file' }],
        status: { s3: 'sucesso', local: 'nao_consultado' },
      });
      await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'search',
          target: '2024/01/02/12345',
        }),
      );
    });

    it('audit registra interrompida=true quando status contem erro', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: null,
        status: { s3: 'erro: AccessDenied', local: 'nao_consultado' },
      });

      await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.stringContaining('interrompida=true'),
        }),
      );
    });

    it('audit nao registra interrompida quando busca normal sem resultados', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: null,
        status: { s3: 'nao_encontrado', local: 'nao_encontrado' },
      });

      await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.not.stringContaining('interrompida'),
        }),
      );
    });

    it('audit registra interrompida=true quando o share local esta indisponivel', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: null,
        status: { s3: 'nao_encontrado', local: 'erro: Share não está montado no servidor. Contate o suporte técnico.' },
        _meta: { servers: ['STORAGE'], sharesIndisponiveis: ['STORAGE:nao-montado'] },
      });

      await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.stringContaining('interrompida=true'),
        }),
      );
    });

    it('audit registra quais shares estavam indisponiveis', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: null,
        status: { s3: 'nao_encontrado', local: 'erro: Share não está montado no servidor. Contate o suporte técnico.' },
        _meta: { servers: ['BACKUP', 'STORAGE'], sharesIndisponiveis: ['STORAGE:nao-montado'] },
      });

      await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.stringContaining('shares_indisponiveis=STORAGE:nao-montado'),
        }),
      );
    });

    it('nao registra shares_indisponiveis quando todos os shares responderam', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: null,
        status: { s3: 'nao_encontrado', local: 'nao_encontrado' },
        _meta: { servers: ['BACKUP', 'STORAGE'], sharesIndisponiveis: [] },
      });

      await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.not.stringContaining('shares_indisponiveis'),
        }),
      );
    });

    it('retorna 404 com status de erro quando o share esta indisponivel', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: null,
        status: { s3: 'nao_encontrado', local: 'erro: Share não está montado no servidor. Contate o suporte técnico.' },
        _meta: { servers: ['STORAGE'], sharesIndisponiveis: ['STORAGE:nao-montado'] },
      });

      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(res.status).toBe(404);
      expect(res.body.status.local).toBe('erro: Share não está montado no servidor. Contate o suporte técnico.');
    });

    it('audit registra interrompida=true sem cancelado=1 quando busca interrompida por desconexao', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: null,
        status: { s3: 'nao_encontrado', local: 'cancelado', cancelado: true },
      });

      await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.stringContaining('interrompida=true'),
        }),
      );
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.not.stringContaining('cancelado=1'),
        }),
      );
    });

    it('autentica via x-api-key header', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: [{ url: 'url', nome: 'file.mp3' }],
        status: { s3: 'ok', local: 'nao_consultado' },
      });

      const res = await request(app)
        .post('/buscar-arquivo')
        .set('x-api-key', 'test-api-key')
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(res.status).toBe(200);
      expect(res.body.encontrado).toBe(true);
    });

    it('autentica via x-api-key e retorna 404 sem resultados', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: null,
        status: { s3: 'nao_encontrado', local: 'nao_encontrado' },
      });

      const res = await request(app)
        .post('/buscar-arquivo')
        .set('x-api-key', 'test-api-key')
        .send({ pasta: '2024/01/02', nomeProtocolo: 'inexistente' });

      expect(res.status).toBe(404);
      expect(res.body.encontrado).toBe(false);
    });

    it('rejeita x-api-key invalido', async () => {
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('x-api-key', 'invalid-key')
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(res.status).toBe(403);
    });

    it('lida com busca demorada sem crash (simula 502/timeout)', async () => {
      const slowPromise = new Promise((resolve) => {
        setTimeout(() => {
          resolve({
            arquivos: null,
            status: { s3: 'nao_encontrado', local: 'nao_encontrado' },
          });
        }, 2000);
      });
      mockService.findFileAndGetSignedUrl.mockReturnValue(slowPromise);

      const start = Date.now();
      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: 'lento' });

      const elapsed = Date.now() - start;
      expect(res.status).toBe(404);
      expect(res.body.encontrado).toBe(false);
      expect(elapsed).toBeGreaterThanOrEqual(1900);
    });

    it('lida com resultado null do servico (sem arquivos nem status)', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue(null);

      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(res.status).toBe(404);
    });

    it('suporta SSE com progresso e resultado', async () => {
      const buscaComSSE = vi.fn().mockImplementation(async (pasta, nome, log, onProgress) => {
        onProgress?.({ type: 's3_start', message: 'Buscando no S3...' });
        await new Promise((r) => setTimeout(r, 10));
        onProgress?.({ type: 's3_done', message: 'S3 concluido' });
        return {
          arquivos: [{ downloadUrl: '/download-local?file=/path/file.mp3', nomeParaDownload: 'file.mp3' }],
          status: { s3: 'ok', local: 'nao_consultado' },
        };
      });
      mockService.findFileAndGetSignedUrl.mockImplementation(buscaComSSE);

      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .set('Accept', 'text/event-stream')
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/event-stream');
      expect(res.text).toContain('event: progress');
      expect(res.text).toContain('event: result');
      expect(res.text).toContain('"encontrado":true');
    });

    it('SSE retorna erro quando servico lanca excecao', async () => {
      const originalError = console.error;
      console.error = vi.fn();

      mockService.findFileAndGetSignedUrl.mockRejectedValue(new Error('Falha interna SSE'));

      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .set('Accept', 'text/event-stream')
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/event-stream');
      expect(res.text).toContain('event: result');
      expect(res.text).toContain('encontrado');
      expect(res.text).toContain('Falha interna SSE');

      console.error = originalError;
    });

    it('cobre caso de resultado null do servico (regressao 502)', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue(null);

      const res = await request(app)
        .post('/buscar-arquivo')
        .set('x-api-key', 'test-api-key')
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(res.status).toBe(404);
      expect(res.body.encontrado).toBe(false);
      expect(res.body.arquivos).toBeNull();
    });

    it('logga encontrado no finish listener', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: [{ url: 'url', nome: 'file.mp3' }],
        status: { s3: 'ok', local: 'nao_consultado' },
      });

      await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      const loggerMod = await import('../../src/utils/logger.js');
      const ctxLogger = loggerMod.createContextLogger.mock.results[0].value;
      expect(ctxLogger.info).toHaveBeenCalledWith(expect.stringContaining('(encontrado: 1'));
    });

    it('logga nao encontrado no finish listener', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: [],
        status: { s3: 'sem_resultados', local: 'nao_consultado' },
      });

      await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: 'inexistente' });

      const loggerMod = await import('../../src/utils/logger.js');
      const ctxLogger = loggerMod.createContextLogger.mock.results[0].value;
      expect(ctxLogger.info).toHaveBeenCalledWith(
        expect.stringContaining('Response: 404 POST /buscar-arquivo (não encontrado'),
      );
    });

    it('logga erro no finish listener', async () => {
      mockService.findFileAndGetSignedUrl.mockRejectedValue(new Error('Falha interna'));

      await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      const loggerMod = await import('../../src/utils/logger.js');
      const ctxLogger = loggerMod.createContextLogger.mock.results[0].value;
      expect(ctxLogger.info).toHaveBeenCalledWith(
        expect.stringContaining('Response: 500 POST /buscar-arquivo (erro: Falha interna)'),
      );
    });

    it('retorna 400 para mes ou dia fora do intervalo', async () => {
      for (const pasta of ['2024-13-02', '2024-01-32', '2024-00-10']) {
        const res = await request(app)
          .post('/buscar-arquivo')
          .set('Authorization', `Bearer ${makeToken()}`)
          .send({ pasta, nomeProtocolo: '12345' });
        expect(res.status).toBe(400);
        expect(res.body.error).toContain('Data inválida');
      }
      expect(mockService.findFileAndGetSignedUrl).not.toHaveBeenCalled();
    });

    it('registra bucket, prefixos, tempos e cache do _meta na auditoria', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue({
        arquivos: [{ url: 'url', nome: 'file.mp3' }],
        status: { s3: 'ok', local: 'ok' },
        _meta: {
          bucket: 'test-bucket',
          prefixes: ['2024/01/02/', 'audio/2024/01/02/'],
          servers: ['STORAGE'],
          tempo_s3: '0.10',
          tempo_local: '0.20',
          cache: false,
        },
      });

      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(res.status).toBe(200);
      const auditCall = sqlite.logAudit.mock.calls.find(([arg]) => arg.action === 'search');
      expect(auditCall[0].details).toContain('bucket=test-bucket');
      expect(auditCall[0].details).toContain('prefixos=2024/01/02/;audio/2024/01/02/');
      expect(auditCall[0].details).toContain('tempo_s3=0.10');
      expect(auditCall[0].details).toContain('tempo_local=0.20');
      expect(auditCall[0].details).toContain('cache=false');
      // Com s3 e local ok, o log de finish nao lista status pendentes.
      const loggerMod = await import('../../src/utils/logger.js');
      const ctxLogger = loggerMod.createContextLogger.mock.results[0].value;
      expect(ctxLogger.info).toHaveBeenCalledWith(expect.stringContaining('(encontrado: 1)'));
    });

    it('SSE retorna resultado nao encontrado quando o servico retorna null', async () => {
      mockService.findFileAndGetSignedUrl.mockResolvedValue(null);

      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .set('Accept', 'text/event-stream')
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/event-stream');
      expect(res.text).toContain('event: result');
      expect(res.text).toContain('"encontrado":false');
      expect(res.text).toContain('"s3":"nao_consultado"');
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'search',
          details: expect.stringContaining('encontrados=0'),
        }),
      );
    });
  });

  describe('SSE session revocation', () => {
    it('envia session_revoked e aborta busca quando sessao e revogada no heartbeat', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValue(undefined);

      const buscaBloqueante = vi.fn().mockImplementation(
        (_pasta, _nome, _log, _onProgress, signal) =>
          new Promise((resolve) => {
            const resultado = {
              arquivos: null,
              status: { s3: 'nao_encontrado', local: 'cancelado', cancelado: true },
            };
            if (signal?.aborted) { resolve(resultado); return; }
            signal?.addEventListener('abort', () => resolve(resultado), { once: true });
          }),
      );
      mockService.findFileAndGetSignedUrl.mockImplementation(buscaBloqueante);

      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .set('Accept', 'text/event-stream')
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' })
        .timeout(5000);

      expect(res.text).toContain('event: session_revoked');
    }, 10000);

    it('envia heartbeat e conclui a busca quando a sessao continua ativa', async () => {
      // sqlite.get retorna a sessao ativa (beforeEach), inclusive nas
      // checagens do heartbeat (heartbeatMs=50 na criacao do app).
      mockService.findFileAndGetSignedUrl.mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 180));
        return {
          arquivos: [{ url: 'url', nome: 'file.mp3' }],
          status: { s3: 'ok', local: 'nao_consultado' },
        };
      });

      const res = await request(app)
        .post('/buscar-arquivo')
        .set('Authorization', `Bearer ${makeToken()}`)
        .set('Accept', 'text/event-stream')
        .send({ pasta: '2024/01/02', nomeProtocolo: '12345' })
        .timeout(5000);

      expect(res.status).toBe(200);
      expect(res.text).toContain('event: heartbeat');
      expect(res.text).not.toContain('event: session_revoked');
      expect(res.text).toContain('event: result');
      expect(res.text).toContain('"encontrado":true');
    }, 10000);
  });

  describe('POST /cancel-search/:token', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).post('/cancel-search/any-token');
      expect(res.status).toBe(401);
    });

    it('retorna 404 quando token invalido', async () => {
      const res = await request(app)
        .post('/cancel-search/token-invalido')
        .set('Authorization', `Bearer ${makeToken()}`);
      expect(res.status).toBe(404);
      expect(res.body.error).toBe('Busca nao encontrada ou ja finalizada');
    });

    it('cancela busca ativa com sucesso', async () => {
      const server = http.createServer(app);
      await new Promise((r) => server.listen(0, r));
      try {
        mockService.findFileAndGetSignedUrl.mockImplementation(
          (_pasta, _nome, _log, _onProgress, signal) =>
            new Promise((resolve) => {
              const resultadoCancelado = {
                arquivos: null,
                status: { s3: 'nao_encontrado', local: 'cancelado', cancelado: true },
              };
              if (signal?.aborted) { resolve(resultadoCancelado); return; }
              signal?.addEventListener('abort', () => resolve(resultadoCancelado), { once: true });
            }),
        );

        const port = server.address().port;
        const tokenPromise = new Promise((resolve, reject) => {
          const postData = JSON.stringify({ pasta: '2024/01/02', nomeProtocolo: '12345' });
          const options = {
            hostname: 'localhost',
            port,
            method: 'POST',
            path: '/buscar-arquivo',
            headers: {
              Authorization: `Bearer ${makeToken()}`,
              Accept: 'text/event-stream',
              'Content-Type': 'application/json',
            },
          };
          const req = http.request(options, (res) => {
            let buf = '';
            let done = false;
            res.on('data', (chunk) => {
              buf += chunk;
              if (done) return;
              const m = buf.match(/"token":"([^"]+)"/);
              if (m) { done = true; resolve(m[1]); }
            });
            res.on('error', reject);
          });
          req.write(postData);
          req.end();
          setTimeout(() => reject(new Error('timeout capturing token')), 3000);
        });

        const token = await tokenPromise;
        const cancelRes = await request(app)
          .post(`/cancel-search/${token}`)
          .set('Authorization', `Bearer ${makeToken()}`);

        expect(cancelRes.status).toBe(200);
        expect(cancelRes.body.message).toBe('Busca cancelada');
        expect(sqlite.logAudit).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'search',
            details: expect.stringContaining('cancelado=1'),
          }),
        );
        expect(sqlite.logAudit).toHaveBeenCalledWith(
          expect.objectContaining({
            details: expect.not.stringContaining('interrompida=true'),
          }),
        );
      } finally {
        server.close();
      }
    });

    it('audit registra cancelado=1 quando o cliente desconecta (perda de conexao)', async () => {
      const server = http.createServer(app);
      await new Promise((r) => server.listen(0, r));
      try {
        mockService.findFileAndGetSignedUrl.mockImplementation(
          (_pasta, _nome, _log, _onProgress, signal) =>
            new Promise((resolve) => {
              const resultadoInterrompido = {
                arquivos: null,
                status: { s3: 'nao_encontrado', local: 'cancelado', cancelado: true },
              };
              if (signal?.aborted) { resolve(resultadoInterrompido); return; }
              signal?.addEventListener('abort', () => resolve(resultadoInterrompido), { once: true });
            }),
        );

        const port = server.address().port;
        const postData = JSON.stringify({ pasta: '2024/01/02', nomeProtocolo: '12345' });
        const options = {
          hostname: 'localhost',
          port,
          method: 'POST',
          path: '/buscar-arquivo',
          headers: {
            Authorization: `Bearer ${makeToken()}`,
            Accept: 'text/event-stream',
            'Content-Type': 'application/json',
          },
        };

        let req;
        const tokenPromise = new Promise((resolve, reject) => {
          req = http.request(options, (res) => {
            let buf = '';
            let done = false;
            res.on('data', (chunk) => {
              buf += chunk;
              if (done) return;
              const m = buf.match(/"token":"([^"]+)"/);
              if (m) { done = true; resolve(m[1]); }
            });
            res.on('error', reject);
          });
          req.write(postData);
          req.end();
          setTimeout(() => reject(new Error('timeout capturing token')), 3000);
        });

        await tokenPromise;
        req.destroy();

        await vi.waitFor(
          () => {
            expect(sqlite.logAudit).toHaveBeenCalledWith(
              expect.objectContaining({
                action: 'search',
                details: expect.stringContaining('cancelado=1'),
              }),
            );
          },
          { timeout: 2000 },
        );
      } finally {
        server.close();
      }
    });
  });
});
