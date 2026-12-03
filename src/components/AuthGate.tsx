import React, { useEffect, useState } from 'react';
import { CheckCircle2, Cloud, CloudDownload, ExternalLink, Loader2, Lock, ShieldCheck, TreePine, UserCheck } from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  apiFetch,
  getTauriBackendPort,
  isSafeImageDataUrl,
  isTauriDesktop,
  openDesktopBrowserUrl,
  setAuthToken,
} from '../lib/api.ts';
import {
  formatCloudError,
  getGoogleAuthFallbackUrl,
  isEmbeddedIframe,
  signInWithGoogleCloud,
  subscribeCloudAuth,
  subscribeCloudAuthError,
} from '../lib/firebase.ts';
import { joinOrganizationViaFirebase } from '../lib/firebaseSync.ts';
import type { AuthUser } from '../types/erp.ts';

const JOIN_DRAFT_KEY = 'timber_erp_join_draft_v1';

function readJoinDraft(): { setupTab?: 'register' | 'join'; licenseKey?: string; machineName?: string } {
  try {
    const raw = sessionStorage.getItem(JOIN_DRAFT_KEY);
    return raw ? (JSON.parse(raw) as { setupTab?: 'register' | 'join'; licenseKey?: string; machineName?: string }) : {};
  } catch {
    return {};
  }
}

interface AuthGateProps {
  bootstrapped: boolean;
  branding: {
    businessName: string;
    businessLogo: string;
  };
  defaultCentralServerUrl?: string;
  onOrganizationJoined?: (info: {
    branding: { businessName: string; businessLogo: string };
    bootstrapped: boolean;
  }) => void;
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthGate({
  bootstrapped,
  branding,
  defaultCentralServerUrl = '',
  onOrganizationJoined,
  onAuthenticated,
}: AuthGateProps) {
  const initialDraft = !bootstrapped ? readJoinDraft() : {};
  const [setupTab, setSetupTab] = useState<'register' | 'join'>(
    initialDraft.setupTab === 'join' ? 'join' : 'register'
  );
  const [isBootstrapMode, setIsBootstrapMode] = useState(!bootstrapped);

  // New organization registration fields
  const [businessName, setBusinessName] = useState('');
  const [businessLocation, setBusinessLocation] = useState('');
  const [businessPhone, setBusinessPhone] = useState('');
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Central organization join / optional initial link
  const [useCustomUrl, setUseCustomUrl] = useState(
    Boolean(defaultCentralServerUrl && defaultCentralServerUrl.startsWith('http'))
  );
  const [centralServerUrl, setCentralServerUrl] = useState(
    defaultCentralServerUrl && defaultCentralServerUrl.startsWith('http') ? defaultCentralServerUrl : ''
  );
  const [licenseKey, setLicenseKey] = useState(initialDraft.licenseKey || '');
  const [machineName, setMachineName] = useState(initialDraft.machineName || '');
  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [cloudConnecting, setCloudConnecting] = useState(false);
  const [awaitingFirstAdminChoice, setAwaitingFirstAdminChoice] = useState(false);

  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setIsBootstrapMode(!bootstrapped);
  }, [bootstrapped]);

  useEffect(() => {
    return subscribeCloudAuth((u) => {
      setCloudUser(u);
      setCloudConnecting(false);
    });
  }, []);

  useEffect(() => {
    return subscribeCloudAuthError((errMsg) => {
      if (errMsg) {
        setCloudConnecting(false);
        setError(errMsg);
      }
    });
  }, []);

  useEffect(() => {
    if (!isBootstrapMode) return;
    try {
      sessionStorage.setItem(
        JOIN_DRAFT_KEY,
        JSON.stringify({ setupTab, licenseKey, machineName })
      );
    } catch {
      // ignore storage failure
    }
  }, [isBootstrapMode, setupTab, licenseKey, machineName]);

  useEffect(() => {
    if (defaultCentralServerUrl && defaultCentralServerUrl.startsWith('http') && !centralServerUrl) {
      setCentralServerUrl(defaultCentralServerUrl);
      setUseCustomUrl(true);
    }
  }, [defaultCentralServerUrl, centralServerUrl]);

  const handleConnectGoogle = async () => {
    setError('');
    setNotice('');
    setCloudConnecting(true);
    try {
      const signedInUser = await signInWithGoogleCloud();
      setCloudUser(signedInUser);
      setNotice(
        `Google connected (${signedInUser.email}). Paste your Organisation Licence Key below and click "Activate Licence & Sync Data".`
      );
    } catch (err) {
      setError(formatCloudError(err));
    } finally {
      setCloudConnecting(false);
    }
  };

  const handleJoinOrganization = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setAwaitingFirstAdminChoice(false);
    setLoading(true);
    try {
      const res =
        useCustomUrl && centralServerUrl.trim()
          ? await apiFetch<{
              joined: boolean;
              hasSnapshot: boolean;
              organizationName: string;
              version: number;
              bootstrapped: boolean;
              branding: { businessName: string; businessLogo: string };
            }>('/api/auth/join-organization', {
              method: 'POST',
              body: JSON.stringify({
                centralServerUrl: centralServerUrl.trim(),
                licenseKey: licenseKey.trim(),
                machineName: machineName.trim() || undefined,
              }),
            })
          : await joinOrganizationViaFirebase({
              licenseKey: licenseKey.trim(),
              machineName: machineName.trim() || undefined,
            });

      onOrganizationJoined?.({
        branding: res.branding,
        bootstrapped: res.bootstrapped,
      });
      if (res.bootstrapped) {
        try {
          sessionStorage.removeItem(JOIN_DRAFT_KEY);
        } catch {
          // ignore
        }
        setUsername('');
        setPassword('');
        setSetupTab('register');
        setIsBootstrapMode(false);
        setNotice(
          `Joined ${res.organizationName || res.branding.businessName} (v${res.version}). Sign in below with your organisation username and password.`
        );
      } else {
        setBusinessName(res.organizationName || '');
        setAwaitingFirstAdminChoice(true);
        setNotice(
          `Licence activated for ${res.organizationName}, but no staff accounts have been synced to the cloud from an existing computer yet. Run Cloud Sync on your existing computer first and click "Activate Licence & Sync Data" again, or create the first Admin account if this is the primary computer.`
        );
      }
    } catch (err) {
      setError(formatCloudError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    if (isBootstrapMode) {
      if (businessName.trim().length < 2) {
        setError('Please enter your timber yard or business name.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }
    setLoading(true);
    try {
      const endpoint = isBootstrapMode ? '/api/auth/bootstrap' : '/api/auth/login';
      const body = isBootstrapMode
        ? {
            businessName: businessName.trim(),
            businessLocation: businessLocation.trim(),
            businessPhone: businessPhone.trim(),
            username: username.trim(),
            fullName: fullName.trim(),
            email: email.trim(),
            password,
            centralServerUrl: centralServerUrl.trim() || undefined,
            licenseKey: licenseKey.trim() || undefined,
            machineName: machineName.trim() || undefined,
          }
        : { username: username.trim(), password };
      const res = await apiFetch<{ token: string; user: AuthUser }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError((err as Error).message);
      if (isBootstrapMode && (err as Error).message.includes('already been claimed')) {
        setIsBootstrapMode(false);
      }
    } finally {
      setLoading(false);
    }
  };

  const displayBrandName = isBootstrapMode
    ? businessName.trim() || 'Timber & Joinery ERP'
    : branding.businessName || 'Timber & Joinery ERP';

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="lg:col-span-5 bg-slate-900 text-slate-100 p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-3 text-emerald-400">
              {!isBootstrapMode && isSafeImageDataUrl(branding.businessLogo) ? (
                <img
                  src={branding.businessLogo}
                  alt={displayBrandName}
                  className="w-9 h-9 object-contain rounded-lg bg-white p-1 shrink-0"
                />
              ) : (
                <TreePine className="w-6 h-6 shrink-0" />
              )}
              <span className="font-display text-lg font-semibold tracking-tight text-white">
                {displayBrandName}
              </span>
            </div>
            <h1 className="font-display text-2xl font-semibold text-white mt-6 leading-snug">
              Timber Inventory, Sales &amp; Manufacturing Ledger
            </h1>
            <p className="text-sm text-slate-300 mt-3 leading-relaxed">
              Offline-first SQLite operations workstation with central organisation licensing and multi-machine cloud sync.
              Work smoothly offline and sync automatically when online.
            </p>
          </div>

          <div className="pt-8 border-t border-slate-800 space-y-2.5 text-xs text-slate-400">
            <div className="flex items-center justify-between">
              <span>Currency &amp; Timezone</span>
              <span className="font-mono text-slate-200">KES · Africa/Nairobi</span>
            </div>
            <div className="flex items-center justify-between">
              <span>Persistence Engine</span>
              <span className="font-mono text-slate-200">Local SQLite + Central Sync</span>
            </div>
            <div className="flex items-center justify-between">
              <span>Operation Mode</span>
              <span className="font-mono text-slate-200">Offline-First Desktop</span>
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 p-8 lg:p-10">
          {isBootstrapMode && (
            <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-lg mb-5">
              <button
                type="button"
                onClick={() => {
                  setSetupTab('register');
                  setError('');
                  setNotice('');
                }}
                className={`py-2 px-3 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  setupTab === 'register'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                New Organisation Setup
              </button>
              <button
                type="button"
                onClick={() => {
                  setSetupTab('join');
                  setError('');
                  setNotice('');
                }}
                className={`py-2 px-3 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  setupTab === 'join'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Join Existing Organisation
              </button>
            </div>
          )}

          <div className="flex items-center gap-2 text-xs font-medium text-emerald-700">
            {!isBootstrapMode ? (
              <Lock className="w-4 h-4" />
            ) : setupTab === 'join' ? (
              <CloudDownload className="w-4 h-4" />
            ) : (
              <ShieldCheck className="w-4 h-4" />
            )}
            <span>
              {!isBootstrapMode
                ? 'Authorized Staff Sign-In'
                : setupTab === 'join'
                  ? 'Link Computer to Organisation Licence'
                  : 'New Installation · Registration'}
            </span>
          </div>

          <h2 className="font-display text-xl font-semibold text-slate-900 mt-1.5">
            {!isBootstrapMode
              ? 'Sign in to Yard Operations'
              : setupTab === 'join'
                ? 'Sync Accounts & Yard Data with Licence Key'
                : 'Register Your Business & Admin Account'}
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            {!isBootstrapMode
              ? 'Enter your staff username or email and password to access your assigned workspace modules.'
              : setupTab === 'join'
                ? 'Connect this PC to your organisation licence to automatically download staff accounts, inventory, and sales.'
                : 'First-time setup on this computer. Register your timber yard and administrator credentials locally—no prior online login is required.'}
          </p>

          {error && (
            <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
              {error}
            </div>
          )}
          {notice && (
            <div className="mt-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
              {notice}
            </div>
          )}

          {isBootstrapMode && setupTab === 'join' ? (
            <form onSubmit={handleJoinOrganization} className="mt-6 space-y-4">
              {!useCustomUrl && (
                <div
                  className={`p-3 rounded-lg border flex flex-wrap items-center justify-between gap-2 text-xs ${
                    cloudUser?.emailVerified
                      ? 'bg-emerald-50 border-emerald-200'
                      : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div className="flex items-center gap-2 text-slate-700">
                    {cloudConnecting ? (
                      <Loader2 className="w-4 h-4 text-emerald-700 animate-spin shrink-0" />
                    ) : cloudUser?.emailVerified ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                    ) : (
                      <Cloud className="w-4 h-4 text-emerald-700 shrink-0" />
                    )}
                    <div>
                      <div className="font-medium text-slate-900">
                        {cloudConnecting
                          ? 'Connecting to Google Account...'
                          : cloudUser?.emailVerified
                            ? `Connected to ${cloudUser.email || 'Google Cloud'}`
                            : cloudUser
                              ? `Signed in (${cloudUser.email || 'account'}) — email unverified`
                              : 'Built-In Cloud Sync (No Server URL Needed)'}
                      </div>
                      <div className="text-[11px] text-slate-600">
                        {cloudConnecting
                          ? 'Finish signing in inside the Google pop-up window.'
                          : cloudUser?.emailVerified
                            ? 'Google Cloud Sync ready. Paste your Organisation Licence Key below.'
                            : 'Click Connect Google first, or we will prompt automatically on Activate.'}
                      </div>
                    </div>
                  </div>
                    <button
                      type="button"
                      disabled={cloudConnecting || loading}
                      onClick={() => void handleConnectGoogle()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-60 rounded-md text-xs font-medium text-slate-800 cursor-pointer whitespace-nowrap"
                    >
                      {cloudConnecting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>
                        {cloudConnecting
                          ? 'Connecting...'
                          : cloudUser?.emailVerified
                            ? 'Switch Account'
                            : 'Connect Google'}
                      </span>
                    </button>
                  </div>
                )}

              {!useCustomUrl &&
                !cloudUser?.emailVerified &&
                (isEmbeddedIframe() || error.toLowerCase().includes('pop-up')) &&
                (() => {
                  const fallbackUrl = getGoogleAuthFallbackUrl(isTauriDesktop(), getTauriBackendPort());
                  if (!fallbackUrl) return null;
                  return (
                    <div className="p-3 rounded-lg bg-slate-900 text-white flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span>
                        {isTauriDesktop()
                          ? 'Desktop WebView blocked the pop-up? Connect Google via your local browser window (syncs the same database):'
                          : 'Inside an embedded preview frame, Chrome blocks Google pop-ups. Open this app in a full browser tab to connect:'}
                      </span>
                      {isTauriDesktop() ? (
                        <button
                          type="button"
                          onClick={async () => {
                            setError('');
                            try {
                              await openDesktopBrowserUrl(fallbackUrl);
                              setNotice(
                                `Opened ${fallbackUrl} in your Windows browser. Connect Google & Activate there, then return here to sign in.`
                              );
                            } catch (err) {
                              setError(
                                `${(err as Error).message} You can also open ${fallbackUrl} manually in Chrome or Edge.`
                              );
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-medium rounded-md whitespace-nowrap cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Open in Windows Browser</span>
                        </button>
                      ) : (
                        <a
                          href={fallbackUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-medium rounded-md whitespace-nowrap"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Open in Full Tab</span>
                        </a>
                      )}
                    </div>
                  );
                })()}

              {awaitingFirstAdminChoice && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
                  <span>Is this the very first computer setting up {businessName || 'this organisation'}?</span>
                  <button
                    type="button"
                    onClick={() => {
                      setAwaitingFirstAdminChoice(false);
                      setSetupTab('register');
                    }}
                    className="px-2.5 py-1 bg-amber-900 text-white rounded font-medium cursor-pointer whitespace-nowrap"
                  >
                    Create First Admin Account
                  </button>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Organisation Licence Key
                </label>
                <textarea
                  rows={3}
                  required
                  value={licenseKey}
                  onChange={(e) => setLicenseKey(e.target.value)}
                  placeholder="Paste HTJ1.... organisation licence key"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Computer / Branch Name (Optional)
                </label>
                <input
                  type="text"
                  value={machineName}
                  onChange={(e) => setMachineName(e.target.value)}
                  placeholder="e.g. Front Counter PC 2"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              {useCustomUrl && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Custom Self-Hosted Hub URL</label>
                  <input
                    type="url"
                    required
                    value={centralServerUrl}
                    onChange={(e) => setCentralServerUrl(e.target.value)}
                    placeholder="https://your-central-server.run.app"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors cursor-pointer"
              >
                <CloudDownload className="w-4 h-4" />
                <span>{loading ? 'Verifying Licence & Syncing Data...' : 'Activate Licence & Sync Data'}</span>
              </button>

              <div className="text-center">
                <button
                  type="button"
                  onClick={() => setUseCustomUrl((v) => !v)}
                  className="text-[11px] text-slate-500 hover:text-slate-800 underline cursor-pointer"
                >
                  {useCustomUrl
                    ? 'Use built-in Cloud Sync instead (no URL needed)'
                    : 'Advanced: Use custom self-hosted hub URL instead'}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              {isBootstrapMode && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Business / Timber Yard Name</label>
                    <input
                      type="text"
                      required
                      value={businessName}
                      onChange={(e) => setBusinessName(e.target.value)}
                      placeholder="e.g. Nakuru Timber & Joinery Yard"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Yard Location (Optional)</label>
                      <input
                        type="text"
                        value={businessLocation}
                        onChange={(e) => setBusinessLocation(e.target.value)}
                        placeholder="e.g. Industrial Area, Nairobi"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Business Phone (Optional)</label>
                      <input
                        type="text"
                        value={businessPhone}
                        onChange={(e) => setBusinessPhone(e.target.value)}
                        placeholder="+254 700 000 000"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Administrator Full Name</label>
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="e.g. Samuel Mwangi"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Email (Optional)</label>
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="owner@yourtimberyard.co.ke"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                    </div>
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {isBootstrapMode ? 'Admin Username' : 'Username or Email'}
                </label>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={isBootstrapMode ? 'Choose a username (min. 3 characters)' : 'Enter username or email'}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  autoComplete={isBootstrapMode ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Minimum 6 characters"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              {isBootstrapMode && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Confirm Password</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter password"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>

                  {licenseKey && (
                    <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600">
                      Organisation licence key ready to activate and publish upon setup.
                    </div>
                  )}
                </>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors cursor-pointer"
              >
                <UserCheck className="w-4 h-4" />
                <span>
                  {loading
                    ? 'Creating Local Account...'
                    : isBootstrapMode
                      ? 'Complete Registration & Start Workspace'
                      : 'Sign In'}
                </span>
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
