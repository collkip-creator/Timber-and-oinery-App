import React, { useEffect, useState } from 'react';
import { ArrowRightLeft, Plus, Printer, Trash2 } from 'lucide-react';
import { apiFetch, formatKes, formatNum } from '../lib/api.ts';
import { ReceiptModal, type ReceiptData } from '../components/ReceiptModal.tsx';
import { ConvertDimensionModal } from '../components/ConvertDimensionModal.tsx';
import type {
  Customer,
  OffcutRecord,
  StockLot,
  TimberCatalogueItem,
  TimberDimension,
  TimberSpecies,
} from '../types/erp.ts';

interface SaleLineDraft {
  sourceType: 'RAW_LOT' | 'OFFCUT';
  speciesId: string;
  dimensionId: string;
  stockLengthFt: string;
  lengthSoldFt: string;
  pieces: string;
  sellingPricePerFt: string;
  offcutId?: number;
  remainderDisposition: 'OFFCUT' | 'WASTAGE' | 'PENDING';
  remainderLocation: string;
}

export function DirectTimberSalesView({
  canConvert = false,
  canManageCatalog = false,
}: {
  canConvert?: boolean;
  canManageCatalog?: boolean;
}) {
  const [species, setSpecies] = useState<TimberSpecies[]>([]);
  const [dimensions, setDimensions] = useState<TimberDimension[]>([]);
  const [catalogue, setCatalogue] = useState<TimberCatalogueItem[]>([]);
  const [lots, setLots] = useState<StockLot[]>([]);
  const [offcuts, setOffcuts] = useState<OffcutRecord[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [sales, setSales] = useState<Array<Record<string, unknown>>>([]);
  const [settings, setSettings] = useState<Record<string, string>>({});

  const [customerId, setCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('Walk-In Customer');
  const [paymentMethod, setPaymentMethod] = useState('M-Pesa');
  const [discountKes, setDiscountKes] = useState('0');
  const [paidKes, setPaidKes] = useState('');
  const [priceOverrideReason, setPriceOverrideReason] = useState('');
  const [lines, setLines] = useState<SaleLineDraft[]>([]);

  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  const [convertLineIdx, setConvertLineIdx] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    try {
      const [cat, inv, offData, custs, salesList, sett] = await Promise.all([
        apiFetch<{ species: TimberSpecies[]; dimensions: TimberDimension[]; catalogue: TimberCatalogueItem[] }>('/api/catalogue'),
        apiFetch<{ lots: StockLot[] }>('/api/inventory/raw'),
        apiFetch<{ offcuts: OffcutRecord[] }>('/api/offcuts?status=REUSABLE'),
        apiFetch<Customer[]>('/api/customers'),
        apiFetch<Array<Record<string, unknown>>>('/api/timber-sales'),
        apiFetch<Record<string, string>>('/api/settings'),
      ]);
      setSpecies(cat.species);
      setDimensions(cat.dimensions);
      setCatalogue(cat.catalogue);
      setLots(inv.lots);
      setOffcuts(offData.offcuts);
      setCustomers(custs);
      setSales(salesList);
      setSettings(sett);

      if (lines.length === 0 && cat.species.length > 0 && cat.dimensions.length > 0) {
        const defaultSp = String(inv.lots[0]?.species_id ?? cat.species[0].id);
        const defaultDim = String(inv.lots[0]?.dimension_id ?? cat.dimensions[0].id);
        const defaultLen = String(inv.lots[0]?.remaining_length_ft ?? 12);
        const catMatch = cat.catalogue.find(
          (c) => String(c.species_id) === defaultSp && String(c.dimension_id) === defaultDim && c.is_active === 1
        );
        setLines([
          {
            sourceType: 'RAW_LOT',
            speciesId: defaultSp,
            dimensionId: defaultDim,
            stockLengthFt: defaultLen,
            lengthSoldFt: defaultLen,
            pieces: '1',
            sellingPricePerFt: catMatch ? String(catMatch.default_selling_price_per_ft) : '120',
            remainderDisposition: 'OFFCUT',
            remainderLocation: 'Offcut Rack A',
          },
        ]);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const lookupPrice = (spId: string, dimId: string): string => {
    const match = catalogue.find(
      (c) => String(c.species_id) === spId && String(c.dimension_id) === dimId && c.is_active === 1
    );
    return match ? String(match.default_selling_price_per_ft) : '120';
  };

  const getAvailableLengths = (spId: string, dimId: string): Array<{ lengthFt: number; pieces: number }> => {
    const map = new Map<number, number>();
    for (const l of lots) {
      if (String(l.species_id) === spId && String(l.dimension_id) === dimId && l.remaining_pieces > 0) {
        map.set(l.remaining_length_ft, (map.get(l.remaining_length_ft) ?? 0) + l.remaining_pieces);
      }
    }
    return Array.from(map.entries())
      .map(([lengthFt, pieces]) => ({ lengthFt, pieces }))
      .sort((a, b) => b.lengthFt - a.lengthFt);
  };

  const addLine = (sourceType: 'RAW_LOT' | 'OFFCUT') => {
    if (sourceType === 'OFFCUT' && offcuts.length > 0) {
      const o = offcuts[0];
      setLines((prev) => [
        ...prev,
        {
          sourceType: 'OFFCUT',
          speciesId: String(o.species_id),
          dimensionId: String(o.dimension_id),
          stockLengthFt: String(o.length_ft),
          lengthSoldFt: String(o.length_ft),
          pieces: '1',
          sellingPricePerFt: lookupPrice(String(o.species_id), String(o.dimension_id)),
          offcutId: o.id,
          remainderDisposition: 'OFFCUT',
          remainderLocation: 'Offcut Rack A',
        },
      ]);
      return;
    }
    const sp = String(lots[0]?.species_id ?? species[0]?.id ?? '');
    const dim = String(lots[0]?.dimension_id ?? dimensions[0]?.id ?? '');
    const len = String(lots[0]?.remaining_length_ft ?? 12);
    setLines((prev) => [
      ...prev,
      {
        sourceType: 'RAW_LOT',
        speciesId: sp,
        dimensionId: dim,
        stockLengthFt: len,
        lengthSoldFt: len,
        pieces: '1',
        sellingPricePerFt: lookupPrice(sp, dim),
        remainderDisposition: 'OFFCUT',
        remainderLocation: 'Offcut Rack A',
      },
    ]);
  };

  const updateLine = (idx: number, patch: Partial<SaleLineDraft>) => {
    setLines((prev) =>
      prev.map((l, i) => {
        if (i !== idx) return l;
        const next = { ...l, ...patch };
        if (patch.speciesId !== undefined || patch.dimensionId !== undefined) {
          next.sellingPricePerFt = lookupPrice(next.speciesId, next.dimensionId);
          const avail = getAvailableLengths(next.speciesId, next.dimensionId);
          if (avail.length > 0) {
            next.stockLengthFt = String(avail[0].lengthFt);
            next.lengthSoldFt = String(avail[0].lengthFt);
          }
        }
        return next;
      })
    );
  };

  const subtotal = lines.reduce(
    (s, l) => s + Number(l.lengthSoldFt || 0) * Number(l.pieces || 0) * Number(l.sellingPricePerFt || 0),
    0
  );
  const grandTotal = Math.max(0, subtotal - Number(discountKes || 0));

  const openReceiptFromSale = (sale: Record<string, unknown>) => {
    const saleLines = (sale.lines as Array<Record<string, unknown>>) || [];
    setReceipt({
      type: 'TIMBER_SALE',
      receiptNo: String(sale.receipt_no),
      saleDate: String(sale.sale_date),
      customerName: String(sale.customer_name_snapshot),
      paymentMethod: String(sale.payment_method),
      paymentStatus: String(sale.payment_status),
      subtotalKes: Number(sale.subtotal_kes),
      discountKes: Number(sale.discount_kes),
      totalKes: Number(sale.total_kes),
      paidKes: Number(sale.paid_kes),
      balanceDueKes: Number(sale.balance_due_kes),
      businessName: settings.business_name,
      businessLocation: settings.business_location,
      businessPhone: settings.business_phone,
      businessLogo: settings.business_logo,
      lines: saleLines.map((sl) => ({
        description: `${sl.species_name} ${sl.dimension_label}`,
        detail:
          Number(sl.remainder_length_ft) > 0
            ? `${sl.length_sold_ft} ft cut from ${sl.stock_length_ft} ft (${sl.remainder_length_ft} ft -> ${sl.remainder_disposition})`
            : `${sl.length_sold_ft} ft standard length`,
        qtyLabel: `${sl.pieces} pc (${formatNum(Number(sl.total_linear_ft))} ft)`,
        unitPriceKes: Number(sl.unit_price_per_ft),
        lineTotalKes: Number(sl.line_total_kes),
      })),
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const created = await apiFetch<Record<string, unknown>>('/api/timber-sales', {
        method: 'POST',
        body: JSON.stringify({
          customerId: customerId ? Number(customerId) : null,
          customerName,
          discountKes: Number(discountKes || 0),
          paidKes: paidKes !== '' ? Number(paidKes) : grandTotal,
          paymentMethod,
          priceOverrideReason,
          lines: lines.map((l) => ({
            sourceType: l.sourceType,
            speciesId: Number(l.speciesId),
            dimensionId: Number(l.dimensionId),
            stockLengthFt: Number(l.stockLengthFt),
            lengthSoldFt: Number(l.lengthSoldFt),
            pieces: Number(l.pieces),
            sellingPricePerFt: Number(l.sellingPricePerFt),
            offcutId: l.offcutId,
            remainderDisposition: l.remainderDisposition,
            remainderLocation: l.remainderLocation,
          })),
        }),
      });
      setDiscountKes('0');
      setPaidKes('');
      setPriceOverrideReason('');
      setSuccess(`Sale ${created.receipt_no} completed and stock deducted.`);
      openReceiptFromSale(created);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}
      {success && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800">{success}</div>}

      <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">Direct Raw Timber Sale</h3>
            <p className="text-xs text-slate-500">
              Supports full-length sales, partial custom-length cuts with automatic offcut/wastage tracking, and FIFO/Weighted Avg costing.
            </p>
          </div>
          <div className="font-mono tabular-nums text-right">
            <div className="text-xs text-slate-500">Total Sale Amount</div>
            <div className="text-lg font-semibold text-emerald-700">{formatKes(grandTotal)}</div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Registered Customer (Optional)</label>
            <select
              value={customerId}
              onChange={(e) => {
                setCustomerId(e.target.value);
                const c = customers.find((x) => String(x.id) === e.target.value);
                setCustomerName(c ? c.name : 'Walk-In Customer');
              }}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="">Walk-In Cash Customer</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Customer Name on Receipt</label>
            <input
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Payment Method</label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="M-Pesa">M-Pesa</option>
              <option value="Cash">Cash</option>
              <option value="Bank Transfer">Bank Transfer</option>
              <option value="Credit">Customer Credit</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Amount Paid (blank = full)</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={paidKes}
              onChange={(e) => setPaidKes(e.target.value)}
              placeholder={String(grandTotal)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-700">Sale Items</h4>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => addLine('RAW_LOT')}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-lg cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Raw Timber Line</span>
              </button>
              {offcuts.length > 0 && (
                <button
                  type="button"
                  onClick={() => addLine('OFFCUT')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Sell Reusable Offcut</span>
                </button>
              )}
            </div>
          </div>

          <div className="space-y-2.5">
            {lines.map((line, idx) => {
              const availLengths = getAvailableLengths(line.speciesId, line.dimensionId);
              const remFt = Math.max(0, Number(line.stockLengthFt || 0) - Number(line.lengthSoldFt || 0));
              const totalFt = Number(line.lengthSoldFt || 0) * Number(line.pieces || 0);
              const lineTotal = totalFt * Number(line.sellingPricePerFt || 0);

              return (
                <div key={idx} className="border border-slate-200 rounded-lg p-3 space-y-2.5">
                  {line.sourceType === 'OFFCUT' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 items-end text-xs">
                      <div className="sm:col-span-2">
                        <label className="block text-slate-600 mb-1">Reusable Offcut Lot</label>
                        <select
                          value={line.offcutId ?? ''}
                          onChange={(e) => {
                            const o = offcuts.find((x) => x.id === Number(e.target.value));
                            if (o) {
                              updateLine(idx, {
                                offcutId: o.id,
                                speciesId: String(o.species_id),
                                dimensionId: String(o.dimension_id),
                                stockLengthFt: String(o.length_ft),
                                lengthSoldFt: String(o.length_ft),
                                sellingPricePerFt: lookupPrice(String(o.species_id), String(o.dimension_id)),
                              });
                            }
                          }}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                        >
                          {offcuts.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.offcut_code} · {o.species_name} {o.dimension_label} · {o.length_ft} ft ({o.remaining_pieces} avail)
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Sell Length (ft)</label>
                        <input
                          type="number"
                          step="0.5"
                          min="0.5"
                          max={line.stockLengthFt}
                          value={line.lengthSoldFt}
                          onChange={(e) => updateLine(idx, { lengthSoldFt: e.target.value })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Pieces</label>
                        <input
                          type="number"
                          min="1"
                          value={line.pieces}
                          onChange={(e) => updateLine(idx, { pieces: e.target.value })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Price / ft (KES)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={line.sellingPricePerFt}
                          onChange={(e) => updateLine(idx, { sellingPricePerFt: e.target.value })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <div className="font-mono font-semibold text-slate-900">{formatKes(lineTotal)}</div>
                        {lines.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                            className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-7 gap-2.5 items-end text-xs">
                      <div>
                        <label className="block text-slate-600 mb-1">Species</label>
                        <select
                          value={line.speciesId}
                          onChange={(e) => updateLine(idx, { speciesId: e.target.value })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                        >
                          {species.filter((s) => s.is_active === 1).map((s) => (
                            <option key={s.id} value={s.id}>{s.name}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Dimension</label>
                        <select
                          value={line.dimensionId}
                          onChange={(e) => updateLine(idx, { dimensionId: e.target.value })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                        >
                          {dimensions.filter((d) => d.is_active === 1).map((d) => (
                            <option key={d.id} value={d.id}>{d.label}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Available Stock Len</label>
                        <select
                          value={line.stockLengthFt}
                          onChange={(e) =>
                            updateLine(idx, { stockLengthFt: e.target.value, lengthSoldFt: e.target.value })
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white font-mono"
                        >
                          {availLengths.length === 0 ? (
                            <option value={line.stockLengthFt}>0 avail</option>
                          ) : (
                            availLengths.map((a) => (
                              <option key={a.lengthFt} value={a.lengthFt}>
                                {a.lengthFt} ft ({a.pieces} pcs)
                              </option>
                            ))
                          )}
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Length Sold (ft)</label>
                        <input
                          type="number"
                          step="0.5"
                          min="0.5"
                          max={line.stockLengthFt}
                          required
                          value={line.lengthSoldFt}
                          onChange={(e) => updateLine(idx, { lengthSoldFt: e.target.value })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Pieces</label>
                        <input
                          type="number"
                          min="1"
                          required
                          value={line.pieces}
                          onChange={(e) => updateLine(idx, { pieces: e.target.value })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Price / ft (KES)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          value={line.sellingPricePerFt}
                          onChange={(e) => updateLine(idx, { sellingPricePerFt: e.target.value })}
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-slate-500 font-mono">{formatNum(totalFt)} ft</div>
                          <div className="font-mono font-semibold text-slate-900">{formatKes(lineTotal)}</div>
                        </div>
                        {lines.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                            className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {line.sourceType === 'RAW_LOT' && availLengths.length === 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs bg-amber-50/70 px-2.5 py-2 rounded">
                      <span className="text-amber-900">
                        Out of stock for{' '}
                        <span className="font-semibold">
                          {species.find((s) => String(s.id) === line.speciesId)?.name}{' '}
                          {dimensions.find((d) => String(d.id) === line.dimensionId)?.label}
                        </span>
                        . Convert wider timber (e.g. 12 × 2) in yard stock to fulfill this order.
                      </span>
                      {canConvert ? (
                        <button
                          type="button"
                          onClick={() => setConvertLineIdx(idx)}
                          className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-700 hover:bg-emerald-800 text-white font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <ArrowRightLeft className="w-3.5 h-3.5" />
                          <span>Convert from Available Stock</span>
                        </button>
                      ) : (
                        <span className="text-slate-600 font-medium">
                          Ask a Yard Manager to re-saw from wider stock.
                        </span>
                      )}
                    </div>
                  )}

                  {remFt > 0.001 && (
                    <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 text-xs bg-amber-50/70 px-2.5 py-2 rounded">
                      <span className="font-medium text-amber-900 font-mono">
                        Partial Cut Remainder: {formatNum(remFt)} ft per piece ({formatNum(remFt * Number(line.pieces || 0))} ft total)
                      </span>
                      <select
                        value={line.remainderDisposition}
                        onChange={(e) =>
                          updateLine(idx, { remainderDisposition: e.target.value as 'OFFCUT' | 'WASTAGE' | 'PENDING' })
                        }
                        className="px-2 py-1 border border-amber-300 rounded bg-white text-slate-800"
                      >
                        <option value="OFFCUT">Return to Reusable Offcut Inventory</option>
                        <option value="PENDING">Hold for Offcut Assessment</option>
                        <option value="WASTAGE">Record as Material Wastage</option>
                      </select>
                      {line.remainderDisposition !== 'WASTAGE' && (
                        <input
                          value={line.remainderLocation}
                          onChange={(e) => updateLine(idx, { remainderLocation: e.target.value })}
                          placeholder="Rack location"
                          className="px-2 py-1 border border-amber-300 rounded bg-white w-36"
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end pt-1">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Discount (KES)</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={discountKes}
              onChange={(e) => setDiscountKes(e.target.value)}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Price Override Reason (if below min)</label>
            <input
              value={priceOverrideReason}
              onChange={(e) => setPriceOverrideReason(e.target.value)}
              placeholder="Optional unless overriding minimum price"
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              className="w-full sm:w-auto px-5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg cursor-pointer"
            >
              Complete Sale &amp; Print Receipt
            </button>
          </div>
        </div>
      </form>

      {/* Recent Timber Sales */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <h3 className="font-display text-base font-semibold text-slate-900 mb-3">Direct Timber Sales History</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200">
                <th className="py-2 font-medium">Receipt No</th>
                <th className="py-2 font-medium">Date</th>
                <th className="py-2 font-medium">Customer</th>
                <th className="py-2 font-medium">Costing</th>
                <th className="py-2 font-medium text-right">Total Sale</th>
                <th className="py-2 font-medium text-right">COGS</th>
                <th className="py-2 font-medium text-right">Gross Profit</th>
                <th className="py-2 font-medium text-right">Receipt</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sales.map((s) => (
                <tr key={String(s.id)} className="hover:bg-slate-50">
                  <td className="py-2.5 font-mono font-medium text-slate-900">{String(s.receipt_no)}</td>
                  <td className="py-2.5 font-mono text-slate-600">{String(s.sale_date)}</td>
                  <td className="py-2.5 text-slate-800">
                    {String(s.customer_name_snapshot)} · {String(s.payment_method)} ({String(s.payment_status)})
                  </td>
                  <td className="py-2.5 font-mono text-slate-500">{String(s.costing_method_used)}</td>
                  <td className="py-2.5 text-right font-mono tabular-nums font-medium text-slate-900">
                    {formatKes(Number(s.total_kes))}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-600">
                    {formatKes(Number(s.total_cogs_kes))}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-emerald-700 font-medium">
                    {formatKes(Number(s.gross_profit_kes))}
                  </td>
                  <td className="py-2.5 text-right">
                    <button
                      onClick={() => openReceiptFromSale(s)}
                      className="inline-flex items-center gap-1 text-emerald-700 hover:underline cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Receipt</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {sales.length === 0 && (
            <p className="text-sm text-slate-500 py-8 text-center">No direct raw timber sales recorded yet.</p>
          )}
        </div>
      </div>

      <ReceiptModal receipt={receipt} onClose={() => setReceipt(null)} />

      <ConvertDimensionModal
        open={convertLineIdx !== null}
        lots={lots}
        dimensions={dimensions}
        initialSpeciesId={convertLineIdx !== null ? Number(lines[convertLineIdx]?.speciesId) : null}
        initialTargetDimensionId={convertLineIdx !== null ? Number(lines[convertLineIdx]?.dimensionId) : null}
        canManageCatalog={canManageCatalog}
        onClose={() => setConvertLineIdx(null)}
        onDimensionCreated={(dim) => setDimensions((prev) => [...prev, dim])}
        onConverted={async ({ conversion, targetLot }) => {
          const lineIdx = convertLineIdx;
          setConvertLineIdx(null);
          await load();
          if (lineIdx !== null && targetLot) {
            updateLine(lineIdx, {
              speciesId: String(targetLot.species_id),
              dimensionId: String(targetLot.dimension_id),
              stockLengthFt: String(targetLot.remaining_length_ft),
              lengthSoldFt: String(targetLot.remaining_length_ft),
            });
          }
          setSuccess(
            `Converted ${String(conversion.source_pieces_used)} pc ${String(conversion.source_dimension_label)} into ${String(conversion.target_pieces_produced)} pc ${String(conversion.target_dimension_label)} (${String(conversion.conversion_no)}). Ready to sell.`
          );
        }}
      />
    </div>
  );
}
