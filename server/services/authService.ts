import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { getDb } from '../db/database.ts';
import { nowNairobiISO } from '../utils/time.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  return process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim() !== ''
    ? process.env.SESSION_SECRET.trim()
    : EPHEMERAL_SECRET;
}

export interface AuthUser {
  id: number;
  username: string;
  fullName: string;
  email: string;
  roleId: number;
  roleName: string;
  permissions: string[];
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function signToken(payload: { userId: number; username: string; exp: number }): string {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyToken(token: string): { userId: number; username: string; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(data).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed.userId || !parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function loadUserWithPermissions(db: DatabaseSync, userId: number): AuthUser | null {
  const row = db.prepare(`
    SELECT u.id, u.username, u.full_name, u.email, u.role_id, u.is_active, r.name AS role_name
    FROM users u
    JOIN roles r ON r.id = u.role_id
    WHERE u.id = ?
  `).get(userId) as
    | {
        id: number;
        username: string;
        full_name: string;
        email: string;
        role_id: number;
        is_active: number;
        role_name: string;
      }
    | undefined;

  if (!row || row.is_active !== 1) return null;

  const permRows = db
    .prepare('SELECT permission_code FROM role_permissions WHERE role_id = ?')
    .all(row.role_id) as Array<{ permission_code: string }>;

  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    email: row.email,
    roleId: row.role_id,
    roleName: row.role_name,
    permissions: permRows.map((p) => p.permission_code),
  };
}

export function logAudit(
  db: DatabaseSync,
  user: { id: number | null; username: string } | null,
  action: string,
  entityType: string,
  entityId: string | number,
  details: Record<string, unknown> = {}
): void {
  db.prepare(`
    INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    user?.id ?? null,
    user?.username ?? 'system',
    action,
    entityType,
    String(entityId),
    JSON.stringify(details),
    nowNairobiISO()
  );
}

export function getAuthStatus(db: DatabaseSync): {
  bootstrapped: boolean;
  envPasscodeConfigured: boolean;
  branding: {
    businessName: string;
    businessLogo: string;
  };
} {
  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
  const envPass = Boolean(process.env.ADMIN_BOOT_PASSCODE && process.env.ADMIN_BOOT_PASSCODE.trim() !== '');
  const brandRows = db
    .prepare("SELECT key, value FROM app_settings WHERE key IN ('business_name', 'business_logo')")
    .all() as Array<{ key: string; value: string }>;
  const brandMap = Object.fromEntries(brandRows.map((r) => [r.key, r.value]));
  return {
    bootstrapped: countRow.cnt > 0,
    envPasscodeConfigured: envPass,
    branding: {
      businessName: (brandMap.business_name || 'Highland Timber & Joinery Ltd').trim(),
      businessLogo: brandMap.business_logo || '',
    },
  };
}

export function bootstrapFirstAdmin(
  db: DatabaseSync,
  input: {
    username: string;
    fullName: string;
    email?: string;
    password: string;
    businessName?: string;
    businessLocation?: string;
    businessPhone?: string;
  }
): { token: string; user: AuthUser } {
  const username = input.username.trim().toLowerCase();
  const fullName = input.fullName.trim();
  const email = (input.email ?? '').trim();
  const password = input.password;
  const businessName = (input.businessName ?? '').trim();
  const businessLocation = (input.businessLocation ?? '').trim();
  const businessPhone = (input.businessPhone ?? '').trim();

  if (username.length < 3) throw new Error('Username must be at least 3 characters.');
  if (fullName.length < 2) throw new Error('Full name is required.');
  if (password.length < 6) throw new Error('Password must be at least 6 characters.');

  const status = getAuthStatus(db);
  if (status.bootstrapped) {
    throw new Error('System administrator account has already been claimed.');
  }

  const adminRole = db.prepare("SELECT id FROM roles WHERE name = 'Admin'").get() as { id: number } | undefined;
  if (!adminRole) throw new Error('Admin role not initialized.');

  const now = nowNairobiISO();
  const passwordHash = hashPassword(password);

  db.exec('BEGIN IMMEDIATE');
  let userId = 0;
  try {
    const info = db
      .prepare(`
        INSERT INTO users (username, full_name, email, role_id, password_hash, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 1, ?, ?)
      `)
      .run(username, fullName, email, adminRole.id, passwordHash, now, now);

    userId = Number(info.lastInsertRowid);

    const upsertSetting = db.prepare(`
      INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `);
    if (businessName) upsertSetting.run('business_name', businessName, now);
    if (businessLocation) upsertSetting.run('business_location', businessLocation, now);
    if (businessPhone) upsertSetting.run('business_phone', businessPhone, now);

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // already rolled back
    }
    throw err;
  }

  const user = loadUserWithPermissions(db, userId)!;
  logAudit(db, { id: user.id, username: user.username }, 'ADMIN_BOOTSTRAP', 'user', user.id, {
    role: 'Admin',
    businessName: businessName || undefined,
  });

  const token = signToken({
    userId: user.id,
    username: user.username,
    exp: Date.now() + 12 * 60 * 60 * 1000,
  });

  return { token, user };
}

export function loginUser(
  db: DatabaseSync,
  input: { username: string; password: string }
): { token: string; user: AuthUser } {
  const username = input.username.trim().toLowerCase();
  const password = input.password;
  if (!username || !password) {
    throw new Error('Username and password are required.');
  }

  const envPasscode = process.env.ADMIN_BOOT_PASSCODE?.trim();
  const row = db
    .prepare('SELECT id, username, password_hash, is_active FROM users WHERE LOWER(username) = ? OR LOWER(email) = ?')
    .get(username, username) as
    | { id: number; username: string; password_hash: string; is_active: number }
    | undefined;

  // Support env ADMIN_BOOT_PASSCODE override for admin account if configured
  if (envPasscode && (username === 'admin' || row?.username === 'admin')) {
    const passBuf = Buffer.from(password);
    const envBuf = Buffer.from(envPasscode);
    if (passBuf.length === envBuf.length && crypto.timingSafeEqual(passBuf, envBuf)) {
      if (!row) {
        return bootstrapFirstAdmin(db, {
          username: 'admin',
          fullName: 'System Administrator',
          email: '',
          password: envPasscode,
        });
      }
      if (row.is_active !== 1) throw new Error('Account is deactivated.');
      const user = loadUserWithPermissions(db, row.id)!;
      logAudit(db, { id: user.id, username: user.username }, 'USER_LOGIN', 'user', user.id, { method: 'env_passcode' });
      const token = signToken({ userId: user.id, username: user.username, exp: Date.now() + 12 * 60 * 60 * 1000 });
      return { token, user };
    }
  }

  if (!row) {
    throw new Error('Invalid username or password.');
  }
  if (row.is_active !== 1) {
    throw new Error('User account is deactivated. Contact an administrator.');
  }
  if (!verifyPassword(password, row.password_hash)) {
    throw new Error('Invalid username or password.');
  }

  const user = loadUserWithPermissions(db, row.id);
  if (!user) throw new Error('Account could not be loaded.');

  logAudit(db, { id: user.id, username: user.username }, 'USER_LOGIN', 'user', user.id, {});
  const token = signToken({
    userId: user.id,
    username: user.username,
    exp: Date.now() + 12 * 60 * 60 * 1000,
  });
  return { token, user };
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Session expired or invalid token.' });
    return;
  }
  const db = getDb();
  const user = loadUserWithPermissions(db, payload.userId);
  if (!user) {
    res.status(401).json({ error: 'User account inactive or unavailable.' });
    return;
  }
  req.user = user;
  next();
}

export function requirePermission(permissionCode: string) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!req.user.permissions.includes(permissionCode)) {
      res.status(403).json({ error: `Permission denied: requires ${permissionCode}` });
      return;
    }
    next();
  };
}
