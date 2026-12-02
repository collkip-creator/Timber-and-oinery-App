import React, { useEffect, useState } from 'react';
import { Plus, Printer, Trash2 } from 'lucide-react';
import { apiFetch, formatKes } from '../lib/api.ts';
import { ReceiptModal, type ReceiptData } from '../components/ReceiptModal.tsx';
import type { Customer, ProductRecord } from '../types/erp.ts';

export function FinishedGoodsAndSalesView({ mode }: { mode: 'finished-goods' | 'product-sales' }) {
  const [fgLots, setFgLots] = useState<Array<Record<string, unknown>>>([]);
  const [fgSummary, setFgSummary] = useState<Array<Record<string, unknown>>>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [sales, setSales] = useState<Array<Record<string, unknown>>>([]);
  const [settings, setSettings] = useState<Record<string, string>>({});

  const [customerId, setCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('Walk-In Customer');
  const [paymentMethod, setPaymentMethod] = useState('M-Pesa');
  const [discountKes, setDiscountKes] = useState('0');
  const [paidKes, setPaidKes] = useState('');
  const [lines, setLines] = useState<Array<{ productId: string; quantity: string; unitSellingPriceKes: string }>>([]);

  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    try {
      const [fgData, prods, custs, salesList, sett] = await Promise.all([
        apiFetch<{ lots: Array<Record<string, unknown>>; summaryByProduct: Array<Record<string, unknown>> }>('/api/inventory/finished'),
        apiFetch<ProductRecord[]>('/api/products'),
        apiFetch<Customer[]>('/api/customers'),
        apiFetch<Array<Record<string, unknown>>>('/api/product-sales'),
        apiFetch<Record<string, string>>('/api/settings'),
      ]);
      setFgLots(fgData.lots);
      setFgSummary(fgData.summaryByProduct);
      setProducts(prods);
      setCustomers(custs);
      setSales(salesList);
      setSettings(sett);

      if (lines.length === 0 && prods.length > 0) {
        const firstWithStock = prods.find((p) => p.finished_stock_qty > 0) ?? prods[0];
        setLines([
          {
            productId: String(firstWithStock.id),
            quantity: '1',
            unitSellingPriceKes: String(firstWithStock.default_selling_price_kes),
          },
        ]);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, [mode]);

  if (mode === 'finished-goods') {
    const totalUnits = fgSummary.reduce((s, r) => s + Number(r.total_remaining ?? 0), 0);
    const totalVal = fgSummary.reduce((s, r) => s + Number(r.total_inventory_value_kes ?? 0), 0);

    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Total Finished Units Ready for Sale</div>
            <div className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-1">{totalUnits} units</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Finished Goods Cost Valuation</div>
            <div className="font-mono tabular-nums text-2xl font-semibold text-emerald-700 mt-1">{formatKes(totalVal)}</div>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="font-display text-base font-semibold text-slate-900 mb-3">Summary by Manufactured Product</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 font-medium">Code</th>
                  <th className="py-2 font-medium">Product</th>
                  <th className="py-2 font-medium text-right">Manufactured</th>
                  <th className="py-2 font-medium text-right">Sold</th>
                  <th className="py-2 font-medium text-right">Remaining</th>
                  <th className="py-2 font-medium text-right">Inventory Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {fgSummary.map((r) => (
                  <tr key={String(r.product_id)}>
                    <td className="py-2.5 font-mono text-slate-700">{String(r.product_code)}</td>
                    <td className="py-2.5 font-medium text-slate-900">{String(r.product_name)}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums">{String(r.total_manufactured)}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums">{String(r.total_sold)}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums font-semibold text-emerald-700">
                      {String(r.total_remaining)}
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums font-medium text-slate-900">
                      {formatKes(Number(r.total_inventory_value_kes))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="font-display text-base font-semibold text-slate-900 mb-3">Batch-Level Finished Stock Lots</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 font-medium">Batch Ref</th>
                  <th className="py-2 font-medium">Product</th>
                  <th className="py-2 font-medium">Date</th>
                  <th className="py-2 font-medium">Location</th>
                  <th className="py-2 font-medium text-right">Remaining</th>
                  <th className="py-2 font-medium text-right">Unit Cost</th>
                  <th className="py-2 font-medium text-right">Lot Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {fgLots.map((fg) => (
                  <tr key={String(fg.id)}>
                    <td className="py-2 font-mono text-slate-800">{String(fg.batch_no)}</td>
                    <td className="py-2 font-medium text-slate-900">{String(fg.product_name)}</td>
                    <td className="py-2 font-mono text-slate-600">{String(fg.manufactured_date)}</td>
                    <td className="py-2 text-slate-600">{String(fg.storage_location)}</td>
                    <td className="py-2 text-right font-mono tabular-nums">
                      {String(fg.quantity_remaining)} / {String(fg.quantity_manufactured)}
                    </td>
                    <td className="py-2 text-right font-mono tabular-nums">
                      {formatKes(Number(fg.unit_production_cost_kes))}
                    </td>
                    <td className="py-2 text-right font-mono tabular-nums font-medium text-slate-900">
                      {formatKes(Number(fg.inventory_value_kes))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {fgLots.length === 0 && (
              <p className="text-sm text-slate-500 py-8 text-center">Complete a manufacturing batch to add finished products.</p>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Finished Product Sales POS
  const subtotal = lines.reduce((s, l) => s + Number(l.quantity || 0) * Number(l.unitSellingPriceKes || 0), 0);
  const grandTotal = Math.max(0, subtotal - Number(discountKes || 0));

  const openReceipt = (sale: Record<string, unknown>) => {
    const saleLines = (sale.lines as Array<Record<string, unknown>>) || [];
    setReceipt({
      type: 'PRODUCT_SALE',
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
        description: String(sl.product_name),
        detail: `${sl.product_code} · Batch ${sl.batch_no}`,
        qtyLabel: `${sl.quantity} units`,
        unitPriceKes: Number(sl.unit_selling_price_kes),
        lineTotalKes: Number(sl.line_total_kes),
      })),
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const created = await apiFetch<Record<string, unknown>>('/api/product-sales', {
        method: 'POST',
        body: JSON.stringify({
          customerId: customerId ? Number(customerId) : null,
          customerName,
          discountKes: Number(discountKes || 0),
          paidKes: paidKes !== '' ? Number(paidKes) : grandTotal,
          paymentMethod,
          lines: lines.map((l) => ({
            productId: Number(l.productId),
            quantity: Number(l.quantity),
            unitSellingPriceKes: Number(l.unitSellingPriceKes),
          })),
        }),
      });
      setDiscountKes('0');
      setPaidKes('');
      setSuccess(`Finished product sale ${created.receipt_no} recorded. Raw timber inventory untouched.`);
      openReceipt(created);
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
            <h3 className="font-display text-base font-semibold text-slate-900">Sell Finished Manufactured Products</h3>
            <p className="text-xs text-slate-500">
              Deducts from finished-goods batches using FIFO production costs. Never deducts raw timber twice.
            </p>
          </div>
          <div className="font-mono tabular-nums text-right">
            <div className="text-xs text-slate-500">Total Sale</div>
            <div className="text-lg font-semibold text-emerald-700">{formatKes(grandTotal)}</div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Customer Account</label>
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
            <label className="block text-xs font-medium text-slate-700 mb-1">Customer Name</label>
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
            <label className="block text-xs font-medium text-slate-700 mb-1">Paid Now (blank = full)</label>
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
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-slate-700">Product Lines</h4>
            <button
              type="button"
              onClick={() => {
                const p = products[0];
                if (p) {
                  setLines((prev) => [
                    ...prev,
                    { productId: String(p.id), quantity: '1', unitSellingPriceKes: String(p.default_selling_price_kes) },
                  ]);
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-700 bg-emerald-50 rounded-lg cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add Product Line
            </button>
          </div>

          {lines.map((l, idx) => {
            const lineTotal = Number(l.quantity || 0) * Number(l.unitSellingPriceKes || 0);
            return (
              <div key={idx} className="grid grid-cols-1 sm:grid-cols-5 gap-2.5 items-end p-3 border border-slate-200 rounded-lg text-xs">
                <div className="sm:col-span-2">
                  <label className="block text-slate-600 mb-1">Finished Product</label>
                  <select
                    value={l.productId}
                    onChange={(e) => {
                      const p = products.find((x) => String(x.id) === e.target.value);
                      setLines((prev) =>
                        prev.map((row, i) =>
                          i === idx
                            ? {
                                ...row,
                                productId: e.target.value,
                                unitSellingPriceKes: p ? String(p.default_selling_price_kes) : row.unitSellingPriceKes,
                              }
                            : row
                        )
                      );
                    }}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                  >
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.finished_stock_qty} in stock)
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Quantity</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={l.quantity}
                    onChange={(e) =>
                      setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, quantity: e.target.value } : row)))
                    }
                    className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Selling Price (KES)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={l.unitSellingPriceKes}
                    onChange={(e) =>
                      setLines((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, unitSellingPriceKes: e.target.value } : row))
                      )
                    }
                    className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-slate-900">{formatKes(lineTotal)}</span>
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
            );
          })}
        </div>

        <div className="flex flex-wrap items-end justify-between gap-4 pt-1">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Discount (KES)</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={discountKes}
              onChange={(e) => setDiscountKes(e.target.value)}
              className="w-40 px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <button
            type="submit"
            className="px-5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg cursor-pointer"
          >
            Complete Product Sale &amp; Print Receipt
          </button>
        </div>
      </form>

      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <h3 className="font-display text-base font-semibold text-slate-900 mb-3">Finished Product Sales History</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200">
                <th className="py-2 font-medium">Receipt</th>
                <th className="py-2 font-medium">Date</th>
                <th className="py-2 font-medium">Customer</th>
                <th className="py-2 font-medium text-right">Revenue</th>
                <th className="py-2 font-medium text-right">COGS</th>
                <th className="py-2 font-medium text-right">Gross Profit</th>
                <th className="py-2 font-medium text-right">Receipt</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sales.map((s) => (
                <tr key={String(s.id)}>
                  <td className="py-2.5 font-mono font-medium text-slate-900">{String(s.receipt_no)}</td>
                  <td className="py-2.5 font-mono text-slate-600">{String(s.sale_date)}</td>
                  <td className="py-2.5">{String(s.customer_name_snapshot)} · {String(s.payment_status)}</td>
                  <td className="py-2.5 text-right font-mono tabular-nums font-medium text-slate-900">
                    {formatKes(Number(s.total_kes))}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-600">
                    {formatKes(Number(s.total_cogs_kes))}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums font-semibold text-emerald-700">
                    {formatKes(Number(s.gross_profit_kes))}
                  </td>
                  <td className="py-2.5 text-right">
                    <button
                      onClick={() => openReceipt(s)}
                      className="inline-flex items-center gap-1 text-emerald-700 hover:underline cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" /> Receipt
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {sales.length === 0 && (
            <p className="text-sm text-slate-500 py-8 text-center">No finished product sales recorded yet.</p>
          )}
        </div>
      </div>

      <ReceiptModal receipt={receipt} onClose={() => setReceipt(null)} />
    </div>
  );
}
