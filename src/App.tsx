import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Boxes,
  ClipboardList,
  Factory,
  Hammer,
  LayoutDashboard,
  Layers,
  LogOut,
  Menu,
  PackageCheck,
  Receipt,
  Scissors,
  Settings,
  ShoppingBag,
  TreePine,
  Truck,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { AuthGate } from './components/AuthGate.tsx';
import {
  apiFetch,
  isSafeImageDataUrl,
  setAuthToken,
  setOwnerToken,
  syncTauriBackendDiagnostics,
  type TauriBackendDiagnostics,
} from './lib/api.ts';
import { subscribeCloudAuth } from './lib/firebase.ts';
import { syncNowViaFirebase } from './lib/firebaseSync.ts';
import type { AuthUser, LicenseStatusSummary, NavSectionId, SyncStatusSummary } from './types/erp.ts';
import { DashboardView } from './views/DashboardView.tsx';
import { TimberCatalogueView } from './views/TimberCatalogueView.tsx';
import { PartiesView } from './views/PartiesView.tsx';
import { PurchasesView } from './views/PurchasesView.tsx';
import { RawInventoryView } from './views/RawInventoryView.tsx';
import { DirectTimberSalesView } from './views/DirectTimberSalesView.tsx';
import { OffcutManagementView } from './views/OffcutManagementView.tsx';
import { ProductsAndBomView } from './views/ProductsAndBomView.tsx';
import { ManufacturingView } from './views/ManufacturingView.tsx';
import { FinishedGoodsAndSalesView } from './views/FinishedGoodsAndSalesView.tsx';
import { LedgerAndReportsView } from './views/LedgerAndReportsView.tsx';
import { AdminAndSettingsView } from './views/AdminAndSettingsView.tsx';

interface NavItem {
  id: NavSectionId;
  label: string;
  group: string;
  icon: React.ComponentType<{ className?: string }>;
  requiredPerm?: string;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', group: 'Overview', icon: LayoutDashboard, requiredPerm: 'inventory.view' },
  { id: 'timber-catalogue', label: 'Timber Catalogue', group: 'Raw Timber', icon: BookOpen, requiredPerm: 'inventory.view' },
  { id: 'suppliers', label: 'Suppliers', group: 'Raw Timber', icon: Truck, requiredPerm: 'inventory.view' },
  { id: 'purchases', label: 'Purchases', group: 'Raw Timber', icon: ShoppingBag, requiredPerm: 'inventory.view' },
  { id: 'raw-inventory', label: 'Raw Timber Inventory', group: 'Raw Timber', icon: Layers, requiredPerm: 'inventory.view' },
  { id: 'timber-sales', label: 'Direct Timber Sales', group: 'Raw Timber', icon: Receipt, requiredPerm: 'sales.timber' },
  { id: 'offcuts', label: 'Offcut Management', group: 'Raw Timber', icon: Scissors, requiredPerm: 'inventory.view' },
  { id: 'product-catalogue', label: 'Product Catalogue', group: 'Manufacturing', icon: Boxes, requiredPerm: 'inventory.view' },
  { id: 'bom', label: 'Bill of Materials', group: 'Manufacturing', icon: ClipboardList, requiredPerm: 'inventory.view' },
  { id: 'production-planning', label: 'Production Planning', group: 'Manufacturing', icon: Hammer, requiredPerm: 'manufacturing.plan' },
  { id: 'manufacturing', label: 'Manufacturing', group: 'Manufacturing', icon: Factory, requiredPerm: 'inventory.view' },
  { id: 'finished-goods', label: 'Finished Products', group: 'Manufacturing', icon: PackageCheck, requiredPerm: 'inventory.view' },
  { id: 'product-sales', label: 'Product Sales', group: 'Manufacturing', icon: Receipt, requiredPerm: 'sales.product' },
  { id: 'customers', label: 'Customers', group: 'Accounts & Audit', icon: Users, requiredPerm: 'inventory.view' },
  { id: 'ledger', label: 'Stock Movement Ledger', group: 'Accounts & Audit', icon: Layers, requiredPerm: 'inventory.view' },
  { id: 'reports', label: 'Financial Reports', group: 'Accounts & Audit', icon: BarChart3, requiredPerm: 'reports.view' },
  { id: 'users', label: 'User Management', group: 'Administration', icon: UserCog, requiredPerm: 'users.manage' },
  { id: 'settings', label: 'Settings & Backups', group: 'Administration', icon: Settings, requiredPerm: 'settings.manage' },
];

export default function App() {
  const [bootChecked, setBootChecked] = useState(false);
  const [bootError, setBootError] = useState('');
  const [bootDiag, setBootDiag] = useState<TauriBackendDiagnostics | null>(null);
  const [bootstrapped, setBootstrapped] = useState(false);
  const [branding, setBranding] = useState<{ businessName: string; businessLogo: string }>({
    businessName: 'Timber & Joinery ERP',
    businessLogo: '',
  });
  const [defaultCentralUrl, setDefaultCentralUrl] = useState('');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatusSummary | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatusSummary | null>(null);
  const [cloudUid, setCloudUid] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<NavSectionId>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  useEffect(() => {
    return subscribeCloudAuth((u) => {
      setCloudUid(u && u.emailVerified ? u.uid : null);
    });
  }, []);

  const checkAuthStatus = async (retries = 25) => {
    setBootError('');
    setBootDiag(null);
    await syncTauriBackendDiagnostics();
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await apiFetch<{
          bootstrapped: boolean;
          branding?: { businessName: string; businessLogo: string };
          defaultCentralServerUrl?: string;
        }>('/api/auth/status');
        setBootstrapped(res.bootstrapped);
        if (res.branding) {
          setBranding(res.branding);
        }
        if (res.defaultCentralServerUrl) {
          setDefaultCentralUrl(res.defaultCentralServerUrl);
        }
        setBootChecked(true);
        return;
      } catch (err) {
        const diag = await syncTauriBackendDiagnostics();
        if (diag && (diag.spawnError || diag.processExited)) {
          setBootDiag(diag);
          setBootError(diag.spawnError || `Local SQLite backend ${diag.processExited}`);
          setBootChecked(true);
          return;
        }
        if (attempt < retries) {
          await new Promise((resolve) => setTimeout(resolve, 400));
        } else {
          if (diag) setBootDiag(diag);
          setBootError((err as Error).message || 'Unable to connect to local SQLite backend.');
          setBootChecked(true);
        }
      }
    }
  };

  useEffect(() => {
    void checkAuthStatus();
  }, []);

  useEffect(() => {
    if (!bootChecked || bootError || user || bootstrapped) return;
    const pollStatus = () => {
      apiFetch<{
        bootstrapped: boolean;
        branding?: { businessName: string; businessLogo: string };
      }>('/api/auth/status')
        .then((res) => {
          if (res.bootstrapped) {
            setBootstrapped(true);
            if (res.branding) setBranding(res.branding);
          }
        })
        .catch(() => null);
    };
    const timer = setInterval(pollStatus, 4000);
    window.addEventListener('focus', pollStatus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', pollStatus);
    };
  }, [bootChecked, bootError, user, bootstrapped]);

  useEffect(() => {
    const name = branding.businessName || 'Timber & Joinery ERP';
    document.title = `${name} · Timber Inventory, Sales & Manufacturing`;
  }, [branding.businessName]);

  useEffect(() => {
    if (!user) return;
    setBootstrapped(true);
    const refreshMeta = () => {
      apiFetch<Record<string, string>>('/api/settings')
        .then((sett) => {
          setBranding({
            businessName: sett.business_name || 'Timber & Joinery ERP',
            businessLogo: sett.business_logo || '',
          });
        })
        .catch(() => {
          // Keep existing branding if settings fetch fails
        });
      apiFetch<{ syncStatus: SyncStatusSummary; licenseStatus: LicenseStatusSummary }>('/api/sync/status')
        .then((res) => {
          setSyncStatus(res.syncStatus);
          setLicenseStatus(res.licenseStatus);
          const usesHttp = Boolean(
            res.syncStatus.centralServerUrl && res.syncStatus.centralServerUrl.startsWith('http')
          );
          if (!usesHttp && res.licenseStatus.hasSignedKey && cloudUid && navigator.onLine) {
            void syncNowViaFirebase({ interactive: false })
              .then((syncRes) => {
                setSyncStatus(syncRes.syncStatus);
                setLicenseStatus(syncRes.licenseStatus);
              })
              .catch(() => {
                // Keep offline queue safely
              });
          }
        })
        .catch(() => {
          apiFetch<LicenseStatusSummary>('/api/license/status')
            .then((lic) => setLicenseStatus(lic))
            .catch(() => {});
        });
    };
    refreshMeta();
    const timer = setInterval(refreshMeta, 30 * 1000);
    const onOnline = () => refreshMeta();
    window.addEventListener('online', onOnline);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', onOnline);
    };
  }, [user, cloudUid]);

  if (!bootChecked) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        Starting local SQLite workspace...
      </div>
    );
  }

  if (bootError) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="text-center space-y-2">
            <TreePine className="w-8 h-8 text-emerald-700 mx-auto" />
            <h1 className="font-display text-lg font-semibold text-slate-900">
              Local Desktop Service Not Ready
            </h1>
            <p className="text-sm text-slate-600">
              {bootError}. Ensure Node.js 22+ is available and retry connecting to the local SQLite database.
            </p>
          </div>
          {bootDiag && (
            <div className="bg-slate-900 text-slate-200 rounded-lg p-3 text-xs font-mono space-y-1 overflow-x-auto">
              <div>Port: {bootDiag.port}</div>
              <div>Node: {bootDiag.nodeExe || '(unset)'} ({bootDiag.nodeExists ? 'found' : 'missing'})</div>
              <div>Server: {bootDiag.serverEntry || '(unset)'} ({bootDiag.serverExists ? 'found' : 'missing'})</div>
              {bootDiag.processExited && <div>Process: {bootDiag.processExited}</div>}
              {bootDiag.logTail && (
                <pre className="mt-2 pt-2 border-t border-slate-700 whitespace-pre-wrap text-amber-300">
                  {bootDiag.logTail}
                </pre>
              )}
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              setBootChecked(false);
              void checkAuthStatus(6);
            }}
            className="w-full py-2.5 px-4 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg cursor-pointer"
          >
            Retry Local Connection
          </button>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthGate
        bootstrapped={bootstrapped}
        branding={branding}
        defaultCentralServerUrl={defaultCentralUrl}
        onOrganizationJoined={(info) => {
          setBranding(info.branding);
          setBootstrapped(info.bootstrapped);
        }}
        onAuthenticated={(u) => setUser(u)}
      />
    );
  }

  const hasPerm = (perm?: string) => !perm || user.permissions.includes(perm);
  const visibleNav = NAV_ITEMS.filter((item) => hasPerm(item.requiredPerm));
  const groups = Array.from(new Set(visibleNav.map((i) => i.group)));
  const currentItem = NAV_ITEMS.find((i) => i.id === activeTab) ?? NAV_ITEMS[0];

  const handleSignOut = () => {
    setAuthToken(null);
    setOwnerToken(null);
    setUser(null);
    setLicenseStatus(null);
    setActiveTab('dashboard');
    void checkAuthStatus(1);
  };

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/50 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`no-print fixed lg:static inset-y-0 left-0 z-40 w-64 bg-slate-900 text-slate-200 flex flex-col shrink-0 transition-transform duration-150 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="h-14 px-4 flex items-center justify-between gap-2 border-b border-slate-800">
          <div className="flex items-center gap-2.5 min-w-0">
            {isSafeImageDataUrl(branding.businessLogo) ? (
              <img
                src={branding.businessLogo}
                alt={branding.businessName}
                className="w-7 h-7 object-contain rounded bg-white p-0.5 shrink-0"
              />
            ) : (
              <TreePine className="w-5 h-5 text-emerald-400 shrink-0" />
            )}
            <span
              className="font-display text-sm font-semibold text-white truncate"
              title={branding.businessName}
            >
              {branding.businessName || 'Highland Timber & Joinery Ltd'}
            </span>
          </div>
          <button
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden p-1 text-slate-400 hover:text-white cursor-pointer"
            aria-label="Close navigation"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          {groups.map((grp) => (
            <div key={grp}>
              <div className="px-2.5 pb-1.5 text-xs font-medium text-slate-400">{grp}</div>
              <div className="space-y-0.5">
                {visibleNav
                  .filter((i) => i.group === grp)
                  .map((item) => {
                    const Icon = item.icon;
                    const active = item.id === activeTab;
                    return (
                      <button
                        key={item.id}
                        onClick={() => {
                          setActiveTab(item.id);
                          setSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-2.5 px-2.5 py-2 text-xs font-medium rounded-lg transition-colors cursor-pointer text-left ${
                          active
                            ? 'bg-emerald-700 text-white'
                            : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
              </div>
            </div>
          ))}
        </nav>

        <div className="p-4 border-t border-slate-800 text-xs">
          <div className="font-medium text-white truncate">{user.fullName}</div>
          <div className="text-slate-400 mt-0.5">
            {user.roleName} · <span className="font-mono">@{user.username}</span>
          </div>
          <button
            onClick={handleSignOut}
            className="mt-3 w-full flex items-center justify-center gap-1.5 py-1.5 px-3 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="no-print h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900 rounded-lg cursor-pointer"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm font-medium text-slate-500 truncate">
              <span>{currentItem.group}</span>
              <span className="mx-2 text-slate-300">/</span>
              <span className="font-display font-semibold text-slate-900">{currentItem.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-3.5 shrink-0 text-xs">
            <div className="hidden md:flex items-center gap-2 text-slate-700 font-medium">
              {isSafeImageDataUrl(branding.businessLogo) && (
                <img
                  src={branding.businessLogo}
                  alt={branding.businessName}
                  className="w-6 h-6 object-contain rounded border border-slate-200 bg-white p-0.5 shrink-0"
                />
              )}
              <span className="truncate max-w-[220px]">
                {branding.businessName || 'Highland Timber & Joinery Ltd'}
              </span>
            </div>
            <span className="hidden xl:inline font-mono text-slate-500">KES · Africa/Nairobi · SQLite Local</span>
            {syncStatus?.isConfigured && (
              <button
                type="button"
                onClick={() => hasPerm('settings.manage') && setActiveTab('settings')}
                className={`hidden md:inline font-mono text-xs whitespace-nowrap ${
                  hasPerm('settings.manage') ? 'cursor-pointer hover:underline' : 'cursor-default'
                } ${
                  syncStatus.lastSyncStatus === 'OFFLINE' || syncStatus.pendingChanges > 0
                    ? 'text-amber-700'
                    : 'text-slate-600'
                }`}
                title={
                  syncStatus.centralServerUrl === 'firebase://cloud' || !syncStatus.centralServerUrl
                    ? 'Built-In Cloud Sync (Firebase)'
                    : syncStatus.centralServerUrl
                }
              >
                {syncStatus.lastSyncStatus === 'OFFLINE'
                  ? `Offline (${syncStatus.pendingChanges} queued)`
                  : syncStatus.pendingChanges > 0
                    ? `Sync queued (${syncStatus.pendingChanges})`
                    : `Synced v${syncStatus.lastSyncedVersion}`}
              </button>
            )}
            {licenseStatus && (
              <button
                type="button"
                onClick={() => hasPerm('settings.manage') && setActiveTab('settings')}
                className={`hidden sm:inline font-mono text-xs whitespace-nowrap ${
                  hasPerm('settings.manage') ? 'cursor-pointer hover:underline' : 'cursor-default'
                } ${licenseStatus.isOperational ? 'text-emerald-700' : 'text-red-700 font-semibold'}`}
                title={`Installation ${licenseStatus.installationId}`}
              >
                {licenseStatus.status === 'ACTIVE'
                  ? `Licence: ${licenseStatus.plan}`
                  : licenseStatus.status === 'TRIAL'
                    ? `Trial: ${licenseStatus.daysRemaining ?? 0}d left`
                    : `Licence ${licenseStatus.status}`}
              </button>
            )}
            {hasPerm('sales.timber') && activeTab !== 'timber-sales' && (
              <button
                onClick={() => setActiveTab('timber-sales')}
                className="px-3.5 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-medium rounded-lg whitespace-nowrap cursor-pointer"
              >
                New Timber Sale
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          {licenseStatus && !licenseStatus.isOperational && (
            <div className="no-print mb-5 p-4 bg-red-50 border border-red-200 rounded-xl flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-red-900">
                <div className="font-semibold text-sm">
                  Operations Locked · Licence {licenseStatus.status}
                </div>
                <div className="mt-0.5">
                  {licenseStatus.reason || 'An active licence key from the App Owner is required to record transactions.'}{' '}
                  <span className="font-mono">({licenseStatus.installationId})</span>
                </div>
              </div>
              {hasPerm('settings.manage') && activeTab !== 'settings' && (
                <button
                  type="button"
                  onClick={() => setActiveTab('settings')}
                  className="px-3.5 py-2 bg-red-700 hover:bg-red-800 text-white text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                >
                  Open Licence Activation
                </button>
              )}
            </div>
          )}
          {activeTab === 'dashboard' && (
            <DashboardView onNavigate={setActiveTab} canManageSettings={hasPerm('settings.manage')} />
          )}
          {activeTab === 'timber-catalogue' && (
            <TimberCatalogueView canManage={hasPerm('catalog.manage')} />
          )}
          {activeTab === 'suppliers' && <PartiesView mode="suppliers" />}
          {activeTab === 'customers' && <PartiesView mode="customers" />}
          {activeTab === 'purchases' && <PurchasesView canConfirm={hasPerm('purchases.confirm')} />}
          {activeTab === 'raw-inventory' && (
            <RawInventoryView canAdjust={hasPerm('inventory.adjust')} canManageCatalog={hasPerm('catalog.manage')} />
          )}
          {activeTab === 'timber-sales' && (
            <DirectTimberSalesView
              canConvert={hasPerm('inventory.adjust')}
              canManageCatalog={hasPerm('catalog.manage')}
            />
          )}
          {activeTab === 'offcuts' && <OffcutManagementView canAssess={hasPerm('offcuts.assess')} />}
          {activeTab === 'product-catalogue' && (
            <ProductsAndBomView mode="products" canManage={hasPerm('bom.manage')} />
          )}
          {activeTab === 'bom' && (
            <ProductsAndBomView mode="bom" canManage={hasPerm('bom.manage')} />
          )}
          {activeTab === 'production-planning' && (
            <ManufacturingView
              mode="planning"
              canExecute={hasPerm('manufacturing.execute')}
              canOverrideShortage={hasPerm('manufacturing.override_shortage')}
            />
          )}
          {activeTab === 'manufacturing' && (
            <ManufacturingView
              mode="manufacturing"
              canExecute={hasPerm('manufacturing.execute')}
              canOverrideShortage={hasPerm('manufacturing.override_shortage')}
            />
          )}
          {activeTab === 'finished-goods' && <FinishedGoodsAndSalesView mode="finished-goods" />}
          {activeTab === 'product-sales' && <FinishedGoodsAndSalesView mode="product-sales" />}
          {activeTab === 'ledger' && <LedgerAndReportsView mode="ledger" />}
          {activeTab === 'reports' && <LedgerAndReportsView mode="reports" />}
          {activeTab === 'users' && <AdminAndSettingsView mode="users" />}
          {activeTab === 'settings' && (
            <AdminAndSettingsView
              mode="settings"
              onBrandingUpdated={setBranding}
              onLicenseUpdated={setLicenseStatus}
              onSyncUpdated={setSyncStatus}
            />
          )}
        </main>
      </div>
    </div>
  );
}
