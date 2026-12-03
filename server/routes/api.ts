import { execFile } from 'node:child_process';
import express from 'express';
import { getDb, seedDemoYardData } from '../db/database.ts';
import {
  bootstrapFirstAdmin,
  getAuthStatus,
  hashPassword,
  loadUserWithPermissions,
  logAudit,
  loginUser,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../services/authService.ts';
import * as timber from '../services/timberService.ts';
import * as mfg from '../services/manufacturingService.ts';
import * as reports from '../services/reportsService.ts';
import * as backups from '../services/backupService.ts';
import * as licensing from '../services/licenseService.ts';
import * as sync from '../services/syncService.ts';
import { nowNairobiISO } from '../utils/time.ts';

export function createApiRouter() {
  const router = express.Router();

  // Track successful local writes so offline changes queue for central sync automatically
  router.use((req, res, next) => {
    const method = req.method.toUpperCase();
    const isWrite = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
    const skipAutoDirty =
      req.path.startsWith('/central/') ||
      req.path.startsWith('/sync/') ||
      req.path.startsWith('/owner/') ||
      req.path === '/auth/login' ||
      req.path === '/auth/join-organization';

    if (isWrite && !skipAutoDirty) {
      res.on('finish', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            const db = getDb();
            sync.markLocalDataDirty(db);
            sync.scheduleDebouncedBackgroundSync();
          } catch {
            // ignore background sync scheduling failure
          }
        }
      });
    }
    next();
  });

  // ---- Health & Auth ----
  router.get('/health', (_req, res) => {
    const db = getDb();
    db.prepare('SELECT 1').get();
    res.json({ ok: true, timezone: 'Africa/Nairobi', timestamp: nowNairobiISO() });
  });

  router.post('/system/open-browser', (req, res) => {
    const ip = String(req.ip || req.socket.remoteAddress || '');
    const isLoopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
    if (!isLoopback) {
      res.status(403).json({ error: 'Browser launch is restricted to local desktop loopback connections.' });
      return;
    }

    const rawUrl = String(req.body?.url || '').trim();
    const port = Number(process.env.PORT || 3000);
    const allowedLocal = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`]);
    if (!allowedLocal.has(rawUrl)) {
      res.status(400).json({ error: 'Invalid local URL.' });
      return;
    }

    if (process.platform === 'win32') {
      execFile('rundll32.exe', ['url.dll,FileProtocolHandler', rawUrl], { windowsHide: true }, (err) => {
        if (err) {
          res.status(500).json({ error: `Failed to launch Windows browser: ${err.message}` });
          return;
        }
        res.json({ ok: true });
      });
      return;
    }

    const launcher = process.platform === 'darwin' ? 'open' : 'xdg-open';
    execFile(launcher, [rawUrl], (err) => {
      if (err) {
        res.status(500).json({ error: `Failed to launch browser: ${err.message}` });
        return;
      }
      res.json({ ok: true });
    });
  });

  router.get('/auth/status', (_req, res) => {
    const db = getDb();
    const authStatus = getAuthStatus(db);
    const syncStatus = sync.getSyncStatus(db);
    res.json({
      ...authStatus,
      defaultCentralServerUrl: syncStatus.centralServerUrl,
    });
  });

  router.post('/auth/bootstrap', async (req, res) => {
    try {
      const db = getDb();
      const result = bootstrapFirstAdmin(db, req.body);

      const centralUrl = String(req.body?.centralServerUrl || '').trim();
      const licenseKey = String(req.body?.licenseKey || '').trim();
      const machineName = String(req.body?.machineName || '').trim();

      if (centralUrl || machineName) {
        sync.configureSyncSettings(db, { id: result.user.id, username: result.user.username }, {
          centralServerUrl: centralUrl || undefined,
          machineName: machineName || undefined,
        });
      }
      if (licenseKey) {
        if (centralUrl) {
          await sync.verifyWithCentralServer(db, centralUrl).catch(() => null);
          // Attempt remote verification if public key wasn't already local before activating
          const verifyRes = await fetch(`${sync.validateCentralSyncUrl(centralUrl)}/api/central/licenses/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              licenseKey,
              installationId: licensing.getLicenseStatus(db).installationId,
              machineName: machineName || undefined,
            }),
            signal: AbortSignal.timeout(8000),
          }).catch(() => null);
          if (verifyRes) {
            const verifyJson = await sync.parseCentralJsonResponse<sync.CentralVerifyResult>(
              verifyRes,
              '/api/central/licenses/verify'
            );
            if (!verifyRes.ok || !verifyJson.valid) {
              throw new Error(verifyJson.reason || 'Licence rejected by Central Server.');
            }
            if (verifyJson.ownerPublicKeyPem) {
              licensing.pinCentralPublicKeyIfUnset(db, verifyJson.ownerPublicKeyPem);
            }
          }
        }
        licensing.activateLicenseKey(db, { id: result.user.id, username: result.user.username }, licenseKey);
        sync.markLocalDataDirty(db);
        if (centralUrl || sync.getSyncStatus(db).centralServerUrl) {
          await sync.syncNowWithCentral(db, centralUrl || undefined).catch(() => null);
        }
      }

      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/auth/join-organization', async (req, res) => {
    try {
      const db = getDb();
      const authStatus = getAuthStatus(db);
      if (authStatus.bootstrapped) {
        // Require existing Admin permission if this machine already has local user accounts
        const header = req.headers.authorization;
        const rawToken = header && header.startsWith('Bearer ') ? header.slice(7).trim() : '';
        const { verifyToken } = await import('../services/authService.ts');
        const payload = rawToken ? verifyToken(rawToken) : null;
        const caller = payload ? loadUserWithPermissions(db, payload.userId) : null;
        if (!caller || !caller.permissions.includes('settings.manage')) {
          res.status(409).json({
            error:
              'This computer already has local accounts. Sign in as Admin and use Central Sync in Settings, or use a fresh installation.',
          });
          return;
        }
      }

      const result = await sync.joinOrganizationWithLicense(db, {
        centralServerUrl: String(req.body?.centralServerUrl || ''),
        licenseKey: String(req.body?.licenseKey || ''),
        machineName: req.body?.machineName ? String(req.body.machineName) : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get('/auth/join-info', (_req, res) => {
    const db = getDb();
    const authStatus = getAuthStatus(db);
    const ctx = sync.getCloudSyncContext(db);
    res.json({
      installationId: ctx.installationId,
      machineName: ctx.syncStatus.machineName,
      bootstrapped: authStatus.bootstrapped,
    });
  });

  router.post('/auth/join-cloud-organization', async (req, res) => {
    try {
      const db = getDb();
      const authStatus = getAuthStatus(db);
      if (authStatus.bootstrapped) {
        const header = req.headers.authorization;
        const rawToken = header && header.startsWith('Bearer ') ? header.slice(7).trim() : '';
        const { verifyToken } = await import('../services/authService.ts');
        const payload = rawToken ? verifyToken(rawToken) : null;
        const caller = payload ? loadUserWithPermissions(db, payload.userId) : null;
        if (!caller || !caller.permissions.includes('settings.manage')) {
          res.status(409).json({
            error:
              'This computer already has local accounts. Sign in as Admin and use Cloud Sync in Settings, or use a fresh installation.',
          });
          return;
        }
      }

      const result = sync.commitCloudJoinSnapshot(db, {
        licenseKey: String(req.body?.licenseKey || ''),
        ownerPublicKeyPem: req.body?.ownerPublicKeyPem ? String(req.body.ownerPublicKeyPem) : undefined,
        organizationId: String(req.body?.organizationId || ''),
        organizationName: String(req.body?.organizationName || ''),
        machineName: req.body?.machineName ? String(req.body.machineName) : undefined,
        version: Number(req.body?.version || 0),
        snapshot: req.body?.snapshot || null,
        mode: req.body?.mode === 'MERGE' ? 'MERGE' : 'REPLACE',
        checkedAt: req.body?.checkedAt ? String(req.body.checkedAt) : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/auth/login', (req, res) => {
    try {
      const db = getDb();
      const result = loginUser(db, req.body);
      res.json(result);
    } catch (err) {
      res.status(401).json({ error: (err as Error).message });
    }
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  // ---- Seed Demo Yard Data (Admin only) ----
  router.post('/system/seed-demo', requireAuth, licensing.requireActiveLicense, requirePermission('settings.manage'), (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const result = seedDemoYardData(db, req.user!.id);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Dashboard ----
  router.get('/dashboard', requireAuth, requirePermission('inventory.view'), (_req, res) => {
    try {
      res.json(reports.getDashboardData(getDb()));
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // ---- Timber Catalogue ----
  router.get('/catalogue', requireAuth, requirePermission('inventory.view'), (_req, res) => {
    res.json(timber.listCatalogueData(getDb()));
  });

  router.post('/catalogue/species', requireAuth, licensing.requireActiveLicense, requirePermission('catalog.manage'), (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(timber.createSpecies(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.patch('/catalogue/species/:id/status', requireAuth, licensing.requireActiveLicense, requirePermission('catalog.manage'), (req: AuthenticatedRequest, res) => {
    try {
      res.json(timber.toggleSpeciesStatus(getDb(), req.user!, Number(req.params.id), Boolean(req.body.isActive)));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/catalogue/dimensions', requireAuth, licensing.requireActiveLicense, requirePermission('catalog.manage'), (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(timber.createDimension(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.patch('/catalogue/dimensions/:id/status', requireAuth, licensing.requireActiveLicense, requirePermission('catalog.manage'), (req: AuthenticatedRequest, res) => {
    try {
      res.json(timber.toggleDimensionStatus(getDb(), req.user!, Number(req.params.id), Boolean(req.body.isActive)));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/catalogue/items', requireAuth, licensing.requireActiveLicense, requirePermission('catalog.manage'), (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(timber.upsertTimberCatalogueItem(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.put('/catalogue/items/:id', requireAuth, licensing.requireActiveLicense, requirePermission('catalog.manage'), (req: AuthenticatedRequest, res) => {
    try {
      res.json(timber.upsertTimberCatalogueItem(getDb(), req.user!, { ...req.body, id: Number(req.params.id) }));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Suppliers ----
  router.get('/suppliers', requireAuth, requirePermission('inventory.view'), (_req, res) => {
    res.json(timber.listSuppliers(getDb()));
  });

  router.post('/suppliers', requireAuth, licensing.requireActiveLicense, requirePermission('purchases.create'), (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(timber.upsertSupplier(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.put('/suppliers/:id', requireAuth, licensing.requireActiveLicense, requirePermission('purchases.create'), (req: AuthenticatedRequest, res) => {
    try {
      res.json(timber.upsertSupplier(getDb(), req.user!, { ...req.body, id: Number(req.params.id) }));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/suppliers/:id/payments', requireAuth, licensing.requireActiveLicense, requirePermission('purchases.confirm'), (req: AuthenticatedRequest, res) => {
    try {
      res.json(timber.recordSupplierPayment(getDb(), req.user!, Number(req.params.id), req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Customers ----
  router.get('/customers', requireAuth, requirePermission('inventory.view'), (_req, res) => {
    res.json(timber.listCustomers(getDb()));
  });

  router.post('/customers', requireAuth, licensing.requireActiveLicense, requirePermission('sales.timber'), (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(timber.upsertCustomer(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.put('/customers/:id', requireAuth, licensing.requireActiveLicense, requirePermission('sales.timber'), (req: AuthenticatedRequest, res) => {
    try {
      res.json(timber.upsertCustomer(getDb(), req.user!, { ...req.body, id: Number(req.params.id) }));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/customers/:id/payments', requireAuth, licensing.requireActiveLicense, requirePermission('sales.timber'), (req: AuthenticatedRequest, res) => {
    try {
      res.json(timber.recordCustomerPayment(getDb(), req.user!, Number(req.params.id), req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Purchases ----
  router.get('/purchases', requireAuth, requirePermission('inventory.view'), (_req, res) => {
    res.json(timber.listPurchases(getDb()));
  });

  router.post('/purchases', requireAuth, licensing.requireActiveLicense, requirePermission('purchases.create'), (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(timber.createPurchase(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/purchases/:id/confirm', requireAuth, licensing.requireActiveLicense, requirePermission('purchases.confirm'), (req: AuthenticatedRequest, res) => {
    try {
      res.json(timber.confirmPurchase(getDb(), req.user!, Number(req.params.id)));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Raw Timber Inventory ----
  router.get('/inventory/raw', requireAuth, requirePermission('inventory.view'), (req, res) => {
    const speciesId = req.query.speciesId ? Number(req.query.speciesId) : undefined;
    const dimensionId = req.query.dimensionId ? Number(req.query.dimensionId) : undefined;
    res.json(timber.getRawInventorySummary(getDb(), { speciesId, dimensionId }));
  });

  router.post('/inventory/raw/:lotId/adjust', requireAuth, licensing.requireActiveLicense, requirePermission('inventory.adjust'), (req: AuthenticatedRequest, res) => {
    try {
      res.json(timber.adjustStockLot(getDb(), req.user!, Number(req.params.lotId), req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get('/inventory/conversions', requireAuth, requirePermission('inventory.view'), (_req, res) => {
    res.json(timber.listTimberConversions(getDb()));
  });

  router.post('/inventory/convert', requireAuth, licensing.requireActiveLicense, requirePermission('inventory.adjust'), (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(timber.convertTimberDimension(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Direct Timber Sales ----
  router.get('/timber-sales', requireAuth, requirePermission('inventory.view'), (_req, res) => {
    res.json(timber.listTimberSales(getDb()));
  });

  router.post('/timber-sales', requireAuth, licensing.requireActiveLicense, requirePermission('sales.timber'), (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(timber.createTimberSale(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Offcuts & Wastage ----
  router.get('/offcuts', requireAuth, requirePermission('inventory.view'), (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    res.json(timber.listOffcutsAndWastage(getDb(), status));
  });

  router.post('/offcuts/:id/assess', requireAuth, licensing.requireActiveLicense, requirePermission('offcuts.assess'), (req: AuthenticatedRequest, res) => {
    try {
      res.json(timber.assessOffcut(getDb(), req.user!, Number(req.params.id), req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Product Catalogue & BOM ----
  router.get('/products', requireAuth, requirePermission('inventory.view'), (_req, res) => {
    res.json(mfg.listProducts(getDb()));
  });

  router.post('/products', requireAuth, licensing.requireActiveLicense, requirePermission('bom.manage'), (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(mfg.upsertProduct(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.put('/products/:id', requireAuth, licensing.requireActiveLicense, requirePermission('bom.manage'), (req: AuthenticatedRequest, res) => {
    try {
      res.json(mfg.upsertProduct(getDb(), req.user!, { ...req.body, id: Number(req.params.id) }));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get('/boms', requireAuth, requirePermission('inventory.view'), (req, res) => {
    const productId = req.query.productId ? Number(req.query.productId) : undefined;
    res.json(mfg.listBoms(getDb(), productId));
  });

  router.post('/boms', requireAuth, licensing.requireActiveLicense, requirePermission('bom.manage'), (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(mfg.createBom(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Production Planning & Manufacturing ----
  router.post('/manufacturing/plan', requireAuth, licensing.requireActiveLicense, requirePermission('manufacturing.plan'), (req, res) => {
    try {
      res.json(mfg.planProductionRun(getDb(), req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get('/manufacturing/batches', requireAuth, requirePermission('inventory.view'), (_req, res) => {
    res.json(mfg.listProductionBatches(getDb()));
  });

  router.post('/manufacturing/batches', requireAuth, licensing.requireActiveLicense, requirePermission('manufacturing.execute'), (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(mfg.createProductionBatch(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/manufacturing/batches/:id/complete', requireAuth, licensing.requireActiveLicense, requirePermission('manufacturing.execute'), (req: AuthenticatedRequest, res) => {
    try {
      res.json(mfg.completeProductionBatch(getDb(), req.user!, Number(req.params.id), req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Finished Goods & Product Sales ----
  router.get('/inventory/finished', requireAuth, requirePermission('inventory.view'), (_req, res) => {
    res.json(mfg.listFinishedGoods(getDb()));
  });

  router.get('/product-sales', requireAuth, requirePermission('inventory.view'), (_req, res) => {
    res.json(mfg.listProductSales(getDb()));
  });

  router.post('/product-sales', requireAuth, licensing.requireActiveLicense, requirePermission('sales.product'), (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(mfg.createProductSale(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Reports, Ledger, Audit ----
  router.get('/reports/financial', requireAuth, requirePermission('reports.view'), (req, res) => {
    res.json(
      reports.getFinancialReport(getDb(), {
        period: typeof req.query.period === 'string' ? req.query.period : 'monthly',
        startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
        endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
      })
    );
  });

  router.get('/ledger', requireAuth, requirePermission('inventory.view'), (req, res) => {
    res.json(
      reports.queryMovementLedger(getDb(), {
        movementType: typeof req.query.movementType === 'string' ? req.query.movementType : undefined,
        speciesId: req.query.speciesId ? Number(req.query.speciesId) : undefined,
        dimensionId: req.query.dimensionId ? Number(req.query.dimensionId) : undefined,
        startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
        endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      })
    );
  });

  router.get('/audit-logs', requireAuth, requirePermission('reports.view'), (_req, res) => {
    res.json(reports.listAuditLogs(getDb()));
  });

  // ---- User Management ----
  router.get('/users', requireAuth, requirePermission('users.manage'), (_req, res) => {
    const db = getDb();
    const users = db
      .prepare(`
        SELECT u.id, u.username, u.full_name, u.email, u.role_id, r.name AS role_name, u.is_active, u.created_at
        FROM users u
        JOIN roles r ON r.id = u.role_id
        ORDER BY u.id ASC
      `)
      .all();
    const roles = db.prepare('SELECT * FROM roles ORDER BY id ASC').all();
    res.json({ users, roles });
  });

  router.post('/users', requireAuth, licensing.requireActiveLicense, requirePermission('users.manage'), (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const lic = licensing.getLicenseStatus(db);
      if (lic.activeUsers >= lic.maxUsers) {
        throw new Error(`Licensed user seat limit reached (${lic.activeUsers}/${lic.maxUsers}). Request an upgrade from the App Owner.`);
      }
      const { username, fullName, email, roleId, password } = req.body;
      if (!username || String(username).trim().length < 3) throw new Error('Username must be at least 3 characters.');
      if (!fullName || String(fullName).trim().length < 2) throw new Error('Full name is required.');
      if (!password || String(password).length < 6) throw new Error('Password must be at least 6 characters.');

      const now = nowNairobiISO();
      const info = db
        .prepare(`
          INSERT INTO users (username, full_name, email, role_id, password_hash, is_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 1, ?, ?)
        `)
        .run(
          String(username).trim().toLowerCase(),
          String(fullName).trim(),
          String(email ?? '').trim(),
          Number(roleId),
          hashPassword(String(password)),
          now,
          now
        );
      const id = Number(info.lastInsertRowid);
      logAudit(db, req.user!, 'CREATE_USER', 'users', id, { username, roleId });
      res.status(201).json(loadUserWithPermissions(db, id));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.patch('/users/:id', requireAuth, licensing.requireActiveLicense, requirePermission('users.manage'), (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const targetId = Number(req.params.id);
      if (targetId === req.user!.id && req.body.isActive === false) {
        throw new Error('You cannot deactivate your own active session account.');
      }
      if (req.body.isActive === true) {
        const current = db.prepare('SELECT is_active FROM users WHERE id = ?').get(targetId) as { is_active: number } | undefined;
        if (current && current.is_active !== 1) {
          const lic = licensing.getLicenseStatus(db);
          if (lic.activeUsers >= lic.maxUsers) {
            throw new Error(`Licensed user seat limit reached (${lic.activeUsers}/${lic.maxUsers}). Request an upgrade from the App Owner.`);
          }
        }
      }
      const now = nowNairobiISO();
      if (typeof req.body.roleId === 'number') {
        db.prepare('UPDATE users SET role_id = ?, updated_at = ? WHERE id = ?').run(req.body.roleId, now, targetId);
      }
      if (typeof req.body.isActive === 'boolean') {
        db.prepare('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?').run(
          req.body.isActive ? 1 : 0,
          now,
          targetId
        );
      }
      if (req.body.newPassword && String(req.body.newPassword).length >= 6) {
        db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
          hashPassword(String(req.body.newPassword)),
          now,
          targetId
        );
      }
      logAudit(db, req.user!, 'UPDATE_USER', 'users', targetId, {
        roleId: req.body.roleId,
        isActive: req.body.isActive,
        passwordChanged: Boolean(req.body.newPassword),
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Settings & Backups ----
  router.get('/settings', requireAuth, (_req, res) => {
    const db = getDb();
    const rows = db.prepare('SELECT key, value, updated_at FROM app_settings').all() as Array<{
      key: string;
      value: string;
      updated_at: string;
    }>;
    res.json(Object.fromEntries(rows.map((r) => [r.key, r.value])));
  });

  router.put('/settings', requireAuth, requirePermission('settings.manage'), (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const allowedKeys = [
        'business_name',
        'business_location',
        'business_phone',
        'business_logo',
        'costing_method',
        'auto_backup_enabled',
        'auto_backup_interval_hours',
      ];

      if (req.body.business_name !== undefined) {
        const cleanName = String(req.body.business_name).trim();
        if (cleanName.length < 2 || cleanName.length > 120) {
          throw new Error('Business name must be between 2 and 120 characters.');
        }
      }

      if (req.body.business_logo !== undefined) {
        const logoVal = String(req.body.business_logo).trim();
        if (logoVal !== '') {
          const isValidRaster = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(logoVal);
          if (!isValidRaster) {
            throw new Error('Logo must be a valid PNG, JPEG, or WebP image.');
          }
          if (logoVal.length > 1_000_000) {
            throw new Error('Logo image is too large. Please upload an image under 750 KB.');
          }
        }
      }

      const now = nowNairobiISO();
      const upsert = db.prepare(
        'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
      );
      for (const k of allowedKeys) {
        if (req.body[k] !== undefined) {
          const val = k === 'business_name' || k === 'business_logo' ? String(req.body[k]).trim() : String(req.body[k]);
          upsert.run(k, val, now);
        }
      }

      const auditSummary = {
        ...req.body,
        business_logo: req.body.business_logo !== undefined ? (req.body.business_logo ? '[LOGO_UPDATED]' : '[LOGO_REMOVED]') : undefined,
      };
      logAudit(db, req.user!, 'UPDATE_SETTINGS', 'app_settings', 'global', auditSummary);
      const rows = db.prepare('SELECT key, value FROM app_settings').all() as Array<{ key: string; value: string }>;
      res.json(Object.fromEntries(rows.map((r) => [r.key, r.value])));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get('/backups', requireAuth, requirePermission('backups.manage'), (_req, res) => {
    res.json(backups.listLocalBackups());
  });

  router.post('/backups', requireAuth, requirePermission('backups.manage'), async (req: AuthenticatedRequest, res) => {
    try {
      const result = await backups.createLocalBackup('manual', req.user!);
      res.status(201).json(result);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get('/backups/:filename/download', requireAuth, requirePermission('backups.manage'), (req, res) => {
    try {
      const fullPath = backups.resolveSafeBackupFile(String(req.params.filename));
      res.download(fullPath);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/backups/:filename/restore', requireAuth, requirePermission('backups.manage'), (req: AuthenticatedRequest, res) => {
    try {
      const fullPath = backups.resolveSafeBackupFile(String(req.params.filename));
      backups.restoreFromBackupFile(fullPath, req.user!);
      res.json({ ok: true, restoredFrom: req.params.filename });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post(
    '/backups/restore-upload',
    requireAuth,
    requirePermission('backups.manage'),
    express.raw({ type: 'application/octet-stream', limit: '50mb' }),
    (req: AuthenticatedRequest, res) => {
      try {
        if (!Buffer.isBuffer(req.body)) {
          throw new Error('Expected raw binary SQLite .db file.');
        }
        backups.restoreFromUploadedBuffer(req.body, req.user!);
        res.json({ ok: true });
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
      }
    }
  );

  // ---- Software Licensing & App Owner Control ----
  router.get('/license/status', requireAuth, (_req, res) => {
    const db = getDb();
    res.json({
      ...licensing.getLicenseStatus(db),
      ownerControl: licensing.getOwnerControlStatus(db),
    });
  });

  router.post('/license/activate', requireAuth, requirePermission('settings.manage'), (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const status = licensing.activateLicenseKey(db, req.user!, String(req.body.licenseKey || ''));
      res.json({
        ...status,
        ownerControl: licensing.getOwnerControlStatus(db),
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get('/owner/status', requireAuth, (_req, res) => {
    res.json(licensing.getOwnerControlStatus(getDb()));
  });

  router.post('/owner/claim', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      res.status(201).json(licensing.claimOwnerAuthority(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/owner/login', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      res.json(licensing.loginOwner(getDb(), req.user!, req.body));
    } catch (err) {
      res.status(401).json({ error: (err as Error).message });
    }
  });

  router.post('/owner/logout', requireAuth, (req, res) => {
    const header = req.headers['x-owner-authorization'];
    const rawHeader = Array.isArray(header) ? header[0] : header;
    if (rawHeader && rawHeader.startsWith('Bearer ')) {
      licensing.logoutOwnerSession(rawHeader.slice('Bearer '.length).trim());
    }
    res.json({ ok: true });
  });

  router.get('/owner/licenses', requireAuth, licensing.requireOwnerAuth, (_req, res) => {
    const db = getDb();
    res.json({
      issuedLicenses: licensing.listIssuedLicenses(db),
      licenseStatus: licensing.getLicenseStatus(db),
      ownerControl: licensing.getOwnerControlStatus(db),
    });
  });

  router.post('/owner/licenses/issue', requireAuth, licensing.requireOwnerAuth, (req: licensing.OwnerAuthenticatedRequest, res) => {
    try {
      const result = licensing.issueOwnerLicense(getDb(), req.ownerSession!, req.user!, req.body);
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/owner/licenses/:licenseId/revoke', requireAuth, licensing.requireOwnerAuth, (req: licensing.OwnerAuthenticatedRequest, res) => {
    try {
      const result = licensing.revokeOwnerLicense(getDb(), req.user!, String(req.params.licenseId), req.body?.reason);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/owner/installation/suspend', requireAuth, licensing.requireOwnerAuth, (req: licensing.OwnerAuthenticatedRequest, res) => {
    try {
      const status = licensing.setInstallationSuspension(getDb(), req.user!, req.body);
      res.json(status);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get('/owner/central/fleet', requireAuth, licensing.requireOwnerAuth, (_req, res) => {
    try {
      res.json(licensing.listCentralFleet(getDb()));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/owner/central/licenses/:licenseId/suspend', requireAuth, licensing.requireOwnerAuth, (req: licensing.OwnerAuthenticatedRequest, res) => {
    try {
      res.json(licensing.setCentralLicenseSuspension(getDb(), req.user!, String(req.params.licenseId), req.body || {}));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/owner/central/machines/:installationId/status', requireAuth, licensing.requireOwnerAuth, (req: licensing.OwnerAuthenticatedRequest, res) => {
    try {
      const nextStatus = req.body?.status === 'DISABLED' ? 'DISABLED' : 'ACTIVE';
      res.json(licensing.toggleCentralMachineStatus(getDb(), req.user!, String(req.params.installationId), nextStatus));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Client Cloud Sync & Online Verification ----
  router.get('/sync/status', requireAuth, (_req, res) => {
    const db = getDb();
    res.json({
      syncStatus: sync.getSyncStatus(db),
      licenseStatus: licensing.getLicenseStatus(db),
    });
  });

  router.put('/sync/config', requireAuth, requirePermission('settings.manage'), (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const syncStatus = sync.configureSyncSettings(db, req.user!, {
        centralServerUrl: req.body?.centralServerUrl,
        machineName: req.body?.machineName,
      });
      res.json({ syncStatus, licenseStatus: licensing.getLicenseStatus(db) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/sync/verify', requireAuth, async (req, res) => {
    try {
      const db = getDb();
      const result = await sync.verifyWithCentralServer(
        db,
        req.body?.centralServerUrl ? String(req.body.centralServerUrl) : undefined
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/sync/now', requireAuth, async (req, res) => {
    try {
      const db = getDb();
      const result = await sync.syncNowWithCentral(
        db,
        req.body?.centralServerUrl ? String(req.body.centralServerUrl) : undefined
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Built-In Firebase Cloud Sync Local SQLite Bridge (Zero Central URL) ----
  router.get('/sync/cloud/context', requireAuth, (_req, res) => {
    try {
      res.json(sync.getCloudSyncContext(getDb()));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.get('/sync/cloud/export', requireAuth, (_req, res) => {
    try {
      const db = getDb();
      res.json(sync.exportOrganizationSnapshot(db));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/sync/cloud/verify-cache', requireAuth, (req, res) => {
    try {
      res.json(sync.applyCloudVerifyAndCache(getDb(), req.body || {}));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/sync/cloud/apply-snapshot', requireAuth, (req, res) => {
    try {
      res.json(sync.applyCloudSnapshotFromRemote(getDb(), req.body || {}));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  router.post('/sync/cloud/complete', requireAuth, (req, res) => {
    try {
      res.json(sync.markCloudSyncCompleted(getDb(), req.body || {}));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Central Hub Endpoints (Called over Internet by Desktop Clients) ----
  router.post('/central/licenses/verify', (req, res) => {
    try {
      const result = sync.handleCentralVerifyLicense(getDb(), req.body || {});
      res.json(result);
    } catch (err) {
      res.status(403).json({ error: (err as Error).message });
    }
  });

  router.get('/central/sync/pull', (req, res) => {
    try {
      const licenseKey = String(req.headers['x-license-key'] || '');
      const installationId = String(req.headers['x-installation-id'] || '');
      const machineName = String(req.headers['x-machine-name'] || '');
      const result = sync.handleCentralPullSync(getDb(), { licenseKey, installationId, machineName });
      if (!result.valid) {
        res.status(403).json(result);
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(403).json({ error: (err as Error).message });
    }
  });

  router.post('/central/sync/push', (req, res) => {
    try {
      const licenseKey = String(req.headers['x-license-key'] || '');
      const installationId = String(req.headers['x-installation-id'] || '');
      const machineName = String(req.headers['x-machine-name'] || '');
      const result = sync.handleCentralPushSync(
        getDb(),
        { licenseKey, installationId, machineName },
        req.body || {}
      );
      if (!result.valid) {
        res.status(403).json(result);
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(403).json({ error: (err as Error).message });
    }
  });

  // Ensure unmatched /api/* endpoints return JSON instead of falling through to SPA HTML
  router.use((_req, res) => {
    res.status(404).json({ error: 'API endpoint not found on this server.' });
  });

  return router;
}
