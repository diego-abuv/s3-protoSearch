import { Router } from 'express';
import path from 'node:path';
import rateLimit from 'express-rate-limit';
import crypto from 'node:crypto';
import { authMiddleware, hasActiveSession } from '../middleware/auth.js';
import { sanitizeError } from '../utils/errorCodes.js';
import { createContextLogger } from '../utils/logger.js';
import { logAudit } from '../db/sqlite.js';

const searchTokens = new Map();

// 3.3: tamanho minimo do termo de busca (configuravel via env). Sem minimo,
// a busca "contem" com 1 caractere retorna quase tudo do dia e facilita a
// extracao em massa. Padrao 3: cobre protocolos curtos; suba para 6 com
// MIN_SEARCH_TERM_LENGTH=6 se os protocolos permitirem.
const MIN_SEARCH_TERM_LENGTH = Math.max(1, parseInt(process.env.MIN_SEARCH_TERM_LENGTH || '3', 10) || 3);

// 3.2: valida a data da busca. Sem validacao, `pasta` era usada para montar
// caminhos sem checagem (e um valor nao-string quebrava fora do try, com 500).
export function isValidSearchDate(pasta) {
  if (typeof pasta !== 'string') return false;
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(pasta);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(year, month - 1, day);
  return dt.getFullYear() === year && dt.getMonth() === month - 1 && dt.getDate() === day;
}

export function createSearchRoutes(searchableService, { heartbeatMs = 20_000 } = {}) {
  const router = Router();

  const searchLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      res.status(429).json({ error: 'Muitas requisições. Tente novamente em instantes.' });
    },
  });

  router.post('/buscar-arquivo', authMiddleware, searchLimiter, async (req, res) => {
    const { pasta, nomeProtocolo } = req.body;
    const ctxLogger = createContextLogger({ username: req.user.username });

    if (!pasta || !nomeProtocolo) {
      ctxLogger.warn('Busca rejeitada: data ou nome do arquivo ausente');
      return res.status(400).json({
        encontrado: false,
        arquivos: null,
        status: { s3: 'nao_consultado', local: 'nao_consultado' },
        error: 'Data e nome do arquivo são obrigatórios.',
      });
    }

    if (!isValidSearchDate(pasta)) {
      ctxLogger.warn(`Busca rejeitada: data invalida (${typeof pasta === 'string' ? pasta : typeof pasta})`);
      return res.status(400).json({
        encontrado: false,
        arquivos: null,
        status: { s3: 'nao_consultado', local: 'nao_consultado' },
        error: 'Data inválida.',
      });
    }

    // O servico busca por path.parse(termo).name: "a.ab" tem 4 caracteres,
    // mas a busca viraria "a". Valida o termo efetivo.
    const effectiveTerm = typeof nomeProtocolo === 'string' ? path.parse(nomeProtocolo.trim()).name : '';
    if (typeof nomeProtocolo !== 'string' || effectiveTerm.length < MIN_SEARCH_TERM_LENGTH) {
      ctxLogger.warn('Busca rejeitada: termo de busca muito curto');
      return res.status(400).json({
        encontrado: false,
        arquivos: null,
        status: { s3: 'nao_consultado', local: 'nao_consultado' },
        error: `Termo de busca deve ter ao menos ${MIN_SEARCH_TERM_LENGTH} caracteres.`,
      });
    }

    const pastaFormatada = pasta.replace(/-/g, '/');
    const wantsSSE = req.headers.accept === 'text/event-stream';
    const start = performance.now();
    let cancelledByUser = false;

    res.on('finish', () => {
      const meta = res.searchMeta;
      let suffix = '';
      if (meta) {
        if (meta.error) suffix = ` (erro: ${meta.error})`;
        else if (meta.status?.cancelado) suffix = cancelledByUser ? ' (cancelado)' : ' (interrompida)';
        else {
          const parts = [];
          if (meta.status?.s3 && !['ok', 'encontrado'].includes(meta.status.s3)) parts.push(`s3=${meta.status.s3}`);
          if (meta.status?.local && !['ok', 'encontrado'].includes(meta.status.local))
            parts.push(`local=${meta.status.local}`);
          if (meta.encontrado) parts.unshift(`encontrado: ${meta.count ?? 'sim'}`);
          else parts.unshift('não encontrado');
          suffix = ` (${parts.join(', ')})`;
        }
      }
      ctxLogger.info(`Response: ${res.statusCode} ${req.method} ${req.originalUrl}${suffix}`);
    });

    const onProgress = wantsSSE
      ? (data) => {
          try {
            res.write(`event: progress\ndata: ${JSON.stringify(data)}\n\n`);
          } catch {
            /* connection already closed */
          }
        }
      : undefined;

    const externalAbort = new AbortController();
    let searchToken = null;

    if (wantsSSE) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();

      searchToken = crypto.randomUUID();
      searchTokens.set(searchToken, {
        controller: externalAbort,
        onCancel: () => {
          cancelledByUser = true;
        },
      });
      res.write(`event: searchToken\ndata: ${JSON.stringify({ token: searchToken })}\n\n`);

      const heartbeatInterval = setInterval(() => {
        try {
          if (!hasActiveSession(req.user.id)) {
            res.write(`event: session_revoked\ndata: {}\n\n`);
            cancelledByUser = false;
            externalAbort.abort();
            return;
          }
          res.write(`event: heartbeat\ndata: {}\n\n`);
        } catch {
          /* connection already closed */
        }
      }, heartbeatMs);

      const cleanup = () => {
        clearInterval(heartbeatInterval);
        if (searchToken) searchTokens.delete(searchToken);
        if (!res.writableEnded) {
          cancelledByUser = true;
          externalAbort.abort();
        }
      };
      res.on('close', cleanup);
      res.on('error', cleanup);
    }

    try {
      const resultado = await searchableService.findFileAndGetSignedUrl(
        pastaFormatada,
        nomeProtocolo,
        ctxLogger,
        onProgress,
        externalAbort.signal,
      );
      const elapsed = ((performance.now() - start) / 1000).toFixed(2);

      if (!resultado) {
        logAudit({
          user_id: req.user.id,
          username: req.user.username,
          action: 'search',
          target: `${pasta}/${nomeProtocolo}`,
          details: `encontrados=0, tempo=${elapsed}s, s3=nao_consultado, local=nao_consultado`,
          ip: req.ip,
        });
        if (wantsSSE) {
          res.write(
            `event: result\ndata: ${JSON.stringify({
              encontrado: false,
              arquivos: null,
              status: { s3: 'nao_consultado', local: 'nao_consultado' },
            })}\n\n`,
          );
          res.searchMeta = { encontrado: false, status: { s3: 'nao_consultado', local: 'nao_consultado' } };
          res.end();
          return;
        }
        res.searchMeta = { encontrado: false, status: { s3: 'nao_consultado', local: 'nao_consultado' } };
        return res.status(404).json({
          encontrado: false,
          arquivos: null,
          status: { s3: 'nao_consultado', local: 'nao_consultado' },
        });
      }

      const meta = resultado._meta || {};
      const found = Boolean(resultado.arquivos && resultado.arquivos.length > 0);
      const count = resultado.arquivos?.length || 0;
      const wasInterrupted = resultado.status?.local?.startsWith('erro:') || resultado.status?.s3?.startsWith('erro:');
      const cancelado = Boolean(resultado.status?.cancelado);
      let interrupcao = '';
      if (cancelado) interrupcao = cancelledByUser ? ', cancelado=1' : ', interrompida=true';
      else if (wasInterrupted) interrupcao = ', interrompida=true';

      const metaParts = [];
      if (meta.bucket) metaParts.push(`bucket=${meta.bucket}`);
      if (meta.prefixes?.length) metaParts.push(`prefixos=${meta.prefixes.join(';')}`);
      if (meta.servers?.length) metaParts.push(`servers=${meta.servers.join(';')}`);
      if (meta.sharesIndisponiveis?.length)
        metaParts.push(`shares_indisponiveis=${meta.sharesIndisponiveis.join(';')}`);
      if (meta.tempo_s3) metaParts.push(`tempo_s3=${meta.tempo_s3}`);
      if (meta.tempo_local) metaParts.push(`tempo_local=${meta.tempo_local}`);
      if (meta.cache !== undefined) metaParts.push(`cache=${meta.cache}`);

      const details =
        `encontrados=${count}, tempo=${elapsed}s, s3=${resultado.status.s3}, local=${resultado.status.local}` +
        interrupcao +
        (metaParts.length ? ', ' + metaParts.join(', ') : '');

      logAudit({
        user_id: req.user.id,
        username: req.user.username,
        action: 'search',
        target: `${pasta}/${nomeProtocolo}`,
        details,
        ip: req.ip,
      });

      const responsePayload = {
        encontrado: found,
        arquivos: resultado.arquivos,
        status: resultado.status,
      };

      if (wantsSSE) {
        res.write(`event: result\ndata: ${JSON.stringify(responsePayload)}\n\n`);
        res.searchMeta = { encontrado: found, count, status: resultado.status };
        res.end();
        return;
      }

      if (found) {
        res.searchMeta = { encontrado: true, count, status: resultado.status };
        return res.status(200).json(responsePayload);
      }

      res.searchMeta = { encontrado: false, status: resultado.status };
      return res.status(404).json({ ...responsePayload, arquivos: null });
    } catch (err) {
      ctxLogger.error('Erro não tratado na rota de busca:', err);
      logAudit({
        user_id: req.user.id,
        username: req.user.username,
        action: 'search',
        target: `${pasta}/${nomeProtocolo}`,
        details: `erro=${sanitizeError(err)}`,
        ip: req.ip,
      });

      if (wantsSSE) {
        res.searchMeta = { error: sanitizeError(err) };
        res.write(
          `event: result\ndata: ${JSON.stringify({
            encontrado: false,
            arquivos: null,
            status: { s3: `erro: ${sanitizeError(err)}`, local: 'nao_consultado' },
            error: 'Ocorreu um erro inesperado no servidor.',
          })}\n\n`,
        );
        res.end();
        return;
      }

      res.searchMeta = { error: sanitizeError(err) };
      return res.status(500).json({
        encontrado: false,
        arquivos: null,
        status: { s3: `erro: ${sanitizeError(err)}`, local: 'nao_consultado' },
        error: 'Ocorreu um erro inesperado no servidor.',
      });
    }
  });

  router.post('/cancel-search/:token', authMiddleware, (req, res) => {
    const entry = searchTokens.get(req.params.token);
    if (!entry) {
      return res.status(404).json({ error: 'Busca nao encontrada ou ja finalizada' });
    }
    entry.onCancel();
    entry.controller.abort();
    searchTokens.delete(req.params.token);
    res.json({ message: 'Busca cancelada' });
  });

  return router;
}
