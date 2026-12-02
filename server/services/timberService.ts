import type { DatabaseSync } from 'node:sqlite';
import { runTransaction } from '../db/database.ts';
import { logAudit } from './authService.ts';
import { generateRefCode, nowNairobiISO, round2, round4, todayNairobi } from '../utils/time.ts';

export interface UserActor {
  id: number;
  username: string;
  permissions: string[];
}

export function getCostingMethod(db: DatabaseSync): 'FIFO' | 'WEIGHTED_AVERAGE' {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'costing_method'").get() as
    | { value: string }
    | undefined;
  return row?.value === 'WEIGHTED_AVERAGE' ? 'WEIGHTED_AVERAGE' : 'FIFO';
}

function getStockTotalsForSpeciesDim(db: DatabaseSync, speciesId: number, dimensionId: number) {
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

export function recordMovement(
  db: DatabaseSync,
  params: {
    movementType:
      | 'PURCHASE_RECEIVED'
      | 'DIRECT_TIMBER_SALE'
      | 'TIMBER_ISSUED_TO_PRODUCTION'
      | 'OFFCUT_RETURNED_TO_INVENTORY'
      | 'OFFCUT_CONSUMED'
      | 'TIMBER_WASTAGE'
      | 'STOCK_ADJUSTMENT'
      | 'CUSTOMER_RETURN'
      | 'SUPPLIER_RETURN'
      | 'STOCK_TRANSFER';
    speciesId: number;
    dimensionId: number;
    lotId?: number | null;
    offcutId?: number | null;
    originalLengthFt: number;
    remainingLengthFt: number;
    piecesDelta: number;
    linearFtDelta: number;
    costPerFtKes: number;
    totalValueKes: number;
    previousPieces: number;
    resultingPieces: number;
    previousLinearFt: number;
    resultingLinearFt: number;
    referenceType: string;
    referenceNo: string;
    notes: string;
    userId: number | null;
  }
): void {
  db.prepare(`
    INSERT INTO inventory_movements (
      movement_no, movement_type, species_id, dimension_id, lot_id, offcut_id,
      original_length_ft, remaining_length_ft, pieces_delta, linear_ft_delta,
      cost_per_ft_kes, total_value_kes, previous_pieces, resulting_pieces,
      previous_linear_ft, resulting_linear_ft, reference_type, reference_no,
      notes, user_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    generateRefCode('MOV'),
    params.movementType,
    params.speciesId,
    params.dimensionId,
    params.lotId ?? null,
    params.offcutId ?? null,
    round2(params.originalLengthFt),
    round2(params.remainingLengthFt),
    params.piecesDelta,
    round2(params.linearFtDelta),
    round4(params.costPerFtKes),
    round2(params.totalValueKes),
    params.previousPieces,
    params.resultingPieces,
    round2(params.previousLinearFt),
    round2(params.resultingLinearFt),
    params.referenceType,
    params.referenceNo,
    params.notes,
    params.userId,
    nowNairobiISO()
  );
}

// ---------- CATALOGUE: SPECIES, DIMENSIONS, TIMBER ITEMS ----------

export function listCatalogueData(db: DatabaseSync) {
  const species = db.prepare('SELECT * FROM timber_species ORDER BY is_active DESC, name ASC').all();
  const dimensions = db
    .prepare('SELECT * FROM timber_dimensions ORDER BY is_active DESC, width_in ASC, thickness_in ASC')
    .all();
  const catalogue = db
    .prepare(`
      SELECT
        tc.*,
        ts.name AS species_name,
        ts.code AS species_code,
        td.label AS dimension_label,
        td.width_in,
        td.thickness_in
      FROM timber_catalogue tc
      JOIN timber_species ts ON ts.id = tc.species_id
      JOIN timber_dimensions td ON td.id = tc.dimension_id
      ORDER BY tc.is_active DESC, ts.name ASC, td.width_in ASC, td.thickness_in ASC
    `)
    .all();
  return { species, dimensions, catalogue };
}

export function createSpecies(
  db: DatabaseSync,
  actor: UserActor,
  data: { name: string; code: string; origin?: string; description?: string }
) {
  const now = nowNairobiISO();
  const info = db
    .prepare('INSERT INTO timber_species (name, code, origin, description, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)')
    .run(data.name.trim(), data.code.trim().toUpperCase(), (data.origin ?? '').trim(), (data.description ?? '').trim(), now);
  const id = Number(info.lastInsertRowid);
  logAudit(db, actor, 'CREATE_SPECIES', 'timber_species', id, data);
  return db.prepare('SELECT * FROM timber_species WHERE id = ?').get(id);
}

export function toggleSpeciesStatus(db: DatabaseSync, actor: UserActor, id: number, isActive: boolean) {
  db.prepare('UPDATE timber_species SET is_active = ? WHERE id = ?').run(isActive ? 1 : 0, id);
  logAudit(db, actor, 'TOGGLE_SPECIES', 'timber_species', id, { isActive });
  return db.prepare('SELECT * FROM timber_species WHERE id = ?').get(id);
}

export function createDimension(
  db: DatabaseSync,
  actor: UserActor,
  data: { label?: string; widthIn: number; thicknessIn: number; altDescription?: string }
) {
  const widthIn = Number(data.widthIn);
  const thicknessIn = Number(data.thicknessIn);
  if (!(widthIn > 0 && thicknessIn > 0)) throw new Error('Width and thickness must be greater than zero.');
  const label = (data.label && data.label.trim()) || `${widthIn} × ${thicknessIn}`;
  const now = nowNairobiISO();
  const info = db
    .prepare(
      'INSERT INTO timber_dimensions (label, width_in, thickness_in, alt_description, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)'
    )
    .run(label, widthIn, thicknessIn, (data.altDescription ?? '').trim(), now);
  const id = Number(info.lastInsertRowid);
  logAudit(db, actor, 'CREATE_DIMENSION', 'timber_dimensions', id, { label, widthIn, thicknessIn });
  return db.prepare('SELECT * FROM timber_dimensions WHERE id = ?').get(id);
}

export function toggleDimensionStatus(db: DatabaseSync, actor: UserActor, id: number, isActive: boolean) {
  db.prepare('UPDATE timber_dimensions SET is_active = ? WHERE id = ?').run(isActive ? 1 : 0, id);
  logAudit(db, actor, 'TOGGLE_DIMENSION', 'timber_dimensions', id, { isActive });
  return db.prepare('SELECT * FROM timber_dimensions WHERE id = ?').get(id);
}

export function upsertTimberCatalogueItem(
  db: DatabaseSync,
  actor: UserActor,
  data: {
    id?: number;
    productCode: string;
    name: string;
    speciesId: number;
    dimensionId: number;
    defaultLengthFt: number;
    unitOfMeasure?: string;
    defaultPurchaseCostPerFt: number;
    defaultSellingPricePerFt: number;
    minSellingPricePerFt?: number;
    description?: string;
    isActive?: boolean;
  }
) {
  const now = nowNairobiISO();
  if (data.id) {
    db.prepare(`
      UPDATE timber_catalogue SET
        product_code = ?, name = ?, species_id = ?, dimension_id = ?,
        default_length_ft = ?, unit_of_measure = ?,
        default_purchase_cost_per_ft = ?, default_selling_price_per_ft = ?,
        min_selling_price_per_ft = ?, description = ?, is_active = ?, updated_at = ?
      WHERE id = ?
    `).run(
      data.productCode.trim().toUpperCase(),
      data.name.trim(),
      data.speciesId,
      data.dimensionId,
      Number(data.defaultLengthFt),
      (data.unitOfMeasure ?? 'Linear Foot').trim(),
      round2(data.defaultPurchaseCostPerFt),
      round2(data.defaultSellingPricePerFt),
      round2(data.minSellingPricePerFt ?? 0),
      (data.description ?? '').trim(),
      data.isActive === false ? 0 : 1,
      now,
      data.id
    );
    logAudit(db, actor, 'UPDATE_TIMBER_CATALOGUE', 'timber_catalogue', data.id, data);
    return db.prepare('SELECT * FROM timber_catalogue WHERE id = ?').get(data.id);
  }

  const info = db
    .prepare(`
      INSERT INTO timber_catalogue (
        product_code, name, species_id, dimension_id, default_length_ft, unit_of_measure,
        default_purchase_cost_per_ft, default_selling_price_per_ft, min_selling_price_per_ft,
        description, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `)
    .run(
      data.productCode.trim().toUpperCase(),
      data.name.trim(),
      data.speciesId,
      data.dimensionId,
      Number(data.defaultLengthFt),
      (data.unitOfMeasure ?? 'Linear Foot').trim(),
      round2(data.defaultPurchaseCostPerFt),
      round2(data.defaultSellingPricePerFt),
      round2(data.minSellingPricePerFt ?? 0),
      (data.description ?? '').trim(),
      now,
      now
    );
  const id = Number(info.lastInsertRowid);
  logAudit(db, actor, 'CREATE_TIMBER_CATALOGUE', 'timber_catalogue', id, data);
  return db.prepare('SELECT * FROM timber_catalogue WHERE id = ?').get(id);
}

// ---------- SUPPLIERS & CUSTOMERS ----------

export function listSuppliers(db: DatabaseSync) {
  return db.prepare('SELECT * FROM suppliers ORDER BY is_active DESC, name ASC').all();
}

export function upsertSupplier(
  db: DatabaseSync,
  actor: UserActor,
  data: {
    id?: number;
    name: string;
    contactPerson?: string;
    phone?: string;
    email?: string;
    location?: string;
    kraPin?: string;
    notes?: string;
    isActive?: boolean;
  }
) {
  const now = nowNairobiISO();
  if (data.id) {
    db.prepare(`
      UPDATE suppliers SET
        name = ?, contact_person = ?, phone = ?, email = ?, location = ?,
        kra_pin = ?, notes = ?, is_active = ?
      WHERE id = ?
    `).run(
      data.name.trim(),
      (data.contactPerson ?? '').trim(),
      (data.phone ?? '').trim(),
      (data.email ?? '').trim(),
      (data.location ?? '').trim(),
      (data.kraPin ?? '').trim(),
      (data.notes ?? '').trim(),
      data.isActive === false ? 0 : 1,
      data.id
    );
    logAudit(db, actor, 'UPDATE_SUPPLIER', 'suppliers', data.id, data);
    return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(data.id);
  }
  const info = db
    .prepare(`
      INSERT INTO suppliers (name, contact_person, phone, email, location, kra_pin, balance_kes, notes, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, 1, ?)
    `)
    .run(
      data.name.trim(),
      (data.contactPerson ?? '').trim(),
      (data.phone ?? '').trim(),
      (data.email ?? '').trim(),
      (data.location ?? '').trim(),
      (data.kraPin ?? '').trim(),
      (data.notes ?? '').trim(),
      now
    );
  const id = Number(info.lastInsertRowid);
  logAudit(db, actor, 'CREATE_SUPPLIER', 'suppliers', id, data);
  return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
}

export function recordSupplierPayment(
  db: DatabaseSync,
  actor: UserActor,
  supplierId: number,
  data: { amountKes: number; paymentMethod: string; paymentDate?: string; notes?: string }
) {
  const amount = round2(data.amountKes);
  if (!(amount > 0)) throw new Error('Payment amount must be positive.');
  const payDate = data.paymentDate || todayNairobi();
  const now = nowNairobiISO();

  return runTransaction(db, () => {
    const sup = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(supplierId) as
      | { id: number; name: string; balance_kes: number }
      | undefined;
    if (!sup) throw new Error('Supplier not found.');

    const payNo = generateRefCode('PAY-SUP');
    db.prepare(`
      INSERT INTO payments (
        payment_no, direction, party_type, party_id, reference_type, reference_id,
        amount_kes, payment_method, payment_date, notes, recorded_by, created_at
      ) VALUES (?, 'OUTBOUND_SUPPLIER', 'SUPPLIER', ?, 'ACCOUNT_PAYMENT', NULL, ?, ?, ?, ?, ?, ?)
    `).run(payNo, supplierId, amount, data.paymentMethod || 'Cash', payDate, (data.notes ?? '').trim(), actor.id, now);

    db.prepare('UPDATE suppliers SET balance_kes = ? WHERE id = ?').run(round2(sup.balance_kes - amount), supplierId);
    logAudit(db, actor, 'SUPPLIER_PAYMENT', 'suppliers', supplierId, { amount, payNo });
    return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(supplierId);
  });
}

export function listCustomers(db: DatabaseSync) {
  return db.prepare('SELECT * FROM customers ORDER BY is_active DESC, name ASC').all();
}

export function upsertCustomer(
  db: DatabaseSync,
  actor: UserActor,
  data: {
    id?: number;
    name: string;
    phone?: string;
    email?: string;
    address?: string;
    kraPin?: string;
    creditLimitKes?: number;
    notes?: string;
    isActive?: boolean;
  }
) {
  const now = nowNairobiISO();
  if (data.id) {
    db.prepare(`
      UPDATE customers SET
        name = ?, phone = ?, email = ?, address = ?, kra_pin = ?,
        credit_limit_kes = ?, notes = ?, is_active = ?
      WHERE id = ?
    `).run(
      data.name.trim(),
      (data.phone ?? '').trim(),
      (data.email ?? '').trim(),
      (data.address ?? '').trim(),
      (data.kraPin ?? '').trim(),
      round2(data.creditLimitKes ?? 0),
      (data.notes ?? '').trim(),
      data.isActive === false ? 0 : 1,
      data.id
    );
    logAudit(db, actor, 'UPDATE_CUSTOMER', 'customers', data.id, data);
    return db.prepare('SELECT * FROM customers WHERE id = ?').get(data.id);
  }
  const info = db
    .prepare(`
      INSERT INTO customers (name, phone, email, address, kra_pin, credit_limit_kes, balance_kes, notes, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, 1, ?)
    `)
    .run(
      data.name.trim(),
      (data.phone ?? '').trim(),
      (data.email ?? '').trim(),
      (data.address ?? '').trim(),
      (data.kraPin ?? '').trim(),
      round2(data.creditLimitKes ?? 0),
      (data.notes ?? '').trim(),
      now
    );
  const id = Number(info.lastInsertRowid);
  logAudit(db, actor, 'CREATE_CUSTOMER', 'customers', id, data);
  return db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
}

export function recordCustomerPayment(
  db: DatabaseSync,
  actor: UserActor,
  customerId: number,
  data: { amountKes: number; paymentMethod: string; paymentDate?: string; notes?: string }
) {
  const amount = round2(data.amountKes);
  if (!(amount > 0)) throw new Error('Payment amount must be positive.');
  const payDate = data.paymentDate || todayNairobi();
  const now = nowNairobiISO();

  return runTransaction(db, () => {
    const cust = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId) as
      | { id: number; name: string; balance_kes: number }
      | undefined;
    if (!cust) throw new Error('Customer not found.');

    const payNo = generateRefCode('PAY-CUST');
    db.prepare(`
      INSERT INTO payments (
        payment_no, direction, party_type, party_id, reference_type, reference_id,
        amount_kes, payment_method, payment_date, notes, recorded_by, created_at
      ) VALUES (?, 'INBOUND_CUSTOMER', 'CUSTOMER', ?, 'ACCOUNT_PAYMENT', NULL, ?, ?, ?, ?, ?, ?)
    `).run(payNo, customerId, amount, data.paymentMethod || 'M-Pesa', payDate, (data.notes ?? '').trim(), actor.id, now);

    db.prepare('UPDATE customers SET balance_kes = ? WHERE id = ?').run(round2(cust.balance_kes - amount), customerId);
    logAudit(db, actor, 'CUSTOMER_PAYMENT', 'customers', customerId, { amount, payNo });
    return db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  });
}

// ---------- MIXED-LENGTH TIMBER PURCHASING ----------

export interface PurchaseLineInput {
  speciesId: number;
  dimensionId: number;
  lengthFt: number;
  pieces: number;
  unitCostPerFt: number;
  trackingMode?: 'LOT' | 'PIECE';
  storageLocation?: string;
}

export function listPurchases(db: DatabaseSync) {
  const headers = db
    .prepare(`
      SELECT p.*, s.name AS supplier_name, u.full_name AS created_by_name
      FROM purchase_transactions p
      JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN users u ON u.id = p.created_by
      ORDER BY p.id DESC
    `)
    .all() as Array<Record<string, unknown>>;

  const linesStmt = db.prepare(`
    SELECT pl.*, ts.name AS species_name, td.label AS dimension_label
    FROM purchase_lines pl
    JOIN timber_species ts ON ts.id = pl.species_id
    JOIN timber_dimensions td ON td.id = pl.dimension_id
    WHERE pl.purchase_id = ?
    ORDER BY pl.id ASC
  `);

  return headers.map((h) => ({
    ...h,
    lines: linesStmt.all(Number(h.id)),
  }));
}

export function createPurchase(
  db: DatabaseSync,
  actor: UserActor,
  data: {
    supplierId: number;
    invoiceNo?: string;
    purchaseDate?: string;
    transportCostKes?: number;
    otherExpensesKes?: number;
    discountKes?: number;
    paidKes?: number;
    paymentMethod?: string;
    remarks?: string;
    confirmImmediately?: boolean;
    lines: PurchaseLineInput[];
  }
) {
  if (!data.lines || data.lines.length === 0) {
    throw new Error('At least one timber line is required.');
  }
  const purchaseDate = data.purchaseDate || todayNairobi();
  const transport = round2(data.transportCostKes ?? 0);
  const otherExp = round2(data.otherExpensesKes ?? 0);
  const discount = round2(data.discountKes ?? 0);
  const now = nowNairobiISO();
  const refNo = generateRefCode('PUR');

  const preparedLines = data.lines.map((l) => {
    const lengthFt = Number(l.lengthFt);
    const pieces = Math.round(Number(l.pieces));
    const unitCost = round2(l.unitCostPerFt);
    if (!(lengthFt > 0 && pieces > 0 && unitCost >= 0)) {
      throw new Error('Each line must have positive length, pieces, and non-negative cost.');
    }
    const totalLinearFt = round2(lengthFt * pieces);
    const lineSubtotal = round2(totalLinearFt * unitCost);
    return {
      ...l,
      lengthFt,
      pieces,
      unitCost,
      totalLinearFt,
      lineSubtotal,
      trackingMode: l.trackingMode === 'PIECE' ? 'PIECE' : 'LOT',
      storageLocation: (l.storageLocation ?? 'Main Shed').trim() || 'Main Shed',
    };
  });

  const subtotal = round2(preparedLines.reduce((s, l) => s + l.lineSubtotal, 0));
  const netExtraCost = round2(transport + otherExp - discount);
  const totalKes = round2(Math.max(0, subtotal + netExtraCost));
  const paidKes = round2(Math.min(totalKes, Math.max(0, data.paidKes ?? 0)));
  const paymentStatus = paidKes >= totalKes && totalKes > 0 ? 'PAID' : paidKes > 0 ? 'PARTIAL' : 'UNPAID';
  const totalAllFeet = round2(preparedLines.reduce((s, l) => s + l.totalLinearFt, 0));

  const purchaseId = runTransaction(db, () => {
    const info = db
      .prepare(`
        INSERT INTO purchase_transactions (
          reference_no, invoice_no, supplier_id, purchase_date, subtotal_kes,
          transport_cost_kes, other_expenses_kes, discount_kes, total_kes, paid_kes,
          payment_status, payment_method, status, remarks, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?)
      `)
      .run(
        refNo,
        (data.invoiceNo ?? '').trim(),
        data.supplierId,
        purchaseDate,
        subtotal,
        transport,
        otherExp,
        discount,
        totalKes,
        paidKes,
        paymentStatus,
        data.paymentMethod || 'Cash',
        (data.remarks ?? '').trim(),
        actor.id,
        now
      );
    const pId = Number(info.lastInsertRowid);

    const insLine = db.prepare(`
      INSERT INTO purchase_lines (
        purchase_id, species_id, dimension_id, length_ft, pieces, total_linear_ft,
        unit_cost_per_ft, line_subtotal_kes, allocated_extra_cost_kes, effective_cost_per_ft,
        tracking_mode, storage_location
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const line of preparedLines) {
      const share = subtotal > 0 ? line.lineSubtotal / subtotal : line.totalLinearFt / totalAllFeet;
      const alloc = round2(netExtraCost * share);
      const effCost = round4(Math.max(0, (line.lineSubtotal + alloc) / line.totalLinearFt));
      insLine.run(
        pId,
        line.speciesId,
        line.dimensionId,
        line.lengthFt,
        line.pieces,
        line.totalLinearFt,
        line.unitCost,
        line.lineSubtotal,
        alloc,
        effCost,
        line.trackingMode,
        line.storageLocation
      );
    }

    logAudit(db, actor, 'CREATE_PURCHASE_DRAFT', 'purchase_transactions', pId, {
      referenceNo: refNo,
      totalKes,
      lineCount: preparedLines.length,
    });
    return pId;
  });

  if (data.confirmImmediately) {
    if (!actor.permissions.includes('purchases.confirm')) {
      throw new Error('Purchase saved as draft; missing purchases.confirm permission to receive into stock.');
    }
    return confirmPurchase(db, actor, purchaseId);
  }

  return getPurchaseById(db, purchaseId);
}

export function getPurchaseById(db: DatabaseSync, purchaseId: number) {
  const header = db
    .prepare(`
      SELECT p.*, s.name AS supplier_name
      FROM purchase_transactions p
      JOIN suppliers s ON s.id = p.supplier_id
      WHERE p.id = ?
    `)
    .get(purchaseId) as Record<string, unknown> | undefined;
  if (!header) return null;
  const lines = db
    .prepare(`
      SELECT pl.*, ts.name AS species_name, td.label AS dimension_label
      FROM purchase_lines pl
      JOIN timber_species ts ON ts.id = pl.species_id
      JOIN timber_dimensions td ON td.id = pl.dimension_id
      WHERE pl.purchase_id = ?
    `)
    .all(purchaseId);
  return { ...header, lines };
}

export function confirmPurchase(db: DatabaseSync, actor: UserActor, purchaseId: number) {
  const now = nowNairobiISO();
  return runTransaction(db, () => {
    const purchase = db.prepare('SELECT * FROM purchase_transactions WHERE id = ?').get(purchaseId) as
      | {
          id: number;
          reference_no: string;
          supplier_id: number;
          purchase_date: string;
          total_kes: number;
          paid_kes: number;
          payment_method: string;
          status: string;
        }
      | undefined;

    if (!purchase) throw new Error('Purchase transaction not found.');
    if (purchase.status === 'CONFIRMED') throw new Error('Purchase has already been confirmed into stock.');
    if (purchase.status === 'CANCELLED') throw new Error('Cancelled purchases cannot be confirmed.');

    const lines = db.prepare('SELECT * FROM purchase_lines WHERE purchase_id = ?').all(purchaseId) as Array<{
      id: number;
      species_id: number;
      dimension_id: number;
      length_ft: number;
      pieces: number;
      total_linear_ft: number;
      effective_cost_per_ft: number;
      line_subtotal_kes: number;
      allocated_extra_cost_kes: number;
      tracking_mode: 'LOT' | 'PIECE';
      storage_location: string;
    }>;

    const insLot = db.prepare(`
      INSERT INTO raw_timber_stock_lots (
        lot_code, purchase_id, purchase_line_id, species_id, dimension_id,
        original_length_ft, remaining_length_ft, original_pieces, remaining_pieces,
        cost_per_ft_kes, received_date, storage_location, tracking_mode, status, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AVAILABLE', ?, ?)
    `);

    const insPiece = db.prepare(`
      INSERT INTO timber_pieces (
        lot_id, piece_code, species_id, dimension_id, original_length_ft, remaining_length_ft,
        cost_per_ft_kes, status, storage_location, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'AVAILABLE', ?, ?)
    `);

    for (const line of lines) {
      const prevTotals = getStockTotalsForSpeciesDim(db, line.species_id, line.dimension_id);
      const lotCode = generateRefCode('LOT');
      const lotInfo = insLot.run(
        lotCode,
        purchase.id,
        line.id,
        line.species_id,
        line.dimension_id,
        line.length_ft,
        line.length_ft,
        line.pieces,
        line.pieces,
        line.effective_cost_per_ft,
        purchase.purchase_date,
        line.storage_location,
        line.tracking_mode,
        `Purchase ${purchase.reference_no}`,
        now
      );
      const lotId = Number(lotInfo.lastInsertRowid);

      if (line.tracking_mode === 'PIECE') {
        for (let i = 1; i <= line.pieces; i++) {
          insPiece.run(
            lotId,
            `${lotCode}-P${String(i).padStart(3, '0')}`,
            line.species_id,
            line.dimension_id,
            line.length_ft,
            line.length_ft,
            line.effective_cost_per_ft,
            line.storage_location,
            now
          );
        }
      }

      const lineVal = round2(line.total_linear_ft * line.effective_cost_per_ft);
      recordMovement(db, {
        movementType: 'PURCHASE_RECEIVED',
        speciesId: line.species_id,
        dimensionId: line.dimension_id,
        lotId,
        originalLengthFt: line.length_ft,
        remainingLengthFt: line.length_ft,
        piecesDelta: line.pieces,
        linearFtDelta: line.total_linear_ft,
        costPerFtKes: line.effective_cost_per_ft,
        totalValueKes: lineVal,
        previousPieces: prevTotals.totalPieces,
        resultingPieces: prevTotals.totalPieces + line.pieces,
        previousLinearFt: prevTotals.totalLinearFt,
        resultingLinearFt: round2(prevTotals.totalLinearFt + line.total_linear_ft),
        referenceType: 'PURCHASE',
        referenceNo: purchase.reference_no,
        notes: `Received ${line.pieces} pcs × ${line.length_ft} ft (${lotCode})`,
        userId: actor.id,
      });
    }

    db.prepare(`
      UPDATE purchase_transactions
      SET status = 'CONFIRMED', confirmed_by = ?, confirmed_at = ?
      WHERE id = ?
    `).run(actor.id, now, purchaseId);

    const unpaid = round2(purchase.total_kes - purchase.paid_kes);
    if (unpaid > 0) {
      db.prepare('UPDATE suppliers SET balance_kes = balance_kes + ? WHERE id = ?').run(unpaid, purchase.supplier_id);
    }
    if (purchase.paid_kes > 0) {
      db.prepare(`
        INSERT INTO payments (
          payment_no, direction, party_type, party_id, reference_type, reference_id,
          amount_kes, payment_method, payment_date, notes, recorded_by, created_at
        ) VALUES (?, 'OUTBOUND_SUPPLIER', 'SUPPLIER', ?, 'PURCHASE', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        generateRefCode('PAY-SUP'),
        purchase.supplier_id,
        purchase.id,
        purchase.paid_kes,
        purchase.payment_method,
        purchase.purchase_date,
        `Payment on ${purchase.reference_no}`,
        actor.id,
        now
      );
    }

    logAudit(db, actor, 'CONFIRM_PURCHASE', 'purchase_transactions', purchaseId, {
      referenceNo: purchase.reference_no,
      totalKes: purchase.total_kes,
    });

    return getPurchaseById(db, purchaseId);
  });
}

// ---------- PIECE-LEVEL RAW TIMBER INVENTORY ----------

export function getRawInventorySummary(db: DatabaseSync, filters?: { speciesId?: number; dimensionId?: number }) {
  const where: string[] = ["l.status = 'AVAILABLE' AND l.remaining_pieces > 0"];
  const params: Array<number> = [];
  if (filters?.speciesId) {
    where.push('l.species_id = ?');
    params.push(filters.speciesId);
  }
  if (filters?.dimensionId) {
    where.push('l.dimension_id = ?');
    params.push(filters.dimensionId);
  }

  const lots = db
    .prepare(`
      SELECT
        l.*,
        ts.name AS species_name,
        ts.code AS species_code,
        td.label AS dimension_label,
        p.reference_no AS purchase_reference,
        p.invoice_no AS purchase_invoice,
        (l.remaining_pieces * l.remaining_length_ft) AS available_linear_ft,
        ROUND(l.remaining_pieces * l.remaining_length_ft * l.cost_per_ft_kes, 2) AS stock_value_kes
      FROM raw_timber_stock_lots l
      JOIN timber_species ts ON ts.id = l.species_id
      JOIN timber_dimensions td ON td.id = l.dimension_id
      LEFT JOIN purchase_transactions p ON p.id = l.purchase_id
      WHERE ${where.join(' AND ')}
      ORDER BY ts.name ASC, td.width_in ASC, td.thickness_in ASC, l.remaining_length_ft DESC, l.received_date ASC, l.id ASC
    `)
    .all(...params) as Array<Record<string, unknown>>;

  // Group into Category (Species + Dimension) -> Lengths -> Lots
  const categoryMap = new Map<
    string,
    {
      speciesId: number;
      speciesName: string;
      speciesCode: string;
      dimensionId: number;
      dimensionLabel: string;
      totalPieces: number;
      totalLinearFt: number;
      totalValueKes: number;
      weightedAvgCostPerFt: number;
      lengths: Array<{
        lengthFt: number;
        pieces: number;
        linearFt: number;
        valueKes: number;
        lots: Array<Record<string, unknown>>;
      }>;
    }
  >();

  for (const lot of lots) {
    const key = `${lot.species_id}-${lot.dimension_id}`;
    let cat = categoryMap.get(key);
    if (!cat) {
      cat = {
        speciesId: Number(lot.species_id),
        speciesName: String(lot.species_name),
        speciesCode: String(lot.species_code),
        dimensionId: Number(lot.dimension_id),
        dimensionLabel: String(lot.dimension_label),
        totalPieces: 0,
        totalLinearFt: 0,
        totalValueKes: 0,
        weightedAvgCostPerFt: 0,
        lengths: [],
      };
      categoryMap.set(key, cat);
    }

    const pieces = Number(lot.remaining_pieces);
    const lenFt = Number(lot.remaining_length_ft);
    const linFt = round2(pieces * lenFt);
    const val = round2(Number(lot.stock_value_kes));

    cat.totalPieces += pieces;
    cat.totalLinearFt = round2(cat.totalLinearFt + linFt);
    cat.totalValueKes = round2(cat.totalValueKes + val);

    let lenGroup = cat.lengths.find((lg) => Math.abs(lg.lengthFt - lenFt) < 0.001);
    if (!lenGroup) {
      lenGroup = { lengthFt: lenFt, pieces: 0, linearFt: 0, valueKes: 0, lots: [] };
      cat.lengths.push(lenGroup);
    }
    lenGroup.pieces += pieces;
    lenGroup.linearFt = round2(lenGroup.linearFt + linFt);
    lenGroup.valueKes = round2(lenGroup.valueKes + val);
    lenGroup.lots.push(lot);
  }

  for (const cat of categoryMap.values()) {
    cat.weightedAvgCostPerFt = cat.totalLinearFt > 0 ? round4(cat.totalValueKes / cat.totalLinearFt) : 0;
  }

  const pieces = db
    .prepare(`
      SELECT tp.*, l.lot_code, ts.name AS species_name, td.label AS dimension_label
      FROM timber_pieces tp
      JOIN raw_timber_stock_lots l ON l.id = tp.lot_id
      JOIN timber_species ts ON ts.id = tp.species_id
      JOIN timber_dimensions td ON td.id = tp.dimension_id
      WHERE tp.status = 'AVAILABLE'
      ORDER BY tp.id DESC
      LIMIT 200
    `)
    .all();

  return {
    categories: Array.from(categoryMap.values()),
    lots,
    pieces,
  };
}

export function adjustStockLot(
  db: DatabaseSync,
  actor: UserActor,
  lotId: number,
  data: { piecesDelta: number; reason: string; storageLocation?: string }
) {
  if (!data.reason || data.reason.trim().length < 3) {
    throw new Error('Adjustment reason is mandatory for audit integrity.');
  }
  return runTransaction(db, () => {
    const lot = db.prepare('SELECT * FROM raw_timber_stock_lots WHERE id = ?').get(lotId) as
      | {
          id: number;
          lot_code: string;
          species_id: number;
          dimension_id: number;
          original_length_ft: number;
          remaining_length_ft: number;
          remaining_pieces: number;
          cost_per_ft_kes: number;
          storage_location: string;
        }
      | undefined;
    if (!lot) throw new Error('Stock lot not found.');

    const nextPieces = lot.remaining_pieces + Math.round(data.piecesDelta);
    if (nextPieces < 0) throw new Error('Adjustment would result in negative stock.');

    const prevTotals = getStockTotalsForSpeciesDim(db, lot.species_id, lot.dimension_id);
    const nextLoc = data.storageLocation ? data.storageLocation.trim() : lot.storage_location;
    const nextStatus = nextPieces === 0 ? 'DEPLETED' : 'AVAILABLE';

    db.prepare('UPDATE raw_timber_stock_lots SET remaining_pieces = ?, status = ?, storage_location = ? WHERE id = ?').run(
      nextPieces,
      nextStatus,
      nextLoc,
      lotId
    );

    const linDelta = round2(data.piecesDelta * lot.remaining_length_ft);
    const valDelta = round2(Math.abs(linDelta) * lot.cost_per_ft_kes);

    recordMovement(db, {
      movementType: data.storageLocation && data.piecesDelta === 0 ? 'STOCK_TRANSFER' : 'STOCK_ADJUSTMENT',
      speciesId: lot.species_id,
      dimensionId: lot.dimension_id,
      lotId,
      originalLengthFt: lot.original_length_ft,
      remainingLengthFt: lot.remaining_length_ft,
      piecesDelta: Math.round(data.piecesDelta),
      linearFtDelta: linDelta,
      costPerFtKes: lot.cost_per_ft_kes,
      totalValueKes: valDelta,
      previousPieces: prevTotals.totalPieces,
      resultingPieces: prevTotals.totalPieces + Math.round(data.piecesDelta),
      previousLinearFt: prevTotals.totalLinearFt,
      resultingLinearFt: round2(prevTotals.totalLinearFt + linDelta),
      referenceType: 'ADJUSTMENT',
      referenceNo: lot.lot_code,
      notes: data.reason.trim(),
      userId: actor.id,
    });

    logAudit(db, actor, 'STOCK_ADJUSTMENT', 'raw_timber_stock_lots', lotId, data);
    return db.prepare('SELECT * FROM raw_timber_stock_lots WHERE id = ?').get(lotId);
  });
}

// ---------- TIMBER DIMENSION CONVERSION (RE-SAWING / RIPPING) ----------

export interface ConvertDimensionInput {
  sourceLotId: number;
  sourcePiecesUsed: number;
  targetDimensionId: number;
  yieldPerSourcePiece?: number;
  targetPiecesProduced?: number;
  targetLengthFt?: number;
  sawingCostKes?: number;
  storageLocation?: string;
  notes?: string;
}

export function listTimberConversions(db: DatabaseSync) {
  return db
    .prepare(`
      SELECT
        tc.*,
        ts.name AS species_name,
        ts.code AS species_code,
        sd.label AS source_dimension_label,
        td.label AS target_dimension_label,
        sl.lot_code AS source_lot_code,
        tl.lot_code AS target_lot_code,
        u.full_name AS converted_by_name
      FROM timber_conversions tc
      JOIN timber_species ts ON ts.id = tc.species_id
      JOIN timber_dimensions sd ON sd.id = tc.source_dimension_id
      JOIN timber_dimensions td ON td.id = tc.target_dimension_id
      JOIN raw_timber_stock_lots sl ON sl.id = tc.source_lot_id
      JOIN raw_timber_stock_lots tl ON tl.id = tc.target_lot_id
      LEFT JOIN users u ON u.id = tc.converted_by
      ORDER BY tc.id DESC
      LIMIT 100
    `)
    .all();
}

export function convertTimberDimension(
  db: DatabaseSync,
  actor: UserActor,
  data: ConvertDimensionInput
) {
  const sourceLotId = Number(data.sourceLotId);
  const targetDimensionId = Number(data.targetDimensionId);
  const sourcePiecesUsed = Math.round(Number(data.sourcePiecesUsed));

  if (!(sourceLotId > 0)) throw new Error('Source stock lot is required.');
  if (!(targetDimensionId > 0)) throw new Error('Target timber dimension is required.');
  if (!(sourcePiecesUsed > 0)) throw new Error('Source pieces used must be at least 1.');

  const now = nowNairobiISO();
  const today = todayNairobi();
  const conversionNo = generateRefCode('CONV');
  const targetLotCode = generateRefCode('LOT-CV');

  return runTransaction(db, () => {
    const sourceLot = db
      .prepare(`
        SELECT l.*, ts.name AS species_name, td.label AS source_dimension_label
        FROM raw_timber_stock_lots l
        JOIN timber_species ts ON ts.id = l.species_id
        JOIN timber_dimensions td ON td.id = l.dimension_id
        WHERE l.id = ?
      `)
      .get(sourceLotId) as
      | {
          id: number;
          lot_code: string;
          purchase_id: number | null;
          species_id: number;
          dimension_id: number;
          species_name: string;
          source_dimension_label: string;
          original_length_ft: number;
          remaining_length_ft: number;
          remaining_pieces: number;
          cost_per_ft_kes: number;
          storage_location: string;
          tracking_mode: 'LOT' | 'PIECE';
          status: string;
        }
      | undefined;

    if (!sourceLot) throw new Error('Source stock lot not found.');
    if (sourceLot.status !== 'AVAILABLE' || sourceLot.remaining_pieces <= 0) {
      throw new Error(`Source lot ${sourceLot.lot_code} has no available stock.`);
    }
    if (sourceLot.remaining_pieces < sourcePiecesUsed) {
      throw new Error(
        `Insufficient stock in ${sourceLot.lot_code}: requested ${sourcePiecesUsed} pcs, only ${sourceLot.remaining_pieces} pcs available.`
      );
    }

    const targetDim = db
      .prepare('SELECT id, label, width_in, thickness_in, is_active FROM timber_dimensions WHERE id = ?')
      .get(targetDimensionId) as
      | { id: number; label: string; width_in: number; thickness_in: number; is_active: number }
      | undefined;

    if (!targetDim) throw new Error('Target dimension not found.');
    if (targetDim.is_active !== 1) throw new Error('Target dimension is inactive.');

    const targetLengthFt = round2(
      data.targetLengthFt != null && Number(data.targetLengthFt) > 0
        ? Number(data.targetLengthFt)
        : sourceLot.remaining_length_ft
    );
    if (!(targetLengthFt > 0 && targetLengthFt <= sourceLot.remaining_length_ft)) {
      throw new Error(
        `Target length (${targetLengthFt} ft) must be > 0 and <= source length (${sourceLot.remaining_length_ft} ft).`
      );
    }

    if (targetDim.id === sourceLot.dimension_id && Math.abs(targetLengthFt - sourceLot.remaining_length_ft) < 0.001) {
      throw new Error('Target dimension or target length must differ from the source lot.');
    }

    let targetPiecesProduced = 0;
    let yieldPerSourcePiece = 0;
    if (data.targetPiecesProduced != null && Number(data.targetPiecesProduced) > 0) {
      targetPiecesProduced = Math.round(Number(data.targetPiecesProduced));
      yieldPerSourcePiece = round4(targetPiecesProduced / sourcePiecesUsed);
    } else if (data.yieldPerSourcePiece != null && Number(data.yieldPerSourcePiece) > 0) {
      yieldPerSourcePiece = round4(Number(data.yieldPerSourcePiece));
      targetPiecesProduced = Math.round(sourcePiecesUsed * yieldPerSourcePiece);
    } else {
      throw new Error('Specify a positive yield per source piece or total output pieces.');
    }

    if (targetPiecesProduced <= 0) {
      throw new Error('Resulting output pieces must be at least 1.');
    }

    const sourceLinearFt = round2(sourcePiecesUsed * sourceLot.remaining_length_ft);
    const sourceTotalValueKes = round2(sourceLinearFt * sourceLot.cost_per_ft_kes);
    const sawingCostKes = round2(Math.max(0, Number(data.sawingCostKes ?? 0)));
    const targetLinearFt = round2(targetPiecesProduced * targetLengthFt);
    const totalTargetValueKes = round2(sourceTotalValueKes + sawingCostKes);
    const targetCostPerFtKes = targetLinearFt > 0 ? round4(totalTargetValueKes / targetLinearFt) : 0;

    const prevSourceTotals = getStockTotalsForSpeciesDim(db, sourceLot.species_id, sourceLot.dimension_id);
    const prevTargetTotals = getStockTotalsForSpeciesDim(db, sourceLot.species_id, targetDim.id);

    // 1. Deduct source stock lot
    const nextSourcePieces = sourceLot.remaining_pieces - sourcePiecesUsed;
    const nextSourceStatus = nextSourcePieces === 0 ? 'DEPLETED' : 'AVAILABLE';
    db.prepare('UPDATE raw_timber_stock_lots SET remaining_pieces = ?, status = ? WHERE id = ?').run(
      nextSourcePieces,
      nextSourceStatus,
      sourceLot.id
    );

    if (sourceLot.tracking_mode === 'PIECE') {
      const pcs = db
        .prepare("SELECT id FROM timber_pieces WHERE lot_id = ? AND status = 'AVAILABLE' ORDER BY id ASC LIMIT ?")
        .all(sourceLot.id, sourcePiecesUsed) as Array<{ id: number }>;
      const updPiece = db.prepare("UPDATE timber_pieces SET status = 'CONSUMED', remaining_length_ft = 0 WHERE id = ?");
      for (const p of pcs) {
        updPiece.run(p.id);
      }
    }

    // 2. Create converted target stock lot
    const storageLoc = (data.storageLocation ?? sourceLot.storage_location ?? 'Main Shed').trim() || 'Main Shed';
    const userNote = (data.notes ?? '').trim();
    const lotNote = `Converted from ${sourceLot.lot_code} (${sourcePiecesUsed} pc ${sourceLot.source_dimension_label} @ ${sourceLot.remaining_length_ft} ft -> ${targetPiecesProduced} pc ${targetDim.label} @ ${targetLengthFt} ft)${userNote ? ` · ${userNote}` : ''}`;

    const targetLotInfo = db
      .prepare(`
        INSERT INTO raw_timber_stock_lots (
          lot_code, purchase_id, purchase_line_id, species_id, dimension_id,
          original_length_ft, remaining_length_ft, original_pieces, remaining_pieces,
          cost_per_ft_kes, received_date, storage_location, tracking_mode, status, notes, created_at
        ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'LOT', 'AVAILABLE', ?, ?)
      `)
      .run(
        targetLotCode,
        sourceLot.purchase_id,
        sourceLot.species_id,
        targetDim.id,
        targetLengthFt,
        targetLengthFt,
        targetPiecesProduced,
        targetPiecesProduced,
        targetCostPerFtKes,
        today,
        storageLoc,
        lotNote,
        now
      );
    const targetLotId = Number(targetLotInfo.lastInsertRowid);

    // 3. Record conversion header
    const convInfo = db
      .prepare(`
        INSERT INTO timber_conversions (
          conversion_no, species_id, source_lot_id, source_dimension_id,
          source_length_ft, source_pieces_used, source_cost_per_ft_kes, source_total_value_kes,
          target_lot_id, target_dimension_id, target_length_ft, target_pieces_produced,
          yield_per_source_piece, target_cost_per_ft_kes, sawing_cost_kes,
          storage_location, notes, converted_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        conversionNo,
        sourceLot.species_id,
        sourceLot.id,
        sourceLot.dimension_id,
        sourceLot.remaining_length_ft,
        sourcePiecesUsed,
        sourceLot.cost_per_ft_kes,
        sourceTotalValueKes,
        targetLotId,
        targetDim.id,
        targetLengthFt,
        targetPiecesProduced,
        yieldPerSourcePiece,
        targetCostPerFtKes,
        sawingCostKes,
        storageLoc,
        userNote,
        actor.id,
        now
      );
    const conversionId = Number(convInfo.lastInsertRowid);

    // 4. Emit balanced ledger movements (source deduction + target addition)
    recordMovement(db, {
      movementType: 'STOCK_ADJUSTMENT',
      speciesId: sourceLot.species_id,
      dimensionId: sourceLot.dimension_id,
      lotId: sourceLot.id,
      originalLengthFt: sourceLot.original_length_ft,
      remainingLengthFt: sourceLot.remaining_length_ft,
      piecesDelta: -sourcePiecesUsed,
      linearFtDelta: -sourceLinearFt,
      costPerFtKes: sourceLot.cost_per_ft_kes,
      totalValueKes: sourceTotalValueKes,
      previousPieces: prevSourceTotals.totalPieces,
      resultingPieces: prevSourceTotals.totalPieces - sourcePiecesUsed,
      previousLinearFt: prevSourceTotals.totalLinearFt,
      resultingLinearFt: round2(prevSourceTotals.totalLinearFt - sourceLinearFt),
      referenceType: 'DIMENSION_CONVERSION',
      referenceNo: conversionNo,
      notes: `Re-sawed ${sourcePiecesUsed} pc ${sourceLot.source_dimension_label} into ${targetPiecesProduced} pc ${targetDim.label}`,
      userId: actor.id,
    });

    recordMovement(db, {
      movementType: 'STOCK_ADJUSTMENT',
      speciesId: sourceLot.species_id,
      dimensionId: targetDim.id,
      lotId: targetLotId,
      originalLengthFt: targetLengthFt,
      remainingLengthFt: targetLengthFt,
      piecesDelta: targetPiecesProduced,
      linearFtDelta: targetLinearFt,
      costPerFtKes: targetCostPerFtKes,
      totalValueKes: totalTargetValueKes,
      previousPieces: prevTargetTotals.totalPieces,
      resultingPieces: prevTargetTotals.totalPieces + targetPiecesProduced,
      previousLinearFt: prevTargetTotals.totalLinearFt,
      resultingLinearFt: round2(prevTargetTotals.totalLinearFt + targetLinearFt),
      referenceType: 'DIMENSION_CONVERSION',
      referenceNo: conversionNo,
      notes: `Produced ${targetPiecesProduced} pc ${targetDim.label} (${targetLengthFt} ft) from ${sourceLot.lot_code}`,
      userId: actor.id,
    });

    if (sawingCostKes > 0) {
      db.prepare(`
        INSERT INTO expenses (
          expense_no, category, description, amount_kes, expense_date,
          reference_type, reference_id, payment_method, recorded_by, created_at
        ) VALUES (?, ?, ?, ?, ?, 'DIMENSION_CONVERSION', ?, 'Cash', ?, ?)
      `).run(
        generateRefCode('EXP'),
        'Re-sawing & Conversion',
        `Timber conversion ${conversionNo}: ${sourceLot.species_name} ${sourceLot.source_dimension_label} -> ${targetDim.label}`,
        sawingCostKes,
        today,
        conversionId,
        actor.id,
        now
      );
    }

    logAudit(db, actor, 'CONVERT_TIMBER_DIMENSION', 'timber_conversions', conversionId, {
      conversionNo,
      sourceLotCode: sourceLot.lot_code,
      targetLotCode,
      sourceDimension: sourceLot.source_dimension_label,
      targetDimension: targetDim.label,
      sourcePiecesUsed,
      targetPiecesProduced,
      targetCostPerFtKes,
      sawingCostKes,
    });

    const conversion = db
      .prepare(`
        SELECT
          tc.*,
          ts.name AS species_name,
          sd.label AS source_dimension_label,
          td.label AS target_dimension_label,
          sl.lot_code AS source_lot_code,
          tl.lot_code AS target_lot_code
        FROM timber_conversions tc
        JOIN timber_species ts ON ts.id = tc.species_id
        JOIN timber_dimensions sd ON sd.id = tc.source_dimension_id
        JOIN timber_dimensions td ON td.id = tc.target_dimension_id
        JOIN raw_timber_stock_lots sl ON sl.id = tc.source_lot_id
        JOIN raw_timber_stock_lots tl ON tl.id = tc.target_lot_id
        WHERE tc.id = ?
      `)
      .get(conversionId);

    const targetLot = db.prepare('SELECT * FROM raw_timber_stock_lots WHERE id = ?').get(targetLotId);

    return {
      conversion,
      targetLot,
      sourceLotRemainingPieces: nextSourcePieces,
    };
  });
}

// ---------- DIRECT TIMBER SALES (FULL & PARTIAL LENGTH + OFFCUTS) ----------

export interface DirectSaleLineInput {
  sourceType?: 'RAW_LOT' | 'OFFCUT';
  speciesId: number;
  dimensionId: number;
  stockLengthFt: number;
  lengthSoldFt: number;
  pieces: number;
  sellingPricePerFt: number;
  lotId?: number;
  offcutId?: number;
  remainderDisposition?: 'NONE' | 'OFFCUT' | 'WASTAGE' | 'PENDING';
  remainderLocation?: string;
  remainderRemarks?: string;
}

export function listTimberSales(db: DatabaseSync) {
  const sales = db
    .prepare(`
      SELECT ts.*, u.full_name AS created_by_name
      FROM timber_sales ts
      LEFT JOIN users u ON u.id = ts.created_by
      ORDER BY ts.id DESC
    `)
    .all() as Array<Record<string, unknown>>;

  const linesStmt = db.prepare(`
    SELECT tsl.*, sp.name AS species_name, td.label AS dimension_label
    FROM timber_sale_lines tsl
    JOIN timber_species sp ON sp.id = tsl.species_id
    JOIN timber_dimensions td ON td.id = tsl.dimension_id
    WHERE tsl.sale_id = ?
    ORDER BY tsl.id ASC
  `);

  return sales.map((s) => ({
    ...s,
    lines: linesStmt.all(Number(s.id)),
  }));
}

export function createTimberSale(
  db: DatabaseSync,
  actor: UserActor,
  data: {
    customerId?: number | null;
    customerName?: string;
    saleDate?: string;
    discountKes?: number;
    paidKes?: number;
    paymentMethod?: string;
    priceOverrideReason?: string;
    notes?: string;
    lines: DirectSaleLineInput[];
  }
) {
  if (!data.lines || data.lines.length === 0) {
    throw new Error('At least one timber sale line is required.');
  }

  const saleDate = data.saleDate || todayNairobi();
  const now = nowNairobiISO();
  const receiptNo = generateRefCode('SL-TMB');
  const costingMethod = getCostingMethod(db);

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
        INSERT INTO timber_sales (
          receipt_no, customer_id, customer_name_snapshot, sale_date, subtotal_kes,
          discount_kes, total_kes, paid_kes, balance_due_kes, total_cogs_kes, gross_profit_kes,
          payment_method, payment_status, costing_method_used, price_override_reason, notes, created_by, created_at
        ) VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?, 'PAID', ?, ?, ?, ?, ?)
      `)
      .run(
        receiptNo,
        data.customerId ?? null,
        customerName,
        saleDate,
        data.paymentMethod || 'Cash',
        costingMethod,
        (data.priceOverrideReason ?? '').trim(),
        (data.notes ?? '').trim(),
        actor.id,
        now
      );

    const saleId = Number(saleInfo.lastInsertRowid);
    let subtotalKes = 0;
    let totalCogsKes = 0;

    for (const line of data.lines) {
      const piecesNeeded = Math.round(Number(line.pieces));
      const stockLengthFt = round2(Number(line.stockLengthFt));
      const lengthSoldFt = round2(Number(line.lengthSoldFt));
      const pricePerFt = round2(Number(line.sellingPricePerFt));

      if (!(piecesNeeded > 0 && stockLengthFt > 0 && lengthSoldFt > 0 && pricePerFt >= 0)) {
        throw new Error('Invalid quantities, lengths, or selling price.');
      }
      if (lengthSoldFt > stockLengthFt + 0.0001) {
        throw new Error(`Requested sale length (${lengthSoldFt} ft) exceeds stock piece length (${stockLengthFt} ft).`);
      }

      // Check catalogue pricing & minimum selling price
      const catEntry = db
        .prepare(`
          SELECT default_selling_price_per_ft, min_selling_price_per_ft
          FROM timber_catalogue
          WHERE species_id = ? AND dimension_id = ? AND is_active = 1
          ORDER BY ABS(default_length_ft - ?) ASC
          LIMIT 1
        `)
        .get(line.speciesId, line.dimensionId, stockLengthFt) as
        | { default_selling_price_per_ft: number; min_selling_price_per_ft: number }
        | undefined;

      const catalogPrice = catEntry ? catEntry.default_selling_price_per_ft : pricePerFt;
      const minPrice = catEntry ? catEntry.min_selling_price_per_ft : 0;

      if (minPrice > 0 && pricePerFt < minPrice) {
        if (!actor.permissions.includes('sales.override_price')) {
          throw new Error(`Selling price KES ${pricePerFt}/ft is below minimum KES ${minPrice}/ft. Override permission required.`);
        }
        if (!data.priceOverrideReason || data.priceOverrideReason.trim().length < 3) {
          throw new Error('Please provide a price override reason for selling below minimum catalogue price.');
        }
        logAudit(db, actor, 'PRICE_OVERRIDE_SALE', 'timber_sales', saleId, {
          speciesId: line.speciesId,
          dimensionId: line.dimensionId,
          minPrice,
          overridePrice: pricePerFt,
          reason: data.priceOverrideReason,
        });
      }

      const remainderFt = round2(Math.max(0, stockLengthFt - lengthSoldFt));
      const remainderDisposition = remainderFt > 0.001 ? line.remainderDisposition || 'OFFCUT' : 'NONE';

      if (line.sourceType === 'OFFCUT') {
        // Selling directly from reusable offcut inventory
        if (!line.offcutId) throw new Error('Offcut ID is required when selling from offcut inventory.');
        const offcut = db.prepare('SELECT * FROM offcut_inventory WHERE id = ?').get(line.offcutId) as
          | {
              id: number;
              offcut_code: string;
              species_id: number;
              dimension_id: number;
              length_ft: number;
              remaining_pieces: number;
              cost_per_ft_kes: number;
              status: string;
              lot_id: number | null;
            }
          | undefined;
        if (!offcut || offcut.status !== 'REUSABLE' || offcut.remaining_pieces < piecesNeeded) {
          throw new Error('Insufficient reusable offcut stock available.');
        }

        const totalLinSold = round2(piecesNeeded * lengthSoldFt);
        const lineTotal = round2(totalLinSold * pricePerFt);
        const lineCogs = round2(totalLinSold * offcut.cost_per_ft_kes);

        const nextRem = offcut.remaining_pieces - piecesNeeded;
        db.prepare(`
          UPDATE offcut_inventory
          SET remaining_pieces = ?, status = ?
          WHERE id = ?
        `).run(nextRem, nextRem === 0 ? 'SOLD' : 'REUSABLE', offcut.id);

        db.prepare(`
          INSERT INTO timber_sale_lines (
            sale_id, source_type, lot_id, offcut_id, species_id, dimension_id,
            stock_length_ft, length_sold_ft, pieces, total_linear_ft,
            unit_price_per_ft, catalog_price_per_ft, line_total_kes, cost_per_ft_kes,
            cogs_kes, remainder_length_ft, remainder_disposition
          ) VALUES (?, 'OFFCUT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          saleId,
          offcut.lot_id,
          offcut.id,
          offcut.species_id,
          offcut.dimension_id,
          offcut.length_ft,
          lengthSoldFt,
          piecesNeeded,
          totalLinSold,
          pricePerFt,
          catalogPrice,
          lineTotal,
          offcut.cost_per_ft_kes,
          lineCogs,
          remainderFt,
          remainderDisposition
        );

        const prevTotals = getStockTotalsForSpeciesDim(db, offcut.species_id, offcut.dimension_id);
        recordMovement(db, {
          movementType: 'DIRECT_TIMBER_SALE',
          speciesId: offcut.species_id,
          dimensionId: offcut.dimension_id,
          lotId: offcut.lot_id,
          offcutId: offcut.id,
          originalLengthFt: offcut.length_ft,
          remainingLengthFt: 0,
          piecesDelta: -piecesNeeded,
          linearFtDelta: -totalLinSold,
          costPerFtKes: offcut.cost_per_ft_kes,
          totalValueKes: lineCogs,
          previousPieces: prevTotals.totalPieces,
          resultingPieces: prevTotals.totalPieces,
          previousLinearFt: prevTotals.totalLinearFt,
          resultingLinearFt: prevTotals.totalLinearFt,
          referenceType: 'TIMBER_SALE',
          referenceNo: receiptNo,
          notes: `Sold ${piecesNeeded} pc(s) × ${lengthSoldFt} ft from offcut ${offcut.offcut_code}`,
          userId: actor.id,
        });

        handleSaleRemainder(db, actor, {
          speciesId: offcut.species_id,
          dimensionId: offcut.dimension_id,
          lotId: offcut.lot_id,
          pieces: piecesNeeded,
          remainderFt,
          costPerFtKes: offcut.cost_per_ft_kes,
          disposition: remainderDisposition,
          receiptNo,
          location: line.remainderLocation,
          remarks: line.remainderRemarks,
        });

        subtotalKes = round2(subtotalKes + lineTotal);
        totalCogsKes = round2(totalCogsKes + lineCogs);
        continue;
      }

      // Raw Timber Stock Lot deduction (specific lot or FIFO across matching species, dimension, length)
      let candidateLots: Array<{
        id: number;
        lot_code: string;
        remaining_pieces: number;
        remaining_length_ft: number;
        cost_per_ft_kes: number;
      }> = [];

      if (line.lotId) {
        const specific = db
          .prepare(`
            SELECT id, lot_code, remaining_pieces, remaining_length_ft, cost_per_ft_kes
            FROM raw_timber_stock_lots
            WHERE id = ? AND status = 'AVAILABLE' AND remaining_pieces > 0
          `)
          .get(line.lotId) as
          | {
              id: number;
              lot_code: string;
              remaining_pieces: number;
              remaining_length_ft: number;
              cost_per_ft_kes: number;
            }
          | undefined;
        if (specific) candidateLots = [specific];
      } else {
        candidateLots = db
          .prepare(`
            SELECT id, lot_code, remaining_pieces, remaining_length_ft, cost_per_ft_kes
            FROM raw_timber_stock_lots
            WHERE species_id = ? AND dimension_id = ? AND ABS(remaining_length_ft - ?) < 0.01
              AND status = 'AVAILABLE' AND remaining_pieces > 0
            ORDER BY received_date ASC, id ASC
          `)
          .all(line.speciesId, line.dimensionId, stockLengthFt) as typeof candidateLots;
      }

      const totalAvailable = candidateLots.reduce((s, l) => s + l.remaining_pieces, 0);
      if (totalAvailable < piecesNeeded) {
        throw new Error(
          `Insufficient stock for ${stockLengthFt} ft pieces: requested ${piecesNeeded}, available ${totalAvailable}.`
        );
      }

      // Compute weighted average cost if configured
      let weightedCostPerFt = 0;
      if (costingMethod === 'WEIGHTED_AVERAGE') {
        const totalCostVal = candidateLots.reduce(
          (s, l) => s + l.remaining_pieces * l.remaining_length_ft * l.cost_per_ft_kes,
          0
        );
        const totalAvailFt = candidateLots.reduce((s, l) => s + l.remaining_pieces * l.remaining_length_ft, 0);
        weightedCostPerFt = totalAvailFt > 0 ? round4(totalCostVal / totalAvailFt) : 0;
      }

      let remainingToDeduct = piecesNeeded;
      for (const lot of candidateLots) {
        if (remainingToDeduct <= 0) break;
        const takePieces = Math.min(remainingToDeduct, lot.remaining_pieces);
        remainingToDeduct -= takePieces;

        const prevTotals = getStockTotalsForSpeciesDim(db, line.speciesId, line.dimensionId);
        const nextLotPieces = lot.remaining_pieces - takePieces;
        db.prepare(`
          UPDATE raw_timber_stock_lots
          SET remaining_pieces = ?, status = ?
          WHERE id = ?
        `).run(nextLotPieces, nextLotPieces === 0 ? 'DEPLETED' : 'AVAILABLE', lot.id);

        // Also update piece-level rows if tracking_mode = PIECE
        const availPiecesRows = db
          .prepare("SELECT id FROM timber_pieces WHERE lot_id = ? AND status = 'AVAILABLE' ORDER BY id ASC LIMIT ?")
          .all(lot.id, takePieces) as Array<{ id: number }>;
        for (const pRow of availPiecesRows) {
          db.prepare("UPDATE timber_pieces SET status = 'SOLD', remaining_length_ft = 0 WHERE id = ?").run(pRow.id);
        }

        const effectiveCostPerFt = costingMethod === 'WEIGHTED_AVERAGE' ? weightedCostPerFt : lot.cost_per_ft_kes;
        const totalLinSold = round2(takePieces * lengthSoldFt);
        const totalLinDeducted = round2(takePieces * lot.remaining_length_ft);
        const lineTotal = round2(totalLinSold * pricePerFt);
        const lineCogs = round2(totalLinSold * effectiveCostPerFt);

        db.prepare(`
          INSERT INTO timber_sale_lines (
            sale_id, source_type, lot_id, offcut_id, species_id, dimension_id,
            stock_length_ft, length_sold_ft, pieces, total_linear_ft,
            unit_price_per_ft, catalog_price_per_ft, line_total_kes, cost_per_ft_kes,
            cogs_kes, remainder_length_ft, remainder_disposition
          ) VALUES (?, 'RAW_LOT', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          saleId,
          lot.id,
          line.speciesId,
          line.dimensionId,
          lot.remaining_length_ft,
          lengthSoldFt,
          takePieces,
          totalLinSold,
          pricePerFt,
          catalogPrice,
          lineTotal,
          effectiveCostPerFt,
          lineCogs,
          remainderFt,
          remainderDisposition
        );

        recordMovement(db, {
          movementType: 'DIRECT_TIMBER_SALE',
          speciesId: line.speciesId,
          dimensionId: line.dimensionId,
          lotId: lot.id,
          originalLengthFt: lot.remaining_length_ft,
          remainingLengthFt: 0,
          piecesDelta: -takePieces,
          linearFtDelta: -totalLinDeducted,
          costPerFtKes: lot.cost_per_ft_kes,
          totalValueKes: lineCogs,
          previousPieces: prevTotals.totalPieces,
          resultingPieces: prevTotals.totalPieces - takePieces,
          previousLinearFt: prevTotals.totalLinearFt,
          resultingLinearFt: round2(prevTotals.totalLinearFt - totalLinDeducted),
          referenceType: 'TIMBER_SALE',
          referenceNo: receiptNo,
          notes:
            remainderFt > 0
              ? `Sold ${takePieces} pc(s) × ${lengthSoldFt} ft cut from ${lot.remaining_length_ft} ft (${lot.lot_code}); ${remainderFt} ft remainder -> ${remainderDisposition}`
              : `Sold ${takePieces} pc(s) × ${lengthSoldFt} ft from ${lot.lot_code}`,
          userId: actor.id,
        });

        handleSaleRemainder(db, actor, {
          speciesId: line.speciesId,
          dimensionId: line.dimensionId,
          lotId: lot.id,
          pieces: takePieces,
          remainderFt,
          costPerFtKes: lot.cost_per_ft_kes,
          disposition: remainderDisposition,
          receiptNo,
          location: line.remainderLocation,
          remarks: line.remainderRemarks,
        });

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
      UPDATE timber_sales
      SET subtotal_kes = ?, discount_kes = ?, total_kes = ?, paid_kes = ?, balance_due_kes = ?,
          total_cogs_kes = ?, gross_profit_kes = ?, payment_status = ?
      WHERE id = ?
    `).run(subtotalKes, discountKes, totalKes, paidKes, balanceDue, totalCogsKes, grossProfit, paymentStatus, saleId);

    if (balanceDue > 0) {
      if (!data.customerId) {
        throw new Error('Credit or partial payment sales require selecting a registered customer.');
      }
      db.prepare('UPDATE customers SET balance_kes = balance_kes + ? WHERE id = ?').run(balanceDue, data.customerId);
    }

    if (paidKes > 0 && data.customerId) {
      db.prepare(`
        INSERT INTO payments (
          payment_no, direction, party_type, party_id, reference_type, reference_id,
          amount_kes, payment_method, payment_date, notes, recorded_by, created_at
        ) VALUES (?, 'INBOUND_CUSTOMER', 'CUSTOMER', ?, 'TIMBER_SALE', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        generateRefCode('PAY-CUST'),
        data.customerId,
        saleId,
        paidKes,
        data.paymentMethod || 'Cash',
        saleDate,
        `Timber sale ${receiptNo}`,
        actor.id,
        now
      );
    }

    logAudit(db, actor, 'DIRECT_TIMBER_SALE', 'timber_sales', saleId, {
      receiptNo,
      totalKes,
      totalCogsKes,
      grossProfit,
    });

    return getTimberSaleById(db, saleId);
  });
}

function handleSaleRemainder(
  db: DatabaseSync,
  actor: UserActor,
  params: {
    speciesId: number;
    dimensionId: number;
    lotId: number | null;
    pieces: number;
    remainderFt: number;
    costPerFtKes: number;
    disposition: 'NONE' | 'OFFCUT' | 'WASTAGE' | 'PENDING';
    receiptNo: string;
    location?: string;
    remarks?: string;
  }
) {
  if (params.remainderFt <= 0.001 || params.disposition === 'NONE') return;
  const now = nowNairobiISO();
  const totalRemFt = round2(params.pieces * params.remainderFt);
  const remValue = round2(totalRemFt * params.costPerFtKes);
  const prevTotals = getStockTotalsForSpeciesDim(db, params.speciesId, params.dimensionId);

  if (params.disposition === 'WASTAGE') {
    db.prepare(`
      INSERT INTO wastage_records (
        wastage_code, species_id, dimension_id, length_ft, pieces, total_linear_ft,
        cost_per_ft_kes, total_cost_kes, source_type, source_reference, reason, recorded_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SALE_CUT', ?, ?, ?, ?)
    `).run(
      generateRefCode('WST'),
      params.speciesId,
      params.dimensionId,
      params.remainderFt,
      params.pieces,
      totalRemFt,
      params.costPerFtKes,
      remValue,
      params.receiptNo,
      params.remarks || 'Unusable sale cut remnant',
      actor.id,
      now
    );

    recordMovement(db, {
      movementType: 'TIMBER_WASTAGE',
      speciesId: params.speciesId,
      dimensionId: params.dimensionId,
      lotId: params.lotId,
      originalLengthFt: params.remainderFt,
      remainingLengthFt: 0,
      piecesDelta: 0,
      linearFtDelta: 0,
      costPerFtKes: params.costPerFtKes,
      totalValueKes: remValue,
      previousPieces: prevTotals.totalPieces,
      resultingPieces: prevTotals.totalPieces,
      previousLinearFt: prevTotals.totalLinearFt,
      resultingLinearFt: prevTotals.totalLinearFt,
      referenceType: 'TIMBER_SALE',
      referenceNo: params.receiptNo,
      notes: `Cut remainder ${params.pieces} × ${params.remainderFt} ft recorded as wastage`,
      userId: actor.id,
    });
    return;
  }

  const status = params.disposition === 'PENDING' ? 'PENDING_ASSESSMENT' : 'REUSABLE';
  const offcutCode = generateRefCode('OFC');
  const offInfo = db
    .prepare(`
      INSERT INTO offcut_inventory (
        offcut_code, species_id, dimension_id, length_ft, original_pieces, remaining_pieces,
        cost_per_ft_kes, source_type, source_reference, lot_id, status, storage_location,
        remarks, assessed_by, assessed_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'SALE_CUT', ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      offcutCode,
      params.speciesId,
      params.dimensionId,
      params.remainderFt,
      params.pieces,
      params.pieces,
      params.costPerFtKes,
      params.receiptNo,
      params.lotId,
      status,
      (params.location ?? 'Offcut Rack A').trim() || 'Offcut Rack A',
      (params.remarks ?? 'Recovered from custom length sale cut').trim(),
      status === 'REUSABLE' ? actor.id : null,
      status === 'REUSABLE' ? now : null,
      now
    );

  recordMovement(db, {
    movementType: 'OFFCUT_RETURNED_TO_INVENTORY',
    speciesId: params.speciesId,
    dimensionId: params.dimensionId,
    lotId: params.lotId,
    offcutId: Number(offInfo.lastInsertRowid),
    originalLengthFt: params.remainderFt,
    remainingLengthFt: params.remainderFt,
    piecesDelta: params.pieces,
    linearFtDelta: totalRemFt,
    costPerFtKes: params.costPerFtKes,
    totalValueKes: remValue,
    previousPieces: prevTotals.totalPieces,
    resultingPieces: prevTotals.totalPieces,
    previousLinearFt: prevTotals.totalLinearFt,
    resultingLinearFt: prevTotals.totalLinearFt,
    referenceType: 'TIMBER_SALE',
    referenceNo: params.receiptNo,
    notes: `${params.pieces} × ${params.remainderFt} ft offcut (${status}) from ${params.receiptNo}`,
    userId: actor.id,
  });
}

export function getTimberSaleById(db: DatabaseSync, saleId: number) {
  const header = db.prepare('SELECT * FROM timber_sales WHERE id = ?').get(saleId) as Record<string, unknown> | undefined;
  if (!header) return null;
  const lines = db
    .prepare(`
      SELECT tsl.*, sp.name AS species_name, td.label AS dimension_label
      FROM timber_sale_lines tsl
      JOIN timber_species sp ON sp.id = tsl.species_id
      JOIN timber_dimensions td ON td.id = tsl.dimension_id
      WHERE tsl.sale_id = ?
    `)
    .all(saleId);
  return { ...header, lines };
}

// ---------- OFFCUT & WASTAGE MANAGEMENT ----------

export function listOffcutsAndWastage(db: DatabaseSync, statusFilter?: string) {
  const where = statusFilter && statusFilter !== 'ALL' ? 'WHERE o.status = ?' : '';
  const offcuts = db
    .prepare(`
      SELECT
        o.*,
        ts.name AS species_name,
        td.label AS dimension_label,
        ROUND(o.remaining_pieces * o.length_ft, 2) AS remaining_linear_ft,
        ROUND(o.remaining_pieces * o.length_ft * o.cost_per_ft_kes, 2) AS estimated_value_kes
      FROM offcut_inventory o
      JOIN timber_species ts ON ts.id = o.species_id
      JOIN timber_dimensions td ON td.id = o.dimension_id
      ${where}
      ORDER BY o.id DESC
    `)
    .all(...(where ? [statusFilter!] : []));

  const wastage = db
    .prepare(`
      SELECT w.*, ts.name AS species_name, td.label AS dimension_label
      FROM wastage_records w
      JOIN timber_species ts ON ts.id = w.species_id
      JOIN timber_dimensions td ON td.id = w.dimension_id
      ORDER BY w.id DESC
      LIMIT 200
    `)
    .all();

  const summary = db
    .prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN status = 'REUSABLE' THEN remaining_pieces ELSE 0 END), 0) AS reusable_pieces,
        COALESCE(SUM(CASE WHEN status = 'REUSABLE' THEN remaining_pieces * length_ft ELSE 0 END), 0) AS reusable_feet,
        COALESCE(SUM(CASE WHEN status = 'REUSABLE' THEN remaining_pieces * length_ft * cost_per_ft_kes ELSE 0 END), 0) AS reusable_value_kes,
        COALESCE(SUM(CASE WHEN status = 'PENDING_ASSESSMENT' THEN remaining_pieces ELSE 0 END), 0) AS pending_pieces,
        COALESCE(SUM(CASE WHEN status = 'PENDING_ASSESSMENT' THEN remaining_pieces * length_ft ELSE 0 END), 0) AS pending_feet,
        COALESCE(SUM(CASE WHEN status = 'PENDING_ASSESSMENT' THEN remaining_pieces * length_ft * cost_per_ft_kes ELSE 0 END), 0) AS pending_value_kes
      FROM offcut_inventory
    `)
    .get() as Record<string, number>;

  const wastageSummary = db
    .prepare(`
      SELECT
        COALESCE(SUM(pieces), 0) AS discarded_pieces,
        COALESCE(SUM(total_linear_ft), 0) AS discarded_feet,
        COALESCE(SUM(total_cost_kes), 0) AS discarded_value_kes
      FROM wastage_records
    `)
    .get() as Record<string, number>;

  return {
    offcuts,
    wastage,
    summary: {
      reusablePieces: Number(summary.reusable_pieces ?? 0),
      reusableFeet: round2(Number(summary.reusable_feet ?? 0)),
      reusableValueKes: round2(Number(summary.reusable_value_kes ?? 0)),
      pendingPieces: Number(summary.pending_pieces ?? 0),
      pendingFeet: round2(Number(summary.pending_feet ?? 0)),
      pendingValueKes: round2(Number(summary.pending_value_kes ?? 0)),
      discardedPieces: Number(wastageSummary.discarded_pieces ?? 0),
      discardedFeet: round2(Number(wastageSummary.discarded_feet ?? 0)),
      discardedValueKes: round2(Number(wastageSummary.discarded_value_kes ?? 0)),
    },
  };
}

export function assessOffcut(
  db: DatabaseSync,
  actor: UserActor,
  offcutId: number,
  data: { decision: 'REUSABLE' | 'WASTAGE'; storageLocation?: string; remarks?: string }
) {
  const now = nowNairobiISO();
  return runTransaction(db, () => {
    const offcut = db.prepare('SELECT * FROM offcut_inventory WHERE id = ?').get(offcutId) as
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
          storage_location: string;
        }
      | undefined;

    if (!offcut) throw new Error('Offcut record not found.');
    if (offcut.remaining_pieces <= 0 || offcut.status === 'CONSUMED' || offcut.status === 'SOLD' || offcut.status === 'WASTAGE') {
      throw new Error('This offcut has already been consumed, sold, or discarded.');
    }

    if (data.decision === 'REUSABLE') {
      db.prepare(`
        UPDATE offcut_inventory
        SET status = 'REUSABLE', storage_location = ?, remarks = ?, assessed_by = ?, assessed_at = ?
        WHERE id = ?
      `).run(
        (data.storageLocation ?? offcut.storage_location).trim(),
        (data.remarks ?? 'Assessed and approved as reusable offcut').trim(),
        actor.id,
        now,
        offcutId
      );
      logAudit(db, actor, 'ASSESS_OFFCUT_REUSABLE', 'offcut_inventory', offcutId, data);
      return db.prepare('SELECT * FROM offcut_inventory WHERE id = ?').get(offcutId);
    }

    // Discard as wastage
    const totalFt = round2(offcut.remaining_pieces * offcut.length_ft);
    const totalCost = round2(totalFt * offcut.cost_per_ft_kes);

    db.prepare(`
      INSERT INTO wastage_records (
        wastage_code, species_id, dimension_id, length_ft, pieces, total_linear_ft,
        cost_per_ft_kes, total_cost_kes, source_type, source_reference, reason, recorded_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OFFCUT_DISCARD', ?, ?, ?, ?)
    `).run(
      generateRefCode('WST'),
      offcut.species_id,
      offcut.dimension_id,
      offcut.length_ft,
      offcut.remaining_pieces,
      totalFt,
      offcut.cost_per_ft_kes,
      totalCost,
      offcut.offcut_code,
      (data.remarks ?? 'Discarded after offcut assessment').trim(),
      actor.id,
      now
    );

    const prevTotals = getStockTotalsForSpeciesDim(db, offcut.species_id, offcut.dimension_id);
    recordMovement(db, {
      movementType: 'TIMBER_WASTAGE',
      speciesId: offcut.species_id,
      dimensionId: offcut.dimension_id,
      lotId: offcut.lot_id,
      offcutId: offcut.id,
      originalLengthFt: offcut.length_ft,
      remainingLengthFt: 0,
      piecesDelta: -offcut.remaining_pieces,
      linearFtDelta: -totalFt,
      costPerFtKes: offcut.cost_per_ft_kes,
      totalValueKes: totalCost,
      previousPieces: prevTotals.totalPieces,
      resultingPieces: prevTotals.totalPieces,
      previousLinearFt: prevTotals.totalLinearFt,
      resultingLinearFt: prevTotals.totalLinearFt,
      referenceType: 'OFFCUT_DISCARD',
      referenceNo: offcut.offcut_code,
      notes: data.remarks || `Discarded ${offcut.offcut_code} as wastage`,
      userId: actor.id,
    });

    db.prepare(`
      UPDATE offcut_inventory
      SET status = 'WASTAGE', remaining_pieces = 0, remarks = ?, assessed_by = ?, assessed_at = ?
      WHERE id = ?
    `).run((data.remarks ?? 'Discarded as wastage').trim(), actor.id, now, offcutId);

    logAudit(db, actor, 'ASSESS_OFFCUT_WASTAGE', 'offcut_inventory', offcutId, { totalCost });
    return db.prepare('SELECT * FROM offcut_inventory WHERE id = ?').get(offcutId);
  });
}
