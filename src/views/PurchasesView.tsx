import React, { useEffect, useState } from 'react';
import { CheckCircle2, Plus, Trash2 } from 'lucide-react';
import { apiFetch, formatKes, formatNum } from '../lib/api.ts';
import type { Supplier, TimberCatalogueItem, TimberDimension, TimberSpecies } from '../types/erp.ts';

interface PurchaseLineDraft {
  speciesId: string;
  dimensionId: string;
  lengthFt: string;
  pieces: string;
  unitCostPerFt: string;
  trackingMode: 'LOT' | 'PIECE';
  storageLocation: string;
}

interface PurchaseRecord {
  id: number;
  reference_no: string;
  invoice_no: string;
  supplier_name: string;
  purchase_date: string;
  subtotal_kes: number;
  transport_cost_kes: number;
  other_expenses_kes: number;
  discount_kes: number;
  total_kes: number;
  paid_kes: number;
  payment_status: string;
  payment_method: string;
  status: 'DRAFT' | 'CONFIRMED' | 'CANCELLED';
  remarks: string;
  lines: Array<{
    id: number;
    species_name: string;
    dimension_label: string;
    length_ft: number;
    pieces: number;
    total_linear_ft: number;
    unit_cost_per_ft: number;
    effective_cost_per_ft: number;
    line_subtotal_kes: number;
    allocated_extra_cost_kes: number;
    storage_location: string;
  }>;
}

export function PurchasesView({ canConfirm }: { canConfirm: boolean }) {
  const [purchases, setPurchases] = useState<PurchaseRecord[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [species, setSpecies] = useState<TimberSpecies[]>([]);
  const [dimensions, setDimensions] = useState<TimberDimension[]>([]);
  const [catalogue, setCatalogue] = useState<TimberCatalogueItem[]>([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [supplierId, setSupplierId] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [purchaseDate, setPurchaseDate] = useState('');
  const [transportCost, setTransportCost] = useState('0');
  const [otherExpenses, setOtherExpenses] = useState('0');
  const [discount, setDiscount] = useState('0');
  const [paidKes, setPaidKes] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState('Bank Transfer');
  const [remarks, setRemarks] = useState('');
  const [confirmImmediately, setConfirmImmediately] = useState(true);

  const [lines, setLines] = useState<PurchaseLineDraft[]>([
    { speciesId: '', dimensionId: '', lengthFt: '12', pieces: '20', unitCostPerFt: '75', trackingMode: 'LOT', storageLocation: 'Bay A1' },
  ]);

  const load = async () => {
    try {
      const [pList, supList, cat] = await Promise.all([
        apiFetch<PurchaseRecord[]>('/api/purchases'),
        apiFetch<Supplier[]>('/api/suppliers'),
        apiFetch<{ species: TimberSpecies[]; dimensions: TimberDimension[]; catalogue: TimberCatalogueItem[] }>('/api/catalogue'),
      ]);
      setPurchases(pList);
      setSuppliers(supList);
      setSpecies(cat.species);
      setDimensions(cat.dimensions);
      setCatalogue(cat.catalogue);
      if (!supplierId && supList.length > 0) setSupplierId(String(supList[0].id));
      setLines((prev) =>
        prev.map((l) => ({
          ...l,
          speciesId: l.speciesId || (cat.species[0] ? String(cat.species[0].id) : ''),
          dimensionId: l.dimensionId || (cat.dimensions[0] ? String(cat.dimensions[0].id) : ''),
        }))
      );
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const lookupDefaultCost = (spId: string, dimId: string): string => {
    const match = catalogue.find(
      (c) => String(c.species_id) === spId && String(c.dimension_id) === dimId && c.is_active === 1
    );
    return match ? String(match.default_purchase_cost_per_ft) : '75';
  };

  const addLine = () => {
    const sp = species[0] ? String(species[0].id) : '';
    const dim = dimensions[0] ? String(dimensions[0].id) : '';
    setLines((prev) => [
      ...prev,
      {
        speciesId: sp,
        dimensionId: dim,
        lengthFt: '10',
        pieces: '10',
        unitCostPerFt: lookupDefaultCost(sp, dim),
        trackingMode: 'LOT',
        storageLocation: 'Main Shed',
      },
    ]);
  };

  const updateLine = (idx: number, patch: Partial<PurchaseLineDraft>) => {
    setLines((prev) =>
      prev.map((l, i) => {
        if (i !== idx) return l;
        const next = { ...l, ...patch };
        if (patch.speciesId !== undefined || patch.dimensionId !== undefined) {
          const def = lookupDefaultCost(next.speciesId, next.dimensionId);
          if (!patch.unitCostPerFt) next.unitCostPerFt = def;
        }
        return next;
      })
    );
  };

  const subtotal = lines.reduce(
    (s, l) => s + Number(l.lengthFt || 0) * Number(l.pieces || 0) * Number(l.unitCostPerFt || 0),
    0
  );
  const totalFeet = lines.reduce((s, l) => s + Number(l.lengthFt || 0) * Number(l.pieces || 0), 0);
  const grandTotal = Math.max(0, subtotal + Number(transportCost || 0) + Number(otherExpenses || 0) - Number(discount || 0));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/purchases', {
        method: 'POST',
        body: JSON.stringify({
          supplierId: Number(supplierId),
          invoiceNo,
          purchaseDate: purchaseDate || undefined,
          transportCostKes: Number(transportCost || 0),
          otherExpensesKes: Number(otherExpenses || 0),
          discountKes: Number(discount || 0),
          paidKes: Number(paidKes || 0),
          paymentMethod,
          remarks,
          confirmImmediately: confirmImmediately && canConfirm,
          lines: lines.map((l) => ({
            speciesId: Number(l.speciesId),
            dimensionId: Number(l.dimensionId),
            lengthFt: Number(l.lengthFt),
            pieces: Number(l.pieces),
            unitCostPerFt: Number(l.unitCostPerFt),
            trackingMode: l.trackingMode,
            storageLocation: l.storageLocation,
          })),
        }),
      });
      setInvoiceNo('');
      setRemarks('');
      setTransportCost('0');
      setOtherExpenses('0');
      setDiscount('0');
      setPaidKes('0');
      setSuccess(confirmImmediately && canConfirm ? 'Mixed-length purchase received into raw stock lots.' : 'Purchase saved as draft.');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleConfirmDraft = async (id: number) => {
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/purchases/${id}/confirm`, { method: 'POST' });
      setSuccess('Purchase confirmed and stock lots created.');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}
      {success && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800">{success}</div>}

      <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">
              Record Mixed-Length Timber Delivery
            </h3>
            <p className="text-xs text-slate-500">
              Transport and delivery charges are automatically allocated proportionally across each stock lot.
            </p>
          </div>
          <div className="text-right font-mono tabular-nums text-xs">
            <div className="text-slate-500">Total Linear Feet: <span className="font-semibold text-slate-900">{formatNum(totalFeet)} ft</span></div>
            <div className="text-slate-900 font-semibold text-sm">Grand Total: {formatKes(grandTotal)}</div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Supplier</label>
            <select
              required
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="">Select supplier...</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Supplier Invoice No.</label>
            <input
              value={invoiceNo}
              onChange={(e) => setInvoiceNo(e.target.value)}
              placeholder="INV-2026-01"
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Delivery Date</label>
            <input
              type="date"
              value={purchaseDate}
              onChange={(e) => setPurchaseDate(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Payment Method</label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="Bank Transfer">Bank Transfer</option>
              <option value="M-Pesa">M-Pesa</option>
              <option value="Cash">Cash</option>
              <option value="Credit">Supplier Credit</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Amount Paid Now (KES)</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={paidKes}
              onChange={(e) => setPaidKes(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
        </div>

        {/* Mixed-length stock lines */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-slate-700">Stock Lines (Mixed Species &amp; Lengths)</h4>
            <button
              type="button"
              onClick={addLine}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-lg cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Stock Line</span>
            </button>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 px-2.5 font-medium">Species</th>
                  <th className="py-2 px-2.5 font-medium">Dimension</th>
                  <th className="py-2 px-2.5 font-medium text-right">Length (ft)</th>
                  <th className="py-2 px-2.5 font-medium text-right">Pieces</th>
                  <th className="py-2 px-2.5 font-medium text-right">Lin. Ft</th>
                  <th className="py-2 px-2.5 font-medium text-right">Cost / ft</th>
                  <th className="py-2 px-2.5 font-medium text-right">Subtotal</th>
                  <th className="py-2 px-2.5 font-medium">Tracking</th>
                  <th className="py-2 px-2.5 font-medium">Yard Bay</th>
                  <th className="py-2 px-2"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lines.map((line, idx) => {
                  const linFt = Number(line.lengthFt || 0) * Number(line.pieces || 0);
                  const lineSub = linFt * Number(line.unitCostPerFt || 0);
                  return (
                    <tr key={idx}>
                      <td className="p-2">
                        <select
                          value={line.speciesId}
                          onChange={(e) => updateLine(idx, { speciesId: e.target.value })}
                          className="w-full px-2 py-1 border border-slate-300 rounded bg-white"
                        >
                          {species.filter((s) => s.is_active === 1).map((s) => (
                            <option key={s.id} value={s.id}>{s.name}</option>
                          ))}
                        </select>
                      </td>
                      <td className="p-2">
                        <select
                          value={line.dimensionId}
                          onChange={(e) => updateLine(idx, { dimensionId: e.target.value })}
                          className="w-full px-2 py-1 border border-slate-300 rounded bg-white"
                        >
                          {dimensions.filter((d) => d.is_active === 1).map((d) => (
                            <option key={d.id} value={d.id}>{d.label}</option>
                          ))}
                        </select>
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          step="0.5"
                          min="1"
                          required
                          value={line.lengthFt}
                          onChange={(e) => updateLine(idx, { lengthFt: e.target.value })}
                          className="w-20 px-2 py-1 border border-slate-300 rounded text-right font-mono"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="1"
                          required
                          value={line.pieces}
                          onChange={(e) => updateLine(idx, { pieces: e.target.value })}
                          className="w-20 px-2 py-1 border border-slate-300 rounded text-right font-mono"
                        />
                      </td>
                      <td className="p-2 text-right font-mono tabular-nums text-slate-700">{formatNum(linFt)}</td>
                      <td className="p-2">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          value={line.unitCostPerFt}
                          onChange={(e) => updateLine(idx, { unitCostPerFt: e.target.value })}
                          className="w-24 px-2 py-1 border border-slate-300 rounded text-right font-mono"
                        />
                      </td>
                      <td className="p-2 text-right font-mono tabular-nums font-medium text-slate-900">
                        {formatNum(lineSub)}
                      </td>
                      <td className="p-2">
                        <select
                          value={line.trackingMode}
                          onChange={(e) => updateLine(idx, { trackingMode: e.target.value as 'LOT' | 'PIECE' })}
                          className="px-2 py-1 border border-slate-300 rounded bg-white"
                        >
                          <option value="LOT">Lot</option>
                          <option value="PIECE">Individual Pieces</option>
                        </select>
                      </td>
                      <td className="p-2">
                        <input
                          value={line.storageLocation}
                          onChange={(e) => updateLine(idx, { storageLocation: e.target.value })}
                          className="w-24 px-2 py-1 border border-slate-300 rounded"
                        />
                      </td>
                      <td className="p-2 text-right">
                        {lines.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                            className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                            aria-label="Remove line"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-1">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Transport Cost (KES)</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={transportCost}
              onChange={(e) => setTransportCost(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Offloading / Other (KES)</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={otherExpenses}
              onChange={(e) => setOtherExpenses(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Supplier Discount (KES)</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={discount}
              onChange={(e) => setDiscount(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Remarks</label>
            <input
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="Lorry reg, moisture notes..."
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-100">
          {canConfirm ? (
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmImmediately}
                onChange={(e) => setConfirmImmediately(e.target.checked)}
                className="rounded border-slate-300 text-emerald-700"
              />
              <span>Confirm &amp; Receive into Raw Timber Stock Immediately</span>
            </label>
          ) : (
            <span className="text-xs text-slate-500">Purchase will be saved as Draft for manager confirmation.</span>
          )}

          <button
            type="submit"
            className="px-5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg cursor-pointer"
          >
            {confirmImmediately && canConfirm ? 'Receive Purchase into Stock' : 'Save Purchase Draft'}
          </button>
        </div>
      </form>

      {/* Purchase History */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <h3 className="font-display text-base font-semibold text-slate-900 mb-3">Purchase History</h3>
        <div className="space-y-3">
          {purchases.map((p) => (
            <div key={p.id} className="border border-slate-200 rounded-lg p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-sm">
                  <span className="font-mono font-semibold text-slate-900">{p.reference_no}</span>
                  <span className="text-slate-400 mx-2">·</span>
                  <span className="font-medium text-slate-800">{p.supplier_name}</span>
                  {p.invoice_no && (
                    <>
                      <span className="text-slate-400 mx-2">·</span>
                      <span className="font-mono text-xs text-slate-600">Inv: {p.invoice_no}</span>
                    </>
                  )}
                  <span className="text-slate-400 mx-2">·</span>
                  <span className="font-mono text-xs text-slate-500">{p.purchase_date}</span>
                </div>
                <div className="flex items-center gap-4 text-xs">
                  <span className={p.status === 'CONFIRMED' ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                    {p.status} · {p.payment_status}
                  </span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">{formatKes(p.total_kes)}</span>
                  {p.status === 'DRAFT' && canConfirm && (
                    <button
                      onClick={() => handleConfirmDraft(p.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white rounded cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Confirm Delivery</span>
                    </button>
                  )}
                </div>
              </div>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-slate-500 border-b border-slate-100">
                      <th className="py-1 font-medium">Timber</th>
                      <th className="py-1 font-medium text-right">Length</th>
                      <th className="py-1 font-medium text-right">Pieces</th>
                      <th className="py-1 font-medium text-right">Lin. Ft</th>
                      <th className="py-1 font-medium text-right">Base Cost/ft</th>
                      <th className="py-1 font-medium text-right">Allocated Extra</th>
                      <th className="py-1 font-medium text-right">Effective Cost/ft</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {p.lines.map((l) => (
                      <tr key={l.id}>
                        <td className="py-1.5 text-slate-800">{l.species_name} {l.dimension_label} · {l.storage_location}</td>
                        <td className="py-1.5 text-right font-mono tabular-nums">{l.length_ft} ft</td>
                        <td className="py-1.5 text-right font-mono tabular-nums">{l.pieces}</td>
                        <td className="py-1.5 text-right font-mono tabular-nums">{formatNum(l.total_linear_ft)} ft</td>
                        <td className="py-1.5 text-right font-mono tabular-nums">{formatKes(l.unit_cost_per_ft)}</td>
                        <td className="py-1.5 text-right font-mono tabular-nums text-slate-600">{formatKes(l.allocated_extra_cost_kes)}</td>
                        <td className="py-1.5 text-right font-mono tabular-nums font-medium text-slate-900">{formatKes(l.effective_cost_per_ft)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
          {purchases.length === 0 && (
            <p className="text-sm text-slate-500 py-8 text-center">No timber purchases recorded yet.</p>
          )}
        </div>
      </div>
    </div>
  );
}
