import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from './server/db/database.ts';
import { createApiRouter } from './server/routes/api.ts';
import { startScheduledBackupLoop } from './server/services/backupService.ts';
import { startBackgroundSyncLoop } from './server/services/syncService.ts';

const ALLOWED_DESKTOP_ORIGINS = new Set([
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
  'http://127.0.0.1:3000',
  'http://localhost:3000',
]);

function resolveDistDir(): string {
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  if (fs.existsSync(path.join(selfDir, 'index.html'))) {
    return selfDir;
  }
  const cwdDist = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(path.join(cwdDist, 'index.html'))) {
    return cwdDist;
  }
  const siblingDist = path.resolve(selfDir, 'dist');
  if (fs.existsSync(path.join(siblingDist, 'index.html'))) {
    return siblingDist;
  }
  return cwdDist;
}

async function startServer() {
  // Initialize SQLite schema & roles immediately on boot
  getDb();
  startScheduledBackupLoop();
  startBackgroundSyncLoop();

  const app = express();
  app.set('trust proxy', 1);

  const PORT = Number(process.env.PORT || 3000);
  const HOST = process.env.HOST || '0.0.0.0';
  const allowedOrigins = new Set(ALLOWED_DESKTOP_ORIGINS);
  allowedOrigins.add(`http://127.0.0.1:${PORT}`);
  allowedOrigins.add(`http://localhost:${PORT}`);

  // Baseline security headers & exact Tauri desktop origin support
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    const origin = req.headers.origin;
    if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Owner-Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.use(express.json({ limit: '25mb' }));
  app.use('/api', createApiRouter());

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = resolveDistDir();

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    // Prevent serving the bundled Node backend file itself via static middleware
    app.use((req, res, next) => {
      if (req.path === '/server.mjs' || req.path.startsWith('/windows-installer')) {
        res.status(404).end();
        return;
      }
      next();
    });
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`Timber & Joinery ERP running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
