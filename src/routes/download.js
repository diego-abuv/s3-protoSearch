import { Router } from 'express';
import path from 'path';
import fs from 'node:fs';
import rateLimit from 'express-rate-limit';
import { pipeline } from 'node:stream';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import https from 'https';
import { authMiddleware } from '../middleware/auth.js';
import { createContextLogger } from '../utils/logger.js';
import { logAudit } from '../db/sqlite.js';

const s3Client = new S3Client({
  region: process.env.AWS_REGION,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
  requestHandler: new NodeHttpHandler({
    httpsAgent: new https.Agent({
      keepAlive: true,
      maxSockets: 25,
      keepAliveMsecs: 30000,
    }),
  }),
});

const rawBucketName = process.env.AWS_BUCKET_NAME || '';
const bucketName = rawBucketName.replace(/s3:\/\/|\//g, '');

// Raizes candidatas do bucket (mesma normalizacao de s3SearchService.js).
function getBucketRootPrefixes() {
  const raw = process.env.AWS_PREFIX_ROOTS;
  if (raw === undefined) return [''];
  const roots = raw
    .split(',')
    .map((r) => (r || '').trim().replace(/^\/+|\/+$/g, ''))
    .map((r) => (r ? `${r}/` : ''));
  return roots.length > 0 ? [...new Set(roots)] : [''];
}

// 3.1: /download-s3 so aceita chaves no formato <raiz>/AAAA/M/D/arquivo,
// com a raiz em AWS_PREFIX_ROOTS. Sem isso, qualquer objeto do bucket que
// a credencial alcanca podia ser baixado por qualquer usuario logado.
export function isValidS3Key(key) {
  if (typeof key !== 'string' || !key || key.includes('\\') || key.startsWith('/') || key.endsWith('/')) {
    return false;
  }
  const segments = key.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return false;
  return getBucketRootPrefixes().some((root) => {
    const rootSegs = root ? root.replace(/\/$/, '').split('/') : [];
    if (segments.length !== rootSegs.length + 4) return false;
    for (let i = 0; i < rootSegs.length; i++) {
      if (segments[i] !== rootSegs[i]) return false;
    }
    const [year, month, day] = segments.slice(rootSegs.length, rootSegs.length + 3);
    if (!/^\d{4}$/.test(year)) return false;
    if (!/^\d{1,2}$/.test(month) || Number(month) < 1 || Number(month) > 12) return false;
    if (!/^\d{1,2}$/.test(day) || Number(day) < 1 || Number(day) > 31) return false;
    return true;
  });
}

// N7: nome de arquivo seguro para o Content-Disposition (sem aspas/quebras
// de linha, que permitiriam sair do quoted-string e injetar diretivas).
function sanitizeDownloadFilename(nome) {
  const base = path.basename(nome || '').replace(/["\r\n]/g, '');
  return base || 'download';
}

export function createDownloadRoutes() {
  const router = Router();

  // N5: downloads sem rate limit permitiam exfiltracao em massa ilimitada.
  const downloadLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      res.status(429).send('Muitas requisicoes de download. Tente novamente em instantes.');
    },
  });
  router.use(downloadLimiter);

  const getAllBasePaths = () => {
    const paths = [];
    for (const key in process.env) {
      if (key.startsWith('PATH_')) {
        const configString = process.env[key] || '';
        const basePathPart = configString.split(',')[0];
        const basePaths = basePathPart.split(';').map((p) => p.trim());
        paths.push(...basePaths);
      }
    }
    return paths;
  };

  router.get('/download-local', authMiddleware, (req, res) => {
    const rawPath = req.query.file;
    const ctxLog = createContextLogger({ username: req.user.username });

    if (!rawPath) {
      return res.status(400).send('Parâmetro "file" não especificado.');
    }

    const resolvedPath = path.resolve(rawPath);

    const validBasePaths = getAllBasePaths().map((p) => path.resolve(p.trim()));
    const isPathValid = validBasePaths.some((base) => {
      const normalizedBase = base.replace(/[\\/]$/, '');
      return resolvedPath.startsWith(normalizedBase + path.sep) || resolvedPath === normalizedBase;
    });

    if (!isPathValid) {
      ctxLog.warn(`Tentativa de path-traversal bloqueada: ${rawPath} -> ${resolvedPath}`);
      logAudit({
        user_id: req.user.id,
        username: req.user.username,
        action: 'download_denied',
        target: resolvedPath,
        details: 'origem=local',
        ip: req.ip,
      });
      return res.status(403).send('Acesso negado.');
    }

    // N4: path.resolve nao resolve symlinks. Um symlink dentro de um share
    // apontando para fora permitiria baixar qualquer arquivo do container.
    // Resolve o caminho real (e as bases) e compara de novo.
    let realPath;
    try {
      realPath = fs.realpathSync(resolvedPath);
    } catch {
      return res.status(404).send('Arquivo nao encontrado.');
    }
    const realBasePaths = validBasePaths.map((base) => {
      try {
        return fs.realpathSync(base);
      } catch {
        return base;
      }
    });
    const isRealPathValid = realBasePaths.some((base) => {
      const normalizedBase = base.replace(/[\\/]$/, '');
      return realPath.startsWith(normalizedBase + path.sep) || realPath === normalizedBase;
    });
    if (!isRealPathValid) {
      ctxLog.warn(`Tentativa de path-traversal via symlink bloqueada: ${rawPath} -> ${realPath}`);
      logAudit({
        user_id: req.user.id,
        username: req.user.username,
        action: 'download_denied',
        target: realPath,
        details: 'origem=local',
        ip: req.ip,
      });
      return res.status(403).send('Acesso negado.');
    }

    logAudit({
      user_id: req.user.id,
      username: req.user.username,
      action: 'download',
      target: realPath,
      details: 'origem=local',
      ip: req.ip,
    });
    res.download(realPath);
  });

  router.get('/download-s3', authMiddleware, async (req, res) => {
    const { key, nome } = req.query;
    const ctxLog = createContextLogger({ username: req.user.username });

    if (!key) {
      return res.status(400).send('Parâmetro "key" não especificado.');
    }

    if (!isValidS3Key(key)) {
      ctxLog.warn(`Download S3 com chave invalida bloqueado: ${key}`);
      logAudit({
        user_id: req.user.id,
        username: req.user.username,
        action: 'download_denied',
        target: String(key),
        details: 'origem=s3',
        ip: req.ip,
      });
      return res.status(400).send('Chave inválida.');
    }

    try {
      const command = new GetObjectCommand({
        Bucket: bucketName,
        Key: key,
      });

      const { Body, ContentType } = await s3Client.send(command);

      const filename = sanitizeDownloadFilename(nome || path.basename(key));
      res.setHeader('Content-Type', ContentType || 'application/octet-stream');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );

      logAudit({
        user_id: req.user.id,
        username: req.user.username,
        action: 'download',
        target: key,
        details: 'origem=s3',
        ip: req.ip,
      });
      // pipeline (e nao Body.pipe) trata erros do fluxo de origem: sem ele,
      // uma queda no meio do download podia chegar ao uncaughtException e
      // derrubar o servidor, ou deixar o socket do S3 preso.
      pipeline(Body, res, (err) => {
        if (err) ctxLog.warn(`Download interrompido (key=${key}): ${err.message}`);
      });
    } catch (err) {
      ctxLog.error(`Erro ao baixar do S3 (key=${key}): ${err.message}`);
      logAudit({
        user_id: req.user.id,
        username: req.user.username,
        action: 'download_denied',
        target: key,
        details: `origem=s3, erro=${err.message}`,
        ip: req.ip,
      });
      res.status(500).send('Erro ao baixar arquivo do S3.');
    }
  });

  return router;
}
