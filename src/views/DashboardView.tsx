import { useEffect, useState } from 'react';
import { ArrowRight, Database, Factory, Package, Scissors, ShoppingCart, TrendingUp } from 'lucide-react';
import { apiFetch, formatKes, formatNum } from '../lib/api.ts';
import type { NavSectionId } from '../types/erp.ts';

interface DashboardPayload {
  today: string;
  monthStart: string;
  rawInventory: { totalPieces: number; totalLinearFt: number; totalValueKes: number };
  offcuts: { reusablePieces: number; reusableFeet: number; reusableValueKes: number; pendingPieces: number };
  finishedGoods: { totalUnits: number; totalValueKes: number };
  monthlyPerformance: {
    rawTimberRevenueKes: number;
    rawTimberProfitKes: number;
    rawTimberSalesCount: number;
    productRevenueKes: number;
    productProfitKes: number;
    productSalesCount: number;
  };
  balances: { customerReceivablesKes: number; supplierPayablesKes: number };
  lowStockCategories: Array<{ species_name: string; dimension_label: string; pieces: number; linear_ft: number }>;
  recentMovements: Array<{
    id: number;
    movement_no: string;
    movement_type: string;
    species_name: string;
    dimension_label: string;
    pieces_delta: number;
    linear_ft_delta: number;
    reference_no: string;
    created_at: string;
  }>;
  activeBatches: Array<{
    id: number;
    batch_no: string;
    product_name: string;
    quantity_planned: number;
    production_date: string;
    status: string;
  }>;
}

export function DashboardView({
  onNavigate,
  canManageSettings,
}: {
  onNavigate: (tab: NavSectionId) => void;
  canManageSettings: boolean;
}) {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [seeding, setSeeding] = useState(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<DashboardPayload>('/api/dashboard');
      setData(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      await apiFetch('/api/system/seed-demo', { method: 'POST' });
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSeeding(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700">{error}</div>
    );
  }

  if (!data) return null;

  const isYardEmpty =
    data.rawInventory.totalPieces === 0 &&
    data.finishedGoods.totalUnits === 0 &&
    data.offcuts.reusablePieces === 0;

  return (
    <div className="space-y-6">
      {isYardEmpty && canManageSettings && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Start with Clean Records or Load Sample Kenyan Yard Data
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              Your SQLite database has species and cross-sectional dimensions initialized. You can begin recording
              purchases immediately or load sample Cypress, Pine, suppliers, and door BOMs to explore workflows.
            </p>
          </div>
          <button
            onClick={handleSeedDemo}
            disabled={seeding}
            className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Database className="w-4 h-4" />
            <span>{seeding ? 'Loading Sample Data...' : 'Load Sample Kenyan Yard Data'}</span>
          </button>
        </div>
      )}

      {/* Primary KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Raw Timber Valuation</div>
          <div className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-1.5">
            {formatKes(data.rawInventory.totalValueKes)}
          </div>
          <div className="text-xs text-slate-600 mt-2 font-mono tabular-nums">
            {data.rawInventory.totalPieces} pcs · {formatNum(data.rawInventory.totalLinearFt)} lin. ft
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Reusable Offcuts Asset</div>
          <div className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-1.5">
            {formatKes(data.offcuts.reusableValueKes)}
          </div>
          <div className="text-xs text-slate-600 mt-2 font-mono tabular-nums">
            {data.offcuts.reusablePieces} pcs · {formatNum(data.offcuts.reusableFeet)} ft
            {data.offcuts.pendingPieces > 0 && (
              <span className="text-amber-700"> · {data.offcuts.pendingPieces} pending</span>
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Finished Goods Stock</div>
          <div className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-1.5">
            {formatKes(data.finishedGoods.totalValueKes)}
          </div>
          <div className="text-xs text-slate-600 mt-2 font-mono tabular-nums">
            {data.finishedGoods.totalUnits} finished units ready for sale
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Receivables / Payables</div>
          <div className="font-mono tabular-nums text-lg font-semibold text-slate-900 mt-1.5">
            {formatKes(data.balances.customerReceivablesKes)}
          </div>
          <div className="text-xs text-slate-600 mt-2 font-mono tabular-nums">
            Customer Credit · Payables: {formatKes(data.balances.supplierPayablesKes)}
          </div>
        </div>
      </div>

      {/* Month-to-Date Split: Raw Timber Trading vs. Manufacturing Sales + Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Month-to-Date Revenue &amp; Gross Profit Split
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 font-mono">
                {data.monthStart} to {data.today} (Africa/Nairobi)
              </p>
            </div>
            <button
              onClick={() => onNavigate('reports')}
              className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-800 cursor-pointer whitespace-nowrap"
            >
              <span>Full P&amp;L Report</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-4">
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-500">1. Direct Raw Timber Trading</div>
              <div className="font-mono tabular-nums text-xl font-semibold text-slate-900">
                {formatKes(data.monthlyPerformance.rawTimberRevenueKes)}
              </div>
              <div className="text-xs text-emerald-700 font-mono tabular-nums">
                Gross Profit: {formatKes(data.monthlyPerformance.rawTimberProfitKes)} ·{' '}
                {data.monthlyPerformance.rawTimberSalesCount} sales
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-500">2. Manufactured Product Sales</div>
              <div className="font-mono tabular-nums text-xl font-semibold text-slate-900">
                {formatKes(data.monthlyPerformance.productRevenueKes)}
              </div>
              <div className="text-xs text-emerald-700 font-mono tabular-nums">
                Gross Profit: {formatKes(data.monthlyPerformance.productProfitKes)} ·{' '}
                {data.monthlyPerformance.productSalesCount} sales
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5">
          <h2 className="font-display text-base font-semibold text-slate-900 border-b border-slate-100 pb-3">
            Quick Operations
          </h2>
          <div className="grid grid-cols-2 gap-2.5 pt-4">
            <button
              onClick={() => onNavigate('purchases')}
              className="flex items-center gap-2 p-2.5 text-left text-xs font-medium text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer"
            >
              <Package className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>Receive Timber</span>
            </button>
            <button
              onClick={() => onNavigate('timber-sales')}
              className="flex items-center gap-2 p-2.5 text-left text-xs font-medium text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer"
            >
              <ShoppingCart className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>Sell Raw Timber</span>
            </button>
            <button
              onClick={() => onNavigate('manufacturing')}
              className="flex items-center gap-2 p-2.5 text-left text-xs font-medium text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer"
            >
              <Factory className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>Run Manufacturing</span>
            </button>
            <button
              onClick={() => onNavigate('offcuts')}
              className="flex items-center gap-2 p-2.5 text-left text-xs font-medium text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer"
            >
              <Scissors className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>Assess Offcuts</span>
            </button>
          </div>
        </div>
      </div>

      {/* Low Stock & Active Manufacturing + Recent Ledger */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <h2 className="font-display text-base font-semibold text-slate-900">Low Timber Stock Watchlist</h2>
            <button
              onClick={() => onNavigate('raw-inventory')}
              className="text-xs font-medium text-emerald-700 hover:text-emerald-800 cursor-pointer"
            >
              View Stock
            </button>
          </div>
          {data.lowStockCategories.length === 0 ? (
            <p className="text-sm text-slate-500 py-6">All active catalogue categories have adequate stock (&ge; 100 ft).</p>
          ) : (
            <div className="divide-y divide-slate-100 mt-2">
              {data.lowStockCategories.map((c, i) => (
                <div key={i} className="py-2.5 flex items-center justify-between text-sm">
                  <div>
                    <span className="font-medium text-slate-900">{c.species_name}</span>{' '}
                    <span className="text-slate-500">{c.dimension_label}</span>
                  </div>
                  <div className="font-mono tabular-nums text-xs text-amber-700 font-medium">
                    {c.pieces} pcs · {formatNum(c.linear_ft)} ft
                  </div>
                </div>
              ))}
            </div>
          )}

          {data.activeBatches.length > 0 && (
            <div className="mt-5 pt-4 border-t border-slate-200">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-semibold text-slate-700">Active Production Batches</h3>
                <button
                  onClick={() => onNavigate('manufacturing')}
                  className="text-xs text-emerald-700 hover:underline cursor-pointer"
                >
                  Open
                </button>
              </div>
              <div className="space-y-2">
                {data.activeBatches.map((b) => (
                  <div key={b.id} className="flex items-center justify-between text-xs py-1.5 border-b border-slate-100">
                    <div>
                      <span className="font-mono font-medium text-slate-900">{b.batch_no}</span> · {b.product_name}
                    </div>
                    <span className="font-mono text-amber-700">{b.quantity_planned} units · {b.status}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <h2 className="font-display text-base font-semibold text-slate-900">Recent Stock Movements</h2>
            <button
              onClick={() => onNavigate('ledger')}
              className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-800 cursor-pointer"
            >
              <TrendingUp className="w-3.5 h-3.5" />
              <span>Full Ledger</span>
            </button>
          </div>
          {data.recentMovements.length === 0 ? (
            <p className="text-sm text-slate-500 py-6">No stock movements recorded yet.</p>
          ) : (
            <div className="overflow-x-auto mt-2">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-200">
                    <th className="py-2 font-medium">Type</th>
                    <th className="py-2 font-medium">Timber</th>
                    <th className="py-2 font-medium text-right">Pieces</th>
                    <th className="py-2 font-medium text-right">Linear Ft</th>
                    <th className="py-2 font-medium">Ref</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.recentMovements.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50">
                      <td className="py-2 pr-2 font-medium text-slate-800">{m.movement_type.replace(/_/g, ' ')}</td>
                      <td className="py-2 pr-2 text-slate-600">
                        {m.species_name} {m.dimension_label}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums text-slate-900">
                        {m.pieces_delta > 0 ? `+${m.pieces_delta}` : m.pieces_delta}
                      </td>
                      <td className="py-2 text-right font-mono tabular-nums text-slate-900">
                        {m.linear_ft_delta > 0 ? `+${formatNum(m.linear_ft_delta)}` : formatNum(m.linear_ft_delta)}
                      </td>
                      <td className="py-2 pl-3 font-mono text-slate-500">{m.reference_no}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
