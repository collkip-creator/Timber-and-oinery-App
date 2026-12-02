import React, { useState } from 'react';
import { Lock, ShieldCheck, TreePine, UserCheck } from 'lucide-react';
import { apiFetch, isSafeImageDataUrl, setAuthToken } from '../lib/api.ts';
import type { AuthUser } from '../types/erp.ts';

interface AuthGateProps {
  bootstrapped: boolean;
  branding: {
    businessName: string;
    businessLogo: string;
  };
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthGate({ bootstrapped, branding, onAuthenticated }: AuthGateProps) {
  const [isBootstrapMode, setIsBootstrapMode] = useState(!bootstrapped);
  const [username, setUsername] = useState(!bootstrapped ? 'admin' : '');
  const [fullName, setFullName] = useState(!bootstrapped ? 'Yard Director' : '');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (isBootstrapMode && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const endpoint = isBootstrapMode ? '/api/auth/bootstrap' : '/api/auth/login';
      const body = isBootstrapMode
        ? { username, fullName, email, password }
        : { username, password };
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

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="lg:col-span-5 bg-slate-900 text-slate-100 p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-3 text-emerald-400">
              {isSafeImageDataUrl(branding.businessLogo) ? (
                <img
                  src={branding.businessLogo}
                  alt={branding.businessName}
                  className="w-9 h-9 object-contain rounded-lg bg-white p-1 shrink-0"
                />
              ) : (
                <TreePine className="w-6 h-6 shrink-0" />
              )}
              <span className="font-display text-lg font-semibold tracking-tight text-white">
                {branding.businessName || 'Highland Timber & Joinery Ltd'}
              </span>
            </div>
            <h1 className="font-display text-2xl font-semibold text-white mt-6 leading-snug">
              Timber Inventory, Sales &amp; Manufacturing Ledger
            </h1>
            <p className="text-sm text-slate-300 mt-3 leading-relaxed">
              Offline-first SQLite operations workstation for Kenyan timber yards and joinery workshops.
              Every foot, cut, offcut, and finished product accounted for in KES.
            </p>
          </div>

          <div className="pt-8 border-t border-slate-800 space-y-2.5 text-xs text-slate-400">
            <div className="flex items-center justify-between">
              <span>Currency &amp; Timezone</span>
              <span className="font-mono text-slate-200">KES · Africa/Nairobi</span>
            </div>
            <div className="flex items-center justify-between">
              <span>Persistence Engine</span>
              <span className="font-mono text-slate-200">Local SQLite WAL</span>
            </div>
            <div className="flex items-center justify-between">
              <span>Costing Standard</span>
              <span className="font-mono text-slate-200">FIFO / Weighted Avg</span>
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 p-8 lg:p-10">
          <div className="flex items-center gap-2 text-xs font-medium text-emerald-700">
            {isBootstrapMode ? <ShieldCheck className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
            <span>{isBootstrapMode ? 'First-Run System Setup' : 'Authorized Staff Sign-In'}</span>
          </div>

          <h2 className="font-display text-xl font-semibold text-slate-900 mt-1.5">
            {isBootstrapMode ? 'Claim System Administrator Account' : 'Sign in to Yard Operations'}
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            {isBootstrapMode
              ? 'Create the primary administrator credentials stored securely in the local SQLite database.'
              : 'Enter your staff username or email and password to access your assigned workspace modules.'}
          </p>

          {error && (
            <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {isBootstrapMode && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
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
                    placeholder="director@highlandtimber.co.ke"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {isBootstrapMode ? 'Admin Username' : 'Username or Email'}
              </label>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            {isBootstrapMode && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Confirm Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors cursor-pointer"
            >
              <UserCheck className="w-4 h-4" />
              <span>
                {loading
                  ? 'Verifying...'
                  : isBootstrapMode
                    ? 'Initialize System & Enter Workspace'
                    : 'Sign In'}
              </span>
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
