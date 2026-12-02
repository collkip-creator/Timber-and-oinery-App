import type { DatabaseSync } from 'node:sqlite';
import { runTransaction } from '../db/database.ts';
import { logAudit } from './authService.ts';
import { optimizeCuttingPlan, type StockUnit } from './cuttingOptimizer.ts';
import { recordMovement, type UserActor } from './timberService.ts';
import { generateRefCode, nowNairobiISO, round2, round4, todayNairobi } from '../utils/time.ts';

function getStockTotals(db: DatabaseSync, speciesId: number, dimensionId: number) {
  const row = db
    .prepare(`
      SELECT
        COALESCE(SUM(remaining_pieces), 0) AS total_pieces,
        COALESCE(SUM(remaining_pieces * remaining_length_ft), 0) AS total_linear_ft
      FROM raw_timber_stock_lots
      WHERE species_id = ? AND dimension_id = ? AND status = 'AVAILABLE'
    `)
    .get(speciesId, dimensionId) as { total_pieces: number; total_linear_ft: number };
  return {
    totalPieces: Number(row.total_pieces ?? 0),
    totalLinearFt: round2(Number(row.total_linear_ft ?? 0)),
  };
}

// ---------- PRODUCT CATALOGUE ----------

export function listProducts(db: DatabaseSync) {
  return db
    .prepare(`
      SELECT
        p.*,
        (SELECT COUNT(*) FROM bom_headers b WHERE b.product_id = p.id AND b.is_active = 1) AS active_bom_count,
        COALESCE((SELECT SUM(fg.quantity_remaining) FROM finished_goods_inventory fg WHERE fg.product_id = p.id), 0) AS finished_stock_qty
      FROM product_catalogue p
      ORDER BY p.is_active DESC, p.name ASC
    `)
    .all();
}

export function upsertProduct(
  db: DatabaseSync,
  actor: UserActor,
  data: {
    id?: number;
    productCode: string;
    name: string;
    category: string;
    description?: string;
    defaultSellingPriceKes: number;
    productionInstructions?: string;
    isActive?: boolean;
  }
) {
  const now = nowNairobiISO();
  if (data.id) {
    db.prepare(`
      UPDATE product_catalogue SET
        product_code = ?, name = ?, category = ?, description = ?,
        default_selling_price_kes = ?, production_instructions = ?, is_active = ?, updated_at = ?
      WHERE id = ?
    `).run(
      data.productCode.trim().toUpperCase(),
      data.name.trim(),
      data.category.trim() || 'Joinery',
      (data.description ?? '').trim(),
      round2(data.defaultSellingPriceKes),
      (data.productionInstructions ?? '').trim(),
      data.isActive === false ? 0 : 1,
      now,
      data.id
    );
    logAudit(db, actor, 'UPDATE_PRODUCT', 'product_catalogue', data.id, data);
    return db.prepare('SELECT * FROM product_catalogue WHERE id = ?').get(data.id);
  }

  const info = db
    .prepare(`
      INSERT INTO product_catalogue (
        product_code, name, category, description, default_selling_price_kes,
        production_instructions, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    `)
    .run(
      data.productCode.trim().toUpperCase(),
      data.name.trim(),
      data.category.trim() || 'Joinery',
      (data.description ?? '').trim(),
      round2(data.defaultSellingPriceKes),
      (data.productionInstructions ?? '').trim(),
      now,
      now
    );
  const id = Number(info.lastInsertRowid);
  logAudit(db, actor, 'CREATE_PRODUCT', 'product_catalogue', id, data);
  return db.prepare('SELECT * FROM product_catalogue WHERE id = ?').get(id);
}

// ---------- CONFIGURABLE BILL OF MATERIALS (BOM) ----------

export interface BomComponentInput {
  componentType: 'TIMBER' | 'ACCESSORY';
  speciesId?: number | null;
  dimensionId?: number | null;
  cutLengthFt?: number;
  piecesPerUnit?: number;
  materialName?: string;
  unitLabel?: string;
  quantityPerUnit?: number;
  estimatedUnitCostKes?: number;
  notes?: string;
}

export function listBoms(db: DatabaseSync, productId?: number) {
  const where = productId ? 'WHERE b.product_id = ?' : '';
  const headers = db
    .prepare(`
      SELECT b.*, p.name AS product_name, p.product_code
      FROM bom_headers b
      JOIN product_catalogue p ON p.id = b.product_id
      ${where}
      ORDER BY b.is_active DESC, p.name ASC, b.version DESC
    `)
    .all(...(productId ? [productId] : [])) as Array<Record<string, unknown>>;

  const compStmt = db.prepare(`
    SELECT
      bc.*,
      ts.name AS species_name,
      td.label AS dimension_label
    FROM bom_components bc
    LEFT JOIN timber_species ts ON ts.id = bc.species_id
    LEFT JOIN timber_dimensions td ON td.id = bc.dimension_id
    WHERE bc.bom_id = ?
    ORDER BY bc.component_type DESC, bc.id ASC
  `);

  return headers.map((h): Record<string, unknown> => ({
    ...h,
    components: compStmt.all(Number(h.id)),
  }));
}

export function createBom(
  db: DatabaseSync,
  actor: UserActor,
  data: {
    productId: number;
    name: string;
    standardLabourCostKes: number;
    standardOverheadKes?: number;
    notes?: string;
    deactivatePrevious?: boolean;
    components: BomComponentInput[];
  }
) {
  if (!data.components || data.components.length === 0) {
    throw new Error('BOM must contain at least one timber cut or accessory component.');
  }
  const now = nowNairobiISO();

  return runTransaction(db, () => {
    const verRow = db
      .prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM bom_headers WHERE product_id = ?')
      .get(data.productId) as { max_ver: number };
    const nextVersion = Number(verRow.max_ver ?? 0) + 1;

    if (data.deactivatePrevious !== false) {
      db.prepare('UPDATE bom_headers SET is_active = 0 WHERE product_id = ?').run(data.productId);
    }

    const headerInfo = db
      .prepare(`
        INSERT INTO bom_headers (
          product_id, version, name, standard_labour_cost_kes, standard_overhead_kes,
          notes, is_active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      `)
      .run(
        data.productId,
        nextVersion,
        data.name.trim(),
        round2(data.standardLabourCostKes),
        round2(data.standardOverheadKes ?? 0),
        (data.notes ?? '').trim(),
        now
      );
    const bomId = Number(headerInfo.lastInsertRowid);

    const insComp = db.prepare(`
      INSERT INTO bom_components (
        bom_id, component_type, species_id, dimension_id, cut_length_ft, pieces_per_unit,
        total_linear_ft_per_unit, material_name, unit_label, quantity_per_unit,
        estimated_unit_cost_kes, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const c of data.components) {
      if (c.componentType === 'TIMBER') {
        if (!c.speciesId || !c.dimensionId) {
          throw new Error('Timber BOM components require species and dimension.');
        }
        const cutLen = round2(Number(c.cutLengthFt ?? 0));
        const pcsPerUnit = Number(c.piecesPerUnit ?? 1);
        if (!(cutLen > 0 && pcsPerUnit > 0)) {
          throw new Error('Timber BOM components require positive cut length and pieces per unit.');
        }
        const totalFt = round2(cutLen * pcsPerUnit);
        insComp.run(
          bomId,
          'TIMBER',
          c.speciesId,
          c.dimensionId,
          cutLen,
          pcsPerUnit,
          totalFt,
          (c.materialName ?? '').trim() || `Cut ${cutLen} ft`,
          'pcs',
          pcsPerUnit,
          round2(c.estimatedUnitCostKes ?? 0),
          (c.notes ?? '').trim()
        );
      } else {
        const qtyPerUnit = Number(c.quantityPerUnit ?? 1);
        if (!(qtyPerUnit > 0)) throw new Error('Accessory quantity per unit must be positive.');
        insComp.run(
          bomId,
          'ACCESSORY',
          null,
          null,
          0,
          0,
          0,
          (c.materialName ?? 'Hardware Material').trim(),
          (c.unitLabel ?? 'pcs').trim(),
          qtyPerUnit,
          round2(c.estimatedUnitCostKes ?? 0),
          (c.notes ?? '').trim()
        );
      }
    }

    logAudit(db, actor, 'CREATE_BOM', 'bom_headers', bomId, {
      productId: data.productId,
      version: nextVersion,
    });
    return listBoms(db, data.productId).find((b) => Number(b.id) === bomId);
  });
}

// ---------- PRODUCTION PLANNING & CUT-LIST OPTIMIZER ----------

export function planProductionRun(
  db: DatabaseSync,
  params: { productId: number; bomId?: number; quantity: number; preferOffcuts?: boolean }
) {
  const quantity = Math.round(Number(params.quantity));
  if (!(quantity > 0)) throw new Error('Production quantity must be greater than zero.');

  const product = db.prepare('SELECT * FROM product_catalogue WHERE id = ?').get(params.productId) as
    | Record<string, unknown>
    | undefined;
  if (!product) throw new Error('Product not found.');

  const bom = params.bomId
    ? (db.prepare('SELECT * FROM bom_headers WHERE id = ? AND product_id = ?').get(params.bomId, params.productId) as
        | Record<string, unknown>
        | undefined)
    : (db
        .prepare('SELECT * FROM bom_headers WHERE product_id = ? AND is_active = 1 ORDER BY version DESC LIMIT 1')
        .get(params.productId) as Record<string, unknown> | undefined);

  if (!bom) throw new Error('No active Bill of Materials found for this product.');

  const components = db
    .prepare(`
      SELECT bc.*, ts.name AS species_name, td.label AS dimension_label
      FROM bom_components bc
      LEFT JOIN timber_species ts ON ts.id = bc.species_id
      LEFT JOIN timber_dimensions td ON td.id = bc.dimension_id
      WHERE bc.bom_id = ?
    `)
    .all(Number(bom.id)) as Array<{
    id: number;
    component_type: 'TIMBER' | 'ACCESSORY';
    species_id: number | null;
    dimension_id: number | null;
    species_name: string | null;
    dimension_label: string | null;
    cut_length_ft: number;
    pieces_per_unit: number;
    total_linear_ft_per_unit: number;
    material_name: string;
    unit_label: string;
    quantity_per_unit: number;
    estimated_unit_cost_kes: number;
    notes: string;
  }>;

  // Group timber cut demands by (species_id, dimension_id)
  const timberGroups = new Map<
    string,
    {
      speciesId: number;
      dimensionId: number;
      speciesName: string;
      dimensionLabel: string;
      demands: Array<{ cutLengthFt: number; pieces: number }>;
    }
  >();

  const accessories: Array<{
    materialName: string;
    unitLabel: string;
    totalQuantity: number;
    unitCostKes: number;
    totalCostKes: number;
  }> = [];

  for (const c of components) {
    if (c.component_type === 'TIMBER' && c.species_id && c.dimension_id) {
      const key = `${c.species_id}-${c.dimension_id}`;
      let g = timberGroups.get(key);
      if (!g) {
        g = {
          speciesId: c.species_id,
          dimensionId: c.dimension_id,
          speciesName: c.species_name ?? '',
          dimensionLabel: c.dimension_label ?? '',
          demands: [],
        };
        timberGroups.set(key, g);
      }
      g.demands.push({
        cutLengthFt: c.cut_length_ft,
        pieces: Math.round(c.pieces_per_unit * quantity),
      });
    } else {
      const totalQty = round2(c.quantity_per_unit * quantity);
      accessories.push({
        materialName: c.material_name,
        unitLabel: c.unit_label,
        totalQuantity: totalQty,
        unitCostKes: c.estimated_unit_cost_kes,
        totalCostKes: round2(totalQty * c.estimated_unit_cost_kes),
      });
    }
  }

  const timberPlans: Array<{
    speciesId: number;
    dimensionId: number;
    speciesName: string;
    dimensionLabel: string;
    demands: Array<{ cutLengthFt: number; pieces: number }>;
    plan: ReturnType<typeof optimizeCuttingPlan>;
  }> = [];

  let allTimberAvailable = true;
  let estNetTimberCostKes = 0;
  let estGrossTimberCostKes = 0;

  for (const g of timberGroups.values()) {
    const rawLots = db
      .prepare(`
        SELECT id, lot_code, remaining_length_ft, remaining_pieces, cost_per_ft_kes, received_date
        FROM raw_timber_stock_lots
        WHERE species_id = ? AND dimension_id = ? AND status = 'AVAILABLE' AND remaining_pieces > 0
        ORDER BY received_date ASC, id ASC
      `)
      .all(g.speciesId, g.dimensionId) as Array<{
      id: number;
      lot_code: string;
      remaining_length_ft: number;
      remaining_pieces: number;
      cost_per_ft_kes: number;
      received_date: string;
    }>;

    const offcuts = db
      .prepare(`
        SELECT id, offcut_code, length_ft, remaining_pieces, cost_per_ft_kes, created_at
        FROM offcut_inventory
        WHERE species_id = ? AND dimension_id = ? AND status = 'REUSABLE' AND remaining_pieces > 0
        ORDER BY created_at ASC, id ASC
      `)
      .all(g.speciesId, g.dimensionId) as Array<{
      id: number;
      offcut_code: string;
      length_ft: number;
      remaining_pieces: number;
      cost_per_ft_kes: number;
      created_at: string;
    }>;

    const stockUnits: StockUnit[] = [
      ...rawLots.map((l) => ({
        sourceType: 'RAW_LOT' as const,
        sourceId: l.id,
        sourceCode: l.lot_code,
        lengthFt: l.remaining_length_ft,
        availablePieces: l.remaining_pieces,
        costPerFt: l.cost_per_ft_kes,
        receivedDate: l.received_date,
      })),
      ...offcuts.map((o) => ({
        sourceType: 'OFFCUT' as const,
        sourceId: o.id,
        sourceCode: o.offcut_code,
        lengthFt: o.length_ft,
        availablePieces: o.remaining_pieces,
        costPerFt: o.cost_per_ft_kes,
        receivedDate: o.created_at,
      })),
    ];

    const plan = optimizeCuttingPlan(g.demands, stockUnits, {
      preferOffcuts: params.preferOffcuts !== false,
    });
    if (!plan.canFulfill) allTimberAvailable = false;
    estNetTimberCostKes = round2(estNetTimberCostKes + plan.estimatedNetTimberCostKes);
    estGrossTimberCostKes = round2(estGrossTimberCostKes + plan.estimatedGrossTimberCostKes);

    timberPlans.push({
      ...g,
      plan,
    });
  }

  const accessoriesCost = round2(accessories.reduce((s, a) => s + a.totalCostKes, 0));
  const labourCost = round2(Number(bom.standard_labour_cost_kes) * quantity);
  const overheadCost = round2(Number(bom.standard_overhead_kes) * quantity);
  const estimatedTotalCostKes = round2(estNetTimberCostKes + accessoriesCost + labourCost + overheadCost);
  const estimatedUnitCostKes = round2(estimatedTotalCostKes / quantity);

  return {
    product,
    bom,
    components,
    quantity,
    canFulfill: allTimberAvailable,
    timberPlans,
    accessories,
    estimatedGrossTimberCostKes: estGrossTimberCostKes,
    estimatedNetTimberCostKes: estNetTimberCostKes,
    accessoriesCostKes: accessoriesCost,
    labourCostKes: labourCost,
    overheadCostKes: overheadCost,
    estimatedTotalCostKes,
    estimatedUnitCostKes,
  };
}

// ---------- MANUFACTURING BATCHES & ACTUAL CONSUMPTION ----------

export function listProductionBatches(db: DatabaseSync) {
  const batches = db
    .prepare(`
      SELECT pb.*, p.name AS product_name, p.product_code, b.name AS bom_name
      FROM production_batches pb
      JOIN product_catalogue p ON p.id = pb.product_id
      JOIN bom_headers b ON b.id = pb.bom_id
      ORDER BY pb.id DESC
    `)
    .all() as Array<Record<string, unknown>>;

  const consStmt = db.prepare(`
    SELECT pmc.*, ts.name AS species_name, td.label AS dimension_label, l.lot_code, o.offcut_code
    FROM production_material_consumption pmc
    LEFT JOIN timber_species ts ON ts.id = pmc.species_id
    LEFT JOIN timber_dimensions td ON td.id = pmc.dimension_id
    LEFT JOIN raw_timber_stock_lots l ON l.id = pmc.lot_id
    LEFT JOIN offcut_inventory o ON o.id = pmc.offcut_id
    WHERE pmc.batch_id = ?
  `);

  return batches.map((b): Record<string, unknown> => ({
    ...b,
    consumptions: consStmt.all(Number(b.id)),
  }));
}

export function createProductionBatch(
  db: DatabaseSync,
  actor: UserActor,
  data: {
    productId: number;
    bomId?: number;
    quantityPlanned: number;
    productionDate?: string;
    preferOffcuts?: boolean;
    responsibleEmployee?: string;
    storageLocation?: string;
    shortageOverrideReason?: string;
    notes?: string;
  }
) {
  const plan = planProductionRun(db, {
    productId: data.productId,
    bomId: data.bomId,
    quantity: data.quantityPlanned,
    preferOffcuts: data.preferOffcuts,
  });

  if (!plan.canFulfill) {
    if (!actor.permissions.includes('manufacturing.override_shortage')) {
      throw new Error('Raw timber stock is insufficient for this production batch. Shortage override permission required.');
    }
    if (!data.shortageOverrideReason || data.shortageOverrideReason.trim().length < 5) {
      throw new Error('Stock shortage detected. Provide a detailed shortage override explanation.');
    }
  }

  const now = nowNairobiISO();
  const prodDate = data.productionDate || todayNairobi();
  const batchNo = generateRefCode('MFG');

  return runTransaction(db, () => {
    const snapshot = JSON.stringify({
      bom: plan.bom,
      components: plan.components,
      plannedTimberPlans: plan.timberPlans,
      accessories: plan.accessories,
    });

    const info = db
      .prepare(`
        INSERT INTO production_batches (
          batch_no, product_id, bom_id, bom_snapshot_json, quantity_planned, quantity_completed,
          production_date, status, planned_timber_cost_kes, other_materials_cost_kes,
          labour_cost_kes, other_expenses_kes, shortage_override_reason, shortage_approved_by,
          responsible_employee, storage_location, notes, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, 0, ?, 'IN_PROGRESS', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        batchNo,
        data.productId,
        Number((plan.bom as { id: number }).id),
        snapshot,
        plan.quantity,
        prodDate,
        plan.estimatedNetTimberCostKes,
        plan.accessoriesCostKes,
        plan.labourCostKes,
        plan.overheadCostKes,
        (data.shortageOverrideReason ?? '').trim(),
        !plan.canFulfill ? actor.id : null,
        (data.responsibleEmployee ?? actor.username).trim(),
        (data.storageLocation ?? 'Finished Showroom').trim(),
        (data.notes ?? '').trim(),
        actor.id,
        now
      );

    const batchId = Number(info.lastInsertRowid);
    logAudit(db, actor, 'START_PRODUCTION_BATCH', 'production_batches', batchId, {
      batchNo,
      productId: data.productId,
      quantityPlanned: plan.quantity,
      shortageOverride: !plan.canFulfill,
    });

    return listProductionBatches(db).find((b) => Number(b.id) === batchId);
  });
}

export interface BatchConsumptionInput {
  sourceType: 'RAW_LOT' | 'OFFCUT';
  sourceId: number;
  piecesUsed: number;
  plannedLinearFt?: number;
  notes?: string;
}

export interface BatchRecoveredOffcutInput {
  speciesId: number;
  dimensionId: number;
  lengthFt: number;
  pieces: number;
  costPerFtKes: number;
  status?: 'REUSABLE' | 'PENDING_ASSESSMENT';
  storageLocation?: string;
  remarks?: string;
}

export interface BatchWastageInput {
  speciesId: number;
  dimensionId: number;
  lengthFt: number;
  pieces: number;
  costPerFtKes: number;
  reason?: string;
}

export function completeProductionBatch(
  db: DatabaseSync,
  actor: UserActor,
  batchId: number,
  data: {
    quantityCompleted: number;
    consumptions: BatchConsumptionInput[];
    recoveredOffcuts?: BatchRecoveredOffcutInput[];
    wastages?: BatchWastageInput[];
    otherMaterialsCostKes?: number;
    labourCostKes?: number;
    otherExpensesKes?: number;
    storageLocation?: string;
    notes?: string;
  }
) {
  const qtyCompleted = Math.round(Number(data.quantityCompleted));
  if (!(qtyCompleted > 0)) throw new Error('Completed quantity must be greater than zero.');
  if (!data.consumptions || data.consumptions.length === 0) {
    throw new Error('At least one raw timber lot or offcut consumption entry is required.');
  }

  const now = nowNairobiISO();

  return runTransaction(db, () => {
    const batch = db.prepare('SELECT * FROM production_batches WHERE id = ?').get(batchId) as
      | {
          id: number;
          batch_no: string;
          product_id: number;
          production_date: string;
          status: string;
          other_materials_cost_kes: number;
          labour_cost_kes: number;
          other_expenses_kes: number;
          storage_location: string;
        }
      | undefined;

    if (!batch) throw new Error('Production batch not found.');
    if (batch.status === 'COMPLETED') throw new Error('Production batch is already completed.');
    if (batch.status === 'CANCELLED') throw new Error('Cancelled batch cannot be completed.');

    let grossTimberIssuedKes = 0;

    const insCons = db.prepare(`
      INSERT INTO production_material_consumption (
        batch_id, consumption_type, lot_id, offcut_id, species_id, dimension_id,
        material_name, planned_linear_ft, actual_linear_ft, pieces_used, cut_length_ft,
        unit_cost_kes, total_cost_kes, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const c of data.consumptions) {
      const piecesUsed = Math.round(Number(c.piecesUsed));
      if (!(piecesUsed > 0)) throw new Error('Pieces used must be positive.');

      if (c.sourceType === 'RAW_LOT') {
        const lot = db.prepare('SELECT * FROM raw_timber_stock_lots WHERE id = ?').get(c.sourceId) as
          | {
              id: number;
              lot_code: string;
              species_id: number;
              dimension_id: number;
              remaining_length_ft: number;
              remaining_pieces: number;
              cost_per_ft_kes: number;
              status: string;
            }
          | undefined;
        if (!lot || lot.status !== 'AVAILABLE' || lot.remaining_pieces < piecesUsed) {
          throw new Error(`Insufficient stock in raw lot ID ${c.sourceId}.`);
        }

        const prevTotals = getStockTotals(db, lot.species_id, lot.dimension_id);
        const nextPieces = lot.remaining_pieces - piecesUsed;
        db.prepare('UPDATE raw_timber_stock_lots SET remaining_pieces = ?, status = ? WHERE id = ?').run(
          nextPieces,
          nextPieces === 0 ? 'DEPLETED' : 'AVAILABLE',
          lot.id
        );

        const availPiecesRows = db
          .prepare("SELECT id FROM timber_pieces WHERE lot_id = ? AND status = 'AVAILABLE' ORDER BY id ASC LIMIT ?")
          .all(lot.id, piecesUsed) as Array<{ id: number }>;
        for (const pRow of availPiecesRows) {
          db.prepare("UPDATE timber_pieces SET status = 'CONSUMED', remaining_length_ft = 0 WHERE id = ?").run(pRow.id);
        }

        const actualFt = round2(piecesUsed * lot.remaining_length_ft);
        const costKes = round2(actualFt * lot.cost_per_ft_kes);
        grossTimberIssuedKes = round2(grossTimberIssuedKes + costKes);

        insCons.run(
          batchId,
          'RAW_LOT',
          lot.id,
          null,
          lot.species_id,
          lot.dimension_id,
          lot.lot_code,
          round2(c.plannedLinearFt ?? actualFt),
          actualFt,
          piecesUsed,
          lot.remaining_length_ft,
          lot.cost_per_ft_kes,
          costKes,
          (c.notes ?? '').trim()
        );

        recordMovement(db, {
          movementType: 'TIMBER_ISSUED_TO_PRODUCTION',
          speciesId: lot.species_id,
          dimensionId: lot.dimension_id,
          lotId: lot.id,
          originalLengthFt: lot.remaining_length_ft,
          remainingLengthFt: 0,
          piecesDelta: -piecesUsed,
          linearFtDelta: -actualFt,
          costPerFtKes: lot.cost_per_ft_kes,
          totalValueKes: costKes,
          previousPieces: prevTotals.totalPieces,
          resultingPieces: prevTotals.totalPieces - piecesUsed,
          previousLinearFt: prevTotals.totalLinearFt,
          resultingLinearFt: round2(prevTotals.totalLinearFt - actualFt),
          referenceType: 'PRODUCTION_BATCH',
          referenceNo: batch.batch_no,
          notes: `Issued ${piecesUsed} × ${lot.remaining_length_ft} ft (${lot.lot_code}) to ${batch.batch_no}`,
          userId: actor.id,
        });
      } else {
        // Consuming an existing REUSABLE offcut!
        const offcut = db.prepare('SELECT * FROM offcut_inventory WHERE id = ?').get(c.sourceId) as
          | {
              id: number;
              offcut_code: string;
              species_id: number;
              dimension_id: number;
              length_ft: number;
              remaining_pieces: number;
              cost_per_ft_kes: number;
              lot_id: number | null;
              status: string;
            }
          | undefined;
        if (!offcut || offcut.status !== 'REUSABLE' || offcut.remaining_pieces < piecesUsed) {
          throw new Error(`Insufficient reusable offcut stock in offcut ID ${c.sourceId}.`);
        }

        const nextRem = offcut.remaining_pieces - piecesUsed;
        db.prepare('UPDATE offcut_inventory SET remaining_pieces = ?, status = ? WHERE id = ?').run(
          nextRem,
          nextRem === 0 ? 'CONSUMED' : 'REUSABLE',
          offcut.id
        );

        const actualFt = round2(piecesUsed * offcut.length_ft);
        const costKes = round2(actualFt * offcut.cost_per_ft_kes);
        grossTimberIssuedKes = round2(grossTimberIssuedKes + costKes);

        insCons.run(
          batchId,
          'OFFCUT',
          offcut.lot_id,
          offcut.id,
          offcut.species_id,
          offcut.dimension_id,
          offcut.offcut_code,
          round2(c.plannedLinearFt ?? actualFt),
          actualFt,
          piecesUsed,
          offcut.length_ft,
          offcut.cost_per_ft_kes,
          costKes,
          (c.notes ?? 'Reused offcut').trim()
        );

        const prevTotals = getStockTotals(db, offcut.species_id, offcut.dimension_id);
        recordMovement(db, {
          movementType: 'OFFCUT_CONSUMED',
          speciesId: offcut.species_id,
          dimensionId: offcut.dimension_id,
          lotId: offcut.lot_id,
          offcutId: offcut.id,
          originalLengthFt: offcut.length_ft,
          remainingLengthFt: 0,
          piecesDelta: -piecesUsed,
          linearFtDelta: -actualFt,
          costPerFtKes: offcut.cost_per_ft_kes,
          totalValueKes: costKes,
          previousPieces: prevTotals.totalPieces,
          resultingPieces: prevTotals.totalPieces,
          previousLinearFt: prevTotals.totalLinearFt,
          resultingLinearFt: prevTotals.totalLinearFt,
          referenceType: 'PRODUCTION_BATCH',
          referenceNo: batch.batch_no,
          notes: `Reused ${piecesUsed} × ${offcut.length_ft} ft offcut (${offcut.offcut_code}) in ${batch.batch_no}`,
          userId: actor.id,
        });
      }
    }

    // Record recovered reusable / pending offcuts (retaining original cost_per_ft_kes)
    let offcutRecoveredValueKes = 0;
    for (const rec of data.recoveredOffcuts ?? []) {
      const pcs = Math.round(Number(rec.pieces));
      const lenFt = round2(Number(rec.lengthFt));
      const costPerFt = round4(Number(rec.costPerFtKes));
      if (!(pcs > 0 && lenFt > 0)) continue;

      const status = rec.status === 'PENDING_ASSESSMENT' ? 'PENDING_ASSESSMENT' : 'REUSABLE';
      const val = round2(pcs * lenFt * costPerFt);
      offcutRecoveredValueKes = round2(offcutRecoveredValueKes + val);

      const offInfo = db
        .prepare(`
          INSERT INTO offcut_inventory (
            offcut_code, species_id, dimension_id, length_ft, original_pieces, remaining_pieces,
            cost_per_ft_kes, source_type, source_reference, lot_id, status, storage_location,
            remarks, assessed_by, assessed_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'MANUFACTURING', ?, NULL, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          generateRefCode('OFC'),
          rec.speciesId,
          rec.dimensionId,
          lenFt,
          pcs,
          pcs,
          costPerFt,
          batch.batch_no,
          status,
          (rec.storageLocation ?? 'Offcut Rack A').trim(),
          (rec.remarks ?? `Recovered from ${batch.batch_no}`).trim(),
          status === 'REUSABLE' ? actor.id : null,
          status === 'REUSABLE' ? now : null,
          now
        );

      const prevTotals = getStockTotals(db, rec.speciesId, rec.dimensionId);
      recordMovement(db, {
        movementType: 'OFFCUT_RETURNED_TO_INVENTORY',
        speciesId: rec.speciesId,
        dimensionId: rec.dimensionId,
        offcutId: Number(offInfo.lastInsertRowid),
        originalLengthFt: lenFt,
        remainingLengthFt: lenFt,
        piecesDelta: pcs,
        linearFtDelta: round2(pcs * lenFt),
        costPerFtKes: costPerFt,
        totalValueKes: val,
        previousPieces: prevTotals.totalPieces,
        resultingPieces: prevTotals.totalPieces,
        previousLinearFt: prevTotals.totalLinearFt,
        resultingLinearFt: prevTotals.totalLinearFt,
        referenceType: 'PRODUCTION_BATCH',
        referenceNo: batch.batch_no,
        notes: `Recovered ${pcs} × ${lenFt} ft offcut (${status}) from ${batch.batch_no}`,
        userId: actor.id,
      });
    }

    // Record wastage separately
    let wastageCostKes = 0;
    for (const w of data.wastages ?? []) {
      const pcs = Math.round(Number(w.pieces));
      const lenFt = round2(Number(w.lengthFt));
      const costPerFt = round4(Number(w.costPerFtKes));
      if (!(pcs > 0 && lenFt > 0)) continue;
      const totFt = round2(pcs * lenFt);
      const totCost = round2(totFt * costPerFt);
      wastageCostKes = round2(wastageCostKes + totCost);

      db.prepare(`
        INSERT INTO wastage_records (
          wastage_code, species_id, dimension_id, length_ft, pieces, total_linear_ft,
          cost_per_ft_kes, total_cost_kes, source_type, source_reference, reason, recorded_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'MANUFACTURING', ?, ?, ?, ?)
      `).run(
        generateRefCode('WST'),
        w.speciesId,
        w.dimensionId,
        lenFt,
        pcs,
        totFt,
        costPerFt,
        totCost,
        batch.batch_no,
        (w.reason ?? `Manufacturing wastage in ${batch.batch_no}`).trim(),
        actor.id,
        now
      );

      const prevTotals = getStockTotals(db, w.speciesId, w.dimensionId);
      recordMovement(db, {
        movementType: 'TIMBER_WASTAGE',
        speciesId: w.speciesId,
        dimensionId: w.dimensionId,
        originalLengthFt: lenFt,
        remainingLengthFt: 0,
        piecesDelta: 0,
        linearFtDelta: 0,
        costPerFtKes: costPerFt,
        totalValueKes: totCost,
        previousPieces: prevTotals.totalPieces,
        resultingPieces: prevTotals.totalPieces,
        previousLinearFt: prevTotals.totalLinearFt,
        resultingLinearFt: prevTotals.totalLinearFt,
        referenceType: 'PRODUCTION_BATCH',
        referenceNo: batch.batch_no,
        notes: `Recorded ${pcs} × ${lenFt} ft wastage in ${batch.batch_no}`,
        userId: actor.id,
      });
    }

    // Actual timber cost absorbed by product excludes value retained in reusable offcuts
    const actualTimberCostKes = round2(Math.max(0, grossTimberIssuedKes - offcutRecoveredValueKes));
    const otherMatCost = round2(data.otherMaterialsCostKes ?? batch.other_materials_cost_kes);
    const labourCost = round2(data.labourCostKes ?? batch.labour_cost_kes);
    const otherExp = round2(data.otherExpensesKes ?? batch.other_expenses_kes);
    const totalProdCost = round2(actualTimberCostKes + otherMatCost + labourCost + otherExp);
    const unitProdCost = round2(totalProdCost / qtyCompleted);
    const storageLoc = (data.storageLocation ?? batch.storage_location).trim() || 'Finished Showroom';

    db.prepare(`
      UPDATE production_batches SET
        quantity_completed = ?,
        status = 'COMPLETED',
        gross_timber_issued_kes = ?,
        actual_timber_cost_kes = ?,
        other_materials_cost_kes = ?,
        labour_cost_kes = ?,
        other_expenses_kes = ?,
        offcut_recovered_value_kes = ?,
        wastage_cost_kes = ?,
        total_production_cost_kes = ?,
        unit_production_cost_kes = ?,
        storage_location = ?,
        notes = CASE WHEN ? != '' THEN ? ELSE notes END,
        completed_by = ?,
        completed_at = ?
      WHERE id = ?
    `).run(
      qtyCompleted,
      grossTimberIssuedKes,
      actualTimberCostKes,
      otherMatCost,
      labourCost,
      otherExp,
      offcutRecoveredValueKes,
      wastageCostKes,
      totalProdCost,
      unitProdCost,
      storageLoc,
      (data.notes ?? '').trim(),
      (data.notes ?? '').trim(),
      actor.id,
      now,
      batchId
    );

    // Increase finished-goods inventory
    db.prepare(`
      INSERT INTO finished_goods_inventory (
        product_id, batch_id, batch_no, quantity_manufactured, quantity_sold,
        quantity_remaining, unit_production_cost_kes, storage_location, manufactured_date, created_at
      ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
    `).run(
      batch.product_id,
      batchId,
      batch.batch_no,
      qtyCompleted,
      qtyCompleted,
      unitProdCost,
      storageLoc,
      batch.production_date,
      now
    );

    logAudit(db, actor, 'COMPLETE_PRODUCTION_BATCH', 'production_batches', batchId, {
      batchNo: batch.batch_no,
      qtyCompleted,
      actualTimberCostKes,
      offcutRecoveredValueKes,
      wastageCostKes,
      totalProdCost,
      unitProdCost,
    });

    return listProductionBatches(db).find((b) => Number(b.id) === batchId);
  });
}

// ---------- FINISHED GOODS INVENTORY & PRODUCT SALES ----------

export function listFinishedGoods(db: DatabaseSync) {
  const lots = db
    .prepare(`
      SELECT
        fg.*,
        p.name AS product_name,
        p.product_code,
        p.category,
        p.default_selling_price_kes,
        ROUND(fg.quantity_remaining * fg.unit_production_cost_kes, 2) AS inventory_value_kes
      FROM finished_goods_inventory fg
      JOIN product_catalogue p ON p.id = fg.product_id
      ORDER BY fg.id DESC
    `)
    .all();

  const summaryByProduct = db
    .prepare(`
      SELECT
        p.id AS product_id,
        p.product_code,
        p.name AS product_name,
        p.category,
        p.default_selling_price_kes,
        COALESCE(SUM(fg.quantity_manufactured), 0) AS total_manufactured,
        COALESCE(SUM(fg.quantity_sold), 0) AS total_sold,
        COALESCE(SUM(fg.quantity_remaining), 0) AS total_remaining,
        COALESCE(SUM(fg.quantity_remaining * fg.unit_production_cost_kes), 0) AS total_inventory_value_kes
      FROM product_catalogue p
      LEFT JOIN finished_goods_inventory fg ON fg.product_id = p.id
      WHERE p.is_active = 1
      GROUP BY p.id
      ORDER BY p.name ASC
    `)
    .all();

  return { lots, summaryByProduct };
}

export function listProductSales(db: DatabaseSync) {
  const sales = db
    .prepare(`
      SELECT ps.*, u.full_name AS created_by_name
      FROM product_sales ps
      LEFT JOIN users u ON u.id = ps.created_by
      ORDER BY ps.id DESC
    `)
    .all() as Array<Record<string, unknown>>;

  const linesStmt = db.prepare(`
    SELECT psl.*, p.name AS product_name, p.product_code, fg.batch_no
    FROM product_sale_lines psl
    JOIN product_catalogue p ON p.id = psl.product_id
    JOIN finished_goods_inventory fg ON fg.id = psl.finished_goods_id
    WHERE psl.sale_id = ?
  `);

  return sales.map((s): Record<string, unknown> => ({
    ...s,
    lines: linesStmt.all(Number(s.id)),
  }));
}

export function createProductSale(
  db: DatabaseSync,
  actor: UserActor,
  data: {
    customerId?: number | null;
    customerName?: string;
    saleDate?: string;
    discountKes?: number;
    paidKes?: number;
    paymentMethod?: string;
    notes?: string;
    lines: Array<{ productId: number; quantity: number; unitSellingPriceKes: number }>;
  }
) {
  if (!data.lines || data.lines.length === 0) {
    throw new Error('At least one product line is required.');
  }
  const saleDate = data.saleDate || todayNairobi();
  const now = nowNairobiISO();
  const receiptNo = generateRefCode('SL-PRD');

  return runTransaction(db, () => {
    let customerName = (data.customerName ?? 'Walk-In Customer').trim() || 'Walk-In Customer';
    if (data.customerId) {
      const cust = db.prepare('SELECT id, name FROM customers WHERE id = ?').get(data.customerId) as
        | { id: number; name: string }
        | undefined;
      if (!cust) throw new Error('Customer not found.');
      customerName = cust.name;
    }

    const saleInfo = db
      .prepare(`
        INSERT INTO product_sales (
          receipt_no, customer_id, customer_name_snapshot, sale_date, subtotal_kes,
          discount_kes, total_kes, paid_kes, balance_due_kes, payment_method, payment_status,
          total_cogs_kes, gross_profit_kes, notes, created_by, created_at
        ) VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, ?, 'PAID', 0, 0, ?, ?, ?)
      `)
      .run(receiptNo, data.customerId ?? null, customerName, saleDate, data.paymentMethod || 'Cash', (data.notes ?? '').trim(), actor.id, now);

    const saleId = Number(saleInfo.lastInsertRowid);
    let subtotalKes = 0;
    let totalCogsKes = 0;

    for (const line of data.lines) {
      const qtyNeeded = Math.round(Number(line.quantity));
      const sellingPrice = round2(Number(line.unitSellingPriceKes));
      if (!(qtyNeeded > 0 && sellingPrice >= 0)) {
        throw new Error('Quantity must be positive and price non-negative.');
      }

      const fgLots = db
        .prepare(`
          SELECT * FROM finished_goods_inventory
          WHERE product_id = ? AND quantity_remaining > 0
          ORDER BY manufactured_date ASC, id ASC
        `)
        .all(line.productId) as Array<{
        id: number;
        quantity_sold: number;
        quantity_remaining: number;
        unit_production_cost_kes: number;
      }>;

      const totalAvail = fgLots.reduce((s, f) => s + f.quantity_remaining, 0);
      if (totalAvail < qtyNeeded) {
        throw new Error(`Insufficient finished goods stock for product ID ${line.productId}: requested ${qtyNeeded}, available ${totalAvail}.`);
      }

      let remToDeduct = qtyNeeded;
      for (const fg of fgLots) {
        if (remToDeduct <= 0) break;
        const take = Math.min(remToDeduct, fg.quantity_remaining);
        remToDeduct -= take;

        db.prepare(`
          UPDATE finished_goods_inventory
          SET quantity_sold = quantity_sold + ?, quantity_remaining = quantity_remaining - ?
          WHERE id = ?
        `).run(take, take, fg.id);

        const lineTotal = round2(take * sellingPrice);
        const lineCogs = round2(take * fg.unit_production_cost_kes);
        const lineProfit = round2(lineTotal - lineCogs);

        db.prepare(`
          INSERT INTO product_sale_lines (
            sale_id, finished_goods_id, product_id, quantity, unit_selling_price_kes,
            line_total_kes, unit_cost_kes, cogs_kes, gross_profit_kes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(saleId, fg.id, line.productId, take, sellingPrice, lineTotal, fg.unit_production_cost_kes, lineCogs, lineProfit);

        subtotalKes = round2(subtotalKes + lineTotal);
        totalCogsKes = round2(totalCogsKes + lineCogs);
      }
    }

    const discountKes = round2(Math.max(0, data.discountKes ?? 0));
    const totalKes = round2(Math.max(0, subtotalKes - discountKes));
    const paidKes = round2(Math.min(totalKes, Math.max(0, data.paidKes ?? totalKes)));
    const balanceDue = round2(Math.max(0, totalKes - paidKes));
    const paymentStatus = balanceDue === 0 ? 'PAID' : paidKes > 0 ? 'PARTIAL' : 'CREDIT';
    const grossProfit = round2(totalKes - totalCogsKes);

    db.prepare(`
      UPDATE product_sales
      SET subtotal_kes = ?, discount_kes = ?, total_kes = ?, paid_kes = ?, balance_due_kes = ?,
          payment_status = ?, total_cogs_kes = ?, gross_profit_kes = ?
      WHERE id = ?
    `).run(subtotalKes, discountKes, totalKes, paidKes, balanceDue, paymentStatus, totalCogsKes, grossProfit, saleId);

    if (balanceDue > 0) {
      if (!data.customerId) {
        throw new Error('Credit or partial payment product sales require selecting a registered customer.');
      }
      db.prepare('UPDATE customers SET balance_kes = balance_kes + ? WHERE id = ?').run(balanceDue, data.customerId);
    }

    if (paidKes > 0 && data.customerId) {
      db.prepare(`
        INSERT INTO payments (
          payment_no, direction, party_type, party_id, reference_type, reference_id,
          amount_kes, payment_method, payment_date, notes, recorded_by, created_at
        ) VALUES (?, 'INBOUND_CUSTOMER', 'CUSTOMER', ?, 'PRODUCT_SALE', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        generateRefCode('PAY-CUST'),
        data.customerId,
        saleId,
        paidKes,
        data.paymentMethod || 'Cash',
        saleDate,
        `Product sale ${receiptNo}`,
        actor.id,
        now
      );
    }

    logAudit(db, actor, 'FINISHED_PRODUCT_SALE', 'product_sales', saleId, {
      receiptNo,
      totalKes,
      totalCogsKes,
      grossProfit,
    });

    return listProductSales(db).find((s) => Number(s.id) === saleId);
  });
}
