import Fastify from 'fastify';
import fastifyCors from '@fastify/cors';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { existsSync } from 'fs';
import { config } from './config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
import { connectDB, disconnectDB } from './db/index.js';
import { registerS3Gateway } from './gateway/index.js';
import { validateJWT } from './middleware/jwt.js';
import { registerAuthRoutes } from './api/auth.js';
import { registerCredentialRoutes } from './api/credentials.js';
import { registerUsageRoutes } from './api/usage.js';
import { registerAdminUserRoutes } from './api/admin/users.js';
import { registerAdminNodeRoutes } from './api/admin/nodes.js';
import { registerAdminBucketRoutes } from './api/admin/buckets.js';
import { registerAdminBillingRoutes } from './api/admin/billing.js';
import { registerAdminPlanRoutes } from './api/admin/plans.js';
import { registerFileRoutes } from './api/files.js';
import { reconcileNodeUsage } from './services/reconcile.js';
import { abortStaleMultipartUploads } from './services/multipartUploads.js';
import { generateMonthlyInvoices, previousMonth, markOverdueAndNotify } from './services/billing.js';
import { checkAndSendQuotaWarnings } from './services/quotaWarnings.js';
import { pollHivePayments } from './services/hivePayments.js';

export async function createServer() {
  const fastify = Fastify({
    logger: {
      level: config.logLevel,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          singleLine: true,
        },
      },
    },
  });

  // Register plugins
  await fastify.register(fastifyCors, {
    origin: config.cors.origin,
  });
  await fastify.register(fastifyMultipart, {
    limits: { fileSize: 50 * 1024 * 1024 * 1024 }, // 50 GB hard cap
  });

  // Fastify only parses application/json and text/plain out of the box — any other
  // content-type (which is what every real S3 client sends for object bodies, e.g.
  // application/octet-stream) would 415 before reaching the S3 gateway at all. This
  // catch-all hands the raw request stream back as request.body without buffering
  // it, so proxyToMinIO can pipe it straight through to the storage backend (same
  // streaming approach used on the response side — see src/gateway/proxy.js).
  fastify.addContentTypeParser('*', (request, payload, done) => {
    done(null, payload);
  });

  // JWT middleware for protected API routes
  const PUBLIC_PATHS = new Set([
    '/api/v1/auth/signup',
    '/api/v1/auth/login',
    '/api/v1/auth/logout',
    '/api/v1/auth/verify-email',
    '/api/v1/auth/forgot-password',
    '/api/v1/auth/reset-password',
  ]);

  fastify.addHook('onRequest', async (request, reply) => {
    const path = request.url.split('?')[0];
    if (path.startsWith('/api/v1/') && !PUBLIC_PATHS.has(path)) {
      await validateJWT(request, reply);
    }
  });

  // Serve built frontend static assets (JS, CSS, images).
  // wildcard:false means only files that physically exist are registered —
  // routes like /login or / are left for the handlers below.
  const frontendDist = join(__dirname, '..', 'frontend', 'dist');
  if (existsSync(frontendDist)) {
    await fastify.register(fastifyStatic, {
      root: frontendDist,
      wildcard: false,
      index: false,
      serve: true,
      // index.html must always be revalidated — it's what points the browser at
      // the current build's content-hashed asset filenames, so a stale cached
      // copy keeps serving an old JS bundle after every deploy. Everything under
      // /assets/ is safe to cache hard: Vite hashes the filename itself, so a
      // changed file is a new URL, never a mutated one. The service worker and
      // manifest keep stable URLs, so they're revalidated like index.html; other
      // unhashed root files (icons) get a day.
      setHeaders: (res, path) => {
        res.setHeader(
          'Cache-Control',
          /(index\.html|sw\.js|manifest\.webmanifest)$/.test(path)
            ? 'no-cache'
            : path.includes('/assets/')
              ? 'public, max-age=31536000, immutable'
              : 'public, max-age=86400'
        );
      },
    });
  }

  // Health check
  fastify.get('/health', async () => {
    return { status: 'ok', timestamp: new Date().toISOString() };
  });

  // Public payment config — tells the frontend where to send crypto payments
  fastify.get('/api/v1/payment-config', async () => {
    return {
      hive_account: config.hive.account || null,
      currencies: config.hive.account ? ['HBD', 'HIVE'] : [],
      memo_prefix: 'BC-',
    };
  });

  // Register Admin API routes
  await registerAuthRoutes(fastify);
  await registerCredentialRoutes(fastify);
  await registerUsageRoutes(fastify);
  await registerAdminUserRoutes(fastify);
  await registerAdminNodeRoutes(fastify);
  await registerAdminBucketRoutes(fastify);
  await registerAdminBillingRoutes(fastify);
  await registerAdminPlanRoutes(fastify);
  await registerFileRoutes(fastify);

  // Register S3 gateway (catch-all route, must be last)
  await registerS3Gateway(fastify);

  return fastify;
}

export async function startServer() {
  const fastify = await createServer();

  // Connect to database
  try {
    await connectDB();
    console.log('Database connected');
  } catch (error) {
    console.error('Failed to connect to database:', error);
    process.exit(1);
  }

  // Reconcile node usage on startup
  try {
    const results = await reconcileNodeUsage();
    const corrected = results.filter(r => r.corrected);
    if (corrected.length) {
      console.log(`Reconciled ${corrected.length} node(s):`, corrected.map(r => `${r.node} ${r.stored_bytes}→${r.actual_bytes} bytes`).join(', '));
    } else {
      console.log('Node usage in sync');
    }
  } catch (e) {
    console.warn('Reconciliation failed (non-fatal):', e.message);
  }

  // Reconcile hourly to catch any drift
  setInterval(async () => {
    try { await reconcileNodeUsage(); } catch {}
  }, 60 * 60 * 1000);

  // Hourly: abort chunked dashboard uploads abandoned for over a day
  setInterval(async () => {
    try {
      const aborted = await abortStaleMultipartUploads();
      if (aborted > 0) console.log(`Aborted ${aborted} stale chunked upload(s)`);
    } catch (e) {
      console.warn('abortStaleMultipartUploads failed (non-fatal):', e.message);
    }
  }, 60 * 60 * 1000);

  // Poll HIVE/HBD payments every 60s
  if (config.hive.account) {
    setInterval(async () => {
      try { await pollHivePayments(); } catch (e) {
        console.warn('HIVE payment poll failed:', e.message);
      }
    }, 60 * 1000);
    console.log(`HIVE payment polling active — watching @${config.hive.account}`);
  }

  // Daily billing checks: mark overdue invoices + quota warnings
  async function runDailyBillingChecks() {
    try {
      const flipped = await markOverdueAndNotify();
      if (flipped > 0) console.log(`Marked ${flipped} invoice(s) as overdue`);
    } catch (e) {
      console.warn('markOverdueAndNotify failed (non-fatal):', e.message);
    }
    try {
      await checkAndSendQuotaWarnings();
    } catch (e) {
      console.warn('checkAndSendQuotaWarnings failed (non-fatal):', e.message);
    }
  }

  runDailyBillingChecks();
  setInterval(runDailyBillingChecks, 24 * 60 * 60 * 1000);

  // Auto-generate invoices on the 1st of each month at 02:00 UTC
  setInterval(async () => {
    const now = new Date();
    if (now.getUTCDate() === 1 && now.getUTCHours() === 2) {
      try {
        const results = await generateMonthlyInvoices(previousMonth());
        console.log(`Monthly invoices: ${results.filter(r => !r.skipped && !r.error).length} created`);
      } catch (e) {
        console.error('Invoice generation failed:', e.message);
      }
    }
  }, 60 * 60 * 1000); // check every hour

  // Start server
  try {
    await fastify.listen({ port: config.port, host: config.host });
    console.log(`Server running at http://${config.host}:${config.port}`);
  } catch (error) {
    console.error('Failed to start server:', error);
    await disconnectDB();
    process.exit(1);
  }

  // Graceful shutdown
  const signals = ['SIGTERM', 'SIGINT'];
  for (const signal of signals) {
    process.on(signal, async () => {
      console.log(`Received ${signal}, shutting down gracefully...`);
      await fastify.close();
      await disconnectDB();
      process.exit(0);
    });
  }

  return fastify;
}
