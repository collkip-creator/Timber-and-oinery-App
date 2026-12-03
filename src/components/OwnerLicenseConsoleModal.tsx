import React, { useEffect, useState } from 'react';
import { Check, Cloud, Copy, ExternalLink, KeyRound, Laptop, Lock, ShieldAlert, ShieldCheck, Unlock, X } from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  apiFetch,
  getOwnerToken,
  getTauriBackendPort,
  isTauriDesktop,
  openDesktopBrowserUrl,
  setOwnerToken,
} from '../lib/api.ts';
import {
  formatCloudError,
  getGoogleAuthFallbackUrl,
  isEmbeddedIframe,
  signInWithGoogleCloud,
  subscribeCloudAuth,
} from '../lib/firebase.ts';
import {
  fetchCloudFleetForOwner,
  publishLicenseOrgToCloud,
  setCloudMachineStatus,
  setCloudOrganizationStatus,
  syncNowViaFirebase,
} from '../lib/firebaseSync.ts';
import type {
  CentralLicenseRecord,
  CentralMachineRecord,
  IssuedLicenseRecord,
  LicensePlan,
  LicenseStatusSummary,
  OwnerControlStatus,
} from '../types/erp.ts';

interface OwnerLicenseConsoleModalProps {
  open: boolean;
  licenseStatus: LicenseStatusSummary | null;
  businessName: string;
  onClose: () => void;
  onLicenseChanged: () => void;
}

function addDaysYmd(days: number): string {
  const dt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return dt.toISOString().slice(0, 10);
}

export function OwnerLicenseConsoleModal({
  open,
  licenseStatus,
  businessName,
  onClose,
  onLicenseChanged,
}: OwnerLicenseConsoleModalProps) {
  const [ownerControl, setOwnerControl] = useState<OwnerControlStatus | null>(
    licenseStatus?.ownerControl ?? null
  );
  const [unlocked, setUnlocked] = useState(Boolean(getOwnerToken()));
  const [ownerEmail, setOwnerEmail] = useState('');
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');

  const [issuedLicenses, setIssuedLicenses] = useState<IssuedLicenseRecord[]>([]);
  const [centralLicenses, setCentralLicenses] = useState<CentralLicenseRecord[]>([]);
  const [centralMachines, setCentralMachines] = useState<CentralMachineRecord[]>([]);
  const [latestIssuedKey, setLatestIssuedKey] = useState('');
  const [copiedId, setCopiedId] = useState('');

  // Issue form
  const [multiMachine, setMultiMachine] = useState(true);
  const [targetInstId, setTargetInstId] = useState('*');
  const [licenseeName, setLicenseeName] = useState('');
  const [plan, setPlan] = useState<LicensePlan>('PRO_YARD');
  const [maxUsers, setMaxUsers] = useState('15');
  const [maxMachines, setMaxMachines] = useState('5');
  const [expiresAt, setExpiresAt] = useState(() => addDaysYmd(365));
  const [notes, setNotes] = useState('');
  const [applyImmediately, setApplyImmediately] = useState(true);

  // Suspension control
  const [suspendReason, setSuspendReason] = useState('');
  const [showPublicKey, setShowPublicKey] = useState(false);
  const [cloudUser, setCloudUser] = useState<User | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    return subscribeCloudAuth((u) => setCloudUser(u));
  }, []);

  const loadOwnerPortal = async () => {
    try {
      const ctrl = await apiFetch<OwnerControlStatus>('/api/owner/status');
      setOwnerControl(ctrl);
      if (getOwnerToken()) {
        const [res, localFleet, cloudFleet] = await Promise.all([
          apiFetch<{
            issuedLicenses: IssuedLicenseRecord[];
            licenseStatus: LicenseStatusSummary;
            ownerControl: OwnerControlStatus;
          }>('/api/owner/licenses', { ownerAuth: true }),
          apiFetch<{
            licenses: CentralLicenseRecord[];
            machines: CentralMachineRecord[];
          }>('/api/owner/central/fleet', { ownerAuth: true }).catch(() => ({
            licenses: [],
            machines: [],
          })),
          fetchCloudFleetForOwner().catch(() => ({
            licenses: [] as CentralLicenseRecord[],
            machines: [] as CentralMachineRecord[],
          })),
        ]);
        setIssuedLicenses(res.issuedLicenses);
        setOwnerControl(res.ownerControl);

        // Merge cloud Firestore fleet over local SQLite central fleet cleanly (Firestore is source of truth when connected)
        const licMap = new Map<string, CentralLicenseRecord>();
        for (const l of localFleet.licenses) licMap.set(l.license_id, l);
        for (const cl of cloudFleet.licenses) licMap.set(cl.license_id, cl);
        setCentralLicenses(Array.from(licMap.values()));

        const machMap = new Map<string, CentralMachineRecord>();
        for (const m of localFleet.machines) machMap.set(m.installation_id, m);
        for (const cm of cloudFleet.machines) machMap.set(cm.installation_id, cm);
        setCentralMachines(Array.from(machMap.values()));

        setUnlocked(true);
      } else {
        setUnlocked(false);
      }
    } catch {
      setOwnerToken(null);
      setUnlocked(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setError('');
    setSuccess('');
    setLatestIssuedKey('');
    setMultiMachine(true);
    setTargetInstId('*');
    setLicenseeName(businessName || licenseStatus?.licenseeName || '');
    void loadOwnerPortal();
  }, [open, licenseStatus?.installationId, businessName, cloudUser?.uid]);

  if (!open) return null;

  const isClaimFlow =
    ownerControl && !ownerControl.ownerClaimed && !ownerControl.envKeyConfigured && ownerControl.canIssueLicenses;

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(''), 1800);
    } catch {
      setError('Clipboard copy was blocked by browser permissions.');
    }
  };

  const handleClaimOrLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (isClaimFlow && passcode !== confirmPasscode) {
      setError('Owner Master Passcodes do not match.');
      return;
    }
    setLoading(true);
    try {
      const endpoint = isClaimFlow ? '/api/owner/claim' : '/api/owner/login';
      const body = isClaimFlow ? { ownerEmail, passcode } : { passcode };
      const res = await apiFetch<{ ownerToken: string; ownerEmail: string; publicKeyPem: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setOwnerToken(res.ownerToken);
      setPasscode('');
      setConfirmPasscode('');
      setUnlocked(true);
      setSuccess(
        isClaimFlow
          ? 'App Owner licensing authority claimed and Ed25519 keypair generated.'
          : 'App Owner Console unlocked.'
      );
      await loadOwnerPortal();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleLockOwner = async () => {
    try {
      await apiFetch('/api/owner/logout', { method: 'POST', ownerAuth: true });
    } catch {
      // ignore
    }
    setOwnerToken(null);
    setUnlocked(false);
    setIssuedLicenses([]);
    setCentralLicenses([]);
    setCentralMachines([]);
    setLatestIssuedKey('');
  };

  const handleIssueLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const res = await apiFetch<{
        license: IssuedLicenseRecord;
        licenseKey: string;
        organizationId: string;
        appliedStatus: LicenseStatusSummary | null;
      }>('/api/owner/licenses/issue', {
        method: 'POST',
        ownerAuth: true,
        body: JSON.stringify({
          installationId: multiMachine ? '*' : targetInstId,
          multiMachine,
          licenseeName,
          plan,
          maxUsers: Number(maxUsers),
          maxMachines: multiMachine ? Number(maxMachines) : 1,
          expiresAt: expiresAt.trim() || null,
          notes,
          applyImmediately,
        }),
      });
      setLatestIssuedKey(res.licenseKey);

      let publishedNote = '';
      if (cloudUser?.emailVerified && ownerControl?.publicKeyPem) {
        try {
          await publishLicenseOrgToCloud({
            licenseKey: res.licenseKey,
            ownerPublicKeyPem: ownerControl.publicKeyPem,
            installationId: res.appliedStatus ? licenseStatus?.installationId : undefined,
            registerCurrentMachine: Boolean(res.appliedStatus),
          });
          if (res.appliedStatus) {
            await syncNowViaFirebase({ interactive: false }).catch(() => null);
          }
          publishedNote = ' & synced to Cloud';
        } catch {
          // Will publish on first sync
        }
      }

      setSuccess(
        res.appliedStatus
          ? `Issued ${res.license.license_id} (${res.organizationId})${publishedNote} and activated immediately on this machine.`
          : `Signed organisation licence key ${res.license.license_id} (${res.organizationId})${publishedNote} issued.`
      );
      await loadOwnerPortal();
      onLicenseChanged();
    } catch (err) {
      setError(formatCloudError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleRevoke = async (licenseId: string, organizationId?: string) => {
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/owner/licenses/${encodeURIComponent(licenseId)}/revoke`, {
        method: 'POST',
        ownerAuth: true,
        body: JSON.stringify({ reason: 'Revoked by App Owner from Owner Console' }),
      }).catch(() => null);
      const targetOrgId =
        organizationId || centralLicenses.find((l) => l.license_id === licenseId)?.organization_id;
      if (cloudUser?.emailVerified && targetOrgId) {
        await setCloudOrganizationStatus(targetOrgId, 'REVOKED', 'Revoked by App Owner from Owner Console');
      }
      setSuccess(`Licence ${licenseId} has been revoked centrally and locally.`);
      await loadOwnerPortal();
      onLicenseChanged();
    } catch (err) {
      setError(formatCloudError(err));
    }
  };

  const handleSuspendCentralLicense = async (licenseId: string, organizationId: string, suspend: boolean) => {
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/owner/central/licenses/${encodeURIComponent(licenseId)}/suspend`, {
        method: 'POST',
        ownerAuth: true,
        body: JSON.stringify({
          suspended: suspend,
          reason: suspend ? 'Suspended centrally by App Owner' : '',
        }),
      }).catch(() => null);
      if (cloudUser?.emailVerified && organizationId) {
        await setCloudOrganizationStatus(
          organizationId,
          suspend ? 'SUSPENDED' : 'ACTIVE',
          suspend ? 'Suspended centrally by App Owner' : ''
        );
      }
      setSuccess(suspend ? `Organisation licence ${licenseId} suspended.` : `Organisation licence ${licenseId} reinstated.`);
      await loadOwnerPortal();
      onLicenseChanged();
    } catch (err) {
      setError(formatCloudError(err));
    }
  };

  const handleToggleMachineSeat = async (
    organizationId: string,
    installationId: string,
    currentStatus: 'ACTIVE' | 'DISABLED'
  ) => {
    setError('');
    setSuccess('');
    try {
      const nextStatus = currentStatus === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
      await apiFetch(`/api/owner/central/machines/${encodeURIComponent(installationId)}/status`, {
        method: 'POST',
        ownerAuth: true,
        body: JSON.stringify({ status: nextStatus }),
      }).catch(() => null);
      if (cloudUser?.emailVerified && organizationId) {
        await setCloudMachineStatus(organizationId, installationId, nextStatus);
      }
      setSuccess(`Machine ${installationId} set to ${nextStatus}.`);
      await loadOwnerPortal();
    } catch (err) {
      setError(formatCloudError(err));
    }
  };

  const handleToggleSuspension = async (suspend: boolean) => {
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/owner/installation/suspend', {
        method: 'POST',
        ownerAuth: true,
        body: JSON.stringify({
          suspended: suspend,
          reason: suspend ? suspendReason || 'Suspended by App Owner' : '',
        }),
      });
      setSuspendReason('');
      setSuccess(suspend ? 'Installation suspended by App Owner.' : 'Installation reinstated.');
      await loadOwnerPortal();
      onLicenseChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-5xl p-6 space-y-5 my-8 max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-emerald-700" />
              <span>App Owner Central Licensing &amp; Fleet Console</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Sign cryptographic organisation licence keys, manage multi-machine seats, suspend or revoke clients centrally.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {unlocked && (
              <button
                type="button"
                onClick={handleLockOwner}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>Lock Console</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
              aria-label="Close owner console"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {error && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{error}</div>
        )}
        {success && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800">{success}</div>
        )}

        {ownerControl && !ownerControl.canIssueLicenses ? (
          <div className="p-5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 space-y-2">
            <div className="font-semibold text-slate-900">Verify-Only Client Installation</div>
            <p>
              This installation verifies licences against the Central Server and App Owner public key, and cannot issue or sign
              keys locally. Installation ID: <span className="font-mono">{licenseStatus?.installationId}</span>.
            </p>
          </div>
        ) : !unlocked ? (
          <form onSubmit={handleClaimOrLogin} className="max-w-md mx-auto py-4 space-y-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
              {isClaimFlow ? <ShieldCheck className="w-4 h-4 text-emerald-700" /> : <Unlock className="w-4 h-4 text-emerald-700" />}
              <span>
                {isClaimFlow
                  ? 'First-Run Setup: Claim App Owner Authority'
                  : 'Enter App Owner Master Passcode'}
              </span>
            </div>
            <p className="text-xs text-slate-600">
              {isClaimFlow
                ? 'Set the private App Owner Master Passcode used to encrypt your Ed25519 signing key. Yard staff and local admins cannot unlock this console without it.'
                : ownerControl?.envKeyConfigured
                  ? 'Authenticate using the configured APP_OWNER_MASTER_KEY secret.'
                  : 'Unlock your encrypted Ed25519 signing key to issue, renew, or revoke customer licences.'}
            </p>

            {isClaimFlow && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">App Owner Email</label>
                <input
                  type="email"
                  required
                  value={ownerEmail}
                  onChange={(e) => setOwnerEmail(e.target.value)}
                  placeholder="owner@yourcompany.co.ke"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">App Owner Master Passcode</label>
              <input
                type="password"
                required
                minLength={isClaimFlow ? 8 : 1}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder={isClaimFlow ? 'Minimum 8 characters' : 'Enter master passcode'}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            {isClaimFlow && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Confirm Master Passcode</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={confirmPasscode}
                  onChange={(e) => setConfirmPasscode(e.target.value)}
                  placeholder="Re-enter master passcode"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2 px-4 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-sm font-medium rounded-lg cursor-pointer"
            >
              {loading
                ? 'Verifying...'
                : isClaimFlow
                  ? 'Claim Owner Authority & Generate Signing Key'
                  : 'Unlock Owner Console'}
            </button>
          </form>
        ) : (
          <div className="space-y-6">
            {/* Issue New Licence Form */}
            <form onSubmit={handleIssueLicense} className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-slate-900">Issue &amp; Sign Organisation Licence Key</h4>
                <button
                  type="button"
                  onClick={() => setShowPublicKey((v) => !v)}
                  className="text-xs text-slate-600 hover:text-slate-900 underline cursor-pointer"
                >
                  {showPublicKey ? 'Hide Public Verification Key' : 'Show Public Verification Key'}
                </button>
              </div>

              {showPublicKey && ownerControl?.publicKeyPem && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-700">
                      Ed25519 Public Key (embed via LICENSE_PUBLIC_KEY or auto-pinned via Central Server)
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(ownerControl.publicKeyPem, 'pubkey')}
                      className="inline-flex items-center gap-1 text-xs text-emerald-700 hover:underline cursor-pointer"
                    >
                      {copiedId === 'pubkey' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedId === 'pubkey' ? 'Copied' : 'Copy PEM'}</span>
                    </button>
                  </div>
                  <pre className="text-[11px] font-mono text-slate-600 overflow-x-auto whitespace-pre-wrap">
                    {ownerControl.publicKeyPem}
                  </pre>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-4 text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                <label className="inline-flex items-center gap-2 font-medium text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={multiMachine}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setMultiMachine(next);
                      setTargetInstId(next ? '*' : licenseStatus?.installationId || '');
                    }}
                  />
                  <span>Multi-Machine Organisation Licence (shareable + cloud data sync across PCs)</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {multiMachine ? 'Scope (* = Org Fleet)' : 'Target Installation ID'}
                  </label>
                  <input
                    required
                    disabled={multiMachine}
                    value={multiMachine ? '*' : targetInstId}
                    onChange={(e) => setTargetInstId(e.target.value)}
                    placeholder="HTJ-XXXX-XXXX-XXXX"
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg font-mono disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Organisation / Business Name</label>
                  <input
                    required
                    minLength={2}
                    value={licenseeName}
                    onChange={(e) => setLicenseeName(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Plan</label>
                  <select
                    value={plan}
                    onChange={(e) => setPlan(e.target.value as LicensePlan)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="STANDARD">STANDARD</option>
                    <option value="PRO_YARD">PRO_YARD</option>
                    <option value="ENTERPRISE">ENTERPRISE</option>
                    <option value="TRIAL">TRIAL</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Max Users</label>
                    <input
                      type="number"
                      min="1"
                      max="1000"
                      required
                      value={maxUsers}
                      onChange={(e) => setMaxUsers(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Max PCs</label>
                    <input
                      type="number"
                      min="1"
                      max="500"
                      required
                      disabled={!multiMachine}
                      value={multiMachine ? maxMachines : '1'}
                      onChange={(e) => setMaxMachines(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg font-mono tabular-nums disabled:bg-slate-100"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-slate-700">Expiry Date (blank = Lifetime)</label>
                    <div className="flex gap-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setExpiresAt(addDaysYmd(30))}
                        className="text-emerald-700 hover:underline cursor-pointer"
                      >
                        +30d
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpiresAt(addDaysYmd(365))}
                        className="text-emerald-700 hover:underline cursor-pointer"
                      >
                        +1yr
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpiresAt('')}
                        className="text-emerald-700 hover:underline cursor-pointer"
                      >
                        Lifetime
                      </button>
                    </div>
                  </div>
                  <input
                    type="date"
                    value={expiresAt}
                    onChange={(e) => setExpiresAt(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Owner Notes (Optional)</label>
                  <input
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="e.g. 5-seat branch network subscription"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={applyImmediately}
                      onChange={(e) => setApplyImmediately(e.target.checked)}
                    />
                    <span>Apply to this yard</span>
                  </label>
                  <button
                    type="submit"
                    disabled={loading}
                    className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {loading ? 'Signing...' : 'Sign & Issue Key'}
                  </button>
                </div>
              </div>
            </form>

            {latestIssuedKey && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-emerald-900">Generated Signed Organisation Licence Key</span>
                  <button
                    type="button"
                    onClick={() => void handleCopy(latestIssuedKey, 'latest')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-emerald-800 hover:underline cursor-pointer"
                  >
                    {copiedId === 'latest' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedId === 'latest' ? 'Copied' : 'Copy Key'}</span>
                  </button>
                </div>
                <div className="font-mono text-[11px] text-emerald-950 break-all bg-white border border-emerald-200 rounded p-2">
                  {latestIssuedKey}
                </div>
              </div>
            )}

            {/* Central Organisation Fleet & Machine Seats */}
            <div className="border-t border-slate-200 pt-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                  <Laptop className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Cloud Organisation Fleet &amp; Connected Machines</span>
                </h4>
                <div className="flex items-center gap-3">
                  {!cloudUser?.emailVerified ? (
                    <button
                      type="button"
                      onClick={async () => {
                        setError('');
                        try {
                          await signInWithGoogleCloud();
                          setSuccess('Connected Google Cloud Sync for fleet management.');
                          await loadOwnerPortal();
                        } catch (err) {
                          setError(formatCloudError(err));
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-medium rounded cursor-pointer"
                    >
                      <Cloud className="w-3 h-3" />
                      <span>Connect Google Cloud Fleet</span>
                    </button>
                  ) : (
                    <span className="text-[11px] text-emerald-700 font-medium">
                      Connected to {cloudUser.email}
                    </span>
                  )}
                  {!cloudUser?.emailVerified &&
                    (isEmbeddedIframe() || error.toLowerCase().includes('pop-up')) &&
                    (() => {
                      const fallbackUrl = getGoogleAuthFallbackUrl(isTauriDesktop(), getTauriBackendPort());
                      if (!fallbackUrl) return null;
                      return (
                        isTauriDesktop() ? (
                          <button
                            type="button"
                            onClick={async () => {
                              setError('');
                              try {
                                await openDesktopBrowserUrl(fallbackUrl);
                                setSuccess(`Opened ${fallbackUrl} in your Windows browser.`);
                              } catch (err) {
                                setError(`${(err as Error).message} You can also open ${fallbackUrl} in Chrome/Edge.`);
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-medium rounded whitespace-nowrap cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>Open in Browser</span>
                          </button>
                        ) : (
                          <a
                            href={fallbackUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-medium rounded whitespace-nowrap"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>Open Full Tab</span>
                          </a>
                        )
                      );
                    })()}
                  <span className="text-[11px] font-mono text-slate-500">
                    {centralLicenses.length} licences · {centralMachines.length} machines
                  </span>
                </div>
              </div>

              {centralLicenses.length > 0 && (
                <div className="overflow-x-auto max-h-48 overflow-y-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50">
                      <tr className="text-left text-slate-500 border-b border-slate-200">
                        <th className="py-2 px-3 font-medium">Organisation</th>
                        <th className="py-2 px-3 font-medium">Licence ID</th>
                        <th className="py-2 px-3 font-medium">Machines</th>
                        <th className="py-2 px-3 font-medium">Sync Rev</th>
                        <th className="py-2 px-3 font-medium">Status</th>
                        <th className="py-2 px-3 font-medium text-right">Central Control</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {centralLicenses.map((cl) => (
                        <tr key={cl.license_id} className="hover:bg-slate-50">
                          <td className="py-2 px-3">
                            <div className="font-medium text-slate-900">{cl.organization_name}</div>
                            <div className="font-mono text-[11px] text-slate-500">{cl.organization_id}</div>
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-700">{cl.license_id}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-slate-700">
                            {cl.active_machines} / {cl.max_machines}
                          </td>
                          <td className="py-2 px-3 font-mono tabular-nums text-slate-700">v{cl.sync_version}</td>
                          <td className="py-2 px-3 font-mono font-medium">
                            <span
                              className={
                                cl.status === 'ACTIVE'
                                  ? 'text-emerald-700'
                                  : cl.status === 'SUSPENDED'
                                    ? 'text-amber-700'
                                    : 'text-red-700'
                              }
                            >
                              {cl.status}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap space-x-3">
                            {cl.status === 'ACTIVE' && (
                              <button
                                type="button"
                                onClick={() => handleSuspendCentralLicense(cl.license_id, cl.organization_id, true)}
                                className="text-amber-700 hover:underline cursor-pointer"
                              >
                                Suspend
                              </button>
                            )}
                            {cl.status === 'SUSPENDED' && (
                              <button
                                type="button"
                                onClick={() => handleSuspendCentralLicense(cl.license_id, cl.organization_id, false)}
                                className="text-emerald-700 hover:underline cursor-pointer"
                              >
                                Reinstate
                              </button>
                            )}
                            {cl.status !== 'REVOKED' && (
                              <button
                                type="button"
                                onClick={() => handleRevoke(cl.license_id, cl.organization_id)}
                                className="text-red-600 hover:underline cursor-pointer"
                              >
                                Revoke
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {centralMachines.length > 0 && (
                <div className="overflow-x-auto max-h-44 overflow-y-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50">
                      <tr className="text-left text-slate-500 border-b border-slate-200">
                        <th className="py-2 px-3 font-medium">Machine</th>
                        <th className="py-2 px-3 font-medium">Organisation</th>
                        <th className="py-2 px-3 font-medium">Last Seen</th>
                        <th className="py-2 px-3 font-medium">Sync</th>
                        <th className="py-2 px-3 font-medium">Seat Status</th>
                        <th className="py-2 px-3 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {centralMachines.map((m) => (
                        <tr key={m.installation_id} className="hover:bg-slate-50">
                          <td className="py-2 px-3">
                            <div className="font-medium text-slate-900">{m.machine_name || 'Workstation'}</div>
                            <div className="font-mono text-[11px] text-slate-500">{m.installation_id}</div>
                          </td>
                          <td className="py-2 px-3 text-slate-700">{m.organization_name || m.organization_id}</td>
                          <td className="py-2 px-3 font-mono text-slate-600">{m.last_seen_at.slice(0, 19)}</td>
                          <td className="py-2 px-3 font-mono text-slate-700">v{m.last_synced_version}</td>
                          <td className="py-2 px-3 font-mono font-medium">
                            <span className={m.status === 'ACTIVE' ? 'text-emerald-700' : 'text-red-700'}>
                              {m.status}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => handleToggleMachineSeat(m.organization_id, m.installation_id, m.status)}
                              className={`hover:underline cursor-pointer ${
                                m.status === 'ACTIVE' ? 'text-red-600' : 'text-emerald-700'
                              }`}
                            >
                              {m.status === 'ACTIVE' ? 'Disable Seat' : 'Enable Seat'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* This Installation Suspension / Kill-Switch */}
            <div className="border-t border-slate-200 pt-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs">
                <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
                  <span>This Machine Access Control ({licenseStatus?.installationId})</span>
                </div>
                <div className="text-slate-500 mt-0.5">
                  Current state: <span className="font-mono font-medium text-slate-800">{licenseStatus?.status}</span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!licenseStatus?.isSuspended ? (
                  <>
                    <input
                      value={suspendReason}
                      onChange={(e) => setSuspendReason(e.target.value)}
                      placeholder="Suspension reason (e.g. Unpaid invoice)"
                      className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg w-56"
                    />
                    <button
                      type="button"
                      onClick={() => handleToggleSuspension(true)}
                      className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Suspend Machine
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleToggleSuspension(false)}
                    className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Reinstate Machine
                  </button>
                )}
              </div>
            </div>

            {/* Issued Licences Registry */}
            <div className="border-t border-slate-200 pt-4">
              <h4 className="text-xs font-semibold text-slate-700 mb-2">Issued Licences Registry</h4>
              <div className="overflow-x-auto max-h-52 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-slate-500 border-b border-slate-200">
                      <th className="py-2 font-medium">Licence ID</th>
                      <th className="py-2 font-medium">Business</th>
                      <th className="py-2 font-medium">Scope</th>
                      <th className="py-2 font-medium">Plan / Limits</th>
                      <th className="py-2 font-medium">Expires</th>
                      <th className="py-2 font-medium">Status</th>
                      <th className="py-2 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {issuedLicenses.map((lic) => (
                      <tr key={lic.id} className="hover:bg-slate-50">
                        <td className="py-2 font-mono text-slate-900">{lic.license_id}</td>
                        <td className="py-2 text-slate-800">{lic.licensee_name}</td>
                        <td className="py-2 font-mono text-slate-600">
                          {lic.installation_id === '*' ? `Org Fleet (${lic.max_machines || 5} PCs)` : lic.installation_id}
                        </td>
                        <td className="py-2 font-mono tabular-nums text-slate-700">
                          {lic.plan} · {lic.max_users}u
                        </td>
                        <td className="py-2 font-mono text-slate-600">{lic.expires_at || 'Lifetime'}</td>
                        <td className="py-2 font-mono font-medium text-slate-800">{lic.status}</td>
                        <td className="py-2 text-right whitespace-nowrap space-x-3">
                          <button
                            type="button"
                            onClick={() => void handleCopy(lic.license_key, lic.license_id)}
                            className="text-emerald-700 hover:underline cursor-pointer"
                          >
                            {copiedId === lic.license_id ? 'Copied' : 'Copy Key'}
                          </button>
                          {lic.status === 'ACTIVE' &&
                            cloudUser?.emailVerified &&
                            ownerControl?.publicKeyPem &&
                            !centralLicenses.some((cl) => cl.license_id === lic.license_id) && (
                              <button
                                type="button"
                                onClick={async () => {
                                  setError('');
                                  setSuccess('');
                                  try {
                                    await publishLicenseOrgToCloud({
                                      licenseKey: lic.license_key,
                                      ownerPublicKeyPem: ownerControl.publicKeyPem,
                                    });
                                    setSuccess(`Published ${lic.license_id} to Cloud Sync.`);
                                    await loadOwnerPortal();
                                  } catch (err) {
                                    setError(formatCloudError(err));
                                  }
                                }}
                                className="text-slate-700 hover:underline cursor-pointer"
                              >
                                Publish to Cloud
                              </button>
                            )}
                          {lic.status === 'ACTIVE' && (
                            <button
                              type="button"
                              onClick={() => handleRevoke(lic.license_id)}
                              className="text-red-600 hover:underline cursor-pointer"
                            >
                              Revoke
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {issuedLicenses.length === 0 && (
                  <p className="text-xs text-slate-500 py-6 text-center">No licences issued yet.</p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
