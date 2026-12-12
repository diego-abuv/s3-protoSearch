import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import cookieParser from 'cookie-parser';
import swaggerUi from 'swagger-ui-express';
import { initDatabase } from './db/sqlite.js';
import { securityHeaders } from './utils/securityHeaders.js';
import { swaggerSpec } from './swagger/index.js';
import { createAuthRoutes } from './routes/auth.js';
import { createSearchRoutes } from './routes/search.js';
import { createDownloadRoutes } from './routes/download.js';
import { createAdminRoutes } from './routes/admin.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROTECTED_JS = ['/js/search.js', '/js/admin.js', '/js/render.js'];

export async function createApp(searchableService, searchOptions) {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use(cookieParser());

  app.use(securityHeaders);

  app.use((req, res, next) => {
    if (PROTECTED_JS.includes(req.path)) {
      const refreshToken = req.cookies?.refresh_token;
      if (!refreshToken) {
        return res.status(404).send('Not found');
      }
    }
    next();
  });

  await initDatabase();

  // 4.4: a documentacao da API era publica para quem esta na rede e mostra
  // todas as rotas. Em producao ela fica desabilitada (NODE_ENV=production).
  if (process.env.NODE_ENV !== 'production') {
    app.use(
      '/api-docs',
      swaggerUi.serve,
      swaggerUi.setup(swaggerSpec, { customCss: '.swagger-ui .topbar { display: none }' }),
    );
  }

  app.use(express.static(path.resolve(__dirname, '..', 'public')));

  app.use(createAuthRoutes());
  app.use(createSearchRoutes(searchableService, searchOptions));
  app.use(createDownloadRoutes());
  app.use(createAdminRoutes());

  return app;
}
