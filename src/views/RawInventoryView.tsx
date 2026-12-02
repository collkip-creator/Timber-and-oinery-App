import React, { useEffect, useState } from 'react';
import { ArrowRightLeft, ChevronDown, ChevronRight, SlidersHorizontal } from 'lucide-react';
import { apiFetch, formatKes, formatNum } from '../lib/api.ts';
import { ConvertDimensionModal } from '../components/ConvertDimensionModal.tsx';
import type {
  RawCategorySummary,
  StockLot,
  TimberConversionRecord,
  TimberDimension,
  TimberSpecies,
} from '../types/erp.ts';

export function RawInventoryView({
  canAdjust,
  canManageCatalog = false,
}: {
  canAdjust: boolean;
  canManageCatalog?: boolean;
}) {
  const [categories, setCategories] = useState<RawCategorySummary[]>([]);
  const [lots, setLots] = useState<StockLot[]>([]);
  const [pieces, setPieces] = useState<Array<Record<string, unknown>>>([]);
  const [conversions, setConversions] = useState<TimberConversionRecord[]>([]);
  const [species, setSpecies] = useState<TimberSpecies[]>([]);
  const [dimensions, setDimensions] = useState<TimberDimension[]>([]);
  const [filterSpecies, setFilterSpecies] = useState('');
  const [filterDim, setFilterDim] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showIndividualPieces, setShowIndividualPieces] = useState(false);

  const [adjustLot, setAdjustLot] = useState<StockLot | null>(null);
  const [piecesDelta, setPiecesDelta] = useState('0');
  const [storageLocation, setStorageLocation] = useState('');
  const [adjustReason, setAdjustReason] = useState('');

  const [convertModalOpen, setConvertModalOpen] = useState(false);
  const [convertSourceLotId, setConvertSourceLotId] = useState<number | null>(null);

  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = async () => {
    try {
      const qs = new URLSearchParams();
      if (filterSpecies) qs.set('speciesId', filterSpecies);
      if (filterDim) qs.set('dimensionId', filterDim);
      const [inv, cat, convs] = await Promise.all([
        apiFetch<{ categories: RawCategorySummary[]; lots: StockLot[]; pieces: Array<Record<string, unknown>> }>(
          `/api/inventory/raw?${qs.toString()}`
        ),
        apiFetch<{ species: TimberSpecies[]; dimensions: TimberDimension[] }>('/api/catalogue'),
        apiFetch<TimberConversionRecord[]>('/api/inventory/conversions'),
      ]);
      setCategories(inv.categories);
      setLots(inv.lots);
      setPieces(inv.pieces);
      setSpecies(cat.species);
      setDimensions(cat.dimensions);
      setConversions(convs);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, [filterSpecies, filterDim]);

  const handleAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustLot) return;
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/api/inventory/raw/${adjustLot.id}/adjust`, {
        method: 'POST',
        body: JSON.stringify({
          piecesDelta: Number(piecesDelta),
          storageLocation,
          reason: adjustReason,
        }),
      });
      setAdjustLot(null);
      setAdjustReason('');
      setPiecesDelta('0');
      setSuccess('Stock lot adjustment recorded in movement ledger.');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const totalPiecesAll = categories.reduce((s, c) => s + c.totalPieces, 0);
  const totalFtAll = categories.reduce((s, c) => s + c.totalLinearFt, 0);
  const totalValAll = categories.reduce((s, c) => s + c.totalValueKes, 0);

  return (
    <div className="space-y-6">
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}
      {success && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800">{success}</div>}

      {/* Totals & Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-6 text-xs">
          <div>
            <div className="text-slate-500">Total Physical Pieces</div>
            <div className="font-mono tabular-nums text-lg font-semibold text-slate-900">{totalPiecesAll} pcs</div>
          </div>
          <div>
            <div className="text-slate-500">Total Linear Feet</div>
            <div className="font-mono tabular-nums text-lg font-semibold text-slate-900">{formatNum(totalFtAll)} ft</div>
          </div>
          <div>
            <div className="text-slate-500">Total Inventory Cost Value</div>
            <div className="font-mono tabular-nums text-lg font-semibold text-emerald-700">{formatKes(totalValAll)}</div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={filterSpecies}
            onChange={(e) => setFilterSpecies(e.target.value)}
            className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
          >
            <option value="">All Species</option>
            {species.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
          <select
            value={filterDim}
            onChange={(e) => setFilterDim(e.target.value)}
            className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
          >
            <option value="">All Dimensions</option>
            {dimensions.map((d) => (
              <option key={d.id} value={d.id}>{d.label}</option>
            ))}
          </select>
          <button
            onClick={() => setShowIndividualPieces((v) => !v)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer whitespace-nowrap shrink-0 ${
              showIndividualPieces
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            {showIndividualPieces ? 'View Category & Lot Breakdown' : `Tracked Pieces (${pieces.length})`}
          </button>
          {canAdjust && (
            <button
              onClick={() => {
                setConvertSourceLotId(null);
                setConvertModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg cursor-pointer whitespace-nowrap shrink-0"
            >
              <ArrowRightLeft className="w-3.5 h-3.5" />
              <span>Convert Dimension</span>
            </button>
          )}
        </div>
      </div>

      {showIndividualPieces ? (
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="font-display text-base font-semibold text-slate-900 mb-3">
            Individually Serialized Timber Pieces
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 font-medium">Piece Code</th>
                  <th className="py-2 font-medium">Lot Ref</th>
                  <th className="py-2 font-medium">Timber</th>
                  <th className="py-2 font-medium text-right">Length</th>
                  <th className="py-2 font-medium text-right">Cost / ft</th>
                  <th className="py-2 font-medium">Bay</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pieces.map((p) => (
                  <tr key={String(p.id)}>
                    <td className="py-2 font-mono text-slate-900">{String(p.piece_code)}</td>
                    <td className="py-2 font-mono text-slate-600">{String(p.lot_code)}</td>
                    <td className="py-2">{String(p.species_name)} {String(p.dimension_label)}</td>
                    <td className="py-2 text-right font-mono tabular-nums">{String(p.remaining_length_ft)} ft</td>
                    <td className="py-2 text-right font-mono tabular-nums">{formatKes(Number(p.cost_per_ft_kes))}</td>
                    <td className="py-2 text-slate-600">{String(p.storage_location)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {pieces.length === 0 && (
              <p className="text-sm text-slate-500 py-8 text-center">
                No individually serialized pieces yet. Choose "Individual Pieces" tracking mode on a purchase line when serial tracking is required.
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {categories.map((cat) => {
            const key = `${cat.speciesId}-${cat.dimensionId}`;
            const isOpen = expanded[key] !== false; // default expanded for immediate visibility
            return (
              <div key={key} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <button
                  onClick={() => setExpanded((prev) => ({ ...prev, [key]: !isOpen }))}
                  className="w-full flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 bg-slate-50 hover:bg-slate-100/70 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2.5">
                    {isOpen ? (
                      <ChevronDown className="w-4 h-4 text-slate-500" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-500" />
                    )}
                    <span className="font-display text-base font-semibold text-slate-900">
                      {cat.speciesName} · {cat.dimensionLabel}
                    </span>
                    <span className="text-xs text-slate-500 font-mono">
                      ({cat.lengths.length} length group{cat.lengths.length === 1 ? '' : 's'})
                    </span>
                  </div>
                  <div className="flex items-center gap-6 text-xs font-mono tabular-nums">
                    <span className="text-slate-700 font-semibold">{cat.totalPieces} pcs</span>
                    <span className="text-slate-700 font-semibold">{formatNum(cat.totalLinearFt)} lin. ft</span>
                    <span className="text-slate-500">Avg {formatKes(cat.weightedAvgCostPerFt)}/ft</span>
                    <span className="text-emerald-700 font-semibold">{formatKes(cat.totalValueKes)}</span>
                  </div>
                </button>

                {isOpen && (
                  <div className="p-4 overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left text-slate-500 border-b border-slate-200">
                          <th className="py-2 font-medium">Piece Length</th>
                          <th className="py-2 font-medium">Stock Lot</th>
                          <th className="py-2 font-medium">Purchase Ref &amp; Date</th>
                          <th className="py-2 font-medium">Location</th>
                          <th className="py-2 font-medium text-right">Remaining Pcs</th>
                          <th className="py-2 font-medium text-right">Avail. Feet</th>
                          <th className="py-2 font-medium text-right">Cost / ft</th>
                          <th className="py-2 font-medium text-right">Lot Value</th>
                          <th className="py-2 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {cat.lengths.flatMap((lg) =>
                          lg.lots.map((lot) => (
                            <tr key={lot.id} className="hover:bg-slate-50">
                              <td className="py-2 font-mono tabular-nums font-semibold text-slate-900">
                                {lot.remaining_length_ft} ft
                              </td>
                              <td className="py-2 font-mono text-slate-700">{lot.lot_code}</td>
                              <td className="py-2 text-slate-600">
                                <span className="font-mono">{lot.purchase_reference || 'Opening'}</span> · {lot.received_date}
                              </td>
                              <td className="py-2 text-slate-600">{lot.storage_location}</td>
                              <td className="py-2 text-right font-mono tabular-nums text-slate-900">
                                {lot.remaining_pieces} / {lot.original_pieces}
                              </td>
                              <td className="py-2 text-right font-mono tabular-nums text-slate-900">
                                {formatNum(lot.available_linear_ft)} ft
                              </td>
                              <td className="py-2 text-right font-mono tabular-nums">
                                {formatKes(lot.cost_per_ft_kes)}
                              </td>
                              <td className="py-2 text-right font-mono tabular-nums font-medium text-slate-900">
                                {formatKes(lot.stock_value_kes)}
                              </td>
                              <td className="py-2 text-right whitespace-nowrap">
                                {canAdjust && (
                                  <div className="inline-flex items-center gap-3">
                                    <button
                                      onClick={() => {
                                        setConvertSourceLotId(lot.id);
                                        setConvertModalOpen(true);
                                      }}
                                      className="inline-flex items-center gap-1 text-emerald-700 hover:underline cursor-pointer"
                                    >
                                      <ArrowRightLeft className="w-3 h-3" />
                                      <span>Convert</span>
                                    </button>
                                    <button
                                      onClick={() => {
                                        setAdjustLot(lot);
                                        setPiecesDelta('0');
                                        setStorageLocation(lot.storage_location);
                                      }}
                                      className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 hover:underline cursor-pointer"
                                    >
                                      <SlidersHorizontal className="w-3 h-3" />
                                      <span>Adjust</span>
                                    </button>
                                  </div>
                                )}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
          {categories.length === 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
              No available raw timber stock lots match your filters. Receive a purchase to populate stock lots.
            </div>
          )}
        </div>
      )}

      {adjustLot && (
        <div className="fixed inset-0 z-40 bg-slate-900/50 flex items-center justify-center p-4">
          <form onSubmit={handleAdjust} className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 space-y-4">
            <h3 className="font-display text-base font-semibold text-slate-900">
              Audited Stock Adjustment · {adjustLot.lot_code}
            </h3>
            <p className="text-xs text-slate-600">
              {adjustLot.species_name} {adjustLot.dimension_label} ({adjustLot.remaining_length_ft} ft) · Current: {adjustLot.remaining_pieces} pcs
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Pieces Change (+/-) — use 0 for Bay Transfer only
              </label>
              <input
                type="number"
                required
                value={piecesDelta}
                onChange={(e) => setPiecesDelta(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Storage Location / Bay</label>
              <input
                value={storageLocation}
                onChange={(e) => setStorageLocation(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Audit Reason (Mandatory)</label>
              <input
                required
                minLength={3}
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                placeholder="e.g. Physical yard count reconciliation / Bay transfer"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAdjustLot(null)}
                className="px-4 py-2 text-sm border border-slate-300 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-sm font-medium bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg cursor-pointer"
              >
                Apply Adjustment
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Recent Timber Dimension Conversions */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">
              Recent Dimension Conversions (Re-sawing Log)
            </h3>
            <p className="text-xs text-slate-500">
              Audit trail of raw timber re-sawed from wider stock into requested dimensions.
            </p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200">
                <th className="py-2 font-medium">Conversion No</th>
                <th className="py-2 font-medium">Species</th>
                <th className="py-2 font-medium">Source Deducted</th>
                <th className="py-2 font-medium">Target Produced</th>
                <th className="py-2 font-medium text-right">New Cost / ft</th>
                <th className="py-2 font-medium text-right">Sawing Cost</th>
                <th className="py-2 font-medium">By / Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {conversions.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50">
                  <td className="py-2.5 font-mono font-medium text-slate-900">{c.conversion_no}</td>
                  <td className="py-2.5 text-slate-800">{c.species_name}</td>
                  <td className="py-2.5 font-mono tabular-nums text-red-700">
                    -{c.source_pieces_used} pc {c.source_dimension_label} ({c.source_length_ft} ft) ·{' '}
                    <span className="text-slate-500">{c.source_lot_code}</span>
                  </td>
                  <td className="py-2.5 font-mono tabular-nums text-emerald-700 font-medium">
                    +{c.target_pieces_produced} pc {c.target_dimension_label} ({c.target_length_ft} ft) ·{' '}
                    <span className="text-slate-500 font-normal">{c.target_lot_code}</span>
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                    {formatKes(c.target_cost_per_ft_kes)}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-600">
                    {formatKes(c.sawing_cost_kes)}
                  </td>
                  <td className="py-2.5 text-slate-600">
                    {c.converted_by_name || 'System'} · <span className="font-mono">{c.created_at.slice(0, 10)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {conversions.length === 0 && (
            <p className="text-sm text-slate-500 py-6 text-center">
              No timber dimension conversions recorded yet. Use "Convert Dimension" above to rip wider stock into requested sizes.
            </p>
          )}
        </div>
      </div>

      <ConvertDimensionModal
        open={convertModalOpen}
        lots={lots}
        dimensions={dimensions}
        initialSourceLotId={convertSourceLotId}
        canManageCatalog={canManageCatalog}
        onClose={() => setConvertModalOpen(false)}
        onDimensionCreated={(dim) => setDimensions((prev) => [...prev, dim])}
        onConverted={({ conversion }) => {
          setSuccess(
            `Conversion ${String(conversion.conversion_no)} complete: -${String(conversion.source_pieces_used)} pc ${String(conversion.source_dimension_label)} -> +${String(conversion.target_pieces_produced)} pc ${String(conversion.target_dimension_label)}.`
          );
          void load();
        }}
      />
    </div>
  );
}
