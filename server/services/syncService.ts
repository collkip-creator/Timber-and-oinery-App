import crypto from 'node:crypto';
import os from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import { getDb, runTransaction } from '../db/database.ts';
import { getAuthStatus, logAudit } from './authService.ts';
import {
  activateLicenseKey,
  ensureLicenseRow,
  getLicenseStatus,
  getVerificationPublicKey,
  pinCentralPublicKeyIfUnset,
  verifyLicenseToken,
  type LicensePayload,
  type LicenseStatusSummary,
} from './licenseService.ts';
import { nowNairobiISO, todayNairobi } from '../utils/time.ts';

export interface SyncStatusSummary {
  centralServerUrl: string;
  organizationId: string;
  machineName: string;
  lastSyncedVersion: number;
  pendingChanges: number;
  lastSyncAt: string | null;
  lastSyncStatus: string;
  lastSyncError: string;
  isConfigured: boolean;
}

export interface CentralVerifyResult {
  valid: boolean;
  status: string;
  reason: string;
  organizationId: string;
  organizationName: string;
  licenseId: string;
  plan: string;
  maxUsers: number;
  maxMachines: number;
  activeMachines: number;
  currentVersion: number;
  ownerPublicKeyPem: string;
  checkedAt: string;
}

export interface OrganizationSnapshot {
  schemaVersion: number;
  exportedAt: string;
  tables: {
    roles: Array<Record<string, unknown>>;
    role_permissions: Array<Record<string, unknown>>;
    users: Array<Record<string, unknown>>;
    app_settings: Array<Record<string, unknown>>;
    suppliers: Array<Record<string, unknown>>;
    customers: Array<Record<string, unknown>>;
    timber_species: Array<Record<string, unknown>>;
    timber_dimensions: Array<Record<string, unknown>>;
    timber_catalogue: Array<Record<string, unknown>>;
    purchase_transactions: Array<Record<string, unknown>>;
    purchase_lines: Array<Record<string, unknown>>;
    raw_timber_stock_lots: Array<Record<string, unknown>>;
    timber_pieces: Array<Record<string, unknown>>;
    timber_sales: Array<Record<string, unknown>>;
    timber_sale_lines: Array<Record<string, unknown>>;
    offcut_inventory: Array<Record<string, unknown>>;
    wastage_records: Array<Record<string, unknown>>;
    product_catalogue: Array<Record<string, unknown>>;
    bom_headers: Array<Record<string, unknown>>;
    bom_components: Array<Record<string, unknown>>;
    production_batches: Array<Record<string, unknown>>;
    production_material_consumption: Array<Record<string, unknown>>;
    finished_goods_inventory: Array<Record<string, unknown>>;
    product_sales: Array<Record<string, unknown>>;
    product_sale_lines: Array<Record<string, unknown>>;
    payments: Array<Record<string, unknown>>;
    expenses: Array<Record<string, unknown>>;
    inventory_movements: Array<Record<string, unknown>>;
    timber_conversions: Array<Record<string, unknown>>;
    audit_logs: Array<Record<string, unknown>>;
  };
}

const SNAPSHOT_TABLES: Array<keyof OrganizationSnapshot['tables']> = [
  'roles',
  'role_permissions',
  'users',
  'app_settings',
  'suppliers',
  'customers',
  'timber_species',
  'timber_dimensions',
  'timber_catalogue',
  'purchase_transactions',
  'purchase_lines',
  'raw_timber_stock_lots',
  'timber_pieces',
  'timber_sales',
  'timber_sale_lines',
  'offcut_inventory',
  'wastage_records',
  'product_catalogue',
  'bom_headers',
  'bom_components',
  'production_batches',
  'production_material_consumption',
  'finished_goods_inventory',
  'product_sales',
  'product_sale_lines',
  'payments',
  'expenses',
  'inventory_movements',
  'timber_conversions',
  'audit_logs',
];

const AUTOINCREMENT_TABLES = SNAPSHOT_TABLES.filter(
  (t) => t !== 'role_permissions' && t !== 'app_settings'
);

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
    return true;
  }
  return false;
}

export function validateCentralSyncUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed.toLowerCase() === 'firebase://cloud') {
    return 'firebase://cloud';
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Central Server URL must be a valid web address (e.g. https://your-hub.run.app).');
  }

  let pathname = parsed.pathname.replace(/\/+$/, '');
  const lowerPath = pathname.toLowerCase();
  if (lowerPath.endsWith('/api/health')) {
    pathname = pathname.slice(0, -'/api/health'.length);
  } else if (lowerPath.endsWith('/api/auth/status')) {
    pathname = pathname.slice(0, -'/api/auth/status'.length);
  } else if (lowerPath.endsWith('/index.html')) {
    pathname = pathname.slice(0, -'/index.html'.length);
  } else if (lowerPath === '/api') {
    pathname = '';
  }
  const normalized = `${parsed.origin}${pathname}`.replace(/\/+$/, '');
  const envUrl = (process.env.CENTRAL_SERVER_URL || '').trim().replace(/\/+$/, '');
  const allowLocalTest = process.env.ALLOW_LOCAL_SYNC_TEST === 'true';
  const matchesConfiguredEnv = Boolean(envUrl && normalized === envUrl);

  if (parsed.protocol !== 'https:' && !matchesConfiguredEnv && !allowLocalTest) {
    throw new Error('Central Server URL must use HTTPS for secure internet licensing and sync.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Central Server URL protocol must be HTTPS or HTTP.');
  }
  if (isPrivateOrLocalHostname(parsed.hostname) && !matchesConfiguredEnv && !allowLocalTest) {
    throw new Error('Central Server URL cannot point to private or local network addresses.');
  }

  return normalized;
}

export async function parseCentralJsonResponse<T>(res: Response, endpointLabel: string): Promise<T> {
  const rawText = await res.text();
  const trimmed = rawText.trimStart();

  if (trimmed.startsWith('<')) {
    const finalUrl = res.url || '';
    if (
      finalUrl.includes('__cookie_check') ||
      finalUrl.includes('accounts.google.com') ||
      trimmed.includes('__cookie_check') ||
      trimmed.includes('ServiceLogin')
    ) {
      throw new Error(
        'Central Hub URL redirected to a Google/AI Studio login page instead of the ERP API. Do not use the ais-dev preview URL; deploy/publish your Central Hub publicly first and verify <url>/api/health returns JSON.'
      );
    }
    if (res.status === 404) {
      throw new Error(
        `Central Hub returned HTTP 404 Not Found (${endpointLabel}). Push the latest code and redeploy your Node backend (npm run build && npm start) at that URL, and verify <url>/api/health returns JSON.`
      );
    }
    throw new Error(
      `Central Hub returned an HTML page (HTTP ${res.status}) instead of JSON for ${endpointLabel}. Verify the URL points directly to your deployed ERP server root (e.g. https://your-hub.run.app).`
    );
  }

  if (!trimmed) {
    throw new Error(`Central Hub returned an empty response (HTTP ${res.status}) for ${endpointLabel}.`);
  }

  try {
    return JSON.parse(rawText) as T;
  } catch {
    throw new Error(
      `Central Hub returned invalid JSON (HTTP ${res.status}) for ${endpointLabel}: ${trimmed.slice(0, 120)}`
    );
  }
}

function getDefaultCentralUrl(): string {
  const envUrl = (process.env.CENTRAL_SERVER_URL || '').trim().replace(/\/+$/, '');
  if (!envUrl) return '';
  try {
    return validateCentralSyncUrl(envUrl);
  } catch {
    return '';
  }
}

export function ensureSyncRow(db: DatabaseSync): void {
  const existing = db.prepare('SELECT id, central_server_url FROM sync_state WHERE id = 1').get() as
    | { id: number; central_server_url: string }
    | undefined;
  const now = nowNairobiISO();
  const defaultUrl = getDefaultCentralUrl();
  const defaultMachine = os.hostname() || 'Windows-PC';
  if (!existing) {
    ensureLicenseRow(db);
    const licRow = db.prepare('SELECT organization_id FROM license_state WHERE id = 1').get() as
      | { organization_id: string }
      | undefined;
    db.prepare(`
      INSERT OR IGNORE INTO sync_state (
        id, central_server_url, organization_id, machine_name, last_synced_version,
        pending_changes, last_sync_at, last_sync_status, last_sync_error, updated_at
      ) VALUES (1, ?, ?, ?, 0, 0, NULL, 'IDLE', '', ?)
    `).run(defaultUrl, licRow?.organization_id || '', defaultMachine, now);
  } else if (!existing.central_server_url && defaultUrl) {
    db.prepare('UPDATE sync_state SET central_server_url = ?, updated_at = ? WHERE id = 1').run(defaultUrl, now);
  }
}

export function getSyncStatus(db: DatabaseSync): SyncStatusSummary {
  ensureSyncRow(db);
  const row = db.prepare('SELECT * FROM sync_state WHERE id = 1').get() as {
    central_server_url: string;
    organization_id: string;
    machine_name: string;
    last_synced_version: number;
    pending_changes: number;
    last_sync_at: string | null;
    last_sync_status: string;
    last_sync_error: string;
  };
  const lic = db.prepare('SELECT organization_id, license_key FROM license_state WHERE id = 1').get() as
    | { organization_id: string; license_key: string }
    | undefined;
  const rawUrl = row.central_server_url || getDefaultCentralUrl();
  const url = rawUrl || (lic?.license_key ? 'firebase://cloud' : '');
  const orgId = row.organization_id || lic?.organization_id || '';
  return {
    centralServerUrl: url,
    organizationId: orgId,
    machineName: row.machine_name || os.hostname() || 'Workstation',
    lastSyncedVersion: Number(row.last_synced_version || 0),
    pendingChanges: Number(row.pending_changes || 0),
    lastSyncAt: row.last_sync_at || null,
    lastSyncStatus: row.last_sync_status || 'IDLE',
    lastSyncError: row.last_sync_error || '',
    isConfigured: Boolean(lic?.license_key),
  };
}

export function configureSyncSettings(
  db: DatabaseSync,
  actor: { id: number | null; username: string },
  input: { centralServerUrl?: string; machineName?: string }
): SyncStatusSummary {
  ensureSyncRow(db);
  const now = nowNairobiISO();
  const current = getSyncStatus(db);
  const nextUrl =
    input.centralServerUrl !== undefined
      ? validateCentralSyncUrl(input.centralServerUrl)
      : current.centralServerUrl;
  const nextMachine =
    input.machineName !== undefined
      ? String(input.machineName).trim().slice(0, 80) || current.machineName
      : current.machineName;

  db.prepare(`
    UPDATE sync_state
    SET central_server_url = ?, machine_name = ?, updated_at = ?
    WHERE id = 1
  `).run(nextUrl, nextMachine, now);

  logAudit(db, actor, 'CONFIGURE_CENTRAL_SYNC', 'sync_state', 1, {
    centralServerUrl: nextUrl,
    machineName: nextMachine,
  });

  return getSyncStatus(db);
}

// ---------- SNAPSHOT EXPORT & TRANSACTIONAL HYDRATION ----------

export function exportOrganizationSnapshot(db: DatabaseSync): {
  snapshot: OrganizationSnapshot;
  snapshotHash: string;
} {
  const tables = {} as OrganizationSnapshot['tables'];
  for (const table of SNAPSHOT_TABLES) {
    tables[table] = db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
  }
  const snapshot: OrganizationSnapshot = {
    schemaVersion: 1,
    exportedAt: nowNairobiISO(),
    tables,
  };
  const snapshotHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(tables))
    .digest('hex');
  return { snapshot, snapshotHash };
}

function insertRowsExact(db: DatabaseSync, table: string, rows: Array<Record<string, unknown>>): void {
  if (!rows || rows.length === 0) return;
  const existingCols = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
  const colSet = new Set(existingCols);
  const sampleKeys = Object.keys(rows[0]).filter((k) => colSet.has(k));
  if (sampleKeys.length === 0) return;

  const placeholders = sampleKeys.map(() => '?').join(', ');
  const stmt = db.prepare(`INSERT INTO ${table} (${sampleKeys.join(', ')}) VALUES (${placeholders})`);
  for (const row of rows) {
    stmt.run(...sampleKeys.map((k) => (row[k] === undefined ? null : (row[k] as string | number | null))));
  }
}

function mergeRowsIntoLocal(db: DatabaseSync, snapshot: OrganizationSnapshot): void {
  const t = snapshot.tables;

  // 1. Roles
  const roleIdMap = new Map<number, number>();
  for (const r of t.roles || []) {
    const existing = db.prepare('SELECT id FROM roles WHERE name = ?').get(String(r.name)) as
      | { id: number }
      | undefined;
    if (existing) {
      roleIdMap.set(Number(r.id), existing.id);
    } else {
      const info = db
        .prepare('INSERT INTO roles (name, description, created_at) VALUES (?, ?, ?)')
        .run(String(r.name), String(r.description || ''), String(r.created_at || nowNairobiISO()));
      roleIdMap.set(Number(r.id), Number(info.lastInsertRowid));
    }
  }

  for (const rp of t.role_permissions || []) {
    const mappedRoleId = roleIdMap.get(Number(rp.role_id));
    if (!mappedRoleId) continue;
    db.prepare('INSERT OR IGNORE INTO role_permissions (role_id, permission_code) VALUES (?, ?)').run(
      mappedRoleId,
      String(rp.permission_code)
    );
  }

  // 2. Users (preserve all org user accounts + password_hash)
  const userIdMap = new Map<number, number>();
  for (const u of t.users || []) {
    const uname = String(u.username || '').trim().toLowerCase();
    const mappedRoleId = roleIdMap.get(Number(u.role_id)) || 1;
    const existing = db
      .prepare('SELECT id, updated_at FROM users WHERE LOWER(username) = ?')
      .get(uname) as { id: number; updated_at: string } | undefined;
    if (existing) {
      userIdMap.set(Number(u.id), existing.id);
      if (String(u.updated_at || '') > String(existing.updated_at || '')) {
        db.prepare(`
          UPDATE users
          SET full_name = ?, email = ?, role_id = ?, password_hash = ?, is_active = ?, updated_at = ?
          WHERE id = ?
        `).run(
          String(u.full_name || ''),
          String(u.email || ''),
          mappedRoleId,
          String(u.password_hash || ''),
          Number(u.is_active ?? 1),
          String(u.updated_at || nowNairobiISO()),
          existing.id
        );
      }
    } else {
      const info = db
        .prepare(`
          INSERT INTO users (username, full_name, email, role_id, password_hash, is_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          uname,
          String(u.full_name || ''),
          String(u.email || ''),
          mappedRoleId,
          String(u.password_hash || ''),
          Number(u.is_active ?? 1),
          String(u.created_at || nowNairobiISO()),
          String(u.updated_at || nowNairobiISO())
        );
      userIdMap.set(Number(u.id), Number(info.lastInsertRowid));
    }
  }
  const mapUser = (rawId: unknown): number | null => {
    if (rawId === null || rawId === undefined) return null;
    return userIdMap.get(Number(rawId)) ?? null;
  };

  // 3. App Settings (last-write-wins by updated_at)
  for (const s of t.app_settings || []) {
    db.prepare(`
      INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
      WHERE excluded.updated_at > app_settings.updated_at
    `).run(String(s.key), String(s.value ?? ''), String(s.updated_at || nowNairobiISO()));
  }

  // 4. Suppliers
  const supplierIdMap = new Map<number, number>();
  for (const s of t.suppliers || []) {
    const existing = db
      .prepare('SELECT id FROM suppliers WHERE LOWER(name) = ?')
      .get(String(s.name || '').trim().toLowerCase()) as { id: number } | undefined;
    if (existing) {
      supplierIdMap.set(Number(s.id), existing.id);
    } else {
      const info = db
        .prepare(`
          INSERT INTO suppliers (name, contact_person, phone, email, location, kra_pin, balance_kes, notes, is_active, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(s.name),
          String(s.contact_person || ''),
          String(s.phone || ''),
          String(s.email || ''),
          String(s.location || ''),
          String(s.kra_pin || ''),
          Number(s.balance_kes || 0),
          String(s.notes || ''),
          Number(s.is_active ?? 1),
          String(s.created_at || nowNairobiISO())
        );
      supplierIdMap.set(Number(s.id), Number(info.lastInsertRowid));
    }
  }

  // 5. Customers
  const customerIdMap = new Map<number, number>();
  for (const c of t.customers || []) {
    const existing = db
      .prepare('SELECT id FROM customers WHERE LOWER(name) = ?')
      .get(String(c.name || '').trim().toLowerCase()) as { id: number } | undefined;
    if (existing) {
      customerIdMap.set(Number(c.id), existing.id);
    } else {
      const info = db
        .prepare(`
          INSERT INTO customers (name, phone, email, address, kra_pin, credit_limit_kes, balance_kes, notes, is_active, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(c.name),
          String(c.phone || ''),
          String(c.email || ''),
          String(c.address || ''),
          String(c.kra_pin || ''),
          Number(c.credit_limit_kes || 0),
          Number(c.balance_kes || 0),
          String(c.notes || ''),
          Number(c.is_active ?? 1),
          String(c.created_at || nowNairobiISO())
        );
      customerIdMap.set(Number(c.id), Number(info.lastInsertRowid));
    }
  }

  // 6. Species & Dimensions & Catalogue
  const speciesIdMap = new Map<number, number>();
  for (const sp of t.timber_species || []) {
    const existing = db
      .prepare('SELECT id FROM timber_species WHERE LOWER(code) = ? OR LOWER(name) = ?')
      .get(String(sp.code || '').toLowerCase(), String(sp.name || '').toLowerCase()) as
      | { id: number }
      | undefined;
    if (existing) {
      speciesIdMap.set(Number(sp.id), existing.id);
    } else {
      const info = db
        .prepare(
          'INSERT INTO timber_species (name, code, origin, description, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(
          String(sp.name),
          String(sp.code),
          String(sp.origin || ''),
          String(sp.description || ''),
          Number(sp.is_active ?? 1),
          String(sp.created_at || nowNairobiISO())
        );
      speciesIdMap.set(Number(sp.id), Number(info.lastInsertRowid));
    }
  }

  const dimIdMap = new Map<number, number>();
  for (const d of t.timber_dimensions || []) {
    const existing = db
      .prepare('SELECT id FROM timber_dimensions WHERE label = ?')
      .get(String(d.label || '')) as { id: number } | undefined;
    if (existing) {
      dimIdMap.set(Number(d.id), existing.id);
    } else {
      const info = db
        .prepare(
          'INSERT INTO timber_dimensions (label, width_in, thickness_in, alt_description, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(
          String(d.label),
          Number(d.width_in),
          Number(d.thickness_in),
          String(d.alt_description || ''),
          Number(d.is_active ?? 1),
          String(d.created_at || nowNairobiISO())
        );
      dimIdMap.set(Number(d.id), Number(info.lastInsertRowid));
    }
  }

  for (const cat of t.timber_catalogue || []) {
    const spId = speciesIdMap.get(Number(cat.species_id));
    const dId = dimIdMap.get(Number(cat.dimension_id));
    if (!spId || !dId) continue;
    const existing = db
      .prepare('SELECT id FROM timber_catalogue WHERE product_code = ? OR (species_id = ? AND dimension_id = ? AND default_length_ft = ?)')
      .get(String(cat.product_code), spId, dId, Number(cat.default_length_ft || 12)) as
      | { id: number }
      | undefined;
    if (!existing) {
      db.prepare(`
        INSERT INTO timber_catalogue (
          product_code, name, species_id, dimension_id, default_length_ft, unit_of_measure,
          default_purchase_cost_per_ft, default_selling_price_per_ft, min_selling_price_per_ft,
          description, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        String(cat.product_code),
        String(cat.name),
        spId,
        dId,
        Number(cat.default_length_ft || 12),
        String(cat.unit_of_measure || 'Linear Foot'),
        Number(cat.default_purchase_cost_per_ft || 0),
        Number(cat.default_selling_price_per_ft || 0),
        Number(cat.min_selling_price_per_ft || 0),
        String(cat.description || ''),
        Number(cat.is_active ?? 1),
        String(cat.created_at || nowNairobiISO()),
        String(cat.updated_at || nowNairobiISO())
      );
    }
  }

  // 7. Purchases & Lines
  const purchaseIdMap = new Map<number, number>();
  const purchaseLineIdMap = new Map<number, number>();
  const newPurchaseIds = new Set<number>();

  for (const p of t.purchase_transactions || []) {
    const existing = db
      .prepare('SELECT id FROM purchase_transactions WHERE reference_no = ?')
      .get(String(p.reference_no)) as { id: number } | undefined;
    if (existing) {
      purchaseIdMap.set(Number(p.id), existing.id);
    } else {
      const supId = supplierIdMap.get(Number(p.supplier_id));
      if (!supId) continue;
      const info = db
        .prepare(`
          INSERT INTO purchase_transactions (
            reference_no, invoice_no, supplier_id, purchase_date, subtotal_kes, transport_cost_kes,
            other_expenses_kes, discount_kes, total_kes, paid_kes, payment_status, payment_method,
            status, remarks, created_by, confirmed_by, confirmed_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(p.reference_no),
          String(p.invoice_no || ''),
          supId,
          String(p.purchase_date),
          Number(p.subtotal_kes || 0),
          Number(p.transport_cost_kes || 0),
          Number(p.other_expenses_kes || 0),
          Number(p.discount_kes || 0),
          Number(p.total_kes || 0),
          Number(p.paid_kes || 0),
          String(p.payment_status || 'UNPAID'),
          String(p.payment_method || 'Cash'),
          String(p.status || 'CONFIRMED'),
          String(p.remarks || ''),
          mapUser(p.created_by),
          mapUser(p.confirmed_by),
          (p.confirmed_at as string | null) ?? null,
          String(p.created_at || nowNairobiISO())
        );
      purchaseIdMap.set(Number(p.id), Number(info.lastInsertRowid));
      newPurchaseIds.add(Number(p.id));
    }
  }

  for (const pl of t.purchase_lines || []) {
    const localPid = purchaseIdMap.get(Number(pl.purchase_id));
    const spId = speciesIdMap.get(Number(pl.species_id));
    const dId = dimIdMap.get(Number(pl.dimension_id));
    if (!localPid || !spId || !dId) continue;
    if (newPurchaseIds.has(Number(pl.purchase_id))) {
      const info = db
        .prepare(`
          INSERT INTO purchase_lines (
            purchase_id, species_id, dimension_id, length_ft, pieces, total_linear_ft,
            unit_cost_per_ft, line_subtotal_kes, allocated_extra_cost_kes, effective_cost_per_ft,
            tracking_mode, storage_location
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          localPid,
          spId,
          dId,
          Number(pl.length_ft),
          Number(pl.pieces),
          Number(pl.total_linear_ft),
          Number(pl.unit_cost_per_ft),
          Number(pl.line_subtotal_kes),
          Number(pl.allocated_extra_cost_kes || 0),
          Number(pl.effective_cost_per_ft),
          String(pl.tracking_mode || 'LOT'),
          String(pl.storage_location || 'Main Shed')
        );
      purchaseLineIdMap.set(Number(pl.id), Number(info.lastInsertRowid));
    }
  }

  // 8. Stock Lots & Pieces
  const lotIdMap = new Map<number, number>();
  for (const lot of t.raw_timber_stock_lots || []) {
    const existing = db
      .prepare('SELECT id, remaining_pieces, remaining_length_ft, status FROM raw_timber_stock_lots WHERE lot_code = ?')
      .get(String(lot.lot_code)) as
      | { id: number; remaining_pieces: number; remaining_length_ft: number; status: string }
      | undefined;
    if (existing) {
      lotIdMap.set(Number(lot.id), existing.id);
      const nextPcs = Math.min(existing.remaining_pieces, Number(lot.remaining_pieces ?? 0));
      const nextLen = Math.min(existing.remaining_length_ft, Number(lot.remaining_length_ft ?? 0));
      const nextStatus = nextPcs <= 0 ? 'DEPLETED' : existing.status;
      if (nextPcs !== existing.remaining_pieces || nextLen !== existing.remaining_length_ft) {
        db.prepare('UPDATE raw_timber_stock_lots SET remaining_pieces = ?, remaining_length_ft = ?, status = ? WHERE id = ?').run(
          nextPcs,
          nextLen,
          nextStatus,
          existing.id
        );
      }
    } else {
      const spId = speciesIdMap.get(Number(lot.species_id));
      const dId = dimIdMap.get(Number(lot.dimension_id));
      if (!spId || !dId) continue;
      const pId = lot.purchase_id != null ? purchaseIdMap.get(Number(lot.purchase_id)) ?? null : null;
      const plId = lot.purchase_line_id != null ? purchaseLineIdMap.get(Number(lot.purchase_line_id)) ?? null : null;
      const info = db
        .prepare(`
          INSERT INTO raw_timber_stock_lots (
            lot_code, purchase_id, purchase_line_id, species_id, dimension_id,
            original_length_ft, remaining_length_ft, original_pieces, remaining_pieces,
            cost_per_ft_kes, received_date, storage_location, tracking_mode, status, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(lot.lot_code),
          pId,
          plId,
          spId,
          dId,
          Number(lot.original_length_ft),
          Number(lot.remaining_length_ft),
          Number(lot.original_pieces),
          Number(lot.remaining_pieces),
          Number(lot.cost_per_ft_kes),
          String(lot.received_date),
          String(lot.storage_location || 'Main Shed'),
          String(lot.tracking_mode || 'LOT'),
          String(lot.status || 'AVAILABLE'),
          String(lot.notes || ''),
          String(lot.created_at || nowNairobiISO())
        );
      lotIdMap.set(Number(lot.id), Number(info.lastInsertRowid));
    }
  }

  for (const pc of t.timber_pieces || []) {
    const existing = db.prepare('SELECT id FROM timber_pieces WHERE piece_code = ?').get(String(pc.piece_code));
    if (existing) continue;
    const localLot = lotIdMap.get(Number(pc.lot_id));
    const spId = speciesIdMap.get(Number(pc.species_id));
    const dId = dimIdMap.get(Number(pc.dimension_id));
    if (!localLot || !spId || !dId) continue;
    db.prepare(`
      INSERT INTO timber_pieces (
        lot_id, piece_code, species_id, dimension_id, original_length_ft, remaining_length_ft,
        cost_per_ft_kes, status, storage_location, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      localLot,
      String(pc.piece_code),
      spId,
      dId,
      Number(pc.original_length_ft),
      Number(pc.remaining_length_ft),
      Number(pc.cost_per_ft_kes),
      String(pc.status || 'AVAILABLE'),
      String(pc.storage_location || 'Main Shed'),
      String(pc.created_at || nowNairobiISO())
    );
  }

  // 9. Offcuts & Wastage
  const offcutIdMap = new Map<number, number>();
  for (const oc of t.offcut_inventory || []) {
    const existing = db
      .prepare('SELECT id, remaining_pieces, status FROM offcut_inventory WHERE offcut_code = ?')
      .get(String(oc.offcut_code)) as { id: number; remaining_pieces: number; status: string } | undefined;
    if (existing) {
      offcutIdMap.set(Number(oc.id), existing.id);
      const nextPcs = Math.min(existing.remaining_pieces, Number(oc.remaining_pieces ?? 0));
      if (nextPcs !== existing.remaining_pieces) {
        const nextStatus = nextPcs <= 0 ? 'CONSUMED' : existing.status;
        db.prepare('UPDATE offcut_inventory SET remaining_pieces = ?, status = ? WHERE id = ?').run(
          nextPcs,
          nextStatus,
          existing.id
        );
      }
    } else {
      const spId = speciesIdMap.get(Number(oc.species_id));
      const dId = dimIdMap.get(Number(oc.dimension_id));
      if (!spId || !dId) continue;
      const localLot = oc.lot_id != null ? lotIdMap.get(Number(oc.lot_id)) ?? null : null;
      const info = db
        .prepare(`
          INSERT INTO offcut_inventory (
            offcut_code, species_id, dimension_id, length_ft, original_pieces, remaining_pieces,
            cost_per_ft_kes, source_type, source_reference, lot_id, status, storage_location,
            remarks, assessed_by, assessed_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(oc.offcut_code),
          spId,
          dId,
          Number(oc.length_ft),
          Number(oc.original_pieces),
          Number(oc.remaining_pieces),
          Number(oc.cost_per_ft_kes),
          String(oc.source_type),
          String(oc.source_reference || ''),
          localLot,
          String(oc.status || 'REUSABLE'),
          String(oc.storage_location || 'Offcut Rack A'),
          String(oc.remarks || ''),
          mapUser(oc.assessed_by),
          (oc.assessed_at as string | null) ?? null,
          String(oc.created_at || nowNairobiISO())
        );
      offcutIdMap.set(Number(oc.id), Number(info.lastInsertRowid));
    }
  }

  for (const w of t.wastage_records || []) {
    const existing = db
      .prepare('SELECT id FROM wastage_records WHERE wastage_code = ?')
      .get(String(w.wastage_code));
    if (existing) continue;
    const spId = speciesIdMap.get(Number(w.species_id));
    const dId = dimIdMap.get(Number(w.dimension_id));
    if (!spId || !dId) continue;
    db.prepare(`
      INSERT INTO wastage_records (
        wastage_code, species_id, dimension_id, length_ft, pieces, total_linear_ft,
        cost_per_ft_kes, total_cost_kes, source_type, source_reference, reason, recorded_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(w.wastage_code),
      spId,
      dId,
      Number(w.length_ft),
      Number(w.pieces),
      Number(w.total_linear_ft),
      Number(w.cost_per_ft_kes),
      Number(w.total_cost_kes),
      String(w.source_type),
      String(w.source_reference || ''),
      String(w.reason || ''),
      mapUser(w.recorded_by),
      String(w.created_at || nowNairobiISO())
    );
  }

  // 10. Direct Timber Sales & Lines
  const saleIdMap = new Map<number, number>();
  const newSaleIds = new Set<number>();
  for (const s of t.timber_sales || []) {
    const existing = db.prepare('SELECT id FROM timber_sales WHERE receipt_no = ?').get(String(s.receipt_no)) as
      | { id: number }
      | undefined;
    if (existing) {
      saleIdMap.set(Number(s.id), existing.id);
    } else {
      const custId = s.customer_id != null ? customerIdMap.get(Number(s.customer_id)) ?? null : null;
      const info = db
        .prepare(`
          INSERT INTO timber_sales (
            receipt_no, customer_id, customer_name_snapshot, sale_date, subtotal_kes, discount_kes,
            total_kes, paid_kes, balance_due_kes, total_cogs_kes, gross_profit_kes, payment_method,
            payment_status, costing_method_used, price_override_reason, notes, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(s.receipt_no),
          custId,
          String(s.customer_name_snapshot || 'Walk-In Customer'),
          String(s.sale_date),
          Number(s.subtotal_kes || 0),
          Number(s.discount_kes || 0),
          Number(s.total_kes || 0),
          Number(s.paid_kes || 0),
          Number(s.balance_due_kes || 0),
          Number(s.total_cogs_kes || 0),
          Number(s.gross_profit_kes || 0),
          String(s.payment_method || 'Cash'),
          String(s.payment_status || 'PAID'),
          String(s.costing_method_used || 'FIFO'),
          String(s.price_override_reason || ''),
          String(s.notes || ''),
          mapUser(s.created_by),
          String(s.created_at || nowNairobiISO())
        );
      saleIdMap.set(Number(s.id), Number(info.lastInsertRowid));
      newSaleIds.add(Number(s.id));
    }
  }

  for (const sl of t.timber_sale_lines || []) {
    if (!newSaleIds.has(Number(sl.sale_id))) continue;
    const localSaleId = saleIdMap.get(Number(sl.sale_id));
    const spId = speciesIdMap.get(Number(sl.species_id));
    const dId = dimIdMap.get(Number(sl.dimension_id));
    if (!localSaleId || !spId || !dId) continue;
    const localLot = sl.lot_id != null ? lotIdMap.get(Number(sl.lot_id)) ?? null : null;
    const localOffcut = sl.offcut_id != null ? offcutIdMap.get(Number(sl.offcut_id)) ?? null : null;
    db.prepare(`
      INSERT INTO timber_sale_lines (
        sale_id, source_type, lot_id, offcut_id, species_id, dimension_id,
        stock_length_ft, length_sold_ft, pieces, total_linear_ft, unit_price_per_ft,
        catalog_price_per_ft, line_total_kes, cost_per_ft_kes, cogs_kes,
        remainder_length_ft, remainder_disposition
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      localSaleId,
      String(sl.source_type || 'RAW_LOT'),
      localLot,
      localOffcut,
      spId,
      dId,
      Number(sl.stock_length_ft),
      Number(sl.length_sold_ft),
      Number(sl.pieces),
      Number(sl.total_linear_ft),
      Number(sl.unit_price_per_ft),
      Number(sl.catalog_price_per_ft || 0),
      Number(sl.line_total_kes),
      Number(sl.cost_per_ft_kes),
      Number(sl.cogs_kes),
      Number(sl.remainder_length_ft || 0),
      String(sl.remainder_disposition || 'NONE')
    );
  }

  // 11. Products, BOMs, Production Batches, Finished Goods & Product Sales
  const prodIdMap = new Map<number, number>();
  for (const pr of t.product_catalogue || []) {
    const existing = db
      .prepare('SELECT id FROM product_catalogue WHERE product_code = ?')
      .get(String(pr.product_code)) as { id: number } | undefined;
    if (existing) {
      prodIdMap.set(Number(pr.id), existing.id);
    } else {
      const info = db
        .prepare(`
          INSERT INTO product_catalogue (
            product_code, name, category, description, default_selling_price_kes,
            production_instructions, is_active, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(pr.product_code),
          String(pr.name),
          String(pr.category || 'Joinery'),
          String(pr.description || ''),
          Number(pr.default_selling_price_kes || 0),
          String(pr.production_instructions || ''),
          Number(pr.is_active ?? 1),
          String(pr.created_at || nowNairobiISO()),
          String(pr.updated_at || nowNairobiISO())
        );
      prodIdMap.set(Number(pr.id), Number(info.lastInsertRowid));
    }
  }

  const bomIdMap = new Map<number, number>();
  const newBomIds = new Set<number>();
  for (const bh of t.bom_headers || []) {
    const localProd = prodIdMap.get(Number(bh.product_id));
    if (!localProd) continue;
    const existing = db
      .prepare('SELECT id FROM bom_headers WHERE product_id = ? AND version = ? AND name = ?')
      .get(localProd, Number(bh.version || 1), String(bh.name)) as { id: number } | undefined;
    if (existing) {
      bomIdMap.set(Number(bh.id), existing.id);
    } else {
      const info = db
        .prepare(`
          INSERT INTO bom_headers (
            product_id, version, name, standard_labour_cost_kes, standard_overhead_kes, notes, is_active, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          localProd,
          Number(bh.version || 1),
          String(bh.name),
          Number(bh.standard_labour_cost_kes || 0),
          Number(bh.standard_overhead_kes || 0),
          String(bh.notes || ''),
          Number(bh.is_active ?? 1),
          String(bh.created_at || nowNairobiISO())
        );
      bomIdMap.set(Number(bh.id), Number(info.lastInsertRowid));
      newBomIds.add(Number(bh.id));
    }
  }

  for (const bc of t.bom_components || []) {
    if (!newBomIds.has(Number(bc.bom_id))) continue;
    const localBom = bomIdMap.get(Number(bc.bom_id));
    if (!localBom) continue;
    const spId = bc.species_id != null ? speciesIdMap.get(Number(bc.species_id)) ?? null : null;
    const dId = bc.dimension_id != null ? dimIdMap.get(Number(bc.dimension_id)) ?? null : null;
    db.prepare(`
      INSERT INTO bom_components (
        bom_id, component_type, species_id, dimension_id, cut_length_ft, pieces_per_unit,
        total_linear_ft_per_unit, material_name, unit_label, quantity_per_unit, estimated_unit_cost_kes, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      localBom,
      String(bc.component_type),
      spId,
      dId,
      Number(bc.cut_length_ft || 0),
      Number(bc.pieces_per_unit || 1),
      Number(bc.total_linear_ft_per_unit || 0),
      String(bc.material_name || ''),
      String(bc.unit_label || 'pcs'),
      Number(bc.quantity_per_unit || 1),
      Number(bc.estimated_unit_cost_kes || 0),
      String(bc.notes || '')
    );
  }

  const batchIdMap = new Map<number, number>();
  const newBatchIds = new Set<number>();
  for (const pb of t.production_batches || []) {
    const existing = db
      .prepare('SELECT id FROM production_batches WHERE batch_no = ?')
      .get(String(pb.batch_no)) as { id: number } | undefined;
    if (existing) {
      batchIdMap.set(Number(pb.id), existing.id);
    } else {
      const localProd = prodIdMap.get(Number(pb.product_id));
      const localBom = bomIdMap.get(Number(pb.bom_id));
      if (!localProd || !localBom) continue;
      const info = db
        .prepare(`
          INSERT INTO production_batches (
            batch_no, product_id, bom_id, bom_snapshot_json, quantity_planned, quantity_completed,
            production_date, status, planned_timber_cost_kes, gross_timber_issued_kes,
            actual_timber_cost_kes, other_materials_cost_kes, labour_cost_kes, other_expenses_kes,
            offcut_recovered_value_kes, wastage_cost_kes, total_production_cost_kes,
            unit_production_cost_kes, shortage_override_reason, shortage_approved_by,
            responsible_employee, storage_location, notes, created_by, completed_by, completed_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(pb.batch_no),
          localProd,
          localBom,
          String(pb.bom_snapshot_json || '{}'),
          Number(pb.quantity_planned),
          Number(pb.quantity_completed || 0),
          String(pb.production_date),
          String(pb.status || 'IN_PROGRESS'),
          Number(pb.planned_timber_cost_kes || 0),
          Number(pb.gross_timber_issued_kes || 0),
          Number(pb.actual_timber_cost_kes || 0),
          Number(pb.other_materials_cost_kes || 0),
          Number(pb.labour_cost_kes || 0),
          Number(pb.other_expenses_kes || 0),
          Number(pb.offcut_recovered_value_kes || 0),
          Number(pb.wastage_cost_kes || 0),
          Number(pb.total_production_cost_kes || 0),
          Number(pb.unit_production_cost_kes || 0),
          String(pb.shortage_override_reason || ''),
          mapUser(pb.shortage_approved_by),
          String(pb.responsible_employee || ''),
          String(pb.storage_location || 'Finished Showroom'),
          String(pb.notes || ''),
          mapUser(pb.created_by),
          mapUser(pb.completed_by),
          (pb.completed_at as string | null) ?? null,
          String(pb.created_at || nowNairobiISO())
        );
      batchIdMap.set(Number(pb.id), Number(info.lastInsertRowid));
      newBatchIds.add(Number(pb.id));
    }
  }

  for (const pmc of t.production_material_consumption || []) {
    if (!newBatchIds.has(Number(pmc.batch_id))) continue;
    const localBatch = batchIdMap.get(Number(pmc.batch_id));
    if (!localBatch) continue;
    db.prepare(`
      INSERT INTO production_material_consumption (
        batch_id, consumption_type, lot_id, offcut_id, species_id, dimension_id,
        material_name, planned_linear_ft, actual_linear_ft, pieces_used, cut_length_ft,
        unit_cost_kes, total_cost_kes, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      localBatch,
      String(pmc.consumption_type),
      pmc.lot_id != null ? lotIdMap.get(Number(pmc.lot_id)) ?? null : null,
      pmc.offcut_id != null ? offcutIdMap.get(Number(pmc.offcut_id)) ?? null : null,
      pmc.species_id != null ? speciesIdMap.get(Number(pmc.species_id)) ?? null : null,
      pmc.dimension_id != null ? dimIdMap.get(Number(pmc.dimension_id)) ?? null : null,
      String(pmc.material_name || ''),
      Number(pmc.planned_linear_ft || 0),
      Number(pmc.actual_linear_ft || 0),
      Number(pmc.pieces_used || 0),
      Number(pmc.cut_length_ft || 0),
      Number(pmc.unit_cost_kes || 0),
      Number(pmc.total_cost_kes || 0),
      String(pmc.notes || '')
    );
  }

  const fgIdMap = new Map<number, number>();
  for (const fg of t.finished_goods_inventory || []) {
    const localProd = prodIdMap.get(Number(fg.product_id));
    const localBatch = batchIdMap.get(Number(fg.batch_id));
    if (!localProd || !localBatch) continue;
    const existing = db
      .prepare('SELECT id, quantity_sold, quantity_remaining FROM finished_goods_inventory WHERE product_id = ? AND batch_id = ?')
      .get(localProd, localBatch) as
      | { id: number; quantity_sold: number; quantity_remaining: number }
      | undefined;
    if (existing) {
      fgIdMap.set(Number(fg.id), existing.id);
      const nextRem = Math.min(existing.quantity_remaining, Number(fg.quantity_remaining ?? 0));
      const nextSold = Math.max(existing.quantity_sold, Number(fg.quantity_sold ?? 0));
      if (nextRem !== existing.quantity_remaining || nextSold !== existing.quantity_sold) {
        db.prepare('UPDATE finished_goods_inventory SET quantity_sold = ?, quantity_remaining = ? WHERE id = ?').run(
          nextSold,
          nextRem,
          existing.id
        );
      }
    } else {
      const info = db
        .prepare(`
          INSERT INTO finished_goods_inventory (
            product_id, batch_id, batch_no, quantity_manufactured, quantity_sold,
            quantity_remaining, unit_production_cost_kes, storage_location, manufactured_date, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          localProd,
          localBatch,
          String(fg.batch_no),
          Number(fg.quantity_manufactured),
          Number(fg.quantity_sold || 0),
          Number(fg.quantity_remaining),
          Number(fg.unit_production_cost_kes),
          String(fg.storage_location || 'Finished Showroom'),
          String(fg.manufactured_date),
          String(fg.created_at || nowNairobiISO())
        );
      fgIdMap.set(Number(fg.id), Number(info.lastInsertRowid));
    }
  }

  const prodSaleIdMap = new Map<number, number>();
  const newProdSaleIds = new Set<number>();
  for (const ps of t.product_sales || []) {
    const existing = db
      .prepare('SELECT id FROM product_sales WHERE receipt_no = ?')
      .get(String(ps.receipt_no)) as { id: number } | undefined;
    if (existing) {
      prodSaleIdMap.set(Number(ps.id), existing.id);
    } else {
      const custId = ps.customer_id != null ? customerIdMap.get(Number(ps.customer_id)) ?? null : null;
      const info = db
        .prepare(`
          INSERT INTO product_sales (
            receipt_no, customer_id, customer_name_snapshot, sale_date, subtotal_kes,
            discount_kes, total_kes, paid_kes, balance_due_kes, payment_method, payment_status,
            total_cogs_kes, gross_profit_kes, notes, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(ps.receipt_no),
          custId,
          String(ps.customer_name_snapshot || 'Walk-In Customer'),
          String(ps.sale_date),
          Number(ps.subtotal_kes || 0),
          Number(ps.discount_kes || 0),
          Number(ps.total_kes || 0),
          Number(ps.paid_kes || 0),
          Number(ps.balance_due_kes || 0),
          String(ps.payment_method || 'Cash'),
          String(ps.payment_status || 'PAID'),
          Number(ps.total_cogs_kes || 0),
          Number(ps.gross_profit_kes || 0),
          String(ps.notes || ''),
          mapUser(ps.created_by),
          String(ps.created_at || nowNairobiISO())
        );
      prodSaleIdMap.set(Number(ps.id), Number(info.lastInsertRowid));
      newProdSaleIds.add(Number(ps.id));
    }
  }

  for (const psl of t.product_sale_lines || []) {
    if (!newProdSaleIds.has(Number(psl.sale_id))) continue;
    const localSale = prodSaleIdMap.get(Number(psl.sale_id));
    const localFg = fgIdMap.get(Number(psl.finished_goods_id));
    const localProd = prodIdMap.get(Number(psl.product_id));
    if (!localSale || !localFg || !localProd) continue;
    db.prepare(`
      INSERT INTO product_sale_lines (
        sale_id, finished_goods_id, product_id, quantity, unit_selling_price_kes,
        line_total_kes, unit_cost_kes, cogs_kes, gross_profit_kes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      localSale,
      localFg,
      localProd,
      Number(psl.quantity),
      Number(psl.unit_selling_price_kes),
      Number(psl.line_total_kes),
      Number(psl.unit_cost_kes),
      Number(psl.cogs_kes),
      Number(psl.gross_profit_kes)
    );
  }

  // 12. Payments, Expenses, Movements, Conversions, Audit Logs
  for (const pay of t.payments || []) {
    const existing = db.prepare('SELECT id FROM payments WHERE payment_no = ?').get(String(pay.payment_no));
    if (existing) continue;
    const partyId =
      pay.party_type === 'CUSTOMER'
        ? customerIdMap.get(Number(pay.party_id)) ?? Number(pay.party_id)
        : supplierIdMap.get(Number(pay.party_id)) ?? Number(pay.party_id);
    const refType = String(pay.reference_type || '');
    let mappedRefId: number | null = (pay.reference_id as number | null) ?? null;
    if (mappedRefId != null) {
      if (refType === 'PURCHASE') mappedRefId = purchaseIdMap.get(mappedRefId) ?? mappedRefId;
      else if (refType === 'TIMBER_SALE') mappedRefId = saleIdMap.get(mappedRefId) ?? mappedRefId;
      else if (refType === 'PRODUCT_SALE') mappedRefId = prodSaleIdMap.get(mappedRefId) ?? mappedRefId;
    }
    db.prepare(`
      INSERT INTO payments (
        payment_no, direction, party_type, party_id, reference_type, reference_id,
        amount_kes, payment_method, payment_date, notes, recorded_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(pay.payment_no),
      String(pay.direction),
      String(pay.party_type),
      partyId,
      refType,
      mappedRefId,
      Number(pay.amount_kes),
      String(pay.payment_method || 'Cash'),
      String(pay.payment_date),
      String(pay.notes || ''),
      mapUser(pay.recorded_by),
      String(pay.created_at || nowNairobiISO())
    );
  }

  for (const exp of t.expenses || []) {
    const existing = db.prepare('SELECT id FROM expenses WHERE expense_no = ?').get(String(exp.expense_no));
    if (existing) continue;
    db.prepare(`
      INSERT INTO expenses (
        expense_no, category, description, amount_kes, expense_date,
        reference_type, reference_id, payment_method, recorded_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(exp.expense_no),
      String(exp.category),
      String(exp.description),
      Number(exp.amount_kes),
      String(exp.expense_date),
      String(exp.reference_type || ''),
      (exp.reference_id as number | null) ?? null,
      String(exp.payment_method || 'Cash'),
      mapUser(exp.recorded_by),
      String(exp.created_at || nowNairobiISO())
    );
  }

  for (const mv of t.inventory_movements || []) {
    const existing = db.prepare('SELECT id FROM inventory_movements WHERE movement_no = ?').get(String(mv.movement_no));
    if (existing) continue;
    const spId = speciesIdMap.get(Number(mv.species_id));
    const dId = dimIdMap.get(Number(mv.dimension_id));
    if (!spId || !dId) continue;
    db.prepare(`
      INSERT INTO inventory_movements (
        movement_no, movement_type, species_id, dimension_id, lot_id, offcut_id,
        original_length_ft, remaining_length_ft, pieces_delta, linear_ft_delta,
        cost_per_ft_kes, total_value_kes, previous_pieces, resulting_pieces,
        previous_linear_ft, resulting_linear_ft, reference_type, reference_no, notes, user_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(mv.movement_no),
      String(mv.movement_type),
      spId,
      dId,
      mv.lot_id != null ? lotIdMap.get(Number(mv.lot_id)) ?? null : null,
      mv.offcut_id != null ? offcutIdMap.get(Number(mv.offcut_id)) ?? null : null,
      Number(mv.original_length_ft || 0),
      Number(mv.remaining_length_ft || 0),
      Number(mv.pieces_delta || 0),
      Number(mv.linear_ft_delta || 0),
      Number(mv.cost_per_ft_kes || 0),
      Number(mv.total_value_kes || 0),
      Number(mv.previous_pieces || 0),
      Number(mv.resulting_pieces || 0),
      Number(mv.previous_linear_ft || 0),
      Number(mv.resulting_linear_ft || 0),
      String(mv.reference_type || ''),
      String(mv.reference_no || ''),
      String(mv.notes || ''),
      mapUser(mv.user_id),
      String(mv.created_at || nowNairobiISO())
    );
  }

  for (const cv of t.timber_conversions || []) {
    const existing = db.prepare('SELECT id FROM timber_conversions WHERE conversion_no = ?').get(String(cv.conversion_no));
    if (existing) continue;
    const spId = speciesIdMap.get(Number(cv.species_id));
    const srcLot = lotIdMap.get(Number(cv.source_lot_id));
    const tgtLot = lotIdMap.get(Number(cv.target_lot_id));
    const srcDim = dimIdMap.get(Number(cv.source_dimension_id));
    const tgtDim = dimIdMap.get(Number(cv.target_dimension_id));
    if (!spId || !srcLot || !tgtLot || !srcDim || !tgtDim) continue;
    db.prepare(`
      INSERT INTO timber_conversions (
        conversion_no, species_id, source_lot_id, source_dimension_id, source_length_ft,
        source_pieces_used, source_cost_per_ft_kes, source_total_value_kes,
        target_lot_id, target_dimension_id, target_length_ft, target_pieces_produced,
        yield_per_source_piece, target_cost_per_ft_kes, sawing_cost_kes, storage_location,
        notes, converted_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(cv.conversion_no),
      spId,
      srcLot,
      srcDim,
      Number(cv.source_length_ft),
      Number(cv.source_pieces_used),
      Number(cv.source_cost_per_ft_kes),
      Number(cv.source_total_value_kes),
      tgtLot,
      tgtDim,
      Number(cv.target_length_ft),
      Number(cv.target_pieces_produced),
      Number(cv.yield_per_source_piece),
      Number(cv.target_cost_per_ft_kes),
      Number(cv.sawing_cost_kes || 0),
      String(cv.storage_location || 'Main Shed'),
      String(cv.notes || ''),
      mapUser(cv.converted_by),
      String(cv.created_at || nowNairobiISO())
    );
  }

  for (const al of t.audit_logs || []) {
    const existing = db
      .prepare(
        'SELECT id FROM audit_logs WHERE created_at = ? AND username = ? AND action = ? AND entity_type = ? AND entity_id = ?'
      )
      .get(
        String(al.created_at),
        String(al.username),
        String(al.action),
        String(al.entity_type),
        String(al.entity_id || '')
      );
    if (existing) continue;
    db.prepare(`
      INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      mapUser(al.user_id),
      String(al.username || 'system'),
      String(al.action),
      String(al.entity_type),
      String(al.entity_id || ''),
      String(al.details_json || '{}'),
      String(al.created_at || nowNairobiISO())
    );
  }
}

export function applyOrganizationSnapshot(
  db: DatabaseSync,
  snapshot: OrganizationSnapshot,
  mode: 'REPLACE' | 'MERGE'
): void {
  if (!snapshot || !snapshot.tables || !Array.isArray(snapshot.tables.users)) {
    throw new Error('Invalid organisation snapshot payload.');
  }

  if (mode === 'MERGE') {
    runTransaction(db, () => {
      mergeRowsIntoLocal(db, snapshot);
    });
    const fkIssues = db.prepare('PRAGMA foreign_key_check').all() as Array<unknown>;
    if (fkIssues.length > 0) {
      throw new Error('Organisation merge aborted: relational integrity check failed.');
    }
    return;
  }

  // REPLACE mode: exact atomic hydration of all operational tables
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    runTransaction(db, () => {
      for (let i = SNAPSHOT_TABLES.length - 1; i >= 0; i--) {
        db.exec(`DELETE FROM ${SNAPSHOT_TABLES[i]}`);
      }
      for (const table of SNAPSHOT_TABLES) {
        insertRowsExact(db, table, snapshot.tables[table] || []);
      }
      // Update sqlite_sequence for all autoincrement tables
      const hasSeq = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'")
        .get();
      if (hasSeq) {
        for (const table of AUTOINCREMENT_TABLES) {
          const maxRow = db.prepare(`SELECT COALESCE(MAX(id), 0) AS max_id FROM ${table}`).get() as {
            max_id: number;
          };
          db.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(table);
          if (maxRow.max_id > 0) {
            db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(table, maxRow.max_id);
          }
        }
      }
    });
    const fkIssues = db.prepare('PRAGMA foreign_key_check').all() as Array<unknown>;
    if (fkIssues.length > 0) {
      throw new Error('Organisation hydration failed foreign key integrity check.');
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

// ---------- CENTRAL HUB SERVER HANDLERS ----------

function diffDaysYmd(fromYmd: string, toYmd: string): number {
  const [fy, fm, fd] = fromYmd.split('-').map(Number);
  const [ty, tm, td] = toYmd.split('-').map(Number);
  if (!fy || !fm || !fd || !ty || !tm || !td) return 0;
  return Math.floor((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / (24 * 60 * 60 * 1000));
}

function authenticateCentralLicenseRequest(
  db: DatabaseSync,
  input: {
    licenseKey: string;
    installationId: string;
    machineName?: string;
    registerSeat?: boolean;
  }
): CentralVerifyResult {
  const cleanKey = String(input.licenseKey || '').trim();
  const installationId = String(input.installationId || '').trim();
  const machineName = String(input.machineName || 'Workstation').trim().slice(0, 80);
  const now = nowNairobiISO();

  if (!cleanKey) {
    throw new Error('Licence key is required.');
  }
  if (!installationId) {
    throw new Error('Installation ID is required.');
  }

  const publicKeyPem = getVerificationPublicKey(db);
  const payload: LicensePayload = verifyLicenseToken(cleanKey, publicKeyPem);
  const orgId = payload.organizationId || payload.licenseId;
  const maxMachines = Number(payload.maxMachines || (payload.installationId === '*' ? 5 : 1));

  if (payload.installationId !== '*' && payload.installationId !== installationId) {
    return {
      valid: false,
      status: 'INVALID',
      reason: `Licence key is bound to installation ${payload.installationId}, not ${installationId}.`,
      organizationId: orgId,
      organizationName: payload.licenseeName,
      licenseId: payload.licenseId,
      plan: payload.plan,
      maxUsers: payload.maxUsers,
      maxMachines,
      activeMachines: 0,
      currentVersion: 0,
      ownerPublicKeyPem: publicKeyPem,
      checkedAt: now,
    };
  }

  // Ensure central_licenses entry exists or read existing status
  let centralRow = db.prepare('SELECT * FROM central_licenses WHERE license_id = ?').get(payload.licenseId) as
    | {
        license_id: string;
        organization_id: string;
        organization_name: string;
        plan: string;
        max_users: number;
        max_machines: number;
        status: string;
        status_reason: string;
      }
    | undefined;

  const issuedRow = db
    .prepare('SELECT status FROM issued_licenses WHERE license_id = ?')
    .get(payload.licenseId) as { status: string } | undefined;

  if (!centralRow) {
    const initialStatus = issuedRow?.status === 'REVOKED' ? 'REVOKED' : 'ACTIVE';
    const initialReason = initialStatus === 'REVOKED' ? 'Revoked by App Owner' : '';
    db.prepare(`
      INSERT INTO central_licenses (
        license_id, organization_id, organization_name, plan, max_users, max_machines,
        issued_at, expires_at, license_key, status, status_reason, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      payload.licenseId,
      orgId,
      payload.licenseeName,
      payload.plan,
      payload.maxUsers,
      maxMachines,
      payload.issuedAt,
      payload.expiresAt,
      cleanKey,
      initialStatus,
      initialReason,
      now
    );
    centralRow = db.prepare('SELECT * FROM central_licenses WHERE license_id = ?').get(payload.licenseId) as typeof centralRow;
  }

  const snapMeta = db
    .prepare('SELECT version FROM central_org_snapshots WHERE organization_id = ?')
    .get(centralRow!.organization_id) as { version: number } | undefined;
  const currentVersion = Number(snapMeta?.version || 0);

  const activeCountRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM central_machines WHERE license_id = ? AND status = 'ACTIVE'")
    .get(payload.licenseId) as { cnt: number };
  let activeMachines = Number(activeCountRow?.cnt || 0);

  if (issuedRow?.status === 'REVOKED' || centralRow!.status === 'REVOKED') {
    return {
      valid: false,
      status: 'REVOKED',
      reason: centralRow!.status_reason || 'This organisation licence has been revoked by the App Owner.',
      organizationId: centralRow!.organization_id,
      organizationName: centralRow!.organization_name,
      licenseId: payload.licenseId,
      plan: payload.plan,
      maxUsers: payload.maxUsers,
      maxMachines: centralRow!.max_machines,
      activeMachines,
      currentVersion,
      ownerPublicKeyPem: publicKeyPem,
      checkedAt: now,
    };
  }

  if (centralRow!.status === 'SUSPENDED') {
    return {
      valid: false,
      status: 'SUSPENDED',
      reason: centralRow!.status_reason || 'This organisation licence is currently suspended.',
      organizationId: centralRow!.organization_id,
      organizationName: centralRow!.organization_name,
      licenseId: payload.licenseId,
      plan: payload.plan,
      maxUsers: payload.maxUsers,
      maxMachines: centralRow!.max_machines,
      activeMachines,
      currentVersion,
      ownerPublicKeyPem: publicKeyPem,
      checkedAt: now,
    };
  }

  const today = todayNairobi();
  if (payload.expiresAt && diffDaysYmd(today, payload.expiresAt) < 0) {
    return {
      valid: false,
      status: 'EXPIRED',
      reason: `Organisation licence expired on ${payload.expiresAt}.`,
      organizationId: centralRow!.organization_id,
      organizationName: centralRow!.organization_name,
      licenseId: payload.licenseId,
      plan: payload.plan,
      maxUsers: payload.maxUsers,
      maxMachines: centralRow!.max_machines,
      activeMachines,
      currentVersion,
      ownerPublicKeyPem: publicKeyPem,
      checkedAt: now,
    };
  }

  // Machine seat check & registration
  const existingMachine = db
    .prepare('SELECT installation_id, status FROM central_machines WHERE installation_id = ?')
    .get(installationId) as { installation_id: string; status: string } | undefined;

  if (existingMachine) {
    if (existingMachine.status === 'DISABLED') {
      return {
        valid: false,
        status: 'MACHINE_DISABLED',
        reason: 'This computer has been disabled by the App Owner from the organisation licence.',
        organizationId: centralRow!.organization_id,
        organizationName: centralRow!.organization_name,
        licenseId: payload.licenseId,
        plan: payload.plan,
        maxUsers: payload.maxUsers,
        maxMachines: centralRow!.max_machines,
        activeMachines,
        currentVersion,
        ownerPublicKeyPem: publicKeyPem,
        checkedAt: now,
      };
    }
    if (input.registerSeat !== false) {
      db.prepare(`
        UPDATE central_machines
        SET license_id = ?, organization_id = ?, machine_name = COALESCE(NULLIF(?, ''), machine_name), last_seen_at = ?
        WHERE installation_id = ?
      `).run(payload.licenseId, centralRow!.organization_id, machineName, now, installationId);
    }
  } else if (input.registerSeat !== false) {
    if (activeMachines >= centralRow!.max_machines) {
      return {
        valid: false,
        status: 'SEAT_LIMIT',
        reason: `Organisation machine limit (${centralRow!.max_machines}) has been reached. Disable an unused computer or upgrade seats.`,
        organizationId: centralRow!.organization_id,
        organizationName: centralRow!.organization_name,
        licenseId: payload.licenseId,
        plan: payload.plan,
        maxUsers: payload.maxUsers,
        maxMachines: centralRow!.max_machines,
        activeMachines,
        currentVersion,
        ownerPublicKeyPem: publicKeyPem,
        checkedAt: now,
      };
    }
    db.prepare(`
      INSERT INTO central_machines (
        installation_id, license_id, organization_id, machine_name, status, last_seen_at, last_synced_version, created_at
      ) VALUES (?, ?, ?, ?, 'ACTIVE', ?, 0, ?)
    `).run(installationId, payload.licenseId, centralRow!.organization_id, machineName, now, now);
    activeMachines += 1;
  }

  return {
    valid: true,
    status: 'ACTIVE',
    reason: '',
    organizationId: centralRow!.organization_id,
    organizationName: centralRow!.organization_name,
    licenseId: payload.licenseId,
    plan: payload.plan,
    maxUsers: payload.maxUsers,
    maxMachines: centralRow!.max_machines,
    activeMachines,
    currentVersion,
    ownerPublicKeyPem: publicKeyPem,
    checkedAt: now,
  };
}

export function handleCentralVerifyLicense(
  db: DatabaseSync,
  body: { licenseKey?: string; installationId?: string; machineName?: string }
): CentralVerifyResult {
  return authenticateCentralLicenseRequest(db, {
    licenseKey: body.licenseKey || '',
    installationId: body.installationId || '',
    machineName: body.machineName,
    registerSeat: true,
  });
}

export function handleCentralPullSync(
  db: DatabaseSync,
  auth: { licenseKey: string; installationId: string; machineName?: string }
): {
  valid: boolean;
  licenseCheck: CentralVerifyResult;
  organizationId: string;
  currentVersion: number;
  snapshotHash: string;
  updatedAt: string | null;
  snapshot: OrganizationSnapshot | null;
} {
  const check = authenticateCentralLicenseRequest(db, {
    licenseKey: auth.licenseKey,
    installationId: auth.installationId,
    machineName: auth.machineName,
    registerSeat: true,
  });

  if (!check.valid) {
    return {
      valid: false,
      licenseCheck: check,
      organizationId: check.organizationId,
      currentVersion: check.currentVersion,
      snapshotHash: '',
      updatedAt: null,
      snapshot: null,
    };
  }

  const snapRow = db
    .prepare('SELECT * FROM central_org_snapshots WHERE organization_id = ?')
    .get(check.organizationId) as
    | {
        organization_id: string;
        version: number;
        snapshot_json: string;
        snapshot_hash: string;
        updated_at: string;
      }
    | undefined;

  if (!snapRow) {
    return {
      valid: true,
      licenseCheck: check,
      organizationId: check.organizationId,
      currentVersion: 0,
      snapshotHash: '',
      updatedAt: null,
      snapshot: null,
    };
  }

  db.prepare('UPDATE central_machines SET last_synced_version = ? WHERE installation_id = ?').run(
    snapRow.version,
    auth.installationId
  );

  return {
    valid: true,
    licenseCheck: check,
    organizationId: check.organizationId,
    currentVersion: snapRow.version,
    snapshotHash: snapRow.snapshot_hash,
    updatedAt: snapRow.updated_at,
    snapshot: JSON.parse(snapRow.snapshot_json) as OrganizationSnapshot,
  };
}

export function handleCentralPushSync(
  db: DatabaseSync,
  auth: { licenseKey: string; installationId: string; machineName?: string },
  body: { snapshot?: OrganizationSnapshot; baseVersion?: number }
): {
  valid: boolean;
  licenseCheck: CentralVerifyResult;
  version: number;
  snapshotHash: string;
  updatedAt: string;
} {
  const check = authenticateCentralLicenseRequest(db, {
    licenseKey: auth.licenseKey,
    installationId: auth.installationId,
    machineName: auth.machineName,
    registerSeat: true,
  });

  if (!check.valid) {
    return {
      valid: false,
      licenseCheck: check,
      version: check.currentVersion,
      snapshotHash: '',
      updatedAt: check.checkedAt,
    };
  }

  if (!body.snapshot || !body.snapshot.tables || !Array.isArray(body.snapshot.tables.users)) {
    throw new Error('Snapshot payload is missing required operational tables.');
  }

  const now = nowNairobiISO();
  const snapshotJson = JSON.stringify(body.snapshot);
  const snapshotHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(body.snapshot.tables))
    .digest('hex');

  return runTransaction(db, () => {
    const existing = db
      .prepare('SELECT version, snapshot_hash FROM central_org_snapshots WHERE organization_id = ?')
      .get(check.organizationId) as { version: number; snapshot_hash: string } | undefined;

    if (existing && existing.snapshot_hash === snapshotHash) {
      db.prepare('UPDATE central_machines SET last_synced_version = ? WHERE installation_id = ?').run(
        existing.version,
        auth.installationId
      );
      return {
        valid: true,
        licenseCheck: check,
        version: existing.version,
        snapshotHash,
        updatedAt: now,
      };
    }

    const nextVersion = existing ? Number(existing.version) + 1 : 1;
    db.prepare(`
      INSERT INTO central_org_snapshots (
        organization_id, version, snapshot_json, snapshot_hash, updated_by_installation_id, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(organization_id) DO UPDATE SET
        version = excluded.version,
        snapshot_json = excluded.snapshot_json,
        snapshot_hash = excluded.snapshot_hash,
        updated_by_installation_id = excluded.updated_by_installation_id,
        updated_at = excluded.updated_at
    `).run(check.organizationId, nextVersion, snapshotJson, snapshotHash, auth.installationId, now);

    db.prepare('UPDATE central_machines SET last_synced_version = ? WHERE installation_id = ?').run(
      nextVersion,
      auth.installationId
    );

    return {
      valid: true,
      licenseCheck: check,
      version: nextVersion,
      snapshotHash,
      updatedAt: now,
    };
  });
}

// ---------- CLIENT SYNC & ONLINE VERIFICATION ENGINE ----------

let backgroundTimer: NodeJS.Timeout | null = null;
let debouncedSyncTimer: NodeJS.Timeout | null = null;
let syncInFlight = false;

export function markLocalDataDirty(db: DatabaseSync): void {
  ensureSyncRow(db);
  const now = nowNairobiISO();
  db.prepare('UPDATE sync_state SET pending_changes = pending_changes + 1, updated_at = ? WHERE id = 1').run(now);
}

export function scheduleDebouncedBackgroundSync(): void {
  if (debouncedSyncTimer) {
    clearTimeout(debouncedSyncTimer);
  }
  debouncedSyncTimer = setTimeout(() => {
    debouncedSyncTimer = null;
    try {
      const db = getDb();
      const status = getSyncStatus(db);
      if (status.isConfigured && status.centralServerUrl && status.centralServerUrl.startsWith('http')) {
        void syncNowWithCentral(db).catch(() => {
          // Offline or unreachable; keep pending_changes queued cleanly
        });
      }
    } catch {
      // Ignore background errors
    }
  }, 2500);
}

function updateLocalOnlineStatusCache(
  db: DatabaseSync,
  status: string,
  reason: string,
  checkedAt: string
): void {
  if (status === 'ACTIVE') {
    db.prepare(`
      UPDATE license_state
      SET last_online_check_at = ?, online_status = 'ACTIVE', online_status_reason = '',
          is_suspended = 0, suspension_reason = '', updated_at = ?
      WHERE id = 1
    `).run(checkedAt, nowNairobiISO());
  } else {
    db.prepare(`
      UPDATE license_state
      SET last_online_check_at = ?, online_status = ?, online_status_reason = ?,
          is_suspended = ?, suspension_reason = ?, updated_at = ?
      WHERE id = 1
    `).run(checkedAt, status, reason, status === 'REVOKED' ? 0 : 1, reason, nowNairobiISO());
  }
}

export async function verifyWithCentralServer(
  db: DatabaseSync,
  centralUrlOverride?: string
): Promise<{
  reachable: boolean;
  verifyResult: CentralVerifyResult | null;
  licenseStatus: LicenseStatusSummary;
  error?: string;
}> {
  ensureLicenseRow(db);
  ensureSyncRow(db);
  const syncStatus = getSyncStatus(db);
  const targetUrl = centralUrlOverride ? validateCentralSyncUrl(centralUrlOverride) : syncStatus.centralServerUrl;
  const licRow = db.prepare('SELECT installation_id, license_key FROM license_state WHERE id = 1').get() as {
    installation_id: string;
    license_key: string;
  };

  if (!targetUrl || !licRow.license_key) {
    return {
      reachable: false,
      verifyResult: null,
      licenseStatus: getLicenseStatus(db),
      error: !targetUrl ? 'Central Server URL is not configured.' : 'No signed licence key is activated on this computer.',
    };
  }

  try {
    const res = await fetch(`${targetUrl}/api/central/licenses/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseKey: licRow.license_key,
        installationId: licRow.installation_id,
        machineName: syncStatus.machineName,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await parseCentralJsonResponse<CentralVerifyResult & { error?: string }>(
      res,
      '/api/central/licenses/verify'
    );
    if (!res.ok) {
      throw new Error(data.error || `Central verification failed (${res.status})`);
    }
    if (data.ownerPublicKeyPem) {
      pinCentralPublicKeyIfUnset(db, data.ownerPublicKeyPem);
    }
    updateLocalOnlineStatusCache(db, data.status, data.reason || '', data.checkedAt || nowNairobiISO());
    return {
      reachable: true,
      verifyResult: data,
      licenseStatus: getLicenseStatus(db),
    };
  } catch (err) {
    return {
      reachable: false,
      verifyResult: null,
      licenseStatus: getLicenseStatus(db),
      error: (err as Error).message || 'Central licensing server unreachable (continuing offline).',
    };
  }
}

export async function syncNowWithCentral(
  db: DatabaseSync,
  centralUrlOverride?: string
): Promise<{
  ok: boolean;
  offline: boolean;
  action: 'NONE' | 'PUSHED' | 'PULLED' | 'MERGED_AND_PUSHED' | 'LOCKED';
  version: number;
  message: string;
  syncStatus: SyncStatusSummary;
  licenseStatus: LicenseStatusSummary;
}> {
  if (syncInFlight) {
    return {
      ok: true,
      offline: false,
      action: 'NONE',
      version: getSyncStatus(db).lastSyncedVersion,
      message: 'Sync already in progress.',
      syncStatus: getSyncStatus(db),
      licenseStatus: getLicenseStatus(db),
    };
  }

  syncInFlight = true;
  try {
    ensureLicenseRow(db);
    ensureSyncRow(db);
    const currentSync = getSyncStatus(db);
    const targetUrl = centralUrlOverride ? validateCentralSyncUrl(centralUrlOverride) : currentSync.centralServerUrl;
    const licRow = db.prepare('SELECT installation_id, license_key FROM license_state WHERE id = 1').get() as {
      installation_id: string;
      license_key: string;
    };

    if (!targetUrl || !licRow.license_key) {
      throw new Error('Configure both a Central Server URL and an active Organisation Licence Key before syncing.');
    }

    const verify = await verifyWithCentralServer(db, targetUrl);
    if (!verify.reachable || !verify.verifyResult) {
      const now = nowNairobiISO();
      db.prepare(
        "UPDATE sync_state SET last_sync_status = 'OFFLINE', last_sync_error = ?, updated_at = ? WHERE id = 1"
      ).run(verify.error || 'Central server unreachable', now);
      return {
        ok: false,
        offline: true,
        action: 'NONE',
        version: currentSync.lastSyncedVersion,
        message: verify.error || 'Working offline. Changes remain queued for next connection.',
        syncStatus: getSyncStatus(db),
        licenseStatus: verify.licenseStatus,
      };
    }

    if (!verify.verifyResult.valid) {
      const now = nowNairobiISO();
      db.prepare(
        "UPDATE sync_state SET last_sync_status = 'LOCKED', last_sync_error = ?, updated_at = ? WHERE id = 1"
      ).run(verify.verifyResult.reason || verify.verifyResult.status, now);
      return {
        ok: false,
        offline: false,
        action: 'LOCKED',
        version: verify.verifyResult.currentVersion,
        message: verify.verifyResult.reason || 'Licence blocked by Central Server.',
        syncStatus: getSyncStatus(db),
        licenseStatus: verify.licenseStatus,
      };
    }

    const remoteVersion = Number(verify.verifyResult.currentVersion || 0);
    const headers = {
      'Content-Type': 'application/json',
      'X-License-Key': licRow.license_key,
      'X-Installation-Id': licRow.installation_id,
      'X-Machine-Name': currentSync.machineName,
    };

    const pushLocalSnapshot = async () => {
      const { snapshot } = exportOrganizationSnapshot(db);
      const pushRes = await fetch(`${targetUrl}/api/central/sync/push`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ snapshot, baseVersion: currentSync.lastSyncedVersion }),
        signal: AbortSignal.timeout(15000),
      });
      const pushData = await parseCentralJsonResponse<{
        valid?: boolean;
        version?: number;
        licenseCheck?: CentralVerifyResult;
        error?: string;
      }>(pushRes, '/api/central/sync/push');
      if (!pushRes.ok || !pushData.valid) {
        throw new Error(pushData.error || pushData.licenseCheck?.reason || 'Failed to push organisation snapshot.');
      }
      return Number(pushData.version || 0);
    };

    const pullRemoteSnapshot = async () => {
      const pullRes = await fetch(`${targetUrl}/api/central/sync/pull`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(15000),
      });
      const pullData = await parseCentralJsonResponse<{
        valid?: boolean;
        currentVersion: number;
        snapshot: OrganizationSnapshot | null;
        licenseCheck?: CentralVerifyResult;
        error?: string;
      }>(pullRes, '/api/central/sync/pull');
      if (!pullRes.ok || !pullData.valid) {
        throw new Error(pullData.error || pullData.licenseCheck?.reason || 'Failed to pull organisation snapshot.');
      }
      return pullData;
    };

    let action: 'NONE' | 'PUSHED' | 'PULLED' | 'MERGED_AND_PUSHED' = 'NONE';
    let finalVersion = remoteVersion;

    if (remoteVersion > currentSync.lastSyncedVersion) {
      const pulled = await pullRemoteSnapshot();
      if (pulled.snapshot) {
        if (currentSync.pendingChanges > 0) {
          applyOrganizationSnapshot(db, pulled.snapshot, 'MERGE');
          finalVersion = await pushLocalSnapshot();
          action = 'MERGED_AND_PUSHED';
        } else {
          applyOrganizationSnapshot(db, pulled.snapshot, 'REPLACE');
          finalVersion = pulled.currentVersion;
          action = 'PULLED';
        }
      }
    } else if (remoteVersion === 0 || currentSync.pendingChanges > 0) {
      finalVersion = await pushLocalSnapshot();
      action = 'PUSHED';
    }

    const now = nowNairobiISO();
    db.prepare(`
      UPDATE sync_state
      SET central_server_url = ?,
          organization_id = ?,
          last_synced_version = ?,
          pending_changes = 0,
          last_sync_at = ?,
          last_sync_status = 'SYNCED',
          last_sync_error = '',
          updated_at = ?
      WHERE id = 1
    `).run(targetUrl, verify.verifyResult.organizationId, finalVersion, now, now);

    return {
      ok: true,
      offline: false,
      action,
      version: finalVersion,
      message:
        action === 'PULLED'
          ? `Pulled latest organisation data (v${finalVersion}).`
          : action === 'PUSHED'
            ? `Uploaded local updates to central hub (v${finalVersion}).`
            : action === 'MERGED_AND_PUSHED'
              ? `Merged offline edits and synced with central hub (v${finalVersion}).`
              : `Up to date with central hub (v${finalVersion}).`,
      syncStatus: getSyncStatus(db),
      licenseStatus: getLicenseStatus(db),
    };
  } catch (err) {
    const msg = (err as Error).message || 'Sync failed';
    try {
      db.prepare(
        "UPDATE sync_state SET last_sync_status = 'ERROR', last_sync_error = ?, updated_at = ? WHERE id = 1"
      ).run(msg, nowNairobiISO());
    } catch {
      // ignore
    }
    throw err;
  } finally {
    syncInFlight = false;
  }
}

export async function joinOrganizationWithLicense(
  db: DatabaseSync,
  input: {
    centralServerUrl: string;
    licenseKey: string;
    machineName?: string;
  }
) {
  ensureLicenseRow(db);
  ensureSyncRow(db);

  const cleanUrl = validateCentralSyncUrl(input.centralServerUrl);
  const cleanKey = String(input.licenseKey || '').trim();
  const machineName = String(input.machineName || os.hostname() || 'Windows-PC').trim().slice(0, 80);

  if (!cleanUrl) throw new Error('Central Server URL is required.');
  if (!cleanKey) throw new Error('Organisation Licence Key is required.');

  const licRow = db.prepare('SELECT installation_id FROM license_state WHERE id = 1').get() as {
    installation_id: string;
  };

  // 1. Verify licence centrally and claim a machine seat
  const verifyRes = await fetch(`${cleanUrl}/api/central/licenses/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      licenseKey: cleanKey,
      installationId: licRow.installation_id,
      machineName,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const verifyData = await parseCentralJsonResponse<CentralVerifyResult & { error?: string }>(
    verifyRes,
    '/api/central/licenses/verify'
  );
  if (!verifyRes.ok) {
    throw new Error(verifyData.error || `Central verification failed (${verifyRes.status}).`);
  }
  if (!verifyData.valid) {
    throw new Error(verifyData.reason || `Licence rejected by Central Server (${verifyData.status}).`);
  }

  if (verifyData.ownerPublicKeyPem) {
    pinCentralPublicKeyIfUnset(db, verifyData.ownerPublicKeyPem);
  }

  // 2. Pull the latest snapshot (users + branding + inventory + sales)
  const pullRes = await fetch(`${cleanUrl}/api/central/sync/pull`, {
    method: 'GET',
    headers: {
      'X-License-Key': cleanKey,
      'X-Installation-Id': licRow.installation_id,
      'X-Machine-Name': machineName,
    },
    signal: AbortSignal.timeout(20000),
  });
  const pullData = await parseCentralJsonResponse<{
    valid?: boolean;
    currentVersion: number;
    snapshot: OrganizationSnapshot | null;
    licenseCheck?: CentralVerifyResult;
    error?: string;
  }>(pullRes, '/api/central/sync/pull');
  if (!pullRes.ok || !pullData.valid) {
    throw new Error(pullData.error || pullData.licenseCheck?.reason || 'Failed to download organisation data.');
  }

  if (pullData.snapshot) {
    applyOrganizationSnapshot(db, pullData.snapshot, 'REPLACE');
  }

  // 3. Activate licence locally and persist sync config
  const now = nowNairobiISO();
  const licenseStatus = activateLicenseKey(db, { id: null, username: 'system-join' }, cleanKey);
  db.prepare(`
    UPDATE sync_state
    SET central_server_url = ?,
        organization_id = ?,
        machine_name = ?,
        last_synced_version = ?,
        pending_changes = 0,
        last_sync_at = ?,
        last_sync_status = 'SYNCED',
        last_sync_error = '',
        updated_at = ?
    WHERE id = 1
  `).run(cleanUrl, verifyData.organizationId, machineName, Number(pullData.currentVersion || 0), now, now);

  updateLocalOnlineStatusCache(db, verifyData.status, verifyData.reason || '', verifyData.checkedAt || now);

  const authStatus = getAuthStatus(db);
  return {
    joined: true,
    hasSnapshot: Boolean(pullData.snapshot),
    organizationId: verifyData.organizationId,
    organizationName: verifyData.organizationName,
    version: Number(pullData.currentVersion || 0),
    bootstrapped: authStatus.bootstrapped,
    branding: authStatus.branding,
    licenseStatus: getLicenseStatus(db),
    syncStatus: getSyncStatus(db),
    fallbackLicenseStatus: licenseStatus,
  };
}

export function getCloudSyncContext(db: DatabaseSync) {
  ensureLicenseRow(db);
  ensureSyncRow(db);
  const licRow = db.prepare('SELECT * FROM license_state WHERE id = 1').get() as {
    installation_id: string;
    license_key: string;
    license_id: string;
    organization_id: string;
    organization_name: string;
    licensee_name: string;
    plan: string;
    max_users: number;
    max_machines: number;
    issued_at: string | null;
    expires_at: string | null;
  };
  return {
    installationId: licRow.installation_id,
    licenseKey: licRow.license_key || '',
    licenseId: licRow.license_id || '',
    organizationId: licRow.organization_id || '',
    organizationName: licRow.organization_name || licRow.licensee_name || '',
    plan: licRow.plan || 'TRIAL',
    maxUsers: Number(licRow.max_users || 5),
    maxMachines: Number(licRow.max_machines || 1),
    issuedAt: licRow.issued_at || null,
    expiresAt: licRow.expires_at || null,
    ownerPublicKeyPem: getVerificationPublicKey(db),
    syncStatus: getSyncStatus(db),
    licenseStatus: getLicenseStatus(db),
  };
}

export function applyCloudVerifyAndCache(
  db: DatabaseSync,
  input: {
    status: string;
    reason?: string;
    checkedAt?: string;
    ownerPublicKeyPem?: string;
    organizationId?: string;
    machineName?: string;
    licenseKey?: string;
  }
) {
  ensureLicenseRow(db);
  ensureSyncRow(db);
  const now = nowNairobiISO();
  if (input.ownerPublicKeyPem) {
    pinCentralPublicKeyIfUnset(db, input.ownerPublicKeyPem);
  }
  const licRow = db.prepare('SELECT license_key FROM license_state WHERE id = 1').get() as { license_key: string };
  if (input.licenseKey && !licRow.license_key) {
    activateLicenseKey(db, { id: null, username: 'cloud-sync' }, input.licenseKey);
  }
  updateLocalOnlineStatusCache(
    db,
    input.status || 'ACTIVE',
    input.reason || '',
    input.checkedAt || now
  );
  if (input.organizationId || input.machineName) {
    db.prepare(`
      UPDATE sync_state
      SET central_server_url = COALESCE(NULLIF(central_server_url, ''), 'firebase://cloud'),
          organization_id = COALESCE(NULLIF(?, ''), organization_id),
          machine_name = COALESCE(NULLIF(?, ''), machine_name),
          updated_at = ?
      WHERE id = 1
    `).run(input.organizationId || '', input.machineName || '', now);
  }
  if (input.status && input.status !== 'ACTIVE') {
    db.prepare(`
      UPDATE sync_state
      SET last_sync_status = 'LOCKED',
          last_sync_error = ?,
          updated_at = ?
      WHERE id = 1
    `).run(input.reason || input.status, now);
  }
  return {
    syncStatus: getSyncStatus(db),
    licenseStatus: getLicenseStatus(db),
  };
}

export function commitCloudJoinSnapshot(
  db: DatabaseSync,
  input: {
    licenseKey: string;
    ownerPublicKeyPem?: string;
    organizationId: string;
    organizationName: string;
    machineName?: string;
    version: number;
    snapshot?: OrganizationSnapshot | null;
    mode?: 'REPLACE' | 'MERGE';
    checkedAt?: string;
  }
) {
  ensureLicenseRow(db);
  ensureSyncRow(db);
  const now = nowNairobiISO();
  const machineName = String(input.machineName || os.hostname() || 'Windows-PC').trim().slice(0, 80);

  if (input.ownerPublicKeyPem) {
    pinCentralPublicKeyIfUnset(db, input.ownerPublicKeyPem);
  }

  if (input.snapshot && input.snapshot.tables) {
    applyOrganizationSnapshot(db, input.snapshot, input.mode || 'REPLACE');
  }

  activateLicenseKey(db, { id: null, username: 'cloud-join' }, input.licenseKey);

  db.prepare(`
    UPDATE sync_state
    SET central_server_url = 'firebase://cloud',
        organization_id = ?,
        machine_name = ?,
        last_synced_version = ?,
        pending_changes = 0,
        last_sync_at = ?,
        last_sync_status = 'SYNCED',
        last_sync_error = '',
        updated_at = ?
    WHERE id = 1
  `).run(input.organizationId, machineName, Number(input.version || 0), now, now);

  updateLocalOnlineStatusCache(db, 'ACTIVE', '', input.checkedAt || now);

  const authStatus = getAuthStatus(db);
  return {
    joined: true,
    hasSnapshot: Boolean(input.snapshot),
    organizationId: input.organizationId,
    organizationName: input.organizationName,
    version: Number(input.version || 0),
    bootstrapped: authStatus.bootstrapped,
    branding: authStatus.branding,
    licenseStatus: getLicenseStatus(db),
    syncStatus: getSyncStatus(db),
  };
}

export function applyCloudSnapshotFromRemote(
  db: DatabaseSync,
  input: {
    snapshot: OrganizationSnapshot;
    version: number;
    mode: 'REPLACE' | 'MERGE';
    organizationId?: string;
  }
) {
  ensureLicenseRow(db);
  ensureSyncRow(db);
  const now = nowNairobiISO();
  applyOrganizationSnapshot(db, input.snapshot, input.mode);
  if (input.mode === 'REPLACE') {
    db.prepare(`
      UPDATE sync_state
      SET central_server_url = COALESCE(NULLIF(central_server_url, ''), 'firebase://cloud'),
          organization_id = COALESCE(NULLIF(?, ''), organization_id),
          last_synced_version = ?,
          pending_changes = 0,
          last_sync_at = ?,
          last_sync_status = 'SYNCED',
          last_sync_error = '',
          updated_at = ?
      WHERE id = 1
    `).run(input.organizationId || '', Number(input.version || 0), now, now);
  }
  return {
    syncStatus: getSyncStatus(db),
    licenseStatus: getLicenseStatus(db),
    authStatus: getAuthStatus(db),
  };
}

export function markCloudSyncCompleted(
  db: DatabaseSync,
  input: {
    organizationId?: string;
    version: number;
    status?: 'SYNCED' | 'ERROR' | 'OFFLINE' | 'LOCKED';
    error?: string;
  }
) {
  ensureSyncRow(db);
  const now = nowNairobiISO();
  const status = input.status || 'SYNCED';
  if (status === 'SYNCED') {
    db.prepare(`
      UPDATE sync_state
      SET central_server_url = COALESCE(NULLIF(central_server_url, ''), 'firebase://cloud'),
          organization_id = COALESCE(NULLIF(?, ''), organization_id),
          last_synced_version = ?,
          pending_changes = 0,
          last_sync_at = ?,
          last_sync_status = 'SYNCED',
          last_sync_error = '',
          updated_at = ?
      WHERE id = 1
    `).run(input.organizationId || '', Number(input.version || 0), now, now);
  } else {
    db.prepare(`
      UPDATE sync_state
      SET last_sync_status = ?,
          last_sync_error = ?,
          updated_at = ?
      WHERE id = 1
    `).run(status, input.error || '', now);
  }
  return {
    syncStatus: getSyncStatus(db),
    licenseStatus: getLicenseStatus(db),
  };
}

export function startBackgroundSyncLoop(): void {
  if (backgroundTimer) return;
  backgroundTimer = setInterval(() => {
    try {
      const db = getDb();
      const status = getSyncStatus(db);
      if (!status.isConfigured || !status.centralServerUrl || !status.centralServerUrl.startsWith('http')) return;
      void syncNowWithCentral(db).catch(() => {
        // Offline or transient error: retry on next interval
      });
    } catch {
      // ignore
    }
  }, 60 * 1000);
  if (typeof backgroundTimer.unref === 'function') {
    backgroundTimer.unref();
  }
}
