import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
} from 'firebase/firestore';
import { apiFetch } from './api.ts';
import { auth, db, handleFirestoreError, OperationType, signInWithGoogleCloud } from './firebase.ts';
import type {
  CentralLicenseRecord,
  CentralMachineRecord,
  LicensePlan,
  LicenseStatusSummary,
  SyncStatusSummary,
} from '../types/erp.ts';

const CHUNK_SIZE = 420_000;
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{2,128}$/;

export interface DecodedLicenseToken {
  v: number;
  licenseId: string;
  installationId: string;
  organizationId: string;
  licenseeName: string;
  plan: LicensePlan;
  maxUsers: number;
  maxMachines: number;
  issuedAt: string;
  expiresAt: string | null;
}

export interface CloudSyncContext {
  installationId: string;
  licenseKey: string;
  licenseId: string;
  organizationId: string;
  organizationName: string;
  plan: LicensePlan;
  maxUsers: number;
  maxMachines: number;
  issuedAt: string | null;
  expiresAt: string | null;
  ownerPublicKeyPem: string;
  syncStatus: SyncStatusSummary;
  licenseStatus: LicenseStatusSummary;
}

function decodeBase64UrlUtf8(b64Url: string): string {
  const padded = b64Url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64Url.length + 3) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function parseLicenseTokenPayload(licenseKey: string): DecodedLicenseToken {
  const clean = String(licenseKey || '').trim();
  const parts = clean.split('.');
  if (parts.length !== 3 || parts[0] !== 'HTJ1') {
    throw new Error('Invalid licence key format. Expected an HTJ1.... organisation licence key.');
  }
  let parsed: Partial<DecodedLicenseToken>;
  try {
    parsed = JSON.parse(decodeBase64UrlUtf8(parts[1])) as Partial<DecodedLicenseToken>;
  } catch {
    throw new Error('Corrupted licence key payload.');
  }
  const licenseId = String(parsed.licenseId || '').trim();
  const organizationId = String(parsed.organizationId || licenseId).trim();
  if (!SAFE_ID_REGEX.test(licenseId) || !SAFE_ID_REGEX.test(organizationId)) {
    throw new Error('Licence key contains an invalid licence or organisation identifier.');
  }
  if (!parsed.licenseeName || !parsed.plan || !(Number(parsed.maxUsers) > 0)) {
    throw new Error('Licence key payload is missing required fields.');
  }
  return {
    v: Number(parsed.v || 1),
    licenseId,
    installationId: String(parsed.installationId || '*'),
    organizationId,
    licenseeName: String(parsed.licenseeName).slice(0, 150),
    plan: parsed.plan,
    maxUsers: Math.min(1000, Math.max(1, Math.round(Number(parsed.maxUsers)))),
    maxMachines: Math.min(
      500,
      Math.max(1, Math.round(Number(parsed.maxMachines || (parsed.installationId === '*' ? 5 : 1))))
    ),
    issuedAt: String(parsed.issuedAt || ''),
    expiresAt: parsed.expiresAt ? String(parsed.expiresAt).slice(0, 32) : null,
  };
}

export function splitSnapshotToChunks(snapshotJson: string): string[] {
  if (!snapshotJson) return ['{}'];
  const chunks: string[] = [];
  for (let i = 0; i < snapshotJson.length; i += CHUNK_SIZE) {
    chunks.push(snapshotJson.slice(i, i + CHUNK_SIZE));
  }
  return chunks.length > 0 ? chunks : ['{}'];
}

export function reassembleSnapshotFromChunks(chunks: string[]): Record<string, unknown> {
  const joined = chunks.join('');
  return JSON.parse(joined) as Record<string, unknown>;
}

async function ensureSignedInUser() {
  if (auth.currentUser && auth.currentUser.emailVerified) {
    return auth.currentUser;
  }
  return signInWithGoogleCloud();
}

function isExpiredYmd(expiresAt: string | null | undefined): boolean {
  if (!expiresAt) return false;
  const today = new Date().toISOString().slice(0, 10);
  return expiresAt < today;
}

export async function publishLicenseOrgToCloud(input: {
  licenseKey: string;
  ownerPublicKeyPem: string;
  installationId?: string;
  machineName?: string;
  registerCurrentMachine?: boolean;
}): Promise<{ organizationId: string }> {
  const user = await ensureSignedInUser();
  const decoded = parseLicenseTokenPayload(input.licenseKey);
  const orgId = decoded.organizationId;
  const orgPath = `organizations/${orgId}`;

  try {
    const orgRef = doc(db, 'organizations', orgId);
    const existingSnap = await getDoc(orgRef);
    if (!existingSnap.exists()) {
      const batch = writeBatch(db);
      const registerMachine = Boolean(input.registerCurrentMachine && input.installationId);
      const instId = (input.installationId || 'OWNER_CONSOLE').slice(0, 64);

      batch.set(orgRef, {
        organizationId: orgId,
        ownerUid: user.uid,
        licenseId: decoded.licenseId,
        licenseKey: input.licenseKey.trim().slice(0, 2500),
        ownerPublicKeyPem: String(input.ownerPublicKeyPem || '').slice(0, 1000),
        organizationName: decoded.licenseeName.slice(0, 150),
        plan: decoded.plan,
        maxUsers: decoded.maxUsers,
        maxMachines: decoded.maxMachines,
        expiresAt: decoded.expiresAt || '',
        status: 'ACTIVE',
        statusReason: '',
        snapshotVersion: 0,
        snapshotHash: '',
        chunkCount: 0,
        activeMachineCount: registerMachine ? 1 : 0,
        updatedByUid: user.uid,
        updatedByInstallationId: instId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const memberRef = doc(db, 'organizations', orgId, 'members', user.uid);
      batch.set(memberRef, {
        uid: user.uid,
        organizationId: orgId,
        role: 'OWNER',
        licenseProof: input.licenseKey.trim().slice(0, 2500),
        installationId: instId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (registerMachine && input.installationId && SAFE_ID_REGEX.test(input.installationId)) {
        const machineRef = doc(db, 'organizations', orgId, 'machines', input.installationId);
        batch.set(machineRef, {
          installationId: input.installationId,
          organizationId: orgId,
          orgOwnerUid: user.uid,
          registeredByUid: user.uid,
          licenseId: decoded.licenseId,
          machineName: String(input.machineName || 'Primary PC').trim().slice(0, 100) || 'Primary PC',
          status: 'ACTIVE',
          lastSyncedVersion: 0,
          lastSeenAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      await batch.commit();
    }
    return { organizationId: orgId };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, orgPath);
  }
}

async function ensureMembershipAndVerifyOrg(params: {
  orgId: string;
  licenseKey: string;
  installationId: string;
  machineName: string;
}): Promise<{ orgData: DocumentData; machineLastSynced: number }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Sign in with Google Cloud Sync first.');
  }
  const { orgId, licenseKey, installationId, machineName } = params;
  if (!SAFE_ID_REGEX.test(installationId)) {
    throw new Error('Invalid local Installation ID.');
  }

  const memberPath = `organizations/${orgId}/members/${user.uid}`;
  const memberRef = doc(db, 'organizations', orgId, 'members', user.uid);
  try {
    const memberSnap = await getDoc(memberRef);
    if (!memberSnap.exists()) {
      await setDoc(memberRef, {
        uid: user.uid,
        organizationId: orgId,
        role: 'MEMBER',
        licenseProof: licenseKey.trim().slice(0, 2500),
        installationId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, memberPath);
  }

  const orgPath = `organizations/${orgId}`;
  const orgRef = doc(db, 'organizations', orgId);
  let orgSnap;
  try {
    orgSnap = await getDoc(orgRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, orgPath);
  }
  if (!orgSnap.exists()) {
    throw new Error(
      'Organisation licence has not been published to Cloud Sync yet. Sync from the primary PC or Owner Console first.'
    );
  }
  const orgData = orgSnap.data();

  if (orgData.status === 'REVOKED') {
    throw new Error(orgData.statusReason || 'This organisation licence has been revoked by the App Owner.');
  }
  if (orgData.status === 'SUSPENDED') {
    throw new Error(orgData.statusReason || 'This organisation licence is currently suspended.');
  }
  if (isExpiredYmd(orgData.expiresAt)) {
    throw new Error(`Organisation licence expired on ${orgData.expiresAt}.`);
  }

  const machinePath = `organizations/${orgId}/machines/${installationId}`;
  const machineRef = doc(db, 'organizations', orgId, 'machines', installationId);
  let machineSnap;
  try {
    machineSnap = await getDoc(machineRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, machinePath);
  }

  let machineLastSynced = 0;
  if (machineSnap.exists()) {
    const mData = machineSnap.data();
    if (mData.status === 'DISABLED') {
      throw new Error('This computer has been disabled by the App Owner from the organisation licence.');
    }
    machineLastSynced = Number(mData.lastSyncedVersion || 0);
    try {
      await updateDoc(machineRef, {
        machineName: machineName.slice(0, 100) || 'Workstation',
        lastSeenAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal heartbeat failure
    }
  } else {
    const activeCount = Number(orgData.activeMachineCount || 0);
    const maxMachines = Number(orgData.maxMachines || 1);
    if (activeCount >= maxMachines) {
      throw new Error(
        `Organisation machine limit (${maxMachines}) has been reached. Disable an unused computer in the Owner Console.`
      );
    }
    try {
      const batch = writeBatch(db);
      batch.set(machineRef, {
        installationId,
        organizationId: orgId,
        orgOwnerUid: String(orgData.ownerUid),
        registeredByUid: user.uid,
        licenseId: String(orgData.licenseId),
        machineName: machineName.slice(0, 100) || 'Workstation',
        status: 'ACTIVE',
        lastSyncedVersion: 0,
        lastSeenAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.update(orgRef, {
        activeMachineCount: activeCount + 1,
        updatedByUid: user.uid,
        updatedByInstallationId: installationId,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, machinePath);
    }
  }

  return { orgData, machineLastSynced };
}

async function pullRemoteChunks(
  orgId: string,
  version: number,
  chunkCount: number
): Promise<Record<string, unknown> | null> {
  if (version <= 0 || chunkCount <= 0) return null;
  const parts: string[] = [];
  for (let i = 0; i < chunkCount; i++) {
    const chunkId = `v${version}_${i}`;
    const chunkPath = `organizations/${orgId}/snapshot_chunks/${chunkId}`;
    try {
      const snap = await getDoc(doc(db, 'organizations', orgId, 'snapshot_chunks', chunkId));
      if (!snap.exists()) {
        throw new Error(`Missing cloud snapshot chunk ${chunkId}.`);
      }
      parts.push(String(snap.data().payloadChunk || ''));
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, chunkPath);
    }
  }
  return reassembleSnapshotFromChunks(parts);
}

async function pushLocalSnapshotToCloud(
  orgId: string,
  installationId: string,
  baseRemoteVersion: number
): Promise<number> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Sign in with Google Cloud Sync first.');
  }
  const exported = await apiFetch<{ snapshot: Record<string, unknown>; snapshotHash: string }>(
    '/api/sync/cloud/export'
  );
  const jsonStr = JSON.stringify(exported.snapshot);
  const chunks = splitSnapshotToChunks(jsonStr);
  if (chunks.length > 200) {
    throw new Error('Organisation snapshot exceeds 200 cloud chunks.');
  }

  const nextVersion = baseRemoteVersion + 1;
  // Firestore writeBatch limit is 500 operations; commit chunks cleanly in slices of 100
  for (let start = 0; start < chunks.length; start += 100) {
    const slice = chunks.slice(start, start + 100);
    const batch = writeBatch(db);
    slice.forEach((chunkStr, offset) => {
      const chunkIndex = start + offset;
      const chunkId = `v${nextVersion}_${chunkIndex}`;
      batch.set(doc(db, 'organizations', orgId, 'snapshot_chunks', chunkId), {
        organizationId: orgId,
        version: nextVersion,
        chunkIndex,
        totalChunks: chunks.length,
        snapshotHash: exported.snapshotHash,
        payloadChunk: chunkStr,
        uploadedByUid: user.uid,
        createdAt: serverTimestamp(),
      });
    });
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `organizations/${orgId}/snapshot_chunks`);
    }
  }

  const orgRef = doc(db, 'organizations', orgId);
  const machineRef = doc(db, 'organizations', orgId, 'machines', installationId);
  try {
    const batch = writeBatch(db);
    batch.update(orgRef, {
      snapshotVersion: nextVersion,
      snapshotHash: exported.snapshotHash,
      chunkCount: chunks.length,
      updatedByUid: user.uid,
      updatedByInstallationId: installationId,
      updatedAt: serverTimestamp(),
    });
    batch.update(machineRef, {
      lastSyncedVersion: nextVersion,
      lastSeenAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `organizations/${orgId}`);
  }

  return nextVersion;
}

export async function joinOrganizationViaFirebase(input: {
  licenseKey: string;
  machineName?: string;
}): Promise<{
  joined: boolean;
  hasSnapshot: boolean;
  organizationName: string;
  version: number;
  bootstrapped: boolean;
  branding: { businessName: string; businessLogo: string };
}> {
  const cleanKey = String(input.licenseKey || '').trim();
  const decoded = parseLicenseTokenPayload(cleanKey);
  if (decoded.installationId !== '*') {
    // Will still validate exact installationId on local commit
  }

  await ensureSignedInUser();
  const joinInfo = await apiFetch<{
    installationId: string;
    machineName: string;
    bootstrapped: boolean;
  }>('/api/auth/join-info');

  if (decoded.installationId !== '*' && decoded.installationId !== joinInfo.installationId) {
    throw new Error(
      `This licence key is bound to ${decoded.installationId}, not this computer (${joinInfo.installationId}).`
    );
  }

  const machineName = String(input.machineName || joinInfo.machineName || 'Windows-PC').trim().slice(0, 80);
  const { orgData } = await ensureMembershipAndVerifyOrg({
    orgId: decoded.organizationId,
    licenseKey: cleanKey,
    installationId: joinInfo.installationId,
    machineName,
  });

  const remoteVersion = Number(orgData.snapshotVersion || 0);
  const chunkCount = Number(orgData.chunkCount || 0);
  const snapshot =
    remoteVersion > 0 && chunkCount > 0 ? await pullRemoteChunks(decoded.organizationId, remoteVersion, chunkCount) : null;

  return apiFetch('/api/auth/join-cloud-organization', {
    method: 'POST',
    body: JSON.stringify({
      licenseKey: cleanKey,
      ownerPublicKeyPem: String(orgData.ownerPublicKeyPem || ''),
      organizationId: decoded.organizationId,
      organizationName: String(orgData.organizationName || decoded.licenseeName),
      machineName,
      version: remoteVersion,
      snapshot,
      mode: 'REPLACE',
    }),
  });
}

let activeCloudSyncPromise: Promise<{
  ok: boolean;
  offline: boolean;
  action: 'NONE' | 'PUSHED' | 'PULLED' | 'MERGED_AND_PUSHED' | 'LOCKED';
  version: number;
  message: string;
  syncStatus: SyncStatusSummary;
  licenseStatus: LicenseStatusSummary;
}> | null = null;

export async function syncNowViaFirebase(options: { interactive?: boolean } = {}): Promise<{
  ok: boolean;
  offline: boolean;
  action: 'NONE' | 'PUSHED' | 'PULLED' | 'MERGED_AND_PUSHED' | 'LOCKED';
  version: number;
  message: string;
  syncStatus: SyncStatusSummary;
  licenseStatus: LicenseStatusSummary;
}> {
  if (activeCloudSyncPromise) return activeCloudSyncPromise;

  activeCloudSyncPromise = (async () => {
    const online = typeof navigator === 'undefined' ? true : navigator.onLine;
    if (online && options.interactive) {
      await ensureSignedInUser();
    }

    const ctx = await apiFetch<CloudSyncContext>('/api/sync/cloud/context');
    if (!ctx.licenseKey) {
      throw new Error('Activate an Organisation Licence Key first before syncing to Cloud.');
    }

    if (!online) {
      await apiFetch('/api/sync/cloud/complete', {
        method: 'POST',
        body: JSON.stringify({
          organizationId: ctx.organizationId,
          version: ctx.syncStatus.lastSyncedVersion,
          status: 'OFFLINE',
          error: 'Device is offline; local changes stay queued.',
        }),
      });
      return {
        ok: false,
        offline: true,
        action: 'NONE' as const,
        version: ctx.syncStatus.lastSyncedVersion,
        message: 'Working offline. Changes remain queued for automatic cloud sync.',
        syncStatus: ctx.syncStatus,
        licenseStatus: ctx.licenseStatus,
      };
    }

    if (!auth.currentUser || !auth.currentUser.emailVerified) {
      return {
        ok: false,
        offline: false,
        action: 'NONE' as const,
        version: ctx.syncStatus.lastSyncedVersion,
        message: 'Sign in with Google Cloud Sync in Settings to sync across machines.',
        syncStatus: ctx.syncStatus,
        licenseStatus: ctx.licenseStatus,
      };
    }

    const decoded = parseLicenseTokenPayload(ctx.licenseKey);
    const orgId = ctx.organizationId || decoded.organizationId;

    // Publish org to Firestore if this is the very first machine with this licence
    const existingOrg = await getDoc(doc(db, 'organizations', orgId)).catch(() => null);
    if (!existingOrg || !existingOrg.exists()) {
      await publishLicenseOrgToCloud({
        licenseKey: ctx.licenseKey,
        ownerPublicKeyPem: ctx.ownerPublicKeyPem,
        installationId: ctx.installationId,
        machineName: ctx.syncStatus.machineName,
        registerCurrentMachine: true,
      });
    }

    let orgData: DocumentData;
    try {
      const verified = await ensureMembershipAndVerifyOrg({
        orgId,
        licenseKey: ctx.licenseKey,
        installationId: ctx.installationId,
        machineName: ctx.syncStatus.machineName,
      });
      orgData = verified.orgData;
    } catch (err) {
      const msg = (err as Error).message || 'Licence blocked by Cloud Control.';
      const lower = msg.toLowerCase();
      const blockedStatus = lower.includes('revoked')
        ? 'REVOKED'
        : lower.includes('disabled')
          ? 'MACHINE_DISABLED'
          : lower.includes('limit')
            ? 'SEAT_LIMIT'
            : lower.includes('suspended')
              ? 'SUSPENDED'
              : '';

      if (blockedStatus) {
        const cached = await apiFetch<{ syncStatus: SyncStatusSummary; licenseStatus: LicenseStatusSummary }>(
          '/api/sync/cloud/verify-cache',
          {
            method: 'POST',
            body: JSON.stringify({
              status: blockedStatus,
              reason: msg,
              organizationId: orgId,
              machineName: ctx.syncStatus.machineName,
            }),
          }
        );
        return {
          ok: false,
          offline: false,
          action: 'LOCKED' as const,
          version: ctx.syncStatus.lastSyncedVersion,
          message: msg,
          syncStatus: cached.syncStatus,
          licenseStatus: cached.licenseStatus,
        };
      }
      throw err;
    }

    await apiFetch('/api/sync/cloud/verify-cache', {
      method: 'POST',
      body: JSON.stringify({
        status: 'ACTIVE',
        reason: '',
        organizationId: orgId,
        ownerPublicKeyPem: String(orgData.ownerPublicKeyPem || ''),
        machineName: ctx.syncStatus.machineName,
      }),
    });

    const remoteVersion = Number(orgData.snapshotVersion || 0);
    const chunkCount = Number(orgData.chunkCount || 0);
    const localVersion = Number(ctx.syncStatus.lastSyncedVersion || 0);
    const pending = Number(ctx.syncStatus.pendingChanges || 0);

    let action: 'NONE' | 'PUSHED' | 'PULLED' | 'MERGED_AND_PUSHED' = 'NONE';
    let finalVersion = remoteVersion;

    if (remoteVersion > localVersion && chunkCount > 0) {
      const remoteSnap = await pullRemoteChunks(orgId, remoteVersion, chunkCount);
      if (remoteSnap) {
        if (pending > 0) {
          await apiFetch('/api/sync/cloud/apply-snapshot', {
            method: 'POST',
            body: JSON.stringify({
              snapshot: remoteSnap,
              version: remoteVersion,
              mode: 'MERGE',
              organizationId: orgId,
            }),
          });
          finalVersion = await pushLocalSnapshotToCloud(orgId, ctx.installationId, remoteVersion);
          action = 'MERGED_AND_PUSHED';
        } else {
          await apiFetch('/api/sync/cloud/apply-snapshot', {
            method: 'POST',
            body: JSON.stringify({
              snapshot: remoteSnap,
              version: remoteVersion,
              mode: 'REPLACE',
              organizationId: orgId,
            }),
          });
          finalVersion = remoteVersion;
          action = 'PULLED';
        }
      }
    } else if (remoteVersion === 0 || pending > 0) {
      finalVersion = await pushLocalSnapshotToCloud(orgId, ctx.installationId, remoteVersion);
      action = 'PUSHED';
    }

    const done = await apiFetch<{ syncStatus: SyncStatusSummary; licenseStatus: LicenseStatusSummary }>(
      '/api/sync/cloud/complete',
      {
        method: 'POST',
        body: JSON.stringify({
          organizationId: orgId,
          version: finalVersion,
          status: 'SYNCED',
        }),
      }
    );

    return {
      ok: true,
      offline: false,
      action,
      version: finalVersion,
      message:
        action === 'PULLED'
          ? `Pulled latest organisation data from Cloud Sync (v${finalVersion}).`
          : action === 'PUSHED'
            ? `Uploaded local updates to Cloud Sync (v${finalVersion}).`
            : action === 'MERGED_AND_PUSHED'
              ? `Merged offline updates and synced to Cloud Sync (v${finalVersion}).`
              : `Up to date with Cloud Sync (v${finalVersion}).`,
      syncStatus: done.syncStatus,
      licenseStatus: done.licenseStatus,
    };
  })();

  try {
    return await activeCloudSyncPromise;
  } finally {
    activeCloudSyncPromise = null;
  }
}

export async function fetchCloudFleetForOwner(): Promise<{
  licenses: CentralLicenseRecord[];
  machines: CentralMachineRecord[];
}> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    return { licenses: [], machines: [] };
  }

  let orgDocs;
  try {
    const q =
      user.email === 'collkip@gmail.com'
        ? collection(db, 'organizations')
        : query(collection(db, 'organizations'), where('ownerUid', '==', user.uid));
    orgDocs = await getDocs(q);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'organizations');
  }

  const licenses: CentralLicenseRecord[] = [];
  const machines: CentralMachineRecord[] = [];

  for (const orgSnap of orgDocs.docs) {
    const d = orgSnap.data();
    licenses.push({
      license_id: String(d.licenseId || ''),
      organization_id: String(d.organizationId || orgSnap.id),
      organization_name: String(d.organizationName || ''),
      plan: d.plan as LicensePlan,
      max_users: Number(d.maxUsers || 5),
      max_machines: Number(d.maxMachines || 1),
      active_machines: Number(d.activeMachineCount || 0),
      sync_version: Number(d.snapshotVersion || 0),
      last_snapshot_at: d.updatedAt?.toDate ? d.updatedAt.toDate().toISOString() : null,
      issued_at: '',
      expires_at: d.expiresAt ? String(d.expiresAt) : null,
      status: (d.status || 'ACTIVE') as 'ACTIVE' | 'SUSPENDED' | 'REVOKED',
      status_reason: String(d.statusReason || ''),
      updated_at: d.updatedAt?.toDate ? d.updatedAt.toDate().toISOString() : new Date().toISOString(),
    });

    const mPath = `organizations/${orgSnap.id}/machines`;
    try {
      const mq =
        user.email === 'collkip@gmail.com'
          ? collection(db, 'organizations', orgSnap.id, 'machines')
          : query(collection(db, 'organizations', orgSnap.id, 'machines'), where('orgOwnerUid', '==', user.uid));
      const mSnap = await getDocs(mq);
      for (const ms of mSnap.docs) {
        const md = ms.data();
        machines.push({
          installation_id: String(md.installationId || ms.id),
          license_id: String(md.licenseId || d.licenseId || ''),
          organization_id: String(md.organizationId || orgSnap.id),
          organization_name: String(d.organizationName || ''),
          plan: d.plan as LicensePlan,
          machine_name: String(md.machineName || 'Workstation'),
          status: (md.status || 'ACTIVE') as 'ACTIVE' | 'DISABLED',
          last_seen_at: md.lastSeenAt?.toDate ? md.lastSeenAt.toDate().toISOString() : new Date().toISOString(),
          last_synced_version: Number(md.lastSyncedVersion || 0),
          created_at: md.createdAt?.toDate ? md.createdAt.toDate().toISOString() : new Date().toISOString(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, mPath);
    }
  }

  return { licenses, machines };
}

export async function setCloudOrganizationStatus(
  organizationId: string,
  status: 'ACTIVE' | 'SUSPENDED' | 'REVOKED',
  reason: string
): Promise<void> {
  const user = await ensureSignedInUser();
  const orgPath = `organizations/${organizationId}`;
  try {
    await updateDoc(doc(db, 'organizations', organizationId), {
      status,
      statusReason: reason.trim().slice(0, 300),
      updatedByUid: user.uid,
      updatedByInstallationId: 'OWNER_CONSOLE',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, orgPath);
  }
}

export async function setCloudMachineStatus(
  organizationId: string,
  installationId: string,
  nextStatus: 'ACTIVE' | 'DISABLED'
): Promise<void> {
  const user = await ensureSignedInUser();
  const orgRef = doc(db, 'organizations', organizationId);
  const machineRef = doc(db, 'organizations', organizationId, 'machines', installationId);

  try {
    const [orgSnap, machineSnap] = await Promise.all([getDoc(orgRef), getDoc(machineRef)]);
    if (!orgSnap.exists() || !machineSnap.exists()) {
      throw new Error('Cloud organisation or machine record not found.');
    }
    const prevStatus = machineSnap.data().status;
    let activeCount = Number(orgSnap.data().activeMachineCount || 0);
    if (prevStatus === 'ACTIVE' && nextStatus === 'DISABLED') {
      activeCount = Math.max(0, activeCount - 1);
    } else if (prevStatus === 'DISABLED' && nextStatus === 'ACTIVE') {
      activeCount = Math.min(Number(orgSnap.data().maxMachines || 500), activeCount + 1);
    }

    const batch = writeBatch(db);
    batch.update(machineRef, {
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });
    batch.update(orgRef, {
      activeMachineCount: activeCount,
      updatedByUid: user.uid,
      updatedByInstallationId: 'OWNER_CONSOLE',
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `organizations/${organizationId}/machines/${installationId}`);
  }
}
