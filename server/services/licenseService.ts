import crypto from 'node:crypto';
import type { NextFunction, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { getDb, runTransaction } from '../db/database.ts';
import { hashPassword, logAudit, verifyPassword, type AuthenticatedRequest } from './authService.ts';
import { generateRefCode, nowNairobiISO, todayNairobi } from '../utils/time.ts';

export type LicensePlan = 'TRIAL' | 'STANDARD' | 'PRO_YARD' | 'ENTERPRISE';

export type LicenseStatusCode =
  | 'ACTIVE'
  | 'TRIAL'
  | 'TRIAL_EXPIRED'
  | 'EXPIRED'
  | 'SUSPENDED'
  | 'REVOKED'
  | 'INVALID';

export interface LicensePayload {
  v: 1;
  licenseId: string;
  installationId: string;
  organizationId?: string;
  licenseeName: string;
  plan: LicensePlan;
  maxUsers: number;
  maxMachines?: number;
  issuedAt: string;
  expiresAt: string | null;
}

export interface LicenseStatusSummary {
  installationId: string;
  status: LicenseStatusCode;
  isOperational: boolean;
  reason: string;
  plan: LicensePlan;
  licenseId: string;
  organizationId: string;
  licenseeName: string;
  maxUsers: number;
  maxMachines: number;
  activeUsers: number;
  issuedAt: string | null;
  expiresAt: string | null;
  daysRemaining: number | null;
  trialStartedAt: string;
  trialDays: number;
  isSuspended: boolean;
  suspensionReason: string;
  lastOnlineCheckAt: string | null;
  onlineStatus: string;
  onlineStatusReason: string;
  activatedAt: string | null;
  hasSignedKey: boolean;
}

export interface OwnerSession {
  token: string;
  ownerEmail: string;
  privateKeyPem: string;
  publicKeyPem: string;
  exp: number;
}

export interface OwnerAuthenticatedRequest extends AuthenticatedRequest {
  ownerSession?: OwnerSession;
}

const ownerSessions = new Map<string, OwnerSession>();

function normalizePem(raw?: string | null): string {
  if (!raw) return '';
  return raw.replace(/\\n/g, '\n').trim();
}

function generateInstallationId(): string {
  const hex = crypto.randomBytes(6).toString('hex').toUpperCase();
  return `HTJ-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
}

function diffDaysYmd(fromYmd: string, toYmd: string): number {
  const [fy, fm, fd] = fromYmd.split('-').map(Number);
  const [ty, tm, td] = toYmd.split('-').map(Number);
  if (!fy || !fm || !fd || !ty || !tm || !td) return 0;
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.floor((toUtc - fromUtc) / (24 * 60 * 60 * 1000));
}

function encryptPrivateKey(privateKeyPem: string, passcode: string): string {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(passcode, salt, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(privateKeyPem, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    ciphertext: ciphertext.toString('base64'),
  });
}

function decryptPrivateKey(encryptedJson: string, passcode: string): string {
  const parsed = JSON.parse(encryptedJson) as {
    salt: string;
    iv: string;
    tag: string;
    ciphertext: string;
  };
  const salt = Buffer.from(parsed.salt, 'hex');
  const key = crypto.scryptSync(passcode, salt, 32);
  const iv = Buffer.from(parsed.iv, 'hex');
  const tag = Buffer.from(parsed.tag, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(Buffer.from(parsed.ciphertext, 'base64')), decipher.final()]);
  return plain.toString('utf8');
}

function generateEd25519Pair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

export function ensureLicenseRow(db: DatabaseSync): void {
  const existing = db.prepare('SELECT id FROM license_state WHERE id = 1').get() as { id: number } | undefined;
  if (existing) return;
  const now = nowNairobiISO();
  const today = todayNairobi();
  const bizRow = db.prepare("SELECT value FROM app_settings WHERE key = 'business_name'").get() as
    | { value: string }
    | undefined;
  db.prepare(`
    INSERT OR IGNORE INTO license_state (
      id, installation_id, trial_started_at, trial_days, license_key, license_id,
      organization_id, organization_name, licensee_name, plan, max_users, max_machines,
      is_suspended, suspension_reason, online_status, online_status_reason, updated_at
    ) VALUES (1, ?, ?, 14, '', '', '', '', ?, 'TRIAL', 5, 1, 0, '', '', '', ?)
  `).run(generateInstallationId(), today, (bizRow?.value || 'Highland Timber & Joinery Ltd').trim(), now);
}

export function getOwnerControlStatus(db: DatabaseSync): {
  ownerClaimed: boolean;
  envKeyConfigured: boolean;
  envPrivateKeyConfigured: boolean;
  canIssueLicenses: boolean;
  ownerEmail: string;
  publicKeyPem: string;
} {
  const envPublic = normalizePem(process.env.LICENSE_PUBLIC_KEY);
  const envPrivate = normalizePem(process.env.LICENSE_PRIVATE_KEY);
  const envMaster = Boolean(process.env.APP_OWNER_MASTER_KEY && process.env.APP_OWNER_MASTER_KEY.trim() !== '');
  const ownerRow = db.prepare('SELECT * FROM owner_licensing WHERE id = 1').get() as
    | {
        owner_email: string;
        owner_passcode_hash: string;
        public_key_pem: string;
        encrypted_private_key: string;
      }
    | undefined;

  // Verify-only customer mode: LICENSE_PUBLIC_KEY without private/master key, OR public key pinned from central hub
  const envPublicKeyOnly = Boolean(envPublic) && !envPrivate && !envMaster;
  const centralPinnedOnly =
    Boolean(ownerRow?.public_key_pem) &&
    ownerRow?.owner_email === 'central-verified' &&
    !ownerRow?.owner_passcode_hash &&
    !ownerRow?.encrypted_private_key &&
    !envPrivate &&
    !envMaster;
  const ownerClaimed = Boolean(ownerRow && (ownerRow.owner_passcode_hash || ownerRow.encrypted_private_key));
  const publicKeyPem = envPublic || ownerRow?.public_key_pem || '';

  return {
    ownerClaimed,
    envKeyConfigured: envMaster,
    envPrivateKeyConfigured: Boolean(envPrivate),
    canIssueLicenses: !envPublicKeyOnly && !centralPinnedOnly,
    ownerEmail: ownerRow?.owner_email || '',
    publicKeyPem,
  };
}

export function getVerificationPublicKey(db: DatabaseSync): string {
  const envPublic = normalizePem(process.env.LICENSE_PUBLIC_KEY);
  if (envPublic) return envPublic;
  const ownerRow = db.prepare('SELECT public_key_pem FROM owner_licensing WHERE id = 1').get() as
    | { public_key_pem: string }
    | undefined;
  return ownerRow?.public_key_pem || '';
}

export function pinCentralPublicKeyIfUnset(db: DatabaseSync, publicKeyPem: string): void {
  const cleanPem = normalizePem(publicKeyPem);
  if (!cleanPem || !cleanPem.includes('BEGIN PUBLIC KEY')) return;
  const existing = getVerificationPublicKey(db);
  if (existing) return;
  const now = nowNairobiISO();
  db.prepare(`
    INSERT INTO owner_licensing (
      id, owner_email, owner_passcode_hash, public_key_pem, encrypted_private_key, claimed_at, updated_at
    ) VALUES (1, 'central-verified', '', ?, '', NULL, ?)
    ON CONFLICT(id) DO UPDATE SET
      public_key_pem = CASE WHEN owner_licensing.public_key_pem = '' THEN excluded.public_key_pem ELSE owner_licensing.public_key_pem END,
      updated_at = excluded.updated_at
  `).run(cleanPem, now);
}

export function signLicensePayload(payload: LicensePayload, privateKeyPem: string): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto.sign(null, Buffer.from(payloadB64, 'utf8'), privateKeyPem).toString('base64url');
  return `HTJ1.${payloadB64}.${sigB64}`;
}

export function verifyLicenseToken(token: string, publicKeyPem: string): LicensePayload {
  if (!publicKeyPem) {
    throw new Error('App Owner public verification key is not configured on this installation.');
  }
  const clean = token.trim();
  const parts = clean.split('.');
  if (parts.length !== 3 || parts[0] !== 'HTJ1') {
    throw new Error('Invalid licence key format.');
  }
  const [, payloadB64, sigB64] = parts;
  let verified = false;
  try {
    verified = crypto.verify(
      null,
      Buffer.from(payloadB64, 'utf8'),
      publicKeyPem,
      Buffer.from(sigB64, 'base64url')
    );
  } catch {
    verified = false;
  }
  if (!verified) {
    throw new Error('Licence signature verification failed. This key was not signed by the App Owner.');
  }

  let parsed: LicensePayload;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as LicensePayload;
  } catch {
    throw new Error('Corrupted licence payload.');
  }

  if (
    parsed.v !== 1 ||
    !parsed.licenseId ||
    !parsed.installationId ||
    !parsed.licenseeName ||
    !parsed.plan ||
    !(Number(parsed.maxUsers) > 0) ||
    !parsed.issuedAt
  ) {
    throw new Error('Licence payload is missing required fields.');
  }
  return parsed;
}

export function getLicenseStatus(db: DatabaseSync): LicenseStatusSummary {
  ensureLicenseRow(db);
  const row = db.prepare('SELECT * FROM license_state WHERE id = 1').get() as {
    installation_id: string;
    trial_started_at: string;
    trial_days: number;
    license_key: string;
    license_id: string;
    organization_id: string;
    organization_name: string;
    licensee_name: string;
    plan: LicensePlan;
    max_users: number;
    max_machines: number;
    issued_at: string | null;
    expires_at: string | null;
    is_suspended: number;
    suspension_reason: string;
    last_online_check_at: string | null;
    online_status: string;
    online_status_reason: string;
    activated_at: string | null;
  };

  const activeUsersRow = db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE is_active = 1').get() as { cnt: number };
  const activeUsers = Number(activeUsersRow?.cnt ?? 0);
  const today = todayNairobi();
  const hasSignedKey = Boolean(row.license_key && row.license_key.trim() !== '');
  const baseOrgId = row.organization_id || '';
  const baseMaxMachines = Number(row.max_machines || 1);
  const onlineMeta = {
    lastOnlineCheckAt: row.last_online_check_at || null,
    onlineStatus: row.online_status || '',
    onlineStatusReason: row.online_status_reason || '',
  };

  if (row.is_suspended === 1) {
    return {
      installationId: row.installation_id,
      status: row.online_status === 'REVOKED' ? 'REVOKED' : 'SUSPENDED',
      isOperational: false,
      reason: row.suspension_reason || 'Licence suspended by the App Owner.',
      plan: row.plan || 'TRIAL',
      licenseId: row.license_id,
      organizationId: baseOrgId,
      licenseeName: row.licensee_name,
      maxUsers: row.max_users,
      maxMachines: baseMaxMachines,
      activeUsers,
      issuedAt: row.issued_at,
      expiresAt: row.expires_at,
      daysRemaining: 0,
      trialStartedAt: row.trial_started_at,
      trialDays: row.trial_days,
      isSuspended: true,
      suspensionReason: row.suspension_reason || 'Suspended by App Owner',
      ...onlineMeta,
      activatedAt: row.activated_at,
      hasSignedKey,
    };
  }

  if (hasSignedKey) {
    const publicKeyPem = getVerificationPublicKey(db);
    try {
      const payload = verifyLicenseToken(row.license_key, publicKeyPem);
      if (payload.installationId !== '*' && payload.installationId !== row.installation_id) {
        throw new Error(`Licence key is bound to installation ${payload.installationId}.`);
      }

      const orgId = payload.organizationId || baseOrgId || payload.licenseId;
      const maxMachines = Number(payload.maxMachines || baseMaxMachines || (payload.installationId === '*' ? 5 : 1));

      // Check local owner revocation registry or central license registry if hosted locally
      const issuedRow = db
        .prepare('SELECT status FROM issued_licenses WHERE license_id = ?')
        .get(payload.licenseId) as { status: string } | undefined;
      const centralRow = db
        .prepare('SELECT status, status_reason FROM central_licenses WHERE license_id = ?')
        .get(payload.licenseId) as { status: string; status_reason: string } | undefined;

      const effectiveOnlineStatus = row.online_status || (centralRow?.status && centralRow.status !== 'ACTIVE' ? centralRow.status : '');
      const effectiveOnlineReason = row.online_status_reason || centralRow?.status_reason || '';

      if ((issuedRow && issuedRow.status === 'REVOKED') || effectiveOnlineStatus === 'REVOKED') {
        return {
          installationId: row.installation_id,
          status: 'REVOKED',
          isOperational: false,
          reason: effectiveOnlineReason || 'This licence key has been revoked by the App Owner.',
          plan: payload.plan,
          licenseId: payload.licenseId,
          organizationId: orgId,
          licenseeName: payload.licenseeName,
          maxUsers: payload.maxUsers,
          maxMachines,
          activeUsers,
          issuedAt: payload.issuedAt,
          expiresAt: payload.expiresAt,
          daysRemaining: 0,
          trialStartedAt: row.trial_started_at,
          trialDays: row.trial_days,
          isSuspended: false,
          suspensionReason: '',
          ...onlineMeta,
          activatedAt: row.activated_at,
          hasSignedKey: true,
        };
      }

      if (
        effectiveOnlineStatus === 'SUSPENDED' ||
        effectiveOnlineStatus === 'MACHINE_DISABLED' ||
        effectiveOnlineStatus === 'SEAT_LIMIT'
      ) {
        return {
          installationId: row.installation_id,
          status: 'SUSPENDED',
          isOperational: false,
          reason: effectiveOnlineReason || 'Licence access suspended by Central Licensing server.',
          plan: payload.plan,
          licenseId: payload.licenseId,
          organizationId: orgId,
          licenseeName: payload.licenseeName,
          maxUsers: payload.maxUsers,
          maxMachines,
          activeUsers,
          issuedAt: payload.issuedAt,
          expiresAt: payload.expiresAt,
          daysRemaining: 0,
          trialStartedAt: row.trial_started_at,
          trialDays: row.trial_days,
          isSuspended: true,
          suspensionReason: effectiveOnlineReason || 'Suspended by Central Licensing',
          ...onlineMeta,
          activatedAt: row.activated_at,
          hasSignedKey: true,
        };
      }

      if (payload.expiresAt) {
        const remaining = diffDaysYmd(today, payload.expiresAt);
        if (remaining < 0) {
          return {
            installationId: row.installation_id,
            status: 'EXPIRED',
            isOperational: false,
            reason: `Licence expired on ${payload.expiresAt}. Contact the App Owner for a renewal key.`,
            plan: payload.plan,
            licenseId: payload.licenseId,
            organizationId: orgId,
            licenseeName: payload.licenseeName,
            maxUsers: payload.maxUsers,
            maxMachines,
            activeUsers,
            issuedAt: payload.issuedAt,
            expiresAt: payload.expiresAt,
            daysRemaining: 0,
            trialStartedAt: row.trial_started_at,
            trialDays: row.trial_days,
            isSuspended: false,
            suspensionReason: '',
            ...onlineMeta,
            activatedAt: row.activated_at,
            hasSignedKey: true,
          };
        }
        return {
          installationId: row.installation_id,
          status: 'ACTIVE',
          isOperational: true,
          reason: '',
          plan: payload.plan,
          licenseId: payload.licenseId,
          organizationId: orgId,
          licenseeName: payload.licenseeName,
          maxUsers: payload.maxUsers,
          maxMachines,
          activeUsers,
          issuedAt: payload.issuedAt,
          expiresAt: payload.expiresAt,
          daysRemaining: remaining,
          trialStartedAt: row.trial_started_at,
          trialDays: row.trial_days,
          isSuspended: false,
          suspensionReason: '',
          ...onlineMeta,
          activatedAt: row.activated_at,
          hasSignedKey: true,
        };
      }

      return {
        installationId: row.installation_id,
        status: 'ACTIVE',
        isOperational: true,
        reason: '',
        plan: payload.plan,
        licenseId: payload.licenseId,
        organizationId: orgId,
        licenseeName: payload.licenseeName,
        maxUsers: payload.maxUsers,
        maxMachines,
        activeUsers,
        issuedAt: payload.issuedAt,
        expiresAt: null,
        daysRemaining: null,
        trialStartedAt: row.trial_started_at,
        trialDays: row.trial_days,
        isSuspended: false,
        suspensionReason: '',
        ...onlineMeta,
        activatedAt: row.activated_at,
        hasSignedKey: true,
      };
    } catch (err) {
      return {
        installationId: row.installation_id,
        status: 'INVALID',
        isOperational: false,
        reason: (err as Error).message,
        plan: row.plan || 'STANDARD',
        licenseId: row.license_id,
        organizationId: baseOrgId,
        licenseeName: row.licensee_name,
        maxUsers: row.max_users,
        maxMachines: baseMaxMachines,
        activeUsers,
        issuedAt: row.issued_at,
        expiresAt: row.expires_at,
        daysRemaining: 0,
        trialStartedAt: row.trial_started_at,
        trialDays: row.trial_days,
        isSuspended: false,
        suspensionReason: '',
        ...onlineMeta,
        activatedAt: row.activated_at,
        hasSignedKey: true,
      };
    }
  }

  // Evaluation trial
  const elapsed = Math.max(0, diffDaysYmd(row.trial_started_at, today));
  const daysRemaining = Math.max(0, row.trial_days - elapsed);
  const trialActive = daysRemaining > 0;

  return {
    installationId: row.installation_id,
    status: trialActive ? 'TRIAL' : 'TRIAL_EXPIRED',
    isOperational: trialActive,
    reason: trialActive
      ? ''
      : `Evaluation trial (${row.trial_days} days) ended. Enter a licence key issued by the App Owner to continue.`,
    plan: 'TRIAL',
    licenseId: '',
    organizationId: baseOrgId,
    licenseeName: row.licensee_name,
    maxUsers: row.max_users,
    maxMachines: baseMaxMachines,
    activeUsers,
    issuedAt: row.trial_started_at,
    expiresAt: null,
    daysRemaining,
    trialStartedAt: row.trial_started_at,
    trialDays: row.trial_days,
    isSuspended: false,
    suspensionReason: '',
    ...onlineMeta,
    activatedAt: null,
    hasSignedKey: false,
  };
}

export function activateLicenseKey(
  db: DatabaseSync,
  actor: { id: number | null; username: string },
  licenseKey: string
): LicenseStatusSummary {
  ensureLicenseRow(db);
  const state = db.prepare('SELECT installation_id FROM license_state WHERE id = 1').get() as {
    installation_id: string;
  };
  const publicKeyPem = getVerificationPublicKey(db);
  const payload = verifyLicenseToken(licenseKey, publicKeyPem);

  if (payload.installationId !== '*' && payload.installationId !== state.installation_id) {
    throw new Error(
      `This licence key is issued for Installation ID ${payload.installationId}, not ${state.installation_id}.`
    );
  }

  const issuedRow = db
    .prepare('SELECT status FROM issued_licenses WHERE license_id = ?')
    .get(payload.licenseId) as { status: string } | undefined;
  if (issuedRow && issuedRow.status === 'REVOKED') {
    throw new Error('This licence key was revoked by the App Owner and cannot be activated.');
  }

  const today = todayNairobi();
  if (payload.expiresAt && diffDaysYmd(today, payload.expiresAt) < 0) {
    throw new Error(`This licence key expired on ${payload.expiresAt}.`);
  }

  const orgId = payload.organizationId || payload.licenseId;
  const maxMachines = Number(payload.maxMachines || (payload.installationId === '*' ? 5 : 1));
  const now = nowNairobiISO();
  db.prepare(`
    UPDATE license_state SET
      license_key = ?,
      license_id = ?,
      organization_id = ?,
      organization_name = ?,
      licensee_name = ?,
      plan = ?,
      max_users = ?,
      max_machines = ?,
      issued_at = ?,
      expires_at = ?,
      is_suspended = 0,
      suspension_reason = '',
      online_status = 'ACTIVE',
      online_status_reason = '',
      activated_by = ?,
      activated_at = ?,
      updated_at = ?
    WHERE id = 1
  `).run(
    licenseKey.trim(),
    payload.licenseId,
    orgId,
    payload.licenseeName,
    payload.licenseeName,
    payload.plan,
    payload.maxUsers,
    maxMachines,
    payload.issuedAt,
    payload.expiresAt,
    actor.id,
    now,
    now
  );

  // Align local sync_state organization_id if sync_state row exists
  db.prepare(`
    UPDATE sync_state SET organization_id = ?, updated_at = ? WHERE id = 1
  `).run(orgId, now);

  logAudit(db, actor, 'ACTIVATE_LICENSE', 'license_state', payload.licenseId, {
    plan: payload.plan,
    organizationId: orgId,
    maxUsers: payload.maxUsers,
    maxMachines,
    expiresAt: payload.expiresAt,
    licenseeName: payload.licenseeName,
  });

  return getLicenseStatus(db);
}

// ---------- APP OWNER AUTHORITY & ISSUANCE ----------

function createOwnerSession(ownerEmail: string, privateKeyPem: string, publicKeyPem: string): OwnerSession {
  const token = crypto.randomBytes(24).toString('hex');
  const session: OwnerSession = {
    token,
    ownerEmail,
    privateKeyPem,
    publicKeyPem,
    exp: Date.now() + 60 * 60 * 1000, // 60 minutes
  };
  ownerSessions.set(token, session);
  return session;
}

export function claimOwnerAuthority(
  db: DatabaseSync,
  actor: { id: number | null; username: string },
  input: { ownerEmail?: string; passcode: string }
): { ownerToken: string; ownerEmail: string; publicKeyPem: string } {
  const ctrl = getOwnerControlStatus(db);
  if (!ctrl.canIssueLicenses) {
    throw new Error('This installation is configured in customer verify-only mode.');
  }
  if (ctrl.envKeyConfigured) {
    throw new Error('Owner authority is managed via APP_OWNER_MASTER_KEY environment configuration.');
  }
  if (ctrl.ownerClaimed) {
    throw new Error('App Owner authority has already been claimed on this server.');
  }

  const passcode = String(input.passcode || '');
  if (passcode.length < 8) {
    throw new Error('App Owner Master Passcode must be at least 8 characters.');
  }
  const ownerEmail = (input.ownerEmail || 'owner@highlandtimber.local').trim();
  const envPrivate = normalizePem(process.env.LICENSE_PRIVATE_KEY);
  const envPublic = normalizePem(process.env.LICENSE_PUBLIC_KEY);
  const pair =
    envPrivate && envPublic
      ? { publicKeyPem: envPublic, privateKeyPem: envPrivate }
      : generateEd25519Pair();

  const passcodeHash = hashPassword(passcode);
  const encryptedPrivate = encryptPrivateKey(pair.privateKeyPem, passcode);
  const now = nowNairobiISO();

  db.prepare(`
    INSERT INTO owner_licensing (
      id, owner_email, owner_passcode_hash, public_key_pem, encrypted_private_key, claimed_at, updated_at
    ) VALUES (1, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      owner_email = excluded.owner_email,
      owner_passcode_hash = excluded.owner_passcode_hash,
      public_key_pem = excluded.public_key_pem,
      encrypted_private_key = excluded.encrypted_private_key,
      claimed_at = excluded.claimed_at,
      updated_at = excluded.updated_at
  `).run(ownerEmail, passcodeHash, pair.publicKeyPem, encryptedPrivate, now, now);

  logAudit(db, actor, 'CLAIM_OWNER_LICENSING', 'owner_licensing', 1, { ownerEmail });
  const session = createOwnerSession(ownerEmail, pair.privateKeyPem, pair.publicKeyPem);
  return { ownerToken: session.token, ownerEmail, publicKeyPem: pair.publicKeyPem };
}

export function loginOwner(
  db: DatabaseSync,
  actor: { id: number | null; username: string },
  input: { passcode: string }
): { ownerToken: string; ownerEmail: string; publicKeyPem: string } {
  const ctrl = getOwnerControlStatus(db);
  if (!ctrl.canIssueLicenses) {
    throw new Error('Owner licence issuance is disabled on verify-only customer builds.');
  }

  const passcode = String(input.passcode || '');
  if (!passcode) throw new Error('App Owner Master Passcode is required.');

  const envMaster = process.env.APP_OWNER_MASTER_KEY?.trim();
  const envPrivate = normalizePem(process.env.LICENSE_PRIVATE_KEY);
  const envPublic = normalizePem(process.env.LICENSE_PUBLIC_KEY);
  const now = nowNairobiISO();

  if (envMaster) {
    const passBuf = Buffer.from(passcode);
    const envBuf = Buffer.from(envMaster);
    if (passBuf.length !== envBuf.length || !crypto.timingSafeEqual(passBuf, envBuf)) {
      throw new Error('Invalid App Owner Master Key.');
    }

    let publicKeyPem = envPublic;
    let privateKeyPem = envPrivate;
    let ownerEmail = ctrl.ownerEmail || 'app-owner';

    if (!privateKeyPem || !publicKeyPem) {
      const existing = db.prepare('SELECT * FROM owner_licensing WHERE id = 1').get() as
        | { public_key_pem: string; encrypted_private_key: string; owner_email: string }
        | undefined;
      if (existing?.encrypted_private_key && existing.public_key_pem) {
        publicKeyPem = existing.public_key_pem;
        privateKeyPem = decryptPrivateKey(existing.encrypted_private_key, envMaster);
        ownerEmail = existing.owner_email || ownerEmail;
      } else {
        const pair = generateEd25519Pair();
        publicKeyPem = pair.publicKeyPem;
        privateKeyPem = pair.privateKeyPem;
        const encryptedPrivate = encryptPrivateKey(privateKeyPem, envMaster);
        db.prepare(`
          INSERT INTO owner_licensing (
            id, owner_email, owner_passcode_hash, public_key_pem, encrypted_private_key, claimed_at, updated_at
          ) VALUES (1, ?, '', ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            public_key_pem = excluded.public_key_pem,
            encrypted_private_key = excluded.encrypted_private_key,
            updated_at = excluded.updated_at
        `).run(ownerEmail, publicKeyPem, encryptedPrivate, now, now);
      }
    }

    logAudit(db, actor, 'OWNER_LOGIN', 'owner_licensing', 1, { method: 'env_master_key' });
    const session = createOwnerSession(ownerEmail, privateKeyPem, publicKeyPem);
    return { ownerToken: session.token, ownerEmail, publicKeyPem };
  }

  const ownerRow = db.prepare('SELECT * FROM owner_licensing WHERE id = 1').get() as
    | {
        owner_email: string;
        owner_passcode_hash: string;
        public_key_pem: string;
        encrypted_private_key: string;
      }
    | undefined;
  if (!ownerRow || !ownerRow.owner_passcode_hash) {
    throw new Error('App Owner authority has not been claimed yet.');
  }
  if (!verifyPassword(passcode, ownerRow.owner_passcode_hash)) {
    throw new Error('Invalid App Owner Master Passcode.');
  }

  const privateKeyPem = envPrivate || decryptPrivateKey(ownerRow.encrypted_private_key, passcode);
  const publicKeyPem = envPublic || ownerRow.public_key_pem;

  logAudit(db, actor, 'OWNER_LOGIN', 'owner_licensing', 1, { method: 'passcode' });
  const session = createOwnerSession(ownerRow.owner_email, privateKeyPem, publicKeyPem);
  return { ownerToken: session.token, ownerEmail: ownerRow.owner_email, publicKeyPem };
}

export function logoutOwnerSession(token: string): void {
  ownerSessions.delete(token);
}

export function getOwnerSession(token: string): OwnerSession | null {
  const session = ownerSessions.get(token);
  if (!session) return null;
  if (Date.now() > session.exp) {
    ownerSessions.delete(token);
    return null;
  }
  return session;
}

export function requireOwnerAuth(req: OwnerAuthenticatedRequest, res: Response, next: NextFunction): void {
  const header = req.headers['x-owner-authorization'];
  const rawHeader = Array.isArray(header) ? header[0] : header;
  if (!rawHeader || !rawHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'App Owner authentication required.' });
    return;
  }
  const token = rawHeader.slice('Bearer '.length).trim();
  const session = getOwnerSession(token);
  if (!session) {
    res.status(401).json({ error: 'App Owner session expired or invalid.' });
    return;
  }
  req.ownerSession = session;
  next();
}

export function listIssuedLicenses(db: DatabaseSync) {
  return db.prepare('SELECT * FROM issued_licenses ORDER BY id DESC LIMIT 200').all();
}

export function issueOwnerLicense(
  db: DatabaseSync,
  ownerSession: OwnerSession,
  actor: { id: number | null; username: string },
  input: {
    installationId: string;
    organizationId?: string;
    licenseeName: string;
    plan: LicensePlan;
    maxUsers: number;
    maxMachines?: number;
    multiMachine?: boolean;
    expiresAt?: string | null;
    notes?: string;
    applyImmediately?: boolean;
  }
) {
  const multiMachine = Boolean(input.multiMachine) || (input.installationId || '').trim() === '*';
  const installationId = multiMachine ? '*' : (input.installationId || '').trim();
  const licenseeName = (input.licenseeName || '').trim();
  const maxUsers = Math.round(Number(input.maxUsers));
  const maxMachines = Math.round(Number(input.maxMachines ?? (multiMachine ? 5 : 1)));
  const allowedPlans: LicensePlan[] = ['TRIAL', 'STANDARD', 'PRO_YARD', 'ENTERPRISE'];
  if (!allowedPlans.includes(input.plan)) {
    throw new Error('Invalid licence plan.');
  }
  if (!installationId) throw new Error('Target Installation ID (or * for organisation multi-machine) is required.');
  if (licenseeName.length < 2) throw new Error('Licensee business name is required.');
  if (!(maxUsers > 0 && maxUsers <= 1000)) throw new Error('Max users must be between 1 and 1000.');
  if (!(maxMachines > 0 && maxMachines <= 500)) throw new Error('Max machines must be between 1 and 500.');

  const expiresAt = input.expiresAt && input.expiresAt.trim() !== '' ? input.expiresAt.trim() : null;
  if (expiresAt && !/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) {
    throw new Error('Expiry date must be YYYY-MM-DD or blank for perpetual.');
  }

  const licenseId = generateRefCode('LIC');
  const organizationId = (input.organizationId || '').trim() || generateRefCode('ORG');
  const issuedAt = todayNairobi();
  const now = nowNairobiISO();
  const payload: LicensePayload = {
    v: 1,
    licenseId,
    installationId,
    organizationId,
    licenseeName,
    plan: input.plan,
    maxUsers,
    maxMachines,
    issuedAt,
    expiresAt,
  };
  const licenseKey = signLicensePayload(payload, ownerSession.privateKeyPem);

  return runTransaction(db, () => {
    db.prepare(`
      INSERT INTO issued_licenses (
        license_id, installation_id, organization_id, licensee_name, plan, max_users, max_machines,
        issued_at, expires_at, license_key, status, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
    `).run(
      licenseId,
      installationId,
      organizationId,
      licenseeName,
      input.plan,
      maxUsers,
      maxMachines,
      issuedAt,
      expiresAt,
      licenseKey,
      (input.notes || '').trim(),
      now
    );

    db.prepare(`
      INSERT INTO central_licenses (
        license_id, organization_id, organization_name, plan, max_users, max_machines,
        issued_at, expires_at, license_key, status, status_reason, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', '', ?)
      ON CONFLICT(license_id) DO UPDATE SET
        organization_id = excluded.organization_id,
        organization_name = excluded.organization_name,
        plan = excluded.plan,
        max_users = excluded.max_users,
        max_machines = excluded.max_machines,
        expires_at = excluded.expires_at,
        license_key = excluded.license_key,
        updated_at = excluded.updated_at
    `).run(
      licenseId,
      organizationId,
      licenseeName,
      input.plan,
      maxUsers,
      maxMachines,
      issuedAt,
      expiresAt,
      licenseKey,
      now
    );

    logAudit(db, actor, 'OWNER_ISSUE_LICENSE', 'issued_licenses', licenseId, {
      installationId,
      organizationId,
      licenseeName,
      plan: input.plan,
      maxUsers,
      maxMachines,
      expiresAt,
    });

    ensureLicenseRow(db);
    const localState = db.prepare('SELECT installation_id FROM license_state WHERE id = 1').get() as {
      installation_id: string;
    };
    let appliedStatus: LicenseStatusSummary | null = null;
    if (input.applyImmediately && (installationId === '*' || installationId === localState.installation_id)) {
      appliedStatus = activateLicenseKey(db, actor, licenseKey);
    }

    const record = db.prepare('SELECT * FROM issued_licenses WHERE license_id = ?').get(licenseId);
    return { license: record, licenseKey, organizationId, appliedStatus };
  });
}

export function revokeOwnerLicense(
  db: DatabaseSync,
  actor: { id: number | null; username: string },
  licenseId: string,
  reason = 'Revoked by App Owner'
) {
  const cleanReason = reason.trim() || 'Revoked by App Owner';
  const row = db.prepare('SELECT * FROM issued_licenses WHERE license_id = ?').get(licenseId) as
    | { license_id: string }
    | undefined;
  const centralRow = db.prepare('SELECT * FROM central_licenses WHERE license_id = ?').get(licenseId) as
    | { license_id: string }
    | undefined;
  if (!row && !centralRow) throw new Error('Issued licence not found.');

  const now = nowNairobiISO();
  db.prepare("UPDATE issued_licenses SET status = 'REVOKED' WHERE license_id = ?").run(licenseId);
  db.prepare("UPDATE central_licenses SET status = 'REVOKED', status_reason = ?, updated_at = ? WHERE license_id = ?").run(
    cleanReason,
    now,
    licenseId
  );

  const active = db.prepare('SELECT license_id FROM license_state WHERE id = 1').get() as
    | { license_id: string }
    | undefined;
  if (active && active.license_id === licenseId) {
    db.prepare(
      "UPDATE license_state SET is_suspended = 1, suspension_reason = ?, online_status = 'REVOKED', online_status_reason = ?, updated_at = ? WHERE id = 1"
    ).run(cleanReason, cleanReason, now);
  }

  logAudit(db, actor, 'OWNER_REVOKE_LICENSE', 'issued_licenses', licenseId, { reason: cleanReason });
  return { ok: true, licenseStatus: getLicenseStatus(db) };
}

export function setCentralLicenseSuspension(
  db: DatabaseSync,
  actor: { id: number | null; username: string },
  licenseId: string,
  input: { suspended: boolean; reason?: string }
) {
  const row = db.prepare('SELECT * FROM central_licenses WHERE license_id = ?').get(licenseId) as
    | { license_id: string; status: string }
    | undefined;
  if (!row) throw new Error('Central licence record not found.');
  if (row.status === 'REVOKED') throw new Error('Revoked licences cannot be reinstated; issue a new licence key.');

  const now = nowNairobiISO();
  const nextStatus = input.suspended ? 'SUSPENDED' : 'ACTIVE';
  const cleanReason = input.suspended ? (input.reason || 'Suspended centrally by App Owner').trim() : '';

  db.prepare('UPDATE central_licenses SET status = ?, status_reason = ?, updated_at = ? WHERE license_id = ?').run(
    nextStatus,
    cleanReason,
    now,
    licenseId
  );

  const active = db.prepare('SELECT license_id FROM license_state WHERE id = 1').get() as
    | { license_id: string }
    | undefined;
  if (active && active.license_id === licenseId) {
    db.prepare(
      'UPDATE license_state SET is_suspended = ?, suspension_reason = ?, online_status = ?, online_status_reason = ?, updated_at = ? WHERE id = 1'
    ).run(input.suspended ? 1 : 0, cleanReason, nextStatus, cleanReason, now);
  }

  logAudit(db, actor, input.suspended ? 'CENTRAL_SUSPEND_LICENSE' : 'CENTRAL_REINSTATE_LICENSE', 'central_licenses', licenseId, {
    reason: cleanReason,
  });
  return { ok: true, status: nextStatus };
}

export function toggleCentralMachineStatus(
  db: DatabaseSync,
  actor: { id: number | null; username: string },
  installationId: string,
  status: 'ACTIVE' | 'DISABLED'
) {
  const row = db.prepare('SELECT * FROM central_machines WHERE installation_id = ?').get(installationId) as
    | { installation_id: string }
    | undefined;
  if (!row) throw new Error('Registered machine seat not found.');
  db.prepare('UPDATE central_machines SET status = ? WHERE installation_id = ?').run(status, installationId);
  logAudit(db, actor, 'CENTRAL_MACHINE_STATUS', 'central_machines', installationId, { status });
  return { ok: true, installationId, status };
}

export function listCentralFleet(db: DatabaseSync) {
  const licenses = db
    .prepare(`
      SELECT
        cl.*,
        COALESCE((SELECT COUNT(*) FROM central_machines cm WHERE cm.license_id = cl.license_id AND cm.status = 'ACTIVE'), 0) AS active_machines,
        COALESCE((SELECT version FROM central_org_snapshots cos WHERE cos.organization_id = cl.organization_id), 0) AS sync_version,
        (SELECT updated_at FROM central_org_snapshots cos WHERE cos.organization_id = cl.organization_id) AS last_snapshot_at
      FROM central_licenses cl
      ORDER BY cl.updated_at DESC
    `)
    .all();

  const machines = db
    .prepare(`
      SELECT cm.*, cl.organization_name, cl.plan
      FROM central_machines cm
      LEFT JOIN central_licenses cl ON cl.license_id = cm.license_id
      ORDER BY cm.last_seen_at DESC
    `)
    .all();

  return { licenses, machines };
}

export function setInstallationSuspension(
  db: DatabaseSync,
  actor: { id: number | null; username: string },
  input: { suspended: boolean; reason?: string }
) {
  ensureLicenseRow(db);
  const now = nowNairobiISO();
  const reason = input.suspended ? (input.reason || 'Suspended by App Owner').trim() : '';
  db.prepare('UPDATE license_state SET is_suspended = ?, suspension_reason = ?, updated_at = ? WHERE id = 1').run(
    input.suspended ? 1 : 0,
    reason,
    now
  );
  logAudit(db, actor, input.suspended ? 'OWNER_SUSPEND_APP' : 'OWNER_REINSTATE_APP', 'license_state', 1, { reason });
  return getLicenseStatus(db);
}

export function requireActiveLicense(_req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const status = getLicenseStatus(getDb());
  if (!status.isOperational) {
    res.status(402).json({
      error: status.reason || 'An active App Owner licence is required to perform operational changes.',
      code: 'LICENSE_REQUIRED',
      licenseStatus: status.status,
    });
    return;
  }
  next();
}
