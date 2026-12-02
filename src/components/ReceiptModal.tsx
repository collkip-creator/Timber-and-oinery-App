import { Printer, X } from 'lucide-react';
import { formatKes, formatNum, isSafeImageDataUrl } from '../lib/api.ts';

export interface ReceiptData {
  type: 'TIMBER_SALE' | 'PRODUCT_SALE';
  receiptNo: string;
  saleDate: string;
  customerName: string;
  paymentMethod: string;
  paymentStatus: string;
  subtotalKes: number;
  discountKes: number;
  totalKes: number;
  paidKes: number;
  balanceDueKes: number;
  lines: Array<{
    description: string;
    detail: string;
    qtyLabel: string;
    unitPriceKes: number;
    lineTotalKes: number;
  }>;
  businessName?: string;
  businessLocation?: string;
  businessPhone?: string;
  businessLogo?: string;
}

export function ReceiptModal({ receipt, onClose }: { receipt: ReceiptData | null; onClose: () => void }) {
  if (!receipt) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg overflow-hidden">
        <div className="no-print flex items-center justify-between px-5 py-3.5 border-b border-slate-200 bg-slate-50">
          <h3 className="font-display text-base font-semibold text-slate-900">Sales Receipt</h3>
          <div className="flex items-center gap-2">
            <button
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-lg cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print Receipt</span>
            </button>
            <button
              onClick={onClose}
              className="p-1.5 text-slate-500 hover:text-slate-900 rounded-lg cursor-pointer"
              aria-label="Close receipt"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-6 text-sm text-slate-800 space-y-4">
          <div className="text-center border-b border-dashed border-slate-300 pb-4">
            {isSafeImageDataUrl(receipt.businessLogo) && (
              <img
                src={receipt.businessLogo}
                alt={receipt.businessName || 'Business Logo'}
                className="h-12 w-auto max-w-[160px] object-contain mx-auto mb-2"
              />
            )}
            <div className="font-display text-lg font-bold text-slate-900">
              {receipt.businessName || 'Highland Timber & Joinery Ltd'}
            </div>
            <div className="text-xs text-slate-600 mt-0.5">
              {receipt.businessLocation || 'Enterprise Road, Industrial Area, Nairobi'}
            </div>
            <div className="text-xs text-slate-500">{receipt.businessPhone || '+254 700 412 890'}</div>
          </div>

          <div className="grid grid-cols-2 gap-y-1.5 text-xs">
            <div>
              <span className="text-slate-500">Receipt No:</span>{' '}
              <span className="font-mono font-semibold text-slate-900">{receipt.receiptNo}</span>
            </div>
            <div className="text-right">
              <span className="text-slate-500">Date:</span>{' '}
              <span className="font-mono text-slate-900">{receipt.saleDate}</span>
            </div>
            <div>
              <span className="text-slate-500">Customer:</span>{' '}
              <span className="font-medium text-slate-900">{receipt.customerName}</span>
            </div>
            <div className="text-right">
              <span className="text-slate-500">Payment:</span>{' '}
              <span className="font-medium text-slate-900">
                {receipt.paymentMethod} · {receipt.paymentStatus}
              </span>
            </div>
          </div>

          <table className="w-full text-xs border-t border-b border-slate-200">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200">
                <th className="py-2 font-medium">Item</th>
                <th className="py-2 font-medium text-right">Qty</th>
                <th className="py-2 font-medium text-right">Rate</th>
                <th className="py-2 font-medium text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {receipt.lines.map((l, idx) => (
                <tr key={idx}>
                  <td className="py-2 pr-2">
                    <div className="font-medium text-slate-900">{l.description}</div>
                    <div className="text-slate-500">{l.detail}</div>
                  </td>
                  <td className="py-2 text-right font-mono tabular-nums">{l.qtyLabel}</td>
                  <td className="py-2 text-right font-mono tabular-nums">{formatNum(l.unitPriceKes)}</td>
                  <td className="py-2 text-right font-mono tabular-nums font-medium text-slate-900">
                    {formatNum(l.lineTotalKes)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="space-y-1 text-xs">
            <div className="flex justify-between text-slate-600">
              <span>Subtotal</span>
              <span className="font-mono tabular-nums">{formatKes(receipt.subtotalKes)}</span>
            </div>
            {receipt.discountKes > 0 && (
              <div className="flex justify-between text-slate-600">
                <span>Discount</span>
                <span className="font-mono tabular-nums">-{formatKes(receipt.discountKes)}</span>
              </div>
            )}
            <div className="flex justify-between text-sm font-semibold text-slate-900 pt-1 border-t border-slate-200">
              <span>Total</span>
              <span className="font-mono tabular-nums">{formatKes(receipt.totalKes)}</span>
            </div>
            <div className="flex justify-between text-slate-700">
              <span>Amount Paid</span>
              <span className="font-mono tabular-nums">{formatKes(receipt.paidKes)}</span>
            </div>
            {receipt.balanceDueKes > 0 && (
              <div className="flex justify-between text-amber-700 font-medium">
                <span>Balance Due (Credit)</span>
                <span className="font-mono tabular-nums">{formatKes(receipt.balanceDueKes)}</span>
              </div>
            )}
          </div>

          <div className="text-center text-xs text-slate-500 pt-2 border-t border-dashed border-slate-300">
            Goods once cut or manufactured are non-returnable unless defective. Thank you for your business.
          </div>
        </div>
      </div>
    </div>
  );
}
