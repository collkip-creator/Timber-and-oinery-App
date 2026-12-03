import React, { useEffect, useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  Database,
  Download,
  ExternalLink,
  ImagePlus,
  KeyRound,
  RefreshCw,
  RotateCcw,
  Shield,
  Trash2,
  Upload,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  apiFetch,
  getAuthToken,
  getTauriBackendPort,
  isSafeImageDataUrl,
  isTauriDesktop,
  openDesktopBrowserUrl,
  resolveApiUrl,
} from '../lib/api.ts';
import {
  formatCloudError,
  getGoogleAuthFallbackUrl,
  isEmbeddedIframe,
  signInWithGoogleCloud,
  signOutGoogleCloud,
  subscribeCloudAuth,
  subscribeCloudAuthError,
} from '../lib/firebase.ts';
import { syncNowViaFirebase } from '../lib/firebaseSync.ts';
import { OwnerLicenseConsoleModal } from '../components/OwnerLicenseConsoleModal.tsx';
import type { LicenseStatusSummary, SyncStatusSummary } from '../types/erp.ts';

export function AdminAndSettingsView({
  mode,
  onBrandingUpdated,
  onLicenseUpdated,
  onSyncUpdated,
}: {
  mode: 'users' | 'settings';
  onBrandingUpdated?: (branding: { businessName: string; businessLogo: string }) => void;
  onLicenseUpdated?: (status: LicenseStatusSummary) => void;
  onSyncUpdated?: (syncStatus: SyncStatusSummary) => void;
}) {
  const [users, setUsers] = useState<Array<Record<string, unknown>>>([]);
  const [roles, setRoles] = useState<Array<{ id: number; name: string; description: string }>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [backups, setBackups] = useState<Array<{ filename: string; sizeBytes: number; modifiedAt: string }>>([]);
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatusSummary | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusSummary | null>(null);
  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [cloudConnecting, setCloudConnecting] = useState(false);
  const [showCustomUrl, setShowCustomUrl] = useState(false);
  const [centralUrlInput, setCentralUrlInput] = useState('');
  const [machineNameInput, setMachineNameInput] = useState('');
  const [syncBusy, setSyncBusy] = useState(false);
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [ownerModalOpen, setOwnerModalOpen] = useState(false);
  const [copiedInstId, setCopiedInstId] = useState(false);

  const [newUser, setNewUser] = useState({ username: '', fullName: '', email: '', roleId: '', password: '' });
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    return subscribeCloudAuth((u) => {
      setCloudUser(u);
      setCloudConnecting(false);
    });
  }, []);

  useEffect(() => {
    return subscribeCloudAuthError((msg) => {
      if (msg) {
        setCloudConnecting(false);
        setError(msg);
      }
    });
  }, []);

  const loadUsers = async () => {
    try {
      const [uRes, logs] = await Promise.all([
        apiFetch<{ users: Array<Record<string, unknown>>; roles: Array<{ id: number; name: string; description: string }> }>('/api/users'),
        apiFetch<Array<Record<string, unknown>>>('/api/audit-logs'),
      ]);
      setUsers(uRes.users);
      setRoles(uRes.roles);
      setAuditLogs(logs);
      if (!newUser.roleId && uRes.roles.length > 0) {
        setNewUser((prev) => ({ ...prev, roleId: String(uRes.roles[0].id) }));
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const loadSettings = async () => {
    try {
      const [sett, bkpList, lic, syncRes] = await Promise.all([
        apiFetch<Record<string, string>>('/api/settings'),
        apiFetch<Array<{ filename: string; sizeBytes: number; modifiedAt: string }>>('/api/backups').catch(() => []),
        apiFetch<LicenseStatusSummary>('/api/license/status').catch(() => null),
        apiFetch<{ syncStatus: SyncStatusSummary; licenseStatus: LicenseStatusSummary }>('/api/sync/status').catch(
          () => null
        ),
      ]);
      setSettings(sett);
      setBackups(bkpList);
      if (lic) {
        setLicenseStatus(lic);
        onLicenseUpdated?.(lic);
      }
      if (syncRes?.syncStatus) {
        setSyncStatus(syncRes.syncStatus);
        const storedUrl = syncRes.syncStatus.centralServerUrl || '';
        const isHttp = storedUrl.startsWith('http');
        setCentralUrlInput(isHttp ? storedUrl : '');
        setShowCustomUrl(isHttp);
        setMachineNameInput(syncRes.syncStatus.machineName || '');
        onSyncUpdated?.(syncRes.syncStatus);
      }
      onBrandingUpdated?.({
        businessName: sett.business_name || 'Highland Timber & Joinery Ltd',
        businessLogo: sett.business_logo || '',
      });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleSaveSyncConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const targetUrl = showCustomUrl && centralUrlInput.trim() ? centralUrlInput.trim() : 'firebase://cloud';
      const res = await apiFetch<{ syncStatus: SyncStatusSummary; licenseStatus: LicenseStatusSummary }>(
        '/api/sync/config',
        {
          method: 'PUT',
          body: JSON.stringify({
            centralServerUrl: targetUrl,
            machineName: machineNameInput,
          }),
        }
      );
      setSyncStatus(res.syncStatus);
      setLicenseStatus(res.licenseStatus);
      onSyncUpdated?.(res.syncStatus);
      onLicenseUpdated?.(res.licenseStatus);
      setSuccess('Cloud sync configuration saved.');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleSyncNow = async () => {
    setError('');
    setSuccess('');
    setSyncBusy(true);
    try {
      const usesHttp = showCustomUrl && centralUrlInput.trim().startsWith('http');
      const res = usesHttp
        ? await apiFetch<{
            ok: boolean;
            offline: boolean;
            message: string;
            syncStatus: SyncStatusSummary;
            licenseStatus: LicenseStatusSummary;
          }>('/api/sync/now', {
            method: 'POST',
            body: JSON.stringify({
              centralServerUrl: centralUrlInput.trim(),
            }),
          })
        : await syncNowViaFirebase({ interactive: true });

      setSyncStatus(res.syncStatus);
      setLicenseStatus(res.licenseStatus);
      onSyncUpdated?.(res.syncStatus);
      onLicenseUpdated?.(res.licenseStatus);
      if (res.offline || !res.ok) {
        setError(res.message);
      } else {
        setSuccess(res.message);
        await loadSettings();
      }
    } catch (err) {
      setError(formatCloudError(err));
    } finally {
      setSyncBusy(false);
    }
  };

  const handleActivateLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const updated = await apiFetch<LicenseStatusSummary>('/api/license/activate', {
        method: 'POST',
        body: JSON.stringify({ licenseKey: licenseKeyInput }),
      });
      setLicenseStatus(updated);
      setLicenseKeyInput('');
      onLicenseUpdated?.(updated);
      await loadSettings();
      if (cloudUser?.emailVerified && !(showCustomUrl && centralUrlInput.trim().startsWith('http'))) {
        try {
          const syncRes = await syncNowViaFirebase({ interactive: false });
          setSyncStatus(syncRes.syncStatus);
          onSyncUpdated?.(syncRes.syncStatus);
        } catch {
          // Will sync on next automatic pass
        }
      }
      setSuccess(`Licence ${updated.licenseId} activated (${updated.plan}, ${updated.maxUsers} users / ${updated.maxMachines} machines).`);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleCopyInstId = async () => {
    if (!licenseStatus?.installationId) return;
    try {
      await navigator.clipboard.writeText(licenseStatus.installationId);
      setCopiedInstId(true);
      setTimeout(() => setCopiedInstId(false), 1800);
    } catch {
      // ignore clipboard restriction
    }
  };

  useEffect(() => {
    if (mode === 'users') void loadUsers();
    else void loadSettings();
  }, [mode]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({ ...newUser, roleId: Number(newUser.roleId) }),
      });
      setNewUser((prev) => ({ ...prev, username: '', fullName: '', email: '', password: '' }));
      setSuccess('Staff account created.');
      await loadUsers();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleToggleUser = async (id: number, currentActive: number) => {
    setError('');
    try {
      await apiFetch(`/api/users/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: currentActive !== 1 }),
      });
      await loadUsers();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const updated = await apiFetch<Record<string, string>>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(settings),
      });
      setSettings(updated);
      onBrandingUpdated?.({
        businessName: updated.business_name || 'Highland Timber & Joinery Ltd',
        businessLogo: updated.business_logo || '',
      });
      setSuccess('System configuration saved and branding updated.');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleLogoFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setSuccess('');

    const allowedTypes = ['image/png', 'image/jpeg', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      setError('Please upload a PNG, JPEG, or WebP logo image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Logo image file must be under 5 MB.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const rawDataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!rawDataUrl) return;

      const img = new Image();
      img.onload = () => {
        const maxDim = 256;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const scale = Math.min(maxDim / width, maxDim / height);
          width = Math.max(1, Math.round(width * scale));
          height = Math.max(1, Math.round(height * scale));
        } else if (rawDataUrl.length <= 750_000 && isSafeImageDataUrl(rawDataUrl)) {
          setSettings((prev) => ({ ...prev, business_logo: rawDataUrl }));
          return;
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          setError('Could not process logo image in browser.');
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const outputType = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
        const compressed = canvas.toDataURL(outputType, 0.9);
        if (!isSafeImageDataUrl(compressed) || compressed.length > 900_000) {
          setError('Processed logo exceeds size limit. Please choose a smaller image.');
          return;
        }
        setSettings((prev) => ({ ...prev, business_logo: compressed }));
      };
      img.onerror = () => {
        setError('Could not read the selected image file.');
      };
      img.src = rawDataUrl;
    };
    reader.onerror = () => {
      setError('Failed to read selected logo file.');
    };
    reader.readAsDataURL(file);
  };

  const handleCreateBackup = async () => {
    setError('');
    setSuccess('');
    try {
      const res = await apiFetch<{ filename: string }>('/api/backups', { method: 'POST' });
      setSuccess(`Local SQLite backup created: ${res.filename}`);
      await loadSettings();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleDownloadBackup = async (filename: string) => {
    const token = getAuthToken();
    const res = await fetch(resolveApiUrl(`/api/backups/${encodeURIComponent(filename)}/download`), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleRestoreBackup = async (filename: string) => {
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/backups/${encodeURIComponent(filename)}/restore`, { method: 'POST' });
      setSuccess(`Database restored cleanly from ${filename}.`);
      await loadSettings();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleUploadRestore = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    setSuccess('');
    try {
      const buf = await file.arrayBuffer();
      await apiFetch('/api/backups/restore-upload', {
        method: 'POST',
        rawBody: true,
        headers: { 'Content-Type': 'application/octet-stream' },
        body: buf,
      });
      setSuccess(`Database restored from uploaded file (${file.name}).`);
      await loadSettings();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (mode === 'users') {
    return (
      <div className="space-y-6">
        {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}
        {success && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800">{success}</div>}

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          <form onSubmit={handleCreateUser} className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h3 className="font-display text-base font-semibold text-slate-900">Create Staff Account</h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
              <input
                required
                value={newUser.fullName}
                onChange={(e) => setNewUser({ ...newUser, fullName: e.target.value })}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Username</label>
              <input
                required
                minLength={3}
                value={newUser.username}
                onChange={(e) => setNewUser({ ...newUser, username: e.target.value })}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Role &amp; Permissions</label>
              <select
                value={newUser.roleId}
                onChange={(e) => setNewUser({ ...newUser, roleId: e.target.value })}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
              >
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Initial Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={newUser.password}
                onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <button type="submit" className="w-full py-2 px-4 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg cursor-pointer">
              Create Staff User
            </button>
          </form>

          <div className="xl:col-span-8 bg-white border border-slate-200 rounded-xl p-5">
            <h3 className="font-display text-base font-semibold text-slate-900 mb-3">Registered Users &amp; Roles</h3>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 font-medium">User</th>
                  <th className="py-2 font-medium">Role</th>
                  <th className="py-2 font-medium">Status</th>
                  <th className="py-2 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((u) => (
                  <tr key={String(u.id)}>
                    <td className="py-2.5">
                      <div className="font-medium text-slate-900">{String(u.full_name)}</div>
                      <div className="font-mono text-slate-500">@{String(u.username)}</div>
                    </td>
                    <td className="py-2.5 text-slate-700">{String(u.role_name)}</td>
                    <td className="py-2.5">{Number(u.is_active) === 1 ? 'Active' : 'Disabled'}</td>
                    <td className="py-2.5 text-right">
                      <button
                        onClick={() => handleToggleUser(Number(u.id), Number(u.is_active))}
                        className="text-emerald-700 hover:underline font-medium cursor-pointer"
                      >
                        {Number(u.is_active) === 1 ? 'Disable' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-3">
            <Shield className="w-4 h-4 text-slate-600" />
            <h3 className="font-display text-base font-semibold text-slate-900">Security &amp; Transaction Audit Log</h3>
          </div>
          <div className="overflow-x-auto max-h-80 overflow-y-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 font-medium">Timestamp</th>
                  <th className="py-2 font-medium">User</th>
                  <th className="py-2 font-medium">Action</th>
                  <th className="py-2 font-medium">Entity</th>
                  <th className="py-2 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((l) => (
                  <tr key={String(l.id)}>
                    <td className="py-1.5 font-mono text-slate-500 whitespace-nowrap">{String(l.created_at)}</td>
                    <td className="py-1.5 font-mono text-slate-800">{String(l.username)}</td>
                    <td className="py-1.5 font-medium text-slate-900">{String(l.action)}</td>
                    <td className="py-1.5 font-mono text-slate-600">{String(l.entity_type)} #{String(l.entity_id)}</td>
                    <td className="py-1.5 font-mono text-slate-500 truncate max-w-md">{String(l.details_json)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  // Settings & Local SQLite Backups
  return (
    <div className="space-y-6">
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}
      {success && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800">{success}</div>}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <form onSubmit={handleSaveSettings} className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h3 className="font-display text-base font-semibold text-slate-900">Business &amp; Costing Configuration</h3>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Business Name</label>
            <input
              required
              minLength={2}
              maxLength={120}
              value={settings.business_name || ''}
              onChange={(e) => setSettings({ ...settings, business_name: e.target.value })}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Business Logo (Optional · PNG, JPEG, or WebP)
            </label>
            <div className="flex flex-wrap items-center gap-3 p-3 bg-slate-50 border border-slate-200 rounded-lg">
              {isSafeImageDataUrl(settings.business_logo) ? (
                <img
                  src={settings.business_logo}
                  alt={settings.business_name || 'Business Logo Preview'}
                  className="w-12 h-12 object-contain rounded-lg bg-white border border-slate-200 p-1 shrink-0"
                />
              ) : (
                <div className="w-12 h-12 rounded-lg bg-white border border-dashed border-slate-300 flex items-center justify-center text-slate-400 shrink-0">
                  <ImagePlus className="w-5 h-5" />
                </div>
              )}
              <div className="flex-1 min-w-[160px] space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0">
                    <Upload className="w-3.5 h-3.5" />
                    <span>{isSafeImageDataUrl(settings.business_logo) ? 'Change Logo' : 'Upload Logo'}</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={handleLogoFileChange}
                      className="hidden"
                    />
                  </label>
                  {isSafeImageDataUrl(settings.business_logo) && (
                    <button
                      type="button"
                      onClick={() => setSettings((prev) => ({ ...prev, business_logo: '' }))}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 border border-red-200 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-slate-500">
                  Displayed in the app header, sign-in screen, and printed sales receipts. Click Save Configuration to apply.
                </p>
              </div>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Yard Address / Location</label>
            <input
              value={settings.business_location || ''}
              onChange={(e) => setSettings({ ...settings, business_location: e.target.value })}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
              <input
                value={settings.business_phone || ''}
                onChange={(e) => setSettings({ ...settings, business_phone: e.target.value })}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Timber Costing Method</label>
              <select
                value={settings.costing_method || 'FIFO'}
                onChange={(e) => setSettings({ ...settings, costing_method: e.target.value })}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="FIFO">FIFO (First-In, First-Out)</option>
                <option value="WEIGHTED_AVERAGE">Weighted Average Cost</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Automatic Scheduled Backup</label>
              <select
                value={settings.auto_backup_enabled || 'true'}
                onChange={(e) => setSettings({ ...settings, auto_backup_enabled: e.target.value })}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="true">Enabled</option>
                <option value="false">Disabled</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Interval (Hours)</label>
              <input
                type="number"
                min="1"
                value={settings.auto_backup_interval_hours || '24'}
                onChange={(e) => setSettings({ ...settings, auto_backup_interval_hours: e.target.value })}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
          </div>
          <button type="submit" className="w-full py-2 px-4 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg cursor-pointer">
            Save Configuration
          </button>
        </form>

        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900">Local SQLite Database Backups</h3>
              <p className="text-xs text-slate-500">
                Create consistent local `.db` snapshots, download offline copies, or restore with integrity verification.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={handleCreateBackup}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-lg cursor-pointer"
              >
                <Database className="w-3.5 h-3.5" /> Create Manual Backup
              </button>
              <label className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium rounded-lg cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>Restore .db File</span>
                <input type="file" accept=".db" onChange={handleUploadRestore} className="hidden" />
              </label>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 font-medium">Backup Filename</th>
                  <th className="py-2 font-medium text-right">Size</th>
                  <th className="py-2 font-medium">Created</th>
                  <th className="py-2 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {backups.map((b) => (
                  <tr key={b.filename}>
                    <td className="py-2.5 font-mono text-slate-900">{b.filename}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums">{(b.sizeBytes / 1024).toFixed(1)} KB</td>
                    <td className="py-2.5 font-mono text-slate-600">{b.modifiedAt.slice(0, 19).replace('T', ' ')}</td>
                    <td className="py-2.5 text-right space-x-3 whitespace-nowrap">
                      <button
                        onClick={() => handleDownloadBackup(b.filename)}
                        className="inline-flex items-center gap-1 text-emerald-700 hover:underline cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" /> Download
                      </button>
                      <button
                        onClick={() => handleRestoreBackup(b.filename)}
                        className="inline-flex items-center gap-1 text-amber-700 hover:underline cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" /> Restore
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {backups.length === 0 && (
              <p className="text-sm text-slate-500 py-8 text-center">No manual or scheduled backups created yet.</p>
            )}
          </div>
        </div>
      </div>

      {/* Built-In Cloud Licensing & Multi-Machine Organisation Sync (Zero Central URL) */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
              <Cloud className="w-4 h-4 text-emerald-700" />
              <span>Cloud Licensing &amp; Multi-Machine Organisation Sync</span>
            </h3>
            <p className="text-xs text-slate-500">
              Built-in cloud sync (no server URL required). Work 100% offline on local SQLite and automatically sync
              licences, user accounts, and inventory across machines when online.
            </p>
          </div>
          <button
            type="button"
            disabled={syncBusy}
            onClick={() => void handleSyncNow()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncBusy ? 'animate-spin' : ''}`} />
            <span>{syncBusy ? 'Syncing...' : 'Verify Licence & Sync Now'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <form onSubmit={handleSaveSyncConfig} className="lg:col-span-6 space-y-3">
            {!showCustomUrl && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <div className="font-medium text-slate-900">Built-In Firebase Cloud Sync</div>
                  <div className="text-[11px] text-slate-500">
                    {cloudConnecting
                      ? 'Waiting for Google sign-in pop-up...'
                      : cloudUser?.emailVerified
                        ? `Connected to ${cloudUser.email}`
                        : cloudUser
                          ? `Signed in (${cloudUser.email || 'account'}) — email not verified`
                          : 'Sign in with Google to enable automatic multi-machine sync'}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {cloudUser?.emailVerified ? (
                    <button
                      type="button"
                      onClick={() => void signOutGoogleCloud()}
                      className="px-2.5 py-1.5 border border-slate-300 bg-white hover:bg-slate-100 rounded text-xs text-slate-700 cursor-pointer"
                    >
                      Disconnect
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={cloudConnecting}
                      onClick={async () => {
                        setError('');
                        setCloudConnecting(true);
                        try {
                          const user = await signInWithGoogleCloud();
                          setSuccess(`Connected Google account (${user.email}) for automatic Cloud Sync.`);
                        } catch (err) {
                          setError(formatCloudError(err));
                        } finally {
                          setCloudConnecting(false);
                        }
                      }}
                      className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white rounded text-xs font-medium cursor-pointer"
                    >
                      {cloudConnecting ? 'Connecting Google...' : 'Connect Google Sync'}
                    </button>
                  )}
                </div>
              </div>
            )}

            {!showCustomUrl &&
              !cloudUser?.emailVerified &&
              (isEmbeddedIframe() || error.toLowerCase().includes('pop-up')) &&
              (() => {
                const fallbackUrl = getGoogleAuthFallbackUrl(isTauriDesktop(), getTauriBackendPort());
                if (!fallbackUrl) return null;
                return (
                  <div className="p-2.5 bg-slate-900 text-white rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>
                      {isTauriDesktop()
                        ? 'If the desktop window blocks pop-ups, open localhost in Chrome/Edge to connect Google:'
                        : 'Embedded preview frames block Google pop-ups. Open in a full tab to connect Google:'}
                    </span>
                    {isTauriDesktop() ? (
                      <button
                        type="button"
                        onClick={async () => {
                          setError('');
                          try {
                            await openDesktopBrowserUrl(fallbackUrl);
                            setSuccess(`Opened ${fallbackUrl} in your Windows browser.`);
                          } catch (err) {
                            setError(
                              `${(err as Error).message} You can also open ${fallbackUrl} manually in Chrome or Edge.`
                            );
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded font-medium whitespace-nowrap cursor-pointer"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>Open in Browser</span>
                      </button>
                    ) : (
                      <a
                        href={fallbackUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded font-medium whitespace-nowrap"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>Open in Full Tab</span>
                      </a>
                    )}
                  </div>
                );
              })()}

            {showCustomUrl && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Custom Self-Hosted Hub URL</label>
                <input
                  type="url"
                  value={centralUrlInput}
                  onChange={(e) => setCentralUrlInput(e.target.value)}
                  placeholder="https://your-central-server.run.app"
                  className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">This Machine Name</label>
                <input
                  value={machineNameInput}
                  onChange={(e) => setMachineNameInput(e.target.value)}
                  placeholder="e.g. Yard Office PC 1"
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-2 border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
              >
                Save Machine Settings
              </button>
            </div>

            <div>
              <button
                type="button"
                onClick={() => setShowCustomUrl((v) => !v)}
                className="text-[11px] text-slate-500 hover:text-slate-800 underline cursor-pointer"
              >
                {showCustomUrl
                  ? 'Switch to built-in Cloud Sync (no URL needed)'
                  : 'Advanced: Configure a custom self-hosted hub URL'}
              </button>
            </div>
          </form>

          {syncStatus && (
            <div className="lg:col-span-6 grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs bg-slate-50 border border-slate-200 rounded-lg p-4">
              <div>
                <div className="text-slate-500">Sync Status</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">{syncStatus.lastSyncStatus}</div>
              </div>
              <div>
                <div className="text-slate-500">Organisation Rev</div>
                <div className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
                  v{syncStatus.lastSyncedVersion}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Offline Queue</div>
                <div className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
                  {syncStatus.pendingChanges} pending
                </div>
              </div>
              <div className="col-span-2 sm:col-span-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                <span>
                  Organisation ID: <code className="font-mono text-slate-800">{syncStatus.organizationId || '—'}</code>
                </span>
                <span>Last synced: {syncStatus.lastSyncAt ? syncStatus.lastSyncAt.slice(0, 19) : 'Never'}</span>
              </div>
              {syncStatus.lastSyncError && (
                <div className="col-span-2 sm:col-span-3 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                  {syncStatus.lastSyncError}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Software Licensing & App Owner Control */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-emerald-700" />
              <span>Software Licensing &amp; App Owner Control</span>
            </h3>
            <p className="text-xs text-slate-500">
              Cryptographic licence verification cached locally for offline operation and validated with the Central Hub online.
            </p>
          </div>
          {licenseStatus?.ownerControl?.canIssueLicenses !== false && (
            <button
              type="button"
              onClick={() => setOwnerModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
            >
              <Shield className="w-3.5 h-3.5" />
              <span>App Owner Licence Console</span>
            </button>
          )}
        </div>

        {licenseStatus && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-6 grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
              <div>
                <div className="text-slate-500">Licence Status</div>
                <div
                  className={`font-mono font-semibold text-sm mt-0.5 ${
                    licenseStatus.isOperational ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {licenseStatus.status}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Plan &amp; Seats</div>
                <div className="font-mono tabular-nums font-semibold text-slate-900 text-sm mt-0.5">
                  {licenseStatus.plan} · {licenseStatus.activeUsers}/{licenseStatus.maxUsers}u · {licenseStatus.maxMachines} PCs
                </div>
              </div>
              <div>
                <div className="text-slate-500">Validity</div>
                <div className="font-mono tabular-nums font-semibold text-slate-900 text-sm mt-0.5">
                  {licenseStatus.status === 'TRIAL'
                    ? `${licenseStatus.daysRemaining ?? 0} days left`
                    : licenseStatus.expiresAt
                      ? `${licenseStatus.expiresAt}`
                      : licenseStatus.hasSignedKey
                        ? 'Perpetual'
                        : 'Expired'}
                </div>
              </div>
              <div className="col-span-2 sm:col-span-3">
                <div className="text-slate-500 mb-1">Installation ID (this computer)</div>
                <div className="flex items-center gap-2">
                  <code className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded font-mono text-xs text-slate-900">
                    {licenseStatus.installationId}
                  </code>
                  <button
                    type="button"
                    onClick={handleCopyInstId}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 hover:bg-slate-50 rounded text-xs text-slate-700 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {copiedInstId ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedInstId ? 'Copied' : 'Copy ID'}</span>
                  </button>
                </div>
              </div>
              {licenseStatus.reason && (
                <div className="col-span-2 sm:col-span-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5">
                  {licenseStatus.reason}
                </div>
              )}
            </div>

            <form onSubmit={handleActivateLicense} className="lg:col-span-6 space-y-2.5">
              <label className="block text-xs font-medium text-slate-700">
                Activate or Renew Signed Organisation Licence Key
              </label>
              <textarea
                rows={3}
                required
                value={licenseKeyInput}
                onChange={(e) => setLicenseKeyInput(e.target.value)}
                placeholder="Paste HTJ1.... signed licence key here"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                >
                  Activate Licence Key
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      <OwnerLicenseConsoleModal
        open={ownerModalOpen}
        licenseStatus={licenseStatus}
        businessName={settings.business_name || ''}
        onClose={() => setOwnerModalOpen(false)}
        onLicenseChanged={() => {
          void loadSettings();
        }}
      />
    </div>
  );
}
