import React, { useEffect, useState } from 'react';
import { CheckCircle2, Play, Plus, Trash2 } from 'lucide-react';
import { apiFetch, formatKes, formatNum } from '../lib/api.ts';
import type { OffcutRecord, ProductRecord, StockLot, TimberDimension, TimberSpecies } from '../types/erp.ts';

interface PlanResponse {
  product: ProductRecord;
  quantity: number;
  canFulfill: boolean;
  timberPlans: Array<{
    speciesId: number;
    dimensionId: number;
    speciesName: string;
    dimensionLabel: string;
    plan: {
      canFulfill: boolean;
      totalRequiredFt: number;
      totalAllocatedFt: number;
      totalOffcutFt: number;
      shortageCuts: number[];
      shortageFt: number;
      estimatedNetTimberCostKes: number;
      allocations: Array<{
        sourceType: 'RAW_LOT' | 'OFFCUT';
        sourceId: number;
        sourceCode: string;
        stockLengthFt: number;
        cuts: number[];
        usedFt: number;
        offcutLengthFt: number;
        costPerFt: number;
        netConsumedCostKes: number;
      }>;
    };
  }>;
  accessories: Array<{
    materialName: string;
    unitLabel: string;
    totalQuantity: number;
    unitCostKes: number;
    totalCostKes: number;
  }>;
  estimatedNetTimberCostKes: number;
  accessoriesCostKes: number;
  labourCostKes: number;
  overheadCostKes: number;
  estimatedTotalCostKes: number;
  estimatedUnitCostKes: number;
}

interface BatchRecord {
  id: number;
  batch_no: string;
  product_id: number;
  product_name: string;
  bom_name: string;
  quantity_planned: number;
  quantity_completed: number;
  production_date: string;
  status: string;
  planned_timber_cost_kes: number;
  gross_timber_issued_kes: number;
  actual_timber_cost_kes: number;
  other_materials_cost_kes: number;
  labour_cost_kes: number;
  other_expenses_kes: number;
  offcut_recovered_value_kes: number;
  wastage_cost_kes: number;
  total_production_cost_kes: number;
  unit_production_cost_kes: number;
  responsible_employee: string;
  shortage_override_reason: string;
}

export function ManufacturingView({
  mode,
  canExecute,
  canOverrideShortage,
}: {
  mode: 'planning' | 'manufacturing';
  canExecute: boolean;
  canOverrideShortage: boolean;
}) {
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [batches, setBatches] = useState<BatchRecord[]>([]);
  const [lots, setLots] = useState<StockLot[]>([]);
  const [offcuts, setOffcuts] = useState<OffcutRecord[]>([]);
  const [species, setSpecies] = useState<TimberSpecies[]>([]);
  const [dimensions, setDimensions] = useState<TimberDimension[]>([]);

  const [selectedProductId, setSelectedProductId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [preferOffcuts, setPreferOffcuts] = useState(true);
  const [plan, setPlan] = useState<PlanResponse | null>(null);
  const [responsibleEmployee, setResponsibleEmployee] = useState('');
  const [shortageOverrideReason, setShortageOverrideReason] = useState('');

  // Complete Batch Modal
  const [completingBatch, setCompletingBatch] = useState<BatchRecord | null>(null);
  const [completedQty, setCompletedQty] = useState('1');
  const [labourKes, setLabourKes] = useState('0');
  const [otherMatKes, setOtherMatKes] = useState('0');
  const [otherExpKes, setOtherExpKes] = useState('0');
  const [storageLoc, setStorageLoc] = useState('Finished Showroom');
  const [consumptions, setConsumptions] = useState<
    Array<{ sourceType: 'RAW_LOT' | 'OFFCUT'; sourceId: string; piecesUsed: string }>
  >([]);
  const [recoveredOffcuts, setRecoveredOffcuts] = useState<
    Array<{ speciesId: string; dimensionId: string; lengthFt: string; pieces: string; costPerFtKes: string; status: 'REUSABLE' | 'PENDING_ASSESSMENT' }>
  >([]);
  const [wastages, setWastages] = useState<
    Array<{ speciesId: string; dimensionId: string; lengthFt: string; pieces: string; costPerFtKes: string; reason: string }>
  >([]);

  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    try {
      const [prods, batchList, rawInv, offData, cat] = await Promise.all([
        apiFetch<ProductRecord[]>('/api/products'),
        apiFetch<BatchRecord[]>('/api/manufacturing/batches'),
        apiFetch<{ lots: StockLot[] }>('/api/inventory/raw'),
        apiFetch<{ offcuts: OffcutRecord[] }>('/api/offcuts?status=REUSABLE'),
        apiFetch<{ species: TimberSpecies[]; dimensions: TimberDimension[] }>('/api/catalogue'),
      ]);
      setProducts(prods);
      setBatches(batchList);
      setLots(rawInv.lots);
      setOffcuts(offData.offcuts);
      setSpecies(cat.species);
      setDimensions(cat.dimensions);
      if (!selectedProductId && prods.length > 0) {
        setSelectedProductId(String(prods[0].id));
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, [mode]);

  const handleRunPlan = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!selectedProductId) return;
    setError('');
    try {
      const res = await apiFetch<PlanResponse>('/api/manufacturing/plan', {
        method: 'POST',
        body: JSON.stringify({
          productId: Number(selectedProductId),
          quantity: Number(quantity || 1),
          preferOffcuts,
        }),
      });
      setPlan(res);
    } catch (err) {
      setPlan(null);
      setError((err as Error).message);
    }
  };

  const handleStartBatch = async () => {
    if (!selectedProductId) return;
    setError('');
    setSuccess('');
    try {
      const created = await apiFetch<BatchRecord>('/api/manufacturing/batches', {
        method: 'POST',
        body: JSON.stringify({
          productId: Number(selectedProductId),
          quantityPlanned: Number(quantity || 1),
          preferOffcuts,
          responsibleEmployee,
          shortageOverrideReason,
        }),
      });
      setShortageOverrideReason('');
      setSuccess(`Manufacturing batch ${created.batch_no} started.`);
      await load();
      if (mode === 'manufacturing') {
        openCompleteModal(created);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const openCompleteModal = (batch: BatchRecord) => {
    setCompletingBatch(batch);
    setCompletedQty(String(batch.quantity_planned));
    setLabourKes(String(batch.labour_cost_kes));
    setOtherMatKes(String(batch.other_materials_cost_kes));
    setOtherExpKes(String(batch.other_expenses_kes));
    // Pre-populate first available lot or offcut if possible
    const initialCons: Array<{ sourceType: 'RAW_LOT' | 'OFFCUT'; sourceId: string; piecesUsed: string }> = [];
    if (lots.length > 0) {
      initialCons.push({ sourceType: 'RAW_LOT', sourceId: String(lots[0].id), piecesUsed: '1' });
    } else if (offcuts.length > 0) {
      initialCons.push({ sourceType: 'OFFCUT', sourceId: String(offcuts[0].id), piecesUsed: '1' });
    }
    setConsumptions(initialCons);
    setRecoveredOffcuts([]);
    setWastages([]);
  };

  const handleCompleteBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!completingBatch) return;
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/manufacturing/batches/${completingBatch.id}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          quantityCompleted: Number(completedQty),
          labourCostKes: Number(labourKes || 0),
          otherMaterialsCostKes: Number(otherMatKes || 0),
          otherExpensesKes: Number(otherExpKes || 0),
          storageLocation: storageLoc,
          consumptions: consumptions.map((c) => ({
            sourceType: c.sourceType,
            sourceId: Number(c.sourceId),
            piecesUsed: Number(c.piecesUsed),
          })),
          recoveredOffcuts: recoveredOffcuts.map((r) => ({
            speciesId: Number(r.speciesId),
            dimensionId: Number(r.dimensionId),
            lengthFt: Number(r.lengthFt),
            pieces: Number(r.pieces),
            costPerFtKes: Number(r.costPerFtKes),
            status: r.status,
          })),
          wastages: wastages.map((w) => ({
            speciesId: Number(w.speciesId),
            dimensionId: Number(w.dimensionId),
            lengthFt: Number(w.lengthFt),
            pieces: Number(w.pieces),
            costPerFtKes: Number(w.costPerFtKes),
            reason: w.reason,
          })),
        }),
      });
      setCompletingBatch(null);
      setSuccess('Batch completed, material consumption & offcuts recorded, finished goods increased.');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}
      {success && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800">{success}</div>}

      {/* Cut-List Production Planner */}
      <form onSubmit={handleRunPlan} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="border-b border-slate-100 pb-3">
          <h3 className="font-display text-base font-semibold text-slate-900">
            {mode === 'planning' ? 'Cut-List Production Planner & Stock Check' : 'Plan & Start Manufacturing Batch'}
          </h3>
          <p className="text-xs text-slate-500">
            Checks raw timber lots and reusable offcuts against the product BOM cut-list to minimize wastage.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">Manufactured Product</label>
            <select
              value={selectedProductId}
              onChange={(e) => setSelectedProductId(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="">Select product...</option>
              {products.filter((p) => p.is_active === 1).map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Planned Quantity</label>
            <input
              type="number"
              min="1"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <div className="flex items-center gap-3">
            <button
              type="submit"
              className="w-full py-2 px-4 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg cursor-pointer"
            >
              Calculate Cut Plan
            </button>
          </div>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={preferOffcuts}
            onChange={(e) => setPreferOffcuts(e.target.checked)}
            className="rounded border-slate-300 text-emerald-700"
          />
          <span>Prioritize existing reusable offcuts before cutting full raw timber lengths</span>
        </label>

        {plan && (
          <div className="pt-4 border-t border-slate-200 space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="text-slate-500">Stock Availability</div>
                <div className={`font-semibold mt-0.5 ${plan.canFulfill ? 'text-emerald-700' : 'text-red-700'}`}>
                  {plan.canFulfill ? 'All Cuts Fulfillable' : 'Shortage Detected'}
                </div>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="text-slate-500">Est. Net Timber</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">{formatKes(plan.estimatedNetTimberCostKes)}</div>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="text-slate-500">Accessories</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">{formatKes(plan.accessoriesCostKes)}</div>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="text-slate-500">Labour &amp; Overhead</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">
                  {formatKes(plan.labourCostKes + plan.overheadCostKes)}
                </div>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="text-slate-500">Est. Unit Cost</div>
                <div className="font-mono font-semibold text-emerald-700 mt-0.5">{formatKes(plan.estimatedUnitCostKes)}</div>
              </div>
            </div>

            {plan.timberPlans.map((tp, idx) => (
              <div key={idx} className="border border-slate-200 rounded-lg p-3.5 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">
                    {tp.speciesName} {tp.dimensionLabel}
                  </span>
                  <span className="font-mono text-slate-600">
                    Required: {formatNum(tp.plan.totalRequiredFt)} ft · Allocated: {formatNum(tp.plan.totalAllocatedFt)} ft ·
                    Est. Offcut: {formatNum(tp.plan.totalOffcutFt)} ft
                  </span>
                </div>

                {!tp.plan.canFulfill && (
                  <div className="p-2 bg-red-50 border border-red-200 rounded text-red-700 font-mono">
                    Shortage: {formatNum(tp.plan.shortageFt)} ft ({tp.plan.shortageCuts.map((c) => `${c} ft`).join(', ')})
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {tp.plan.allocations.map((a, ai) => (
                    <div key={ai} className="p-2 bg-slate-50 border border-slate-200 rounded flex justify-between items-center">
                      <div>
                        <span className="font-mono font-semibold text-slate-900">{a.sourceCode}</span>{' '}
                        <span className="text-slate-500">({a.sourceType === 'OFFCUT' ? 'Offcut' : 'Raw Lot'} · {a.stockLengthFt} ft)</span>
                        <div className="font-mono text-slate-700 mt-0.5">
                          Cuts: [{a.cuts.map((c) => `${c}ft`).join(', ')}] · Rem: {a.offcutLengthFt} ft
                        </div>
                      </div>
                      <div className="font-mono text-right text-slate-800">{formatKes(a.netConsumedCostKes)}</div>
                    </div>
                  ))}
                </div>
              </div>
            ))}

            {canExecute && (
              <div className="flex flex-wrap items-end justify-between gap-3 pt-2 border-t border-slate-100">
                <div className="flex flex-wrap gap-3 flex-1">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Lead Carpenter / Employee</label>
                    <input
                      value={responsibleEmployee}
                      onChange={(e) => setResponsibleEmployee(e.target.value)}
                      placeholder="e.g. John Kamau"
                      className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  {!plan.canFulfill && canOverrideShortage && (
                    <div className="flex-1 min-w-[240px]">
                      <label className="block text-xs font-medium text-red-700 mb-1">
                        Shortage Override Explanation (Required)
                      </label>
                      <input
                        value={shortageOverrideReason}
                        onChange={(e) => setShortageOverrideReason(e.target.value)}
                        placeholder="Explain exceptional material substitution or incoming timber"
                        className="w-full px-3 py-1.5 text-sm border border-red-300 rounded-lg"
                      />
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  disabled={!plan.canFulfill && !canOverrideShortage}
                  onClick={handleStartBatch}
                  className="inline-flex items-center gap-1.5 px-5 py-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-sm font-medium rounded-lg cursor-pointer"
                >
                  <Play className="w-4 h-4" />
                  <span>Confirm &amp; Start Manufacturing Batch</span>
                </button>
              </div>
            )}
          </div>
        )}
      </form>

      {/* Manufacturing Batches Table */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <h3 className="font-display text-base font-semibold text-slate-900 mb-3">Manufacturing Batches</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200">
                <th className="py-2 font-medium">Batch No</th>
                <th className="py-2 font-medium">Product</th>
                <th className="py-2 font-medium">Date</th>
                <th className="py-2 font-medium text-right">Qty (Done/Plan)</th>
                <th className="py-2 font-medium text-right">Net Timber</th>
                <th className="py-2 font-medium text-right">Offcut Recov.</th>
                <th className="py-2 font-medium text-right">Total Cost</th>
                <th className="py-2 font-medium text-right">Unit Cost</th>
                <th className="py-2 font-medium">Status</th>
                <th className="py-2 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {batches.map((b) => (
                <tr key={b.id} className="hover:bg-slate-50">
                  <td className="py-2.5 font-mono font-medium text-slate-900">{b.batch_no}</td>
                  <td className="py-2.5">
                    <div className="font-medium text-slate-900">{b.product_name}</div>
                    <div className="text-slate-500">{b.responsible_employee || 'Workshop'}</div>
                  </td>
                  <td className="py-2.5 font-mono text-slate-600">{b.production_date}</td>
                  <td className="py-2.5 text-right font-mono tabular-nums">
                    {b.quantity_completed} / {b.quantity_planned}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums">{formatKes(b.actual_timber_cost_kes)}</td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-emerald-700">
                    {formatKes(b.offcut_recovered_value_kes)}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums font-medium text-slate-900">
                    {formatKes(b.total_production_cost_kes)}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                    {formatKes(b.unit_production_cost_kes)}
                  </td>
                  <td className="py-2.5 font-medium">{b.status}</td>
                  <td className="py-2.5 text-right">
                    {b.status === 'IN_PROGRESS' && canExecute && (
                      <button
                        onClick={() => openCompleteModal(b)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white rounded cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Complete</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {batches.length === 0 && (
            <p className="text-sm text-slate-500 py-8 text-center">No manufacturing batches started yet.</p>
          )}
        </div>
      </div>

      {/* Complete Batch Modal */}
      {completingBatch && (
        <div className="fixed inset-0 z-40 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleCompleteBatch}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-3xl p-6 space-y-4 my-8 max-h-[90vh] overflow-y-auto"
          >
            <div className="border-b border-slate-100 pb-3">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Complete Manufacturing Batch · {completingBatch.batch_no}
              </h3>
              <p className="text-xs text-slate-500">{completingBatch.product_name}</p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Qty Completed</label>
                <input
                  type="number"
                  min="1"
                  required
                  value={completedQty}
                  onChange={(e) => setCompletedQty(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Other Materials (KES)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={otherMatKes}
                  onChange={(e) => setOtherMatKes(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Labour Cost (KES)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={labourKes}
                  onChange={(e) => setLabourKes(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Other Expenses (KES)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={otherExpKes}
                  onChange={(e) => setOtherExpKes(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Finished Bay</label>
                <input
                  value={storageLoc}
                  onChange={(e) => setStorageLoc(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            {/* Actual Timber / Offcuts Consumed */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-700">Actual Raw Timber &amp; Reusable Offcuts Consumed</h4>
                <div className="flex gap-2">
                  {lots.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setConsumptions((prev) => [
                          ...prev,
                          { sourceType: 'RAW_LOT', sourceId: String(lots[0].id), piecesUsed: '1' },
                        ])
                      }
                      className="inline-flex items-center gap-1 px-2 py-1 text-xs bg-emerald-50 text-emerald-700 rounded cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> Raw Lot
                    </button>
                  )}
                  {offcuts.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setConsumptions((prev) => [
                          ...prev,
                          { sourceType: 'OFFCUT', sourceId: String(offcuts[0].id), piecesUsed: '1' },
                        ])
                      }
                      className="inline-flex items-center gap-1 px-2 py-1 text-xs bg-slate-100 text-slate-700 rounded cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> Reuse Offcut
                    </button>
                  )}
                </div>
              </div>

              {consumptions.map((c, idx) => (
                <div key={idx} className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    value={c.sourceType}
                    onChange={(e) => {
                      const nextType = e.target.value as 'RAW_LOT' | 'OFFCUT';
                      const defaultId =
                        nextType === 'RAW_LOT' ? String(lots[0]?.id ?? '') : String(offcuts[0]?.id ?? '');
                      setConsumptions((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, sourceType: nextType, sourceId: defaultId } : x))
                      );
                    }}
                    className="px-2 py-1.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="RAW_LOT">Raw Timber Lot</option>
                    <option value="OFFCUT" disabled={offcuts.length === 0}>Reusable Offcut</option>
                  </select>
                  <select
                    value={c.sourceId}
                    onChange={(e) =>
                      setConsumptions((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, sourceId: e.target.value } : x))
                      )
                    }
                    className="flex-1 min-w-[220px] px-2 py-1.5 border border-slate-300 rounded bg-white"
                  >
                    {c.sourceType === 'RAW_LOT'
                      ? lots.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.lot_code} · {l.species_name} {l.dimension_label} · {l.remaining_length_ft} ft ({l.remaining_pieces} pcs @ KES {l.cost_per_ft_kes}/ft)
                          </option>
                        ))
                      : offcuts.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.offcut_code} · {o.species_name} {o.dimension_label} · {o.length_ft} ft ({o.remaining_pieces} pcs @ KES {o.cost_per_ft_kes}/ft)
                          </option>
                        ))}
                  </select>
                  <input
                    type="number"
                    min="1"
                    required
                    value={c.piecesUsed}
                    onChange={(e) =>
                      setConsumptions((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, piecesUsed: e.target.value } : x))
                      )
                    }
                    className="w-20 px-2 py-1.5 border border-slate-300 rounded font-mono"
                    placeholder="Pcs"
                  />
                  {consumptions.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setConsumptions((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            {/* Recovered Offcuts */}
            <div className="space-y-2 pt-2 border-t border-slate-100">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-700">Reusable Offcuts Recovered (Retains Cost in Inventory)</h4>
                <button
                  type="button"
                  onClick={() =>
                    setRecoveredOffcuts((prev) => [
                      ...prev,
                      {
                        speciesId: String(species[0]?.id ?? ''),
                        dimensionId: String(dimensions[0]?.id ?? ''),
                        lengthFt: '3',
                        pieces: '1',
                        costPerFtKes: String(lots[0]?.cost_per_ft_kes ?? 75),
                        status: 'REUSABLE',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 text-xs bg-emerald-50 text-emerald-700 rounded cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Add Recovered Offcut
                </button>
              </div>
              {recoveredOffcuts.map((r, idx) => (
                <div key={idx} className="grid grid-cols-6 gap-2 text-xs items-center">
                  <select
                    value={r.speciesId}
                    onChange={(e) =>
                      setRecoveredOffcuts((prev) => prev.map((x, i) => (i === idx ? { ...x, speciesId: e.target.value } : x)))
                    }
                    className="px-2 py-1 border border-slate-300 rounded bg-white"
                  >
                    {species.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                  <select
                    value={r.dimensionId}
                    onChange={(e) =>
                      setRecoveredOffcuts((prev) => prev.map((x, i) => (i === idx ? { ...x, dimensionId: e.target.value } : x)))
                    }
                    className="px-2 py-1 border border-slate-300 rounded bg-white"
                  >
                    {dimensions.map((d) => (
                      <option key={d.id} value={d.id}>{d.label}</option>
                    ))}
                  </select>
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    value={r.lengthFt}
                    onChange={(e) =>
                      setRecoveredOffcuts((prev) => prev.map((x, i) => (i === idx ? { ...x, lengthFt: e.target.value } : x)))
                    }
                    placeholder="Len ft"
                    className="px-2 py-1 border border-slate-300 rounded font-mono"
                  />
                  <input
                    type="number"
                    min="1"
                    value={r.pieces}
                    onChange={(e) =>
                      setRecoveredOffcuts((prev) => prev.map((x, i) => (i === idx ? { ...x, pieces: e.target.value } : x)))
                    }
                    placeholder="Pcs"
                    className="px-2 py-1 border border-slate-300 rounded font-mono"
                  />
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={r.costPerFtKes}
                    onChange={(e) =>
                      setRecoveredOffcuts((prev) => prev.map((x, i) => (i === idx ? { ...x, costPerFtKes: e.target.value } : x)))
                    }
                    placeholder="KES/ft"
                    className="px-2 py-1 border border-slate-300 rounded font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setRecoveredOffcuts((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-red-600 text-right cursor-pointer"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>

            {/* Wastage */}
            <div className="space-y-2 pt-2 border-t border-slate-100">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-700">Material Wastage Recorded</h4>
                <button
                  type="button"
                  onClick={() =>
                    setWastages((prev) => [
                      ...prev,
                      {
                        speciesId: String(species[0]?.id ?? ''),
                        dimensionId: String(dimensions[0]?.id ?? ''),
                        lengthFt: '1',
                        pieces: '1',
                        costPerFtKes: String(lots[0]?.cost_per_ft_kes ?? 75),
                        reason: 'Saw kerf / end trim',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 text-xs bg-red-50 text-red-700 rounded cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Add Wastage
                </button>
              </div>
              {wastages.map((w, idx) => (
                <div key={idx} className="grid grid-cols-6 gap-2 text-xs items-center">
                  <select
                    value={w.speciesId}
                    onChange={(e) =>
                      setWastages((prev) => prev.map((x, i) => (i === idx ? { ...x, speciesId: e.target.value } : x)))
                    }
                    className="px-2 py-1 border border-slate-300 rounded bg-white"
                  >
                    {species.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                  <select
                    value={w.dimensionId}
                    onChange={(e) =>
                      setWastages((prev) => prev.map((x, i) => (i === idx ? { ...x, dimensionId: e.target.value } : x)))
                    }
                    className="px-2 py-1 border border-slate-300 rounded bg-white"
                  >
                    {dimensions.map((d) => (
                      <option key={d.id} value={d.id}>{d.label}</option>
                    ))}
                  </select>
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    value={w.lengthFt}
                    onChange={(e) =>
                      setWastages((prev) => prev.map((x, i) => (i === idx ? { ...x, lengthFt: e.target.value } : x)))
                    }
                    className="px-2 py-1 border border-slate-300 rounded font-mono"
                  />
                  <input
                    type="number"
                    min="1"
                    value={w.pieces}
                    onChange={(e) =>
                      setWastages((prev) => prev.map((x, i) => (i === idx ? { ...x, pieces: e.target.value } : x)))
                    }
                    className="px-2 py-1 border border-slate-300 rounded font-mono"
                  />
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={w.costPerFtKes}
                    onChange={(e) =>
                      setWastages((prev) => prev.map((x, i) => (i === idx ? { ...x, costPerFtKes: e.target.value } : x)))
                    }
                    className="px-2 py-1 border border-slate-300 rounded font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setWastages((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-red-600 text-right cursor-pointer"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setCompletingBatch(null)}
                className="px-4 py-2 text-sm border border-slate-300 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2 text-sm font-medium bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg cursor-pointer"
              >
                Complete Batch &amp; Receive Finished Goods
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
