import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { apiFetch, downloadCsv, formatKes, formatNum } from '../lib/api.ts';
import type { TimberDimension, TimberSpecies } from '../types/erp.ts';

export function LedgerAndReportsView({ mode }: { mode: 'ledger' | 'reports' }) {
  const [species, setSpecies] = useState<TimberSpecies[]>([]);
  const [dimensions, setDimensions] = useState<TimberDimension[]>([]);

  // Ledger state
  const [movements, setMovements] = useState<Array<Record<string, unknown>>>([]);
  const [movType, setMovType] = useState('ALL');
  const [movSpecies, setMovSpecies] = useState('');
  const [movSearch, setMovSearch] = useState('');

  // Financial report state
  const [period, setPeriod] = useState('monthly');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [report, setReport] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState('');

  const loadMeta = async () => {
    const cat = await apiFetch<{ species: TimberSpecies[]; dimensions: TimberDimension[] }>('/api/catalogue');
    setSpecies(cat.species);
    setDimensions(cat.dimensions);
  };

  const loadLedger = async () => {
    try {
      const qs = new URLSearchParams();
      if (movType !== 'ALL') qs.set('movementType', movType);
      if (movSpecies) qs.set('speciesId', movSpecies);
      if (movSearch) qs.set('search', movSearch);
      const data = await apiFetch<Array<Record<string, unknown>>>(`/api/ledger?${qs.toString()}`);
      setMovements(data);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const loadReports = async () => {
    try {
      const qs = new URLSearchParams({ period });
      if (period === 'custom' && startDate && endDate) {
        qs.set('startDate', startDate);
        qs.set('endDate', endDate);
      }
      const data = await apiFetch<Record<string, unknown>>(`/api/reports/financial?${qs.toString()}`);
      setReport(data);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void loadMeta();
  }, []);

  useEffect(() => {
    if (mode === 'ledger') void loadLedger();
    else void loadReports();
  }, [mode, movType, movSpecies, movSearch, period, startDate, endDate]);

  if (mode === 'ledger') {
    return (
      <div className="space-y-4">
        {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900">
                Immutable Timber Movement Ledger
              </h3>
              <p className="text-xs text-slate-500">
                Chronological audit trail of every timber receipt, sale, cut, manufacturing issue, offcut, and wastage.
              </p>
            </div>
            <button
              onClick={() =>
                downloadCsv(
                  'timber-movement-ledger.csv',
                  ['Timestamp', 'Movement No', 'Type', 'Species', 'Dimension', 'Len (ft)', 'Pcs Delta', 'Ft Delta', 'Cost/ft', 'Value (KES)', 'Ref', 'User', 'Notes'],
                  movements.map((m) => [
                    String(m.created_at),
                    String(m.movement_no),
                    String(m.movement_type),
                    String(m.species_name),
                    String(m.dimension_label),
                    Number(m.original_length_ft),
                    Number(m.pieces_delta),
                    Number(m.linear_ft_delta),
                    Number(m.cost_per_ft_kes),
                    Number(m.total_value_kes),
                    String(m.reference_no),
                    String(m.user_name ?? ''),
                    String(m.notes),
                  ])
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
          </div>

          <div className="flex flex-wrap gap-2.5 text-xs">
            <select
              value={movType}
              onChange={(e) => setMovType(e.target.value)}
              className="px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
            >
              <option value="ALL">All Movement Types</option>
              <option value="PURCHASE_RECEIVED">Purchase Received</option>
              <option value="DIRECT_TIMBER_SALE">Direct Timber Sale</option>
              <option value="TIMBER_ISSUED_TO_PRODUCTION">Issued to Production</option>
              <option value="OFFCUT_RETURNED_TO_INVENTORY">Offcut Returned</option>
              <option value="OFFCUT_CONSUMED">Offcut Consumed</option>
              <option value="TIMBER_WASTAGE">Timber Wastage</option>
              <option value="STOCK_ADJUSTMENT">Stock Adjustment</option>
              <option value="STOCK_TRANSFER">Stock Transfer</option>
            </select>
            <select
              value={movSpecies}
              onChange={(e) => setMovSpecies(e.target.value)}
              className="px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
            >
              <option value="">All Species ({dimensions.length} dims)</option>
              {species.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
            <input
              value={movSearch}
              onChange={(e) => setMovSearch(e.target.value)}
              placeholder="Search reference, lot, or notes..."
              className="px-3 py-1.5 border border-slate-300 rounded-lg flex-1 min-w-[200px]"
            />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 font-medium">Timestamp (EAT)</th>
                  <th className="py-2 font-medium">Movement</th>
                  <th className="py-2 font-medium">Timber</th>
                  <th className="py-2 font-medium text-right">Pcs Δ</th>
                  <th className="py-2 font-medium text-right">Ft Δ</th>
                  <th className="py-2 font-medium text-right">Resulting Stock</th>
                  <th className="py-2 font-medium text-right">Value (KES)</th>
                  <th className="py-2 font-medium">Ref &amp; Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {movements.map((m) => (
                  <tr key={String(m.id)} className="hover:bg-slate-50">
                    <td className="py-2 pr-2 font-mono text-slate-600 whitespace-nowrap">{String(m.created_at)}</td>
                    <td className="py-2 pr-2 font-medium text-slate-900">{String(m.movement_type).replace(/_/g, ' ')}</td>
                    <td className="py-2 pr-2">
                      {String(m.species_name)} {String(m.dimension_label)} · {String(m.original_length_ft)} ft
                    </td>
                    <td className="py-2 text-right font-mono tabular-nums">
                      {Number(m.pieces_delta) > 0 ? `+${m.pieces_delta}` : String(m.pieces_delta)}
                    </td>
                    <td className="py-2 text-right font-mono tabular-nums">
                      {Number(m.linear_ft_delta) > 0
                        ? `+${formatNum(Number(m.linear_ft_delta))}`
                        : formatNum(Number(m.linear_ft_delta))}
                    </td>
                    <td className="py-2 text-right font-mono tabular-nums text-slate-600">
                      {String(m.resulting_pieces)} pcs ({formatNum(Number(m.resulting_linear_ft))} ft)
                    </td>
                    <td className="py-2 text-right font-mono tabular-nums font-medium text-slate-900">
                      {formatKes(Number(m.total_value_kes))}
                    </td>
                    <td className="py-2 pl-3 text-slate-600">
                      <span className="font-mono text-slate-800">{String(m.reference_no)}</span> · {String(m.notes)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {movements.length === 0 && (
              <p className="text-sm text-slate-500 py-8 text-center">No stock movement entries match these filters.</p>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Financial & Profitability Report
  const sections = (report?.sections ?? {}) as Record<string, Record<string, number>>;
  const breakdowns = (report?.breakdowns ?? {}) as Record<string, Array<Record<string, unknown>>>;
  const dateRange = (report?.dateRange ?? { start: '', end: '' }) as { start: string; end: string };

  return (
    <div className="space-y-6">
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}

      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="font-display text-base font-semibold text-slate-900">
            Financial Performance &amp; Timber Profitability Statement
          </h3>
          <p className="text-xs text-slate-500 font-mono">
            Period: {dateRange.start} to {dateRange.end} (Africa/Nairobi) · Purchases capitalized as Inventory until sold/consumed
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {['daily', 'weekly', 'monthly', 'annual', 'custom'].map((p) => (
              <button
                key={p}
                onClick={() => setPeriod(p)}
                className={`px-2.5 py-1 rounded font-medium capitalize cursor-pointer ${
                  period === p ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {p}
              </button>
            ))}
          </div>
          {period === 'custom' && (
            <>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="px-2 py-1 border border-slate-300 rounded font-mono"
              />
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="px-2 py-1 border border-slate-300 rounded font-mono"
              />
            </>
          )}
        </div>
      </div>

      {report && (
        <>
          {/* Sections A - H */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500">A. Direct Raw Timber Sales</div>
              <div className="font-mono tabular-nums text-xl font-semibold text-slate-900 mt-1">
                {formatKes(sections.A_directRawTimberSales?.revenueKes)}
              </div>
              <div className="text-xs text-slate-600 mt-1.5 font-mono">
                COGS: {formatKes(sections.A_directRawTimberSales?.cogsKes)} · GP:{' '}
                <span className="text-emerald-700 font-semibold">
                  {formatKes(sections.A_directRawTimberSales?.grossProfitKes)}
                </span>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500">B. Manufactured Product Sales</div>
              <div className="font-mono tabular-nums text-xl font-semibold text-slate-900 mt-1">
                {formatKes(sections.B_manufacturedProductSales?.revenueKes)}
              </div>
              <div className="text-xs text-slate-600 mt-1.5 font-mono">
                COGS: {formatKes(sections.B_manufacturedProductSales?.cogsKes)} · GP:{' '}
                <span className="text-emerald-700 font-semibold">
                  {formatKes(sections.B_manufacturedProductSales?.grossProfitKes)}
                </span>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500">H. Combined Gross &amp; Net Profit</div>
              <div className="font-mono tabular-nums text-xl font-semibold text-emerald-700 mt-1">
                {formatKes(sections.H_profitabilitySummary?.netProfitKes)}
              </div>
              <div className="text-xs text-slate-600 mt-1.5 font-mono">
                Gross: {formatKes(sections.H_profitabilitySummary?.combinedGrossProfitKes)} ({sections.H_profitabilitySummary?.grossMarginPct}%)
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500">G. Total Inventory Asset Value</div>
              <div className="font-mono tabular-nums text-xl font-semibold text-slate-900 mt-1">
                {formatKes(sections.G_inventoryValuation?.totalInventoryAssetKes)}
              </div>
              <div className="text-xs text-slate-600 mt-1.5 font-mono">
                Raw + Offcuts ({formatKes(sections.G_inventoryValuation?.reusableOffcutValueKes)}) + FG
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
              <h4 className="font-display text-sm font-semibold text-slate-900">
                C–F. Purchasing, Manufacturing Cost &amp; Wastage Accounting
              </h4>
              <div className="divide-y divide-slate-100">
                <div className="py-2 flex justify-between">
                  <span className="text-slate-600">C. Timber Purchased (Capitalized into Stock)</span>
                  <span className="font-mono font-medium text-slate-900">
                    {formatKes(sections.C_timberPurchasingAssetInflow?.totalPurchasedKes)}
                  </span>
                </div>
                <div className="py-2 flex justify-between">
                  <span className="text-slate-600">D. Manufacturing Gross Timber Issued</span>
                  <span className="font-mono text-slate-800">
                    {formatKes(sections.D_manufacturingMaterialConsumption?.grossTimberIssuedKes)}
                  </span>
                </div>
                <div className="py-2 flex justify-between">
                  <span className="text-slate-600">D. Less: Reusable Offcuts Recovered to Inventory</span>
                  <span className="font-mono text-emerald-700">
                    -{formatKes(sections.D_manufacturingMaterialConsumption?.offcutRecoveredKes)}
                  </span>
                </div>
                <div className="py-2 flex justify-between">
                  <span className="text-slate-600">D. Net Timber Consumed in Finished Goods</span>
                  <span className="font-mono font-medium text-slate-900">
                    {formatKes(sections.D_manufacturingMaterialConsumption?.netTimberConsumedKes)}
                  </span>
                </div>
                <div className="py-2 flex justify-between">
                  <span className="text-slate-600">E. Production Labour, Accessories &amp; Expenses</span>
                  <span className="font-mono text-slate-800">
                    {formatKes(
                      (sections.E_productionLabourAndExpenses?.labourCostKes ?? 0) +
                        (sections.E_productionLabourAndExpenses?.otherExpensesKes ?? 0) +
                        (sections.D_manufacturingMaterialConsumption?.otherMaterialsKes ?? 0)
                    )}
                  </span>
                </div>
                <div className="py-2 flex justify-between">
                  <span className="text-slate-600">F. Material Wastage Write-Offs</span>
                  <span className="font-mono text-red-700 font-medium">
                    {formatKes(sections.F_wastageCosts?.totalWastageKes)} ({formatNum(sections.F_wastageCosts?.totalWastageFt)} ft)
                  </span>
                </div>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
              <h4 className="font-display text-sm font-semibold text-slate-900">Payment Summaries by Method</h4>
              <table className="w-full">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-200">
                    <th className="py-1.5 font-medium">Direction</th>
                    <th className="py-1.5 font-medium">Method</th>
                    <th className="py-1.5 font-medium text-right">Count</th>
                    <th className="py-1.5 font-medium text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(breakdowns.paymentSummaries ?? []).map((p, i) => (
                    <tr key={i}>
                      <td className="py-2 text-slate-700">{String(p.direction).replace(/_/g, ' ')}</td>
                      <td className="py-2 font-medium text-slate-900">{String(p.payment_method)}</td>
                      <td className="py-2 text-right font-mono">{String(p.tx_count)}</td>
                      <td className="py-2 text-right font-mono font-medium">{formatKes(Number(p.total_kes))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {(breakdowns.paymentSummaries ?? []).length === 0 && (
                <p className="text-slate-500 py-4 text-center">No payments recorded in this period.</p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 text-xs">
              <h4 className="font-display text-sm font-semibold text-slate-900 mb-3">Revenue by Timber Species</h4>
              <table className="w-full">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-200">
                    <th className="py-1.5">Species</th>
                    <th className="py-1.5 text-right">Lin. Ft</th>
                    <th className="py-1.5 text-right">Revenue</th>
                    <th className="py-1.5 text-right">Gross Profit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(breakdowns.revenueBySpecies ?? []).map((r, i) => (
                    <tr key={i}>
                      <td className="py-2 font-medium text-slate-900">{String(r.species_name)}</td>
                      <td className="py-2 text-right font-mono">{formatNum(Number(r.linear_ft_sold))} ft</td>
                      <td className="py-2 text-right font-mono">{formatKes(Number(r.revenue_kes))}</td>
                      <td className="py-2 text-right font-mono text-emerald-700">{formatKes(Number(r.profit_kes))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {(breakdowns.revenueBySpecies ?? []).length === 0 && (
                <p className="text-slate-500 py-4 text-center">No raw timber sales in this period.</p>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 text-xs">
              <h4 className="font-display text-sm font-semibold text-slate-900 mb-3">
                Profitability by Manufactured Product
              </h4>
              <table className="w-full">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-200">
                    <th className="py-1.5">Product</th>
                    <th className="py-1.5 text-right">Sold</th>
                    <th className="py-1.5 text-right">Revenue</th>
                    <th className="py-1.5 text-right">Gross Profit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(breakdowns.productProfitability ?? []).map((r, i) => (
                    <tr key={i}>
                      <td className="py-2 font-medium text-slate-900">{String(r.product_name)}</td>
                      <td className="py-2 text-right font-mono">{String(r.units_sold)}</td>
                      <td className="py-2 text-right font-mono">{formatKes(Number(r.revenue_kes))}</td>
                      <td className="py-2 text-right font-mono text-emerald-700">{formatKes(Number(r.gross_profit_kes))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {(breakdowns.productProfitability ?? []).length === 0 && (
                <p className="text-slate-500 py-4 text-center">No finished product sales in this period.</p>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
