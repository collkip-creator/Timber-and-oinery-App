import type { DatabaseSync } from 'node:sqlite';
import { nairobiDateOffset, round2, todayNairobi } from '../utils/time.ts';

export function resolvePeriodRange(period: string, startDate?: string, endDate?: string): { start: string; end: string } {
  const today = todayNairobi();
  if (period === 'custom' && startDate && endDate) {
    return { start: startDate, end: endDate };
  }
  if (period === 'daily') {
    return { start: today, end: today };
  }
  if (period === 'weekly') {
    return { start: nairobiDateOffset(-6), end: today };
  }
  if (period === 'annual') {
    return { start: `${today.slice(0, 4)}-01-01`, end: today };
  }
  // default: monthly
  return { start: `${today.slice(0, 7)}-01`, end: today };
}

export function getDashboardData(db: DatabaseSync) {
  const today = todayNairobi();
  const monthStart = `${today.slice(0, 7)}-01`;

  const rawValuation = db
    .prepare(`
      SELECT
        COALESCE(SUM(remaining_pieces), 0) AS total_pieces,
        COALESCE(SUM(remaining_pieces * remaining_length_ft), 0) AS total_linear_ft,
        COALESCE(SUM(remaining_pieces * remaining_length_ft * cost_per_ft_kes), 0) AS total_value_kes
      FROM raw_timber_stock_lots
      WHERE status = 'AVAILABLE'
    `)
    .get() as Record<string, number>;

  const offcutValuation = db
    .prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN status = 'REUSABLE' THEN remaining_pieces ELSE 0 END), 0) AS reusable_pieces,
        COALESCE(SUM(CASE WHEN status = 'REUSABLE' THEN remaining_pieces * length_ft ELSE 0 END), 0) AS reusable_feet,
        COALESCE(SUM(CASE WHEN status = 'REUSABLE' THEN remaining_pieces * length_ft * cost_per_ft_kes ELSE 0 END), 0) AS reusable_value_kes,
        COALESCE(SUM(CASE WHEN status = 'PENDING_ASSESSMENT' THEN remaining_pieces ELSE 0 END), 0) AS pending_pieces
      FROM offcut_inventory
    `)
    .get() as Record<string, number>;

  const fgValuation = db
    .prepare(`
      SELECT
        COALESCE(SUM(quantity_remaining), 0) AS total_units,
        COALESCE(SUM(quantity_remaining * unit_production_cost_kes), 0) AS total_value_kes
      FROM finished_goods_inventory
    `)
    .get() as Record<string, number>;

  const rawSalesMonth = db
    .prepare(`
      SELECT
        COALESCE(SUM(total_kes), 0) AS revenue_kes,
        COALESCE(SUM(gross_profit_kes), 0) AS profit_kes,
        COUNT(*) AS count
      FROM timber_sales
      WHERE sale_date >= ? AND sale_date <= ?
    `)
    .get(monthStart, today) as Record<string, number>;

  const prodSalesMonth = db
    .prepare(`
      SELECT
        COALESCE(SUM(total_kes), 0) AS revenue_kes,
        COALESCE(SUM(gross_profit_kes), 0) AS profit_kes,
        COUNT(*) AS count
      FROM product_sales
      WHERE sale_date >= ? AND sale_date <= ?
    `)
    .get(monthStart, today) as Record<string, number>;

  const balances = db
    .prepare(`
      SELECT
        (SELECT COALESCE(SUM(balance_kes), 0) FROM customers) AS customer_receivables_kes,
        (SELECT COALESCE(SUM(balance_kes), 0) FROM suppliers) AS supplier_payables_kes
    `)
    .get() as Record<string, number>;

  const lowStockCategories = db
    .prepare(`
      SELECT
        ts.name AS species_name,
        td.label AS dimension_label,
        COALESCE(SUM(l.remaining_pieces), 0) AS pieces,
        COALESCE(SUM(l.remaining_pieces * l.remaining_length_ft), 0) AS linear_ft
      FROM timber_catalogue tc
      JOIN timber_species ts ON ts.id = tc.species_id
      JOIN timber_dimensions td ON td.id = tc.dimension_id
      LEFT JOIN raw_timber_stock_lots l
        ON l.species_id = tc.species_id AND l.dimension_id = tc.dimension_id AND l.status = 'AVAILABLE'
      WHERE tc.is_active = 1
      GROUP BY tc.species_id, tc.dimension_id
      HAVING linear_ft < 100
      ORDER BY linear_ft ASC
      LIMIT 8
    `)
    .all();

  const recentMovements = db
    .prepare(`
      SELECT m.*, ts.name AS species_name, td.label AS dimension_label
      FROM inventory_movements m
      JOIN timber_species ts ON ts.id = m.species_id
      JOIN timber_dimensions td ON td.id = m.dimension_id
      ORDER BY m.id DESC
      LIMIT 12
    `)
    .all();

  const activeBatches = db
    .prepare(`
      SELECT pb.*, p.name AS product_name
      FROM production_batches pb
      JOIN product_catalogue p ON p.id = pb.product_id
      WHERE pb.status IN ('PLANNED', 'IN_PROGRESS')
      ORDER BY pb.id DESC
    `)
    .all();

  return {
    today,
    monthStart,
    rawInventory: {
      totalPieces: Number(rawValuation.total_pieces ?? 0),
      totalLinearFt: round2(Number(rawValuation.total_linear_ft ?? 0)),
      totalValueKes: round2(Number(rawValuation.total_value_kes ?? 0)),
    },
    offcuts: {
      reusablePieces: Number(offcutValuation.reusable_pieces ?? 0),
      reusableFeet: round2(Number(offcutValuation.reusable_feet ?? 0)),
      reusableValueKes: round2(Number(offcutValuation.reusable_value_kes ?? 0)),
      pendingPieces: Number(offcutValuation.pending_pieces ?? 0),
    },
    finishedGoods: {
      totalUnits: Number(fgValuation.total_units ?? 0),
      totalValueKes: round2(Number(fgValuation.total_value_kes ?? 0)),
    },
    monthlyPerformance: {
      rawTimberRevenueKes: round2(Number(rawSalesMonth.revenue_kes ?? 0)),
      rawTimberProfitKes: round2(Number(rawSalesMonth.profit_kes ?? 0)),
      rawTimberSalesCount: Number(rawSalesMonth.count ?? 0),
      productRevenueKes: round2(Number(prodSalesMonth.revenue_kes ?? 0)),
      productProfitKes: round2(Number(prodSalesMonth.profit_kes ?? 0)),
      productSalesCount: Number(prodSalesMonth.count ?? 0),
    },
    balances: {
      customerReceivablesKes: round2(Number(balances.customer_receivables_kes ?? 0)),
      supplierPayablesKes: round2(Number(balances.supplier_payables_kes ?? 0)),
    },
    lowStockCategories,
    recentMovements,
    activeBatches,
  };
}

export function getFinancialReport(
  db: DatabaseSync,
  params: { period?: string; startDate?: string; endDate?: string }
) {
  const { start, end } = resolvePeriodRange(params.period || 'monthly', params.startDate, params.endDate);

  // A. Direct Raw Timber Sales
  const rawSales = db
    .prepare(`
      SELECT
        COALESCE(SUM(total_kes), 0) AS revenue_kes,
        COALESCE(SUM(total_cogs_kes), 0) AS cogs_kes,
        COALESCE(SUM(gross_profit_kes), 0) AS gross_profit_kes,
        COALESCE(SUM(paid_kes), 0) AS collected_kes,
        COUNT(*) AS tx_count
      FROM timber_sales
      WHERE sale_date >= ? AND sale_date <= ?
    `)
    .get(start, end) as Record<string, number>;

  // B. Manufactured Product Sales
  const prodSales = db
    .prepare(`
      SELECT
        COALESCE(SUM(total_kes), 0) AS revenue_kes,
        COALESCE(SUM(total_cogs_kes), 0) AS cogs_kes,
        COALESCE(SUM(gross_profit_kes), 0) AS gross_profit_kes,
        COALESCE(SUM(paid_kes), 0) AS collected_kes,
        COUNT(*) AS tx_count
      FROM product_sales
      WHERE sale_date >= ? AND sale_date <= ?
    `)
    .get(start, end) as Record<string, number>;

  // C. Timber Purchasing Costs (recorded as inventory asset inflows on confirmed purchases)
  const purchases = db
    .prepare(`
      SELECT
        COALESCE(SUM(total_kes), 0) AS total_purchased_kes,
        COALESCE(SUM(transport_cost_kes + other_expenses_kes), 0) AS transport_and_charges_kes,
        COALESCE(SUM(paid_kes), 0) AS paid_kes,
        COUNT(*) AS tx_count
      FROM purchase_transactions
      WHERE status = 'CONFIRMED' AND purchase_date >= ? AND purchase_date <= ?
    `)
    .get(start, end) as Record<string, number>;

  // D & E. Manufacturing Material Consumption & Labour/Expenses
  const manufacturing = db
    .prepare(`
      SELECT
        COALESCE(SUM(gross_timber_issued_kes), 0) AS gross_timber_issued_kes,
        COALESCE(SUM(actual_timber_cost_kes), 0) AS net_timber_consumed_kes,
        COALESCE(SUM(other_materials_cost_kes), 0) AS other_materials_kes,
        COALESCE(SUM(labour_cost_kes), 0) AS labour_cost_kes,
        COALESCE(SUM(other_expenses_kes), 0) AS other_expenses_kes,
        COALESCE(SUM(offcut_recovered_value_kes), 0) AS offcut_recovered_kes,
        COALESCE(SUM(total_production_cost_kes), 0) AS total_production_cost_kes,
        COALESCE(SUM(quantity_completed), 0) AS units_completed,
        COUNT(*) AS batch_count
      FROM production_batches
      WHERE status = 'COMPLETED' AND production_date >= ? AND production_date <= ?
    `)
    .get(start, end) as Record<string, number>;

  // F. Wastage Costs (in period)
  const wastage = db
    .prepare(`
      SELECT
        COALESCE(SUM(total_cost_kes), 0) AS total_wastage_kes,
        COALESCE(SUM(total_linear_ft), 0) AS total_wastage_ft,
        COALESCE(SUM(pieces), 0) AS total_wastage_pieces
      FROM wastage_records
      WHERE substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?
    `)
    .get(start, end) as Record<string, number>;

  // Other recorded operating expenses
  const operatingExpenses = db
    .prepare(`
      SELECT COALESCE(SUM(amount_kes), 0) AS total_kes
      FROM expenses
      WHERE expense_date >= ? AND expense_date <= ?
    `)
    .get(start, end) as { total_kes: number };

  // G. Current Inventory Valuation (Raw Timber + Reusable Offcuts + Pending Offcuts + Finished Goods)
  const rawVal = db
    .prepare(`
      SELECT
        COALESCE(SUM(remaining_pieces), 0) AS pieces,
        COALESCE(SUM(remaining_pieces * remaining_length_ft), 0) AS linear_ft,
        COALESCE(SUM(remaining_pieces * remaining_length_ft * cost_per_ft_kes), 0) AS value_kes
      FROM raw_timber_stock_lots WHERE status = 'AVAILABLE'
    `)
    .get() as Record<string, number>;

  const offcutVal = db
    .prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN status = 'REUSABLE' THEN remaining_pieces * length_ft * cost_per_ft_kes ELSE 0 END), 0) AS reusable_value_kes,
        COALESCE(SUM(CASE WHEN status = 'REUSABLE' THEN remaining_pieces * length_ft ELSE 0 END), 0) AS reusable_ft,
        COALESCE(SUM(CASE WHEN status = 'PENDING_ASSESSMENT' THEN remaining_pieces * length_ft * cost_per_ft_kes ELSE 0 END), 0) AS pending_value_kes
      FROM offcut_inventory
    `)
    .get() as Record<string, number>;

  const fgVal = db
    .prepare(`
      SELECT
        COALESCE(SUM(quantity_remaining), 0) AS units,
        COALESCE(SUM(quantity_remaining * unit_production_cost_kes), 0) AS value_kes
      FROM finished_goods_inventory
    `)
    .get() as Record<string, number>;

  // Revenue by Timber Species
  const revenueBySpecies = db
    .prepare(`
      SELECT
        sp.name AS species_name,
        COALESCE(SUM(tsl.total_linear_ft), 0) AS linear_ft_sold,
        COALESCE(SUM(tsl.line_total_kes), 0) AS revenue_kes,
        COALESCE(SUM(tsl.cogs_kes), 0) AS cogs_kes,
        COALESCE(SUM(tsl.line_total_kes - tsl.cogs_kes), 0) AS profit_kes
      FROM timber_sale_lines tsl
      JOIN timber_sales ts ON ts.id = tsl.sale_id
      JOIN timber_species sp ON sp.id = tsl.species_id
      WHERE ts.sale_date >= ? AND ts.sale_date <= ?
      GROUP BY sp.id
      ORDER BY revenue_kes DESC
    `)
    .all(start, end);

  // Revenue by Timber Dimension
  const revenueByDimension = db
    .prepare(`
      SELECT
        td.label AS dimension_label,
        COALESCE(SUM(tsl.total_linear_ft), 0) AS linear_ft_sold,
        COALESCE(SUM(tsl.line_total_kes), 0) AS revenue_kes,
        COALESCE(SUM(tsl.cogs_kes), 0) AS cogs_kes,
        COALESCE(SUM(tsl.line_total_kes - tsl.cogs_kes), 0) AS profit_kes
      FROM timber_sale_lines tsl
      JOIN timber_sales ts ON ts.id = tsl.sale_id
      JOIN timber_dimensions td ON td.id = tsl.dimension_id
      WHERE ts.sale_date >= ? AND ts.sale_date <= ?
      GROUP BY td.id
      ORDER BY revenue_kes DESC
    `)
    .all(start, end);

  // Revenue & Profitability by Manufactured Product
  const productProfitability = db
    .prepare(`
      SELECT
        p.id AS product_id,
        p.product_code,
        p.name AS product_name,
        COALESCE(SUM(psl.quantity), 0) AS units_sold,
        COALESCE(SUM(psl.line_total_kes), 0) AS revenue_kes,
        COALESCE(SUM(psl.cogs_kes), 0) AS cogs_kes,
        COALESCE(SUM(psl.gross_profit_kes), 0) AS gross_profit_kes
      FROM product_catalogue p
      LEFT JOIN product_sale_lines psl ON psl.product_id = p.id
      LEFT JOIN product_sales ps ON ps.id = psl.sale_id AND ps.sale_date >= ? AND ps.sale_date <= ?
      WHERE ps.id IS NOT NULL
      GROUP BY p.id
      ORDER BY revenue_kes DESC
    `)
    .all(start, end);

  // Production Costs & Timber Consumption by Product
  const manufacturingByProduct = db
    .prepare(`
      SELECT
        p.name AS product_name,
        p.product_code,
        COUNT(pb.id) AS batch_count,
        COALESCE(SUM(pb.quantity_completed), 0) AS units_manufactured,
        COALESCE(SUM(pb.actual_timber_cost_kes), 0) AS timber_cost_kes,
        COALESCE(SUM(pb.labour_cost_kes + pb.other_expenses_kes + pb.other_materials_cost_kes), 0) AS conversion_cost_kes,
        COALESCE(SUM(pb.total_production_cost_kes), 0) AS total_cost_kes,
        COALESCE(SUM(pb.wastage_cost_kes), 0) AS wastage_cost_kes
      FROM production_batches pb
      JOIN product_catalogue p ON p.id = pb.product_id
      WHERE pb.status = 'COMPLETED' AND pb.production_date >= ? AND pb.production_date <= ?
      GROUP BY p.id
      ORDER BY total_cost_kes DESC
    `)
    .all(start, end);

  const timberConsumptionByProduct = db
    .prepare(`
      SELECT
        p.name AS product_name,
        sp.name AS species_name,
        td.label AS dimension_label,
        COALESCE(SUM(pmc.actual_linear_ft), 0) AS linear_ft_issued,
        COALESCE(SUM(pmc.total_cost_kes), 0) AS gross_cost_kes
      FROM production_material_consumption pmc
      JOIN production_batches pb ON pb.id = pmc.batch_id
      JOIN product_catalogue p ON p.id = pb.product_id
      LEFT JOIN timber_species sp ON sp.id = pmc.species_id
      LEFT JOIN timber_dimensions td ON td.id = pmc.dimension_id
      WHERE pb.status = 'COMPLETED' AND pb.production_date >= ? AND pb.production_date <= ?
      GROUP BY p.id, pmc.species_id, pmc.dimension_id
      ORDER BY linear_ft_issued DESC
    `)
    .all(start, end);

  // Payment Summaries
  const paymentSummaries = db
    .prepare(`
      SELECT
        direction,
        payment_method,
        COUNT(*) AS tx_count,
        COALESCE(SUM(amount_kes), 0) AS total_kes
      FROM payments
      WHERE payment_date >= ? AND payment_date <= ?
      GROUP BY direction, payment_method
      ORDER BY direction ASC, total_kes DESC
    `)
    .all(start, end);

  const supplierBalances = db
    .prepare('SELECT id, name, phone, balance_kes FROM suppliers WHERE balance_kes != 0 ORDER BY balance_kes DESC')
    .all();

  const customerBalances = db
    .prepare('SELECT id, name, phone, credit_limit_kes, balance_kes FROM customers WHERE balance_kes != 0 ORDER BY balance_kes DESC')
    .all();

  const rawRev = round2(Number(rawSales.revenue_kes ?? 0));
  const rawCogs = round2(Number(rawSales.cogs_kes ?? 0));
  const rawGross = round2(Number(rawSales.gross_profit_kes ?? 0));

  const prodRev = round2(Number(prodSales.revenue_kes ?? 0));
  const prodCogs = round2(Number(prodSales.cogs_kes ?? 0));
  const prodGross = round2(Number(prodSales.gross_profit_kes ?? 0));

  const combinedRevenue = round2(rawRev + prodRev);
  const combinedCogs = round2(rawCogs + prodCogs);
  const combinedGrossProfit = round2(rawGross + prodGross);
  const totalWastage = round2(Number(wastage.total_wastage_kes ?? 0));
  const totalOpEx = round2(Number(operatingExpenses.total_kes ?? 0));
  const netProfit = round2(combinedGrossProfit - totalWastage - totalOpEx);

  return {
    period: params.period || 'monthly',
    dateRange: { start, end },
    sections: {
      A_directRawTimberSales: {
        revenueKes: rawRev,
        cogsKes: rawCogs,
        grossProfitKes: rawGross,
        collectedKes: round2(Number(rawSales.collected_kes ?? 0)),
        txCount: Number(rawSales.tx_count ?? 0),
      },
      B_manufacturedProductSales: {
        revenueKes: prodRev,
        cogsKes: prodCogs,
        grossProfitKes: prodGross,
        collectedKes: round2(Number(prodSales.collected_kes ?? 0)),
        txCount: Number(prodSales.tx_count ?? 0),
      },
      C_timberPurchasingAssetInflow: {
        totalPurchasedKes: round2(Number(purchases.total_purchased_kes ?? 0)),
        transportAndChargesKes: round2(Number(purchases.transport_and_charges_kes ?? 0)),
        paidKes: round2(Number(purchases.paid_kes ?? 0)),
        txCount: Number(purchases.tx_count ?? 0),
      },
      D_manufacturingMaterialConsumption: {
        grossTimberIssuedKes: round2(Number(manufacturing.gross_timber_issued_kes ?? 0)),
        netTimberConsumedKes: round2(Number(manufacturing.net_timber_consumed_kes ?? 0)),
        otherMaterialsKes: round2(Number(manufacturing.other_materials_kes ?? 0)),
        offcutRecoveredKes: round2(Number(manufacturing.offcut_recovered_kes ?? 0)),
      },
      E_productionLabourAndExpenses: {
        labourCostKes: round2(Number(manufacturing.labour_cost_kes ?? 0)),
        otherExpensesKes: round2(Number(manufacturing.other_expenses_kes ?? 0)),
        totalProductionCostKes: round2(Number(manufacturing.total_production_cost_kes ?? 0)),
        unitsCompleted: Number(manufacturing.units_completed ?? 0),
        batchCount: Number(manufacturing.batch_count ?? 0),
      },
      F_wastageCosts: {
        totalWastageKes: totalWastage,
        totalWastageFt: round2(Number(wastage.total_wastage_ft ?? 0)),
        totalWastagePieces: Number(wastage.total_wastage_pieces ?? 0),
      },
      G_inventoryValuation: {
        rawTimberPieces: Number(rawVal.pieces ?? 0),
        rawTimberFt: round2(Number(rawVal.linear_ft ?? 0)),
        rawTimberValueKes: round2(Number(rawVal.value_kes ?? 0)),
        reusableOffcutFt: round2(Number(offcutVal.reusable_ft ?? 0)),
        reusableOffcutValueKes: round2(Number(offcutVal.reusable_value_kes ?? 0)),
        pendingOffcutValueKes: round2(Number(offcutVal.pending_value_kes ?? 0)),
        finishedGoodsUnits: Number(fgVal.units ?? 0),
        finishedGoodsValueKes: round2(Number(fgVal.value_kes ?? 0)),
        totalInventoryAssetKes: round2(
          Number(rawVal.value_kes ?? 0) + Number(offcutVal.reusable_value_kes ?? 0) + Number(fgVal.value_kes ?? 0)
        ),
      },
      H_profitabilitySummary: {
        combinedRevenueKes: combinedRevenue,
        combinedCogsKes: combinedCogs,
        combinedGrossProfitKes: combinedGrossProfit,
        wastageWriteOffsKes: totalWastage,
        operatingExpensesKes: totalOpEx,
        netProfitKes: netProfit,
        grossMarginPct: combinedRevenue > 0 ? round2((combinedGrossProfit / combinedRevenue) * 100) : 0,
        netMarginPct: combinedRevenue > 0 ? round2((netProfit / combinedRevenue) * 100) : 0,
      },
    },
    breakdowns: {
      revenueBySpecies,
      revenueByDimension,
      productProfitability,
      manufacturingByProduct,
      timberConsumptionByProduct,
      paymentSummaries,
      supplierBalances,
      customerBalances,
    },
  };
}

export function queryMovementLedger(
  db: DatabaseSync,
  filters: {
    movementType?: string;
    speciesId?: number;
    dimensionId?: number;
    startDate?: string;
    endDate?: string;
    search?: string;
    limit?: number;
  }
) {
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];

  if (filters.movementType && filters.movementType !== 'ALL') {
    where.push('m.movement_type = ?');
    params.push(filters.movementType);
  }
  if (filters.speciesId) {
    where.push('m.species_id = ?');
    params.push(filters.speciesId);
  }
  if (filters.dimensionId) {
    where.push('m.dimension_id = ?');
    params.push(filters.dimensionId);
  }
  if (filters.startDate) {
    where.push('substr(m.created_at, 1, 10) >= ?');
    params.push(filters.startDate);
  }
  if (filters.endDate) {
    where.push('substr(m.created_at, 1, 10) <= ?');
    params.push(filters.endDate);
  }
  if (filters.search && filters.search.trim()) {
    const q = `%${filters.search.trim()}%`;
    where.push('(m.reference_no LIKE ? OR m.movement_no LIKE ? OR m.notes LIKE ?)');
    params.push(q, q, q);
  }

  const limit = Math.min(500, Math.max(10, Number(filters.limit ?? 200)));

  return db
    .prepare(`
      SELECT
        m.*,
        ts.name AS species_name,
        td.label AS dimension_label,
        u.username AS user_name
      FROM inventory_movements m
      JOIN timber_species ts ON ts.id = m.species_id
      JOIN timber_dimensions td ON td.id = m.dimension_id
      LEFT JOIN users u ON u.id = m.user_id
      WHERE ${where.join(' AND ')}
      ORDER BY m.id DESC
      LIMIT ?
    `)
    .all(...params, limit);
}

export function listAuditLogs(db: DatabaseSync, limit = 150) {
  return db
    .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?')
    .all(Math.min(500, Math.max(10, limit)));
}
