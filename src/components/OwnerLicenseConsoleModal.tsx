import React, { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, Lock, ShieldAlert, ShieldCheck, Unlock, X } from 'lucide-react';
import { apiFetch, getOwnerToken, setOwnerToken } from '../lib/api.ts';
import type {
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
  const [latestIssuedKey, setLatestIssuedKey] = useState('');
  const [copiedId, setCopiedId] = useState('');

  // Issue form
  const [targetInstId, setTargetInstId] = useState('');
  const [licenseeName, setLicenseeName] = useState('');
  const [plan, setPlan] = useState<LicensePlan>('PRO_YARD');
  const [maxUsers, setMaxUsers] = useState('10');
  const [expiresAt, setExpiresAt] = useState(() => addDaysYmd(365));
  const [notes, setNotes] = useState('');
  const [applyImmediately, setApplyImmediately] = useState(true);

  // Suspension control
  const [suspendReason, setSuspendReason] = useState('');
  const [showPublicKey, setShowPublicKey] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const loadOwnerPortal = async () => {
    try {
      const ctrl = await apiFetch<OwnerControlStatus>('/api/owner/status');
      setOwnerControl(ctrl);
      if (getOwnerToken()) {
        const res = await apiFetch<{
          issuedLicenses: IssuedLicenseRecord[];
          licenseStatus: LicenseStatusSummary;
          ownerControl: OwnerControlStatus;
        }>('/api/owner/licenses', { ownerAuth: true });
        setIssuedLicenses(res.issuedLicenses);
        setOwnerControl(res.ownerControl);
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
    setTargetInstId(licenseStatus?.installationId || '');
    setLicenseeName(businessName || licenseStatus?.licenseeName || '');
    void loadOwnerPortal();
  }, [open, licenseStatus?.installationId, businessName]);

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
        appliedStatus: LicenseStatusSummary | null;
      }>('/api/owner/licenses/issue', {
        method: 'POST',
        ownerAuth: true,
        body: JSON.stringify({
          installationId: targetInstId,
          licenseeName,
          plan,
          maxUsers: Number(maxUsers),
          expiresAt: expiresAt.trim() || null,
          notes,
          applyImmediately,
        }),
      });
      setLatestIssuedKey(res.licenseKey);
      setSuccess(
        res.appliedStatus
          ? `Issued ${res.license.license_id} and activated immediately on this installation.`
          : `Signed licence key ${res.license.license_id} issued. Copy and share it with the client.`
      );
      await loadOwnerPortal();
      onLicenseChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleRevoke = async (licenseId: string) => {
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/owner/licenses/${encodeURIComponent(licenseId)}/revoke`, {
        method: 'POST',
        ownerAuth: true,
        body: JSON.stringify({ reason: 'Revoked by App Owner from Owner Console' }),
      });
      setSuccess(`Licence ${licenseId} has been revoked.`);
      await loadOwnerPortal();
      onLicenseChanged();
    } catch (err) {
      setError((err as Error).message);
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
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-4xl p-6 space-y-5 my-8">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-emerald-700" />
              <span>App Owner Licence Control Console</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Sign cryptographic offline licence keys, control seat limits &amp; expiries, or suspend installations.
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
            <div className="font-semibold text-slate-900">Verify-Only Customer Installation</div>
            <p>
              This installation is configured with an App Owner public verification key only and cannot issue or sign
              licence keys. Share your Installation ID (<span className="font-mono">{licenseStatus?.installationId}</span>)
              with the App Owner to obtain a signed licence key.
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
                <h4 className="text-sm font-semibold text-slate-900">Issue &amp; Sign New Licence Key</h4>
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
                      Ed25519 Public Key (embed via LICENSE_PUBLIC_KEY in customer builds)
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

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Target Installation ID (or * for any)
                  </label>
                  <input
                    required
                    value={targetInstId}
                    onChange={(e) => setTargetInstId(e.target.value)}
                    placeholder="HTJ-XXXX-XXXX-XXXX"
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Licensee Business Name</label>
                  <input
                    required
                    minLength={2}
                    value={licenseeName}
                    onChange={(e) => setLicenseeName(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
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
                    placeholder="e.g. Annual M-Pesa subscription"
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
                  <span className="text-xs font-semibold text-emerald-900">Generated Signed Licence Key</span>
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

            {/* This Installation Suspension / Kill-Switch */}
            <div className="border-t border-slate-200 pt-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs">
                <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
                  <span>This Installation Access Control ({licenseStatus?.installationId})</span>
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
                      Suspend Installation
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleToggleSuspension(false)}
                    className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Reinstate Installation
                  </button>
                )}
              </div>
            </div>

            {/* Issued Licences Registry */}
            <div className="border-t border-slate-200 pt-4">
              <h4 className="text-xs font-semibold text-slate-700 mb-2">Issued Licences Registry</h4>
              <div className="overflow-x-auto max-h-56 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-slate-500 border-b border-slate-200">
                      <th className="py-2 font-medium">Licence ID</th>
                      <th className="py-2 font-medium">Business</th>
                      <th className="py-2 font-medium">Installation ID</th>
                      <th className="py-2 font-medium">Plan / Seats</th>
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
                        <td className="py-2 font-mono text-slate-600">{lic.installation_id}</td>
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
