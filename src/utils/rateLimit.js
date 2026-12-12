import rateLimit from 'express-rate-limit';

// Todos os limiters usam janela de 1 minuto; cada rota define o maximo e a
// mensagem. Opcoes extras (headers, handler, skipSuccessfulRequests) podem
// ser passadas e sobrescrevem os padroes.
export function createRateLimiter({ max, message, ...options }) {
  return rateLimit({
    windowMs: 60_000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    ...(message ? { message: { error: message } } : {}),
    ...options,
  });
}
