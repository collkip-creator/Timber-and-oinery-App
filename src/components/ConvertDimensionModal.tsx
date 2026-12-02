import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRightLeft, Plus, X } from 'lucide-react';
import { apiFetch, formatKes, formatNum } from '../lib/api.ts';
import type { StockLot, TimberDimension } from '../types/erp.ts';

interface ConvertDimensionModalProps {
  open: boolean;
  lots: StockLot[];
  dimensions: TimberDimension[];
  initialSourceLotId?: number | null;
  initialSpeciesId?: number | null;
  initialTargetDimensionId?: number | null;
  canManageCatalog?: boolean;
  onClose: () => void;
  onConverted: (result: { conversion: Record<string, unknown>; targetLot: StockLot }) => void;
  onDimensionCreated?: (dim: TimberDimension) => void;
}

function estimateGeometricFit(srcDim: TimberDimension | undefined, tgtDim: TimberDimension | undefined): number {
  if (!srcDim || !tgtDim) return 1;
  const sw = Number(srcDim.width_in);
  const st = Number(srcDim.thickness_in);
  const tw = Number(tgtDim.width_in);
  const tt = Number(tgtDim.thickness_in);
  if (!(sw > 0 && st > 0 && tw > 0 && tt > 0)) return 1;
  const normal = Math.floor(sw / tw) * Math.floor(st / tt);
  const rotated = Math.floor(sw / tt) * Math.floor(st / tw);
  return Math.max(1, normal, rotated);
}

export function ConvertDimensionModal({
  open,
  lots,
  dimensions,
  initialSourceLotId,
  initialSpeciesId,
  initialTargetDimensionId,
  canManageCatalog = false,
  onClose,
  onConverted,
  onDimensionCreated,
}: ConvertDimensionModalProps) {
  const availableLots = useMemo(
    () =>
      lots.filter(
        (l) =>
          l.status === 'AVAILABLE' &&
          l.remaining_pieces > 0 &&
          (!initialSpeciesId || l.species_id === initialSpeciesId) &&
          (!initialTargetDimensionId || l.dimension_id !== initialTargetDimensionId)
      ),
    [lots, initialSpeciesId, initialTargetDimensionId]
  );

  const fallbackLots = useMemo(
    () => lots.filter((l) => l.status === 'AVAILABLE' && l.remaining_pieces > 0),
    [lots]
  );

  const selectableLots = availableLots.length > 0 ? availableLots : fallbackLots;

  const [sourceLotId, setSourceLotId] = useState<string>('');
  const [sourcePiecesUsed, setSourcePiecesUsed] = useState<string>('1');
  const [targetDimensionId, setTargetDimensionId] = useState<string>('');
  const [yieldPerPiece, setYieldPerPiece] = useState<string>('4');
  const [targetLengthFt, setTargetLengthFt] = useState<string>('');
  const [sawingCostKes, setSawingCostKes] = useState<string>('0');
  const [storageLocation, setStorageLocation] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Quick inline dimension creation
  const [showNewDim, setShowNewDim] = useState(false);
  const [newWidthIn, setNewWidthIn] = useState('');
  const [newThicknessIn, setNewThicknessIn] = useState('');
  const [newDimLabel, setNewDimLabel] = useState('');

  const selectedLot = useMemo(
    () => selectableLots.find((l) => String(l.id) === sourceLotId) ?? null,
    [selectableLots, sourceLotId]
  );

  const activeDimensions = useMemo(
    () => dimensions.filter((d) => d.is_active === 1),
    [dimensions]
  );

  const targetDimensions = useMemo(
    () => activeDimensions.filter((d) => !selectedLot || d.id !== selectedLot.dimension_id),
    [activeDimensions, selectedLot]
  );

  useEffect(() => {
    if (!open) return;
    setError('');
    const preferredLot =
      (initialSourceLotId ? selectableLots.find((l) => l.id === initialSourceLotId) : undefined) ??
      selectableLots[0];

    if (preferredLot) {
      setSourceLotId(String(preferredLot.id));
      setSourcePiecesUsed('1');
      setTargetLengthFt(String(preferredLot.remaining_length_ft));
      setStorageLocation(preferredLot.storage_location || 'Main Shed');
    } else {
      setSourceLotId('');
    }

    const preferredTarget =
      initialTargetDimensionId && (!preferredLot || initialTargetDimensionId !== preferredLot.dimension_id)
        ? activeDimensions.find((d) => d.id === initialTargetDimensionId)
        : activeDimensions.find((d) => !preferredLot || d.id !== preferredLot.dimension_id);

    if (preferredTarget) {
      setTargetDimensionId(String(preferredTarget.id));
      const srcDim = preferredLot ? activeDimensions.find((d) => d.id === preferredLot.dimension_id) : undefined;
      setYieldPerPiece(String(estimateGeometricFit(srcDim, preferredTarget)));
    } else {
      setTargetDimensionId('');
    }
    setSawingCostKes('0');
    setNotes('');
    setShowNewDim(false);
  }, [open, initialSourceLotId, initialTargetDimensionId, selectableLots, activeDimensions]);

  if (!open) return null;

  const srcDim = selectedLot ? dimensions.find((d) => d.id === selectedLot.dimension_id) : undefined;
  const tgtDim = dimensions.find((d) => String(d.id) === targetDimensionId);
  const theoreticalFit = estimateGeometricFit(srcDim, tgtDim);

  const pcsUsedNum = Math.max(0, Math.round(Number(sourcePiecesUsed || 0)));
  const yieldNum = Math.max(0, Number(yieldPerPiece || 0));
  const outPiecesNum = Math.round(pcsUsedNum * yieldNum);
  const srcLen = selectedLot ? Number(selectedLot.remaining_length_ft) : 0;
  const tgtLen = Math.max(0, Number(targetLengthFt || srcLen));
  const srcLinFt = pcsUsedNum * srcLen;
  const srcCostVal = selectedLot ? srcLinFt * Number(selectedLot.cost_per_ft_kes) : 0;
  const sawingNum = Math.max(0, Number(sawingCostKes || 0));
  const outLinFt = outPiecesNum * tgtLen;
  const newCostPerFt = outLinFt > 0 ? (srcCostVal + sawingNum) / outLinFt : 0;

  const handleLotChange = (nextLotId: string) => {
    setSourceLotId(nextLotId);
    const nextLot = selectableLots.find((l) => String(l.id) === nextLotId);
    if (nextLot) {
      setTargetLengthFt(String(nextLot.remaining_length_ft));
      setStorageLocation(nextLot.storage_location || 'Main Shed');
      const nextSrcDim = dimensions.find((d) => d.id === nextLot.dimension_id);
      if (String(nextLot.dimension_id) === targetDimensionId) {
        const alt = activeDimensions.find((d) => d.id !== nextLot.dimension_id);
        if (alt) {
          setTargetDimensionId(String(alt.id));
          setYieldPerPiece(String(estimateGeometricFit(nextSrcDim, alt)));
        }
      } else {
        setYieldPerPiece(String(estimateGeometricFit(nextSrcDim, tgtDim)));
      }
    }
  };

  const handleTargetDimChange = (nextDimId: string) => {
    setTargetDimensionId(nextDimId);
    const nextTgt = dimensions.find((d) => String(d.id) === nextDimId);
    setYieldPerPiece(String(estimateGeometricFit(srcDim, nextTgt)));
  };

  const handleCreateQuickDimension = async () => {
    setError('');
    try {
      const created = await apiFetch<TimberDimension>('/api/catalogue/dimensions', {
        method: 'POST',
        body: JSON.stringify({
          widthIn: Number(newWidthIn),
          thicknessIn: Number(newThicknessIn),
          label: newDimLabel.trim() || `${newWidthIn} × ${newThicknessIn}`,
        }),
      });
      onDimensionCreated?.(created);
      setTargetDimensionId(String(created.id));
      setYieldPerPiece(String(estimateGeometricFit(srcDim, created)));
      setNewWidthIn('');
      setNewThicknessIn('');
      setNewDimLabel('');
      setShowNewDim(false);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLot) {
      setError('Select a source timber lot with available stock.');
      return;
    }
    if (!targetDimensionId) {
      setError('Select a target timber dimension.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const result = await apiFetch<{ conversion: Record<string, unknown>; targetLot: StockLot }>(
        '/api/inventory/convert',
        {
          method: 'POST',
          body: JSON.stringify({
            sourceLotId: selectedLot.id,
            sourcePiecesUsed: pcsUsedNum,
            targetDimensionId: Number(targetDimensionId),
            targetPiecesProduced: outPiecesNum,
            targetLengthFt: tgtLen,
            sawingCostKes: sawingNum,
            storageLocation,
            notes,
          }),
        }
      );
      onConverted(result);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
      <form
        onSubmit={handleSubmit}
        className="bg-white border border-slate-200 rounded-xl w-full max-w-xl p-6 space-y-4 my-8"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
              <ArrowRightLeft className="w-4 h-4 text-emerald-700" />
              <span>Convert Timber Dimension (Re-saw / Rip)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Deducts pieces from an existing stock lot and creates target-dimension stock with conserved cost valuation.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{error}</div>
        )}

        {selectableLots.length === 0 ? (
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600">
            No available raw timber stock lots found to convert. Receive a timber purchase first.
          </div>
        ) : (
          <>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Source Stock Lot (to deduct)</label>
              <select
                required
                value={sourceLotId}
                onChange={(e) => handleLotChange(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white font-mono"
              >
                {selectableLots.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.lot_code} · {l.species_name} {l.dimension_label} · {l.remaining_length_ft} ft ·{' '}
                    {l.remaining_pieces} pcs avail @ {formatKes(l.cost_per_ft_kes)}/ft
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-slate-700">Target Dimension</label>
                  {canManageCatalog && (
                    <button
                      type="button"
                      onClick={() => setShowNewDim((v) => !v)}
                      className="inline-flex items-center gap-1 text-xs text-emerald-700 hover:underline cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>{showNewDim ? 'Cancel' : 'New Dimension'}</span>
                    </button>
                  )}
                </div>
                <select
                  required
                  value={targetDimensionId}
                  onChange={(e) => handleTargetDimChange(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Select dimension...</option>
                  {targetDimensions.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label} ({d.width_in}&quot; × {d.thickness_in}&quot;)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Source Pieces to Convert {selectedLot ? `(max ${selectedLot.remaining_pieces})` : ''}
                </label>
                <input
                  type="number"
                  min="1"
                  max={selectedLot?.remaining_pieces || 1}
                  required
                  value={sourcePiecesUsed}
                  onChange={(e) => setSourcePiecesUsed(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
                />
              </div>
            </div>

            {showNewDim && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                <div className="text-xs font-medium text-slate-700">Quick Add Timber Dimension</div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="number"
                    step="0.25"
                    min="0.25"
                    placeholder="Width (in)"
                    value={newWidthIn}
                    onChange={(e) => setNewWidthIn(e.target.value)}
                    className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-mono"
                  />
                  <input
                    type="number"
                    step="0.25"
                    min="0.25"
                    placeholder="Thick (in)"
                    value={newThicknessIn}
                    onChange={(e) => setNewThicknessIn(e.target.value)}
                    className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-mono"
                  />
                  <input
                    placeholder="Label e.g. 4 × 1"
                    value={newDimLabel}
                    onChange={(e) => setNewDimLabel(e.target.value)}
                    className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleCreateQuickDimension}
                    className="px-3 py-1 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg cursor-pointer"
                  >
                    Save Dimension
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Output Pieces / Source Pc
                </label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  required
                  value={yieldPerPiece}
                  onChange={(e) => setYieldPerPiece(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
                />
                {srcDim && tgtDim && (
                  <div className="text-[11px] text-slate-500 mt-1">
                    Max geometric fit: {theoreticalFit} pcs (adjust for kerf)
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Target Length (ft) {selectedLot ? `(<= ${selectedLot.remaining_length_ft})` : ''}
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="0.5"
                  max={selectedLot?.remaining_length_ft || 999}
                  required
                  value={targetLengthFt}
                  onChange={(e) => setTargetLengthFt(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Re-sawing Cost (KES)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={sawingCostKes}
                  onChange={(e) => setSawingCostKes(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Target Storage Bay</label>
                <input
                  value={storageLocation}
                  onChange={(e) => setStorageLocation(e.target.value)}
                  placeholder="Main Shed"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Conversion Notes (Optional)</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g. Ripped for customer fascia order"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            {/* Live Stock & Valuation Preview */}
            {selectedLot && tgtDim && (
              <div className="border-t border-slate-200 pt-3">
                <div className="grid grid-cols-2 gap-4 bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs">
                  <div>
                    <div className="text-slate-500 font-medium">Deducted from {selectedLot.dimension_label}</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-red-700 mt-0.5">
                      -{pcsUsedNum} pcs ({formatNum(srcLinFt)} ft)
                    </div>
                    <div className="font-mono tabular-nums text-slate-600 mt-0.5">
                      Value: {formatKes(srcCostVal)} ({formatKes(selectedLot.cost_per_ft_kes)}/ft)
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500 font-medium">Added to {tgtDim.label}</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-emerald-700 mt-0.5">
                      +{outPiecesNum} pcs ({formatNum(outLinFt)} ft @ {formatNum(tgtLen, 1)} ft)
                    </div>
                    <div className="font-mono tabular-nums text-slate-600 mt-0.5">
                      New Cost: {formatKes(newCostPerFt)}/ft
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm border border-slate-300 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            Cancel
          </button>
          {selectableLots.length > 0 && (
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white rounded-lg cursor-pointer whitespace-nowrap shrink-0"
            >
              {submitting ? 'Converting...' : 'Confirm Conversion'}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
