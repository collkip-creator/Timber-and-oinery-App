import { useEffect, useState } from 'react';
import { Check, Trash2 } from 'lucide-react';
import { apiFetch, formatKes, formatNum } from '../lib/api.ts';
import type { OffcutRecord } from '../types/erp.ts';

interface OffcutSummary {
  reusablePieces: number;
  reusableFeet: number;
  reusableValueKes: number;
  pendingPieces: number;
  pendingFeet: number;
  pendingValueKes: number;
  discardedPieces: number;
  discardedFeet: number;
  discardedValueKes: number;
}

export function OffcutManagementView({ canAssess }: { canAssess: boolean }) {
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [offcuts, setOffcuts] = useState<OffcutRecord[]>([]);
  const [wastage, setWastage] = useState<Array<Record<string, unknown>>>([]);
  const [summary, setSummary] = useState<OffcutSummary | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    try {
      const res = await apiFetch<{
        offcuts: OffcutRecord[];
        wastage: Array<Record<string, unknown>>;
        summary: OffcutSummary;
      }>(`/api/offcuts?status=${statusFilter}`);
      setOffcuts(res.offcuts);
      setWastage(res.wastage);
      setSummary(res.summary);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, [statusFilter]);

  const handleAssess = async (id: number, decision: 'REUSABLE' | 'WASTAGE') => {
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/offcuts/${id}/assess`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          remarks: decision === 'REUSABLE' ? 'Verified usable remnant' : 'Discarded as wastage during assessment',
        }),
      });
      setSuccess(decision === 'REUSABLE' ? 'Offcut marked as reusable inventory.' : 'Offcut written off to wastage.');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}
      {success && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800">{success}</div>}

      {summary && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Reusable Offcut Inventory</div>
            <div className="font-mono tabular-nums text-xl font-semibold text-emerald-700 mt-1">
              {formatKes(summary.reusableValueKes)}
            </div>
            <div className="text-xs text-slate-600 mt-1 font-mono tabular-nums">
              {summary.reusablePieces} pcs · {formatNum(summary.reusableFeet)} lin. ft
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Awaiting Assessment</div>
            <div className="font-mono tabular-nums text-xl font-semibold text-amber-700 mt-1">
              {formatKes(summary.pendingValueKes)}
            </div>
            <div className="text-xs text-slate-600 mt-1 font-mono tabular-nums">
              {summary.pendingPieces} pcs · {formatNum(summary.pendingFeet)} lin. ft
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="text-xs font-medium text-slate-500">Discarded Material Wastage</div>
            <div className="font-mono tabular-nums text-xl font-semibold text-red-700 mt-1">
              {formatKes(summary.discardedValueKes)}
            </div>
            <div className="text-xs text-slate-600 mt-1 font-mono tabular-nums">
              {summary.discardedPieces} pcs · {formatNum(summary.discardedFeet)} lin. ft
            </div>
          </div>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-base font-semibold text-slate-900">Offcut &amp; Remnant Register</h3>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
            {['ALL', 'REUSABLE', 'PENDING_ASSESSMENT', 'CONSUMED', 'SOLD', 'WASTAGE'].map((st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 rounded font-medium cursor-pointer ${
                  statusFilter === st ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st.replace(/_/g, ' ')}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200">
                <th className="py-2 font-medium">Offcut Code</th>
                <th className="py-2 font-medium">Timber</th>
                <th className="py-2 font-medium">Source Ref</th>
                <th className="py-2 font-medium text-right">Length</th>
                <th className="py-2 font-medium text-right">Remaining Pcs</th>
                <th className="py-2 font-medium text-right">Cost / ft</th>
                <th className="py-2 font-medium text-right">Asset Value</th>
                <th className="py-2 font-medium">Status</th>
                <th className="py-2 font-medium text-right">Assessment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {offcuts.map((o) => (
                <tr key={o.id} className="hover:bg-slate-50">
                  <td className="py-2.5 font-mono text-slate-900">{o.offcut_code}</td>
                  <td className="py-2.5">{o.species_name} {o.dimension_label}</td>
                  <td className="py-2.5 font-mono text-slate-600">{o.source_type} · {o.source_reference}</td>
                  <td className="py-2.5 text-right font-mono tabular-nums">{o.length_ft} ft</td>
                  <td className="py-2.5 text-right font-mono tabular-nums">{o.remaining_pieces} / {o.original_pieces}</td>
                  <td className="py-2.5 text-right font-mono tabular-nums">{formatKes(o.cost_per_ft_kes)}</td>
                  <td className="py-2.5 text-right font-mono tabular-nums font-medium text-slate-900">
                    {formatKes(o.estimated_value_kes)}
                  </td>
                  <td className="py-2.5 font-medium text-slate-700">{o.status.replace(/_/g, ' ')}</td>
                  <td className="py-2.5 text-right space-x-2 whitespace-nowrap">
                    {canAssess && (o.status === 'PENDING_ASSESSMENT' || o.status === 'REUSABLE') && o.remaining_pieces > 0 && (
                      <>
                        {o.status === 'PENDING_ASSESSMENT' && (
                          <button
                            onClick={() => handleAssess(o.id, 'REUSABLE')}
                            className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-medium cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Reusable</span>
                          </button>
                        )}
                        <button
                          onClick={() => handleAssess(o.id, 'WASTAGE')}
                          className="inline-flex items-center gap-1 text-red-700 hover:underline font-medium cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Discard</span>
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {offcuts.length === 0 && (
            <p className="text-sm text-slate-500 py-8 text-center">No offcuts in this status category.</p>
          )}
        </div>
      </div>

      {/* Wastage Records */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <h3 className="font-display text-base font-semibold text-slate-900 mb-3">Material Wastage Log</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200">
                <th className="py-2 font-medium">Code</th>
                <th className="py-2 font-medium">Timber</th>
                <th className="py-2 font-medium">Source &amp; Reason</th>
                <th className="py-2 font-medium text-right">Quantity</th>
                <th className="py-2 font-medium text-right">Linear Ft</th>
                <th className="py-2 font-medium text-right">Wastage Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {wastage.map((w) => (
                <tr key={String(w.id)}>
                  <td className="py-2 font-mono text-slate-800">{String(w.wastage_code)}</td>
                  <td className="py-2">{String(w.species_name)} {String(w.dimension_label)}</td>
                  <td className="py-2 text-slate-600">{String(w.source_reference)} · {String(w.reason)}</td>
                  <td className="py-2 text-right font-mono tabular-nums">{String(w.pieces)} × {String(w.length_ft)} ft</td>
                  <td className="py-2 text-right font-mono tabular-nums">{formatNum(Number(w.total_linear_ft))} ft</td>
                  <td className="py-2 text-right font-mono tabular-nums text-red-700 font-medium">
                    {formatKes(Number(w.total_cost_kes))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {wastage.length === 0 && (
            <p className="text-sm text-slate-500 py-6 text-center">No wastage records logged.</p>
          )}
        </div>
      </div>
    </div>
  );
}
