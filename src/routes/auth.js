import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { createRateLimiter } from '../utils/rateLimit.js';
import { logAudit, get, all, run, save } from '../db/sqlite.js';
import { createContextLogger } from '../utils/logger.js';
import { validatePassword, validateUsername, validateRole, sanitizeInput } from '../utils/validation.js';
import { loginLimiter, authMiddleware } from '../middleware/auth.js';

const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const REFRESH_EXPIRES_HOURS = 2.5;

function generateAccessToken(user) {
  return jwt.sign({ id: user.id, username: user.username, role: user.role }, process.env.JWT_SECRET, {
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
  });
}

function generateRefreshToken(userId) {
  const raw = crypto.randomBytes(40).toString('hex');
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  const expiresAt = new Date(Date.now() + REFRESH_EXPIRES_HOURS * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');

  run('INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)', [userId, hash, expiresAt]);
  save();

  return raw;
}

function revokeRefreshToken(raw) {
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  run('UPDATE refresh_tokens SET revoked = 1 WHERE token_hash = ?', [hash]);
  save();
}

export function createAuthRoutes() {
  const router = Router();

  const refreshLimiter = createRateLimiter({
    max: 10,
    standardHeaders: false,
    legacyHeaders: true,
    message: 'Muitas tentativas de renovacao. Tente novamente daqui um minuto.',
  });

  const registerLimiter = createRateLimiter({
    max: 3,
    standardHeaders: false,
    legacyHeaders: true,
    message: 'Muitas tentativas de registro. Tente novamente daqui um minuto.',
  });

  router.post('/register', registerLimiter, (req, res) => {
    let { username, password, adminKey } = req.body;
    username = sanitizeInput(username);
    password = sanitizeInput(password);
    if (!username || !password) {
      return res.status(400).json({ error: 'username e password obrigatórios' });
    }
    const userError = validateUsername(username);
    if (userError) {
      return res.status(400).json({ error: userError });
    }
    const passwordError = validatePassword(password);
    if (passwordError) {
      return res.status(400).json({ error: passwordError });
    }
    if (adminKey !== process.env.ADMIN_KEY) {
      return res.status(403).json({ error: 'chave de admin inválida' });
    }

    // 3.7: role sem validacao permitia criar admin com qualquer texto.
    const role = req.body.role || 'user';
    const roleError = validateRole(role);
    if (roleError) {
      return res.status(400).json({ error: roleError });
    }

    // 3.6: /register e o caminho para criar o PRIMEIRO admin. Depois que
    // existe ao menos um usuario, ele fecha: novos usuarios sao criados
    // pelo admin no painel. (Usa all() porque get() ja e usado abaixo para
    // a checagem de usuario existente.)
    const existingUsers = all('SELECT id FROM users LIMIT 1') || [];
    if (existingUsers.length > 0) {
      return res.status(403).json({ error: 'Registro desabilitado' });
    }

    const existing = get('SELECT id FROM users WHERE username = ?', [username]);
    if (existing) {
      return res.status(409).json({ error: 'usuário já existe' });
    }

    const password_hash = bcrypt.hashSync(password, 10);
    run('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)', [username, password_hash, role]);
    save();

    logAudit({
      user_id: null,
      username,
      action: 'register',
      target: username,
      details: `role=${role}`,
      ip: req.ip,
    });

    createContextLogger({ username }).info('Novo usuário registrado');
    res.status(201).json({ message: 'usuário criado' });
  });

  router.post('/login', loginLimiter, (req, res) => {
    let { username, password } = req.body;
    username = sanitizeInput(username);
    password = sanitizeInput(password);
    if (!username || !password) {
      return res.status(400).json({ error: 'username e password obrigatórios' });
    }
    const userError = validateUsername(username);
    if (userError) {
      return res.status(400).json({ error: 'credenciais inválidas' });
    }

    const user = get('SELECT * FROM users WHERE username = ?', [username]);
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      logAudit({
        user_id: user?.id ?? null,
        username: username,
        action: 'login',
        details: `success=false, reason=invalid_credentials`,
        ip: req.ip,
      });
      createContextLogger({ username }).info('Login falhou: credenciais inválidas');
      return res.status(401).json({ error: 'credenciais inválidas' });
    }

    if (user.blocked) {
      logAudit({
        user_id: user.id,
        username: user.username,
        action: 'login',
        details: `success=false, reason=account_blocked`,
        ip: req.ip,
      });
      createContextLogger({ username: user.username }).info('Login bloqueado: conta bloqueada');
      return res.status(403).json({ error: 'Conta bloqueada. Contate o administrador.' });
    }

    run('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ? AND revoked = 0', [user.id]);
    save();

    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken(user.id);

    res.cookie('refresh_token', refreshToken, {
      httpOnly: true,
      sameSite: 'strict',
      secure: req.protocol === 'https',
      path: '/',
      maxAge: REFRESH_EXPIRES_HOURS * 60 * 60 * 1000,
    });

    logAudit({
      user_id: user.id,
      username: user.username,
      action: 'login',
      details: 'success=true',
      ip: req.ip,
    });

    createContextLogger({ username: user.username }).info('Login realizado com sucesso');
    res.json({ access_token: accessToken, expires_in: ACCESS_TOKEN_TTL_SECONDS });
  });

  router.post('/refresh', refreshLimiter, (req, res) => {
    const raw = req.cookies?.refresh_token;
    if (!raw) return res.status(401).json({ error: 'refresh token ausente' });

    const hash = crypto.createHash('sha256').update(raw).digest('hex');
    const stored = get(
      `SELECT rt.*, u.username, u.role, u.blocked FROM refresh_tokens rt
       JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = ? AND rt.revoked = 0 AND rt.expires_at > datetime('now')`,
      [hash],
    );

    // N6: o bloqueio depende de apagar os tokens, mas um token emitido
    // antes do bloqueio nao pode renovar mesmo que ainda exista.
    if (!stored || stored.blocked) return res.status(401).json({ error: 'refresh token inválido ou expirado' });

    revokeRefreshToken(raw);
    const user = { id: stored.user_id, username: stored.username, role: stored.role };
    const accessToken = generateAccessToken(user);
    const newRefreshToken = generateRefreshToken(user.id);

    res.cookie('refresh_token', newRefreshToken, {
      httpOnly: true,
      sameSite: 'strict',
      secure: req.protocol === 'https',
      path: '/',
      maxAge: REFRESH_EXPIRES_HOURS * 60 * 60 * 1000,
    });

    res.json({ access_token: accessToken, expires_in: ACCESS_TOKEN_TTL_SECONDS });
  });

  router.post('/logout', authMiddleware, (req, res) => {
    const raw = req.cookies?.refresh_token;

    if (raw) {
      revokeRefreshToken(raw);
    }

    logAudit({
      user_id: req.user.id,
      username: req.user.username,
      action: 'logout',
      details: `user=${req.user.username}`,
      ip: req.ip,
    });

    createContextLogger({ username: req.user.username }).info('Logout realizado com sucesso');
    res.clearCookie('refresh_token', { path: '/' });
    res.json({ message: `Logout realizado com sucesso!` });
  });

  router.get('/me', authMiddleware, (req, res) => {
    res.json({ id: req.user.id, username: req.user.username, role: req.user.role });
  });

  return router;
}
