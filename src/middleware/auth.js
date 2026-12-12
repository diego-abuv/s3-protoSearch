import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import rateLimit from 'express-rate-limit';
import { get } from '../db/sqlite.js';

const JWT_SECRET = process.env.JWT_SECRET;
const API_KEY = process.env.API_KEY;

export const loginLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  standardHeaders: false,
  legacyHeaders: false,
  message: { error: 'Muitas tentativas de login. Tente novamente daqui um minuto.' },
});

export function jwtMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token não fornecido' });
  }

  try {
    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;

    const session = get(
      "SELECT token_hash FROM refresh_tokens WHERE user_id = ? AND revoked = 0 AND expires_at > datetime('now') LIMIT 1",
      [decoded.id],
    );
    if (!session) {
      return res.status(401).json({ error: 'Sessão revogada', code: 'SESSION_REVOKED' });
    }

    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expirado', code: 'TOKEN_EXPIRED' });
    }
    return res.status(401).json({ error: 'Token inválido' });
  }
}

// 4.5: comparacao em tempo constante. Comparar os hashes SHA-256 (e nao
// as chaves) evita o erro do timingSafeEqual com tamanhos diferentes e nao
// expoe o tamanho da chave no tempo de resposta.
export function safeApiKeyEqual(provided) {
  if (typeof provided !== 'string' || !API_KEY) return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(API_KEY).digest();
  return crypto.timingSafeEqual(a, b);
}

// 4.5: a API key nao tinha limite para tentativas erradas.
export const apiKeyLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  // So as tentativas que falham contam: o volume legitimo (n8n) nao pode
  // consumir o limite que protege contra forca bruta.
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Muitas tentativas com API key. Tente novamente daqui um minuto.' },
});

export function apiKeyMiddleware(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!safeApiKeyEqual(apiKey)) {
    return res.status(403).json({ error: 'API key inválida' });
  }
  req.user = { id: 0, username: 'api', role: 'api' };
  next();
}

export function authMiddleware(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (apiKey) {
    return apiKeyLimiter(req, res, () => apiKeyMiddleware(req, res, next));
  }
  return jwtMiddleware(req, res, next);
}

export function adminMiddleware(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Acesso restrito a administradores' });
  }
  next();
}

export function hasActiveSession(userId) {
  return !!get(
    "SELECT 1 FROM refresh_tokens WHERE user_id = ? AND revoked = 0 AND expires_at > datetime('now') LIMIT 1",
    [userId],
  );
}
