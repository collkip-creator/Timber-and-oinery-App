import { round2 } from '../utils/time.ts';

export interface StockUnit {
  sourceType: 'RAW_LOT' | 'OFFCUT';
  sourceId: number;
  sourceCode: string;
  lengthFt: number;
  availablePieces: number;
  costPerFt: number;
  receivedDate: string;
}

export interface CutDemand {
  cutLengthFt: number;
  pieces: number;
}

export interface CuttingAllocation {
  sourceType: 'RAW_LOT' | 'OFFCUT';
  sourceId: number;
  sourceCode: string;
  stockLengthFt: number;
  cuts: number[];
  usedFt: number;
  offcutLengthFt: number;
  costPerFt: number;
  grossCostKes: number;
  offcutValueKes: number;
  netConsumedCostKes: number;
}

export interface CuttingPlanResult {
  canFulfill: boolean;
  allocations: CuttingAllocation[];
  shortageCuts: number[];
  shortageFt: number;
  totalRequiredFt: number;
  totalAllocatedFt: number;
  totalOffcutFt: number;
  estimatedGrossTimberCostKes: number;
  estimatedNetTimberCostKes: number;
}

/**
 * Deterministic First-Fit Decreasing 1D cutting-stock optimizer.
 * Minimizes waste by matching cuts into reusable offcuts first (if enabled)
 * and then choosing the smallest/best-fit available stock length that minimizes offcut loss.
 */
export function optimizeCuttingPlan(
  demands: CutDemand[],
  availableStock: StockUnit[],
  options: { preferOffcuts?: boolean } = { preferOffcuts: true }
): CuttingPlanResult {
  const flatCuts: number[] = [];
  for (const d of demands) {
    const qty = Math.max(0, Math.round(d.pieces));
    if (d.cutLengthFt > 0 && qty > 0) {
      for (let i = 0; i < qty; i++) {
        flatCuts.push(round2(d.cutLengthFt));
      }
    }
  }
  // Sort longest cuts first (First-Fit Decreasing)
  flatCuts.sort((a, b) => b - a);

  const totalRequiredFt = round2(flatCuts.reduce((sum, c) => sum + c, 0));

  // Build mutable pool of available piece counts per stock unit
  const pool = availableStock
    .filter((s) => s.availablePieces > 0 && s.lengthFt > 0)
    .map((s) => ({ ...s, remaining: s.availablePieces }));

  const openPieces: Array<{
    sourceType: 'RAW_LOT' | 'OFFCUT';
    sourceId: number;
    sourceCode: string;
    stockLengthFt: number;
    remainingFt: number;
    cuts: number[];
    costPerFt: number;
  }> = [];

  const shortageCuts: number[] = [];

  for (const cutLen of flatCuts) {
    // 1. Try fitting into an already opened stock piece (Best Fit: smallest remaining space >= cutLen)
    let bestOpenIdx = -1;
    let bestOpenLeftover = Infinity;
    for (let i = 0; i < openPieces.length; i++) {
      const leftover = round2(openPieces[i].remainingFt - cutLen);
      if (leftover >= -0.0001 && leftover < bestOpenLeftover) {
        bestOpenLeftover = leftover;
        bestOpenIdx = i;
      }
    }

    if (bestOpenIdx !== -1) {
      openPieces[bestOpenIdx].cuts.push(cutLen);
      openPieces[bestOpenIdx].remainingFt = round2(openPieces[bestOpenIdx].remainingFt - cutLen);
      continue;
    }

    // 2. Otherwise pick a fresh piece from pool
    // Prefer offcuts if preferOffcuts=true, then smallest length >= cutLen (exact fit or minimum waste), then FIFO date
    const candidates = pool
      .filter((p) => p.remaining > 0 && p.lengthFt + 0.0001 >= cutLen)
      .sort((a, b) => {
        if (options.preferOffcuts !== false && a.sourceType !== b.sourceType) {
          return a.sourceType === 'OFFCUT' ? -1 : 1;
        }
        // Exact multiple or smallest waste first
        const remA = a.lengthFt - cutLen;
        const remB = b.lengthFt - cutLen;
        if (Math.abs(remA - remB) > 0.01) return remA - remB;
        return a.receivedDate.localeCompare(b.receivedDate);
      });

    if (candidates.length === 0) {
      shortageCuts.push(cutLen);
      continue;
    }

    const chosen = candidates[0];
    chosen.remaining -= 1;
    openPieces.push({
      sourceType: chosen.sourceType,
      sourceId: chosen.sourceId,
      sourceCode: chosen.sourceCode,
      stockLengthFt: chosen.lengthFt,
      remainingFt: round2(chosen.lengthFt - cutLen),
      cuts: [cutLen],
      costPerFt: chosen.costPerFt,
    });
  }

  const allocations: CuttingAllocation[] = openPieces.map((op) => {
    const usedFt = round2(op.cuts.reduce((s, c) => s + c, 0));
    const offcutLengthFt = round2(Math.max(0, op.remainingFt));
    const grossCostKes = round2(op.stockLengthFt * op.costPerFt);
    const offcutValueKes = round2(offcutLengthFt * op.costPerFt);
    const netConsumedCostKes = round2(usedFt * op.costPerFt);
    return {
      sourceType: op.sourceType,
      sourceId: op.sourceId,
      sourceCode: op.sourceCode,
      stockLengthFt: op.stockLengthFt,
      cuts: op.cuts,
      usedFt,
      offcutLengthFt,
      costPerFt: op.costPerFt,
      grossCostKes,
      offcutValueKes,
      netConsumedCostKes,
    };
  });

  const totalAllocatedFt = round2(allocations.reduce((s, a) => s + a.stockLengthFt, 0));
  const totalOffcutFt = round2(allocations.reduce((s, a) => s + a.offcutLengthFt, 0));
  const shortageFt = round2(shortageCuts.reduce((s, c) => s + c, 0));
  const estimatedGrossTimberCostKes = round2(allocations.reduce((s, a) => s + a.grossCostKes, 0));
  const estimatedNetTimberCostKes = round2(allocations.reduce((s, a) => s + a.netConsumedCostKes, 0));

  return {
    canFulfill: shortageCuts.length === 0,
    allocations,
    shortageCuts,
    shortageFt,
    totalRequiredFt,
    totalAllocatedFt,
    totalOffcutFt,
    estimatedGrossTimberCostKes,
    estimatedNetTimberCostKes,
  };
}
