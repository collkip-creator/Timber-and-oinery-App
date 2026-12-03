import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { nowNairobiISO, todayNairobi, round2, round4 } from '../utils/time.ts';

let activeDb: DatabaseSync | null = null;
let activeDbPath: string = '';

export function resolveDbPath(customPath?: string): string {
  if (customPath) return customPath;
  if (process.env.DB_PATH && process.env.DB_PATH.trim() !== '') {
    return path.resolve(process.env.DB_PATH.trim());
  }
  if (process.env.DATA_DIR && process.env.DATA_DIR.trim() !== '') {
    return path.resolve(process.env.DATA_DIR.trim(), 'timber_erp.db');
  }
  return path.resolve(process.cwd(), 'data', 'timber_erp.db');
}

export function openDatabase(customPath?: string): DatabaseSync {
  const dbPath = resolveDbPath(customPath);
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  initSchema(db);
  seedInitialData(db);
  return db;
}

export function getDb(): DatabaseSync {
  if (!activeDb) {
    activeDbPath = resolveDbPath();
    activeDb = openDatabase(activeDbPath);
  }
  return activeDb;
}

export function getActiveDbPath(): string {
  if (!activeDbPath) {
    activeDbPath = resolveDbPath();
  }
  return activeDbPath;
}

export function resetActiveDb(newPath?: string): DatabaseSync {
  if (activeDb) {
    try {
      activeDb.close();
    } catch {
      // ignore close errors during swap
    }
    activeDb = null;
  }
  activeDbPath = resolveDbPath(newPath);
  activeDb = openDatabase(activeDbPath);
  return activeDb;
}

export function runTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // already rolled back
    }
    throw err;
  }
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS permissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS role_permissions (
      role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
      permission_code TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
      PRIMARY KEY (role_id, permission_code)
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      role_id INTEGER NOT NULL REFERENCES roles(id),
      password_hash TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      contact_person TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      kra_pin TEXT NOT NULL DEFAULT '',
      balance_kes REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      kra_pin TEXT NOT NULL DEFAULT '',
      credit_limit_kes REAL NOT NULL DEFAULT 0,
      balance_kes REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS timber_species (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL UNIQUE,
      origin TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS timber_dimensions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL UNIQUE,
      width_in REAL NOT NULL CHECK (width_in > 0),
      thickness_in REAL NOT NULL CHECK (thickness_in > 0),
      alt_description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS timber_catalogue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      species_id INTEGER NOT NULL REFERENCES timber_species(id),
      dimension_id INTEGER NOT NULL REFERENCES timber_dimensions(id),
      default_length_ft REAL NOT NULL DEFAULT 12 CHECK (default_length_ft > 0),
      unit_of_measure TEXT NOT NULL DEFAULT 'Linear Foot',
      default_purchase_cost_per_ft REAL NOT NULL DEFAULT 0 CHECK (default_purchase_cost_per_ft >= 0),
      default_selling_price_per_ft REAL NOT NULL DEFAULT 0 CHECK (default_selling_price_per_ft >= 0),
      min_selling_price_per_ft REAL NOT NULL DEFAULT 0 CHECK (min_selling_price_per_ft >= 0),
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (species_id, dimension_id, default_length_ft)
    );

    CREATE TABLE IF NOT EXISTS purchase_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference_no TEXT NOT NULL UNIQUE,
      invoice_no TEXT NOT NULL DEFAULT '',
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
      purchase_date TEXT NOT NULL,
      subtotal_kes REAL NOT NULL DEFAULT 0,
      transport_cost_kes REAL NOT NULL DEFAULT 0,
      other_expenses_kes REAL NOT NULL DEFAULT 0,
      discount_kes REAL NOT NULL DEFAULT 0,
      total_kes REAL NOT NULL DEFAULT 0,
      paid_kes REAL NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('PAID', 'PARTIAL', 'UNPAID')),
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'CONFIRMED', 'CANCELLED')),
      remarks TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      confirmed_by INTEGER REFERENCES users(id),
      confirmed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS purchase_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_id INTEGER NOT NULL REFERENCES purchase_transactions(id) ON DELETE CASCADE,
      species_id INTEGER NOT NULL REFERENCES timber_species(id),
      dimension_id INTEGER NOT NULL REFERENCES timber_dimensions(id),
      length_ft REAL NOT NULL CHECK (length_ft > 0),
      pieces INTEGER NOT NULL CHECK (pieces > 0),
      total_linear_ft REAL NOT NULL CHECK (total_linear_ft > 0),
      unit_cost_per_ft REAL NOT NULL CHECK (unit_cost_per_ft >= 0),
      line_subtotal_kes REAL NOT NULL CHECK (line_subtotal_kes >= 0),
      allocated_extra_cost_kes REAL NOT NULL DEFAULT 0,
      effective_cost_per_ft REAL NOT NULL CHECK (effective_cost_per_ft >= 0),
      tracking_mode TEXT NOT NULL DEFAULT 'LOT' CHECK (tracking_mode IN ('LOT', 'PIECE')),
      storage_location TEXT NOT NULL DEFAULT 'Main Shed'
    );

    CREATE TABLE IF NOT EXISTS raw_timber_stock_lots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lot_code TEXT NOT NULL UNIQUE,
      purchase_id INTEGER REFERENCES purchase_transactions(id),
      purchase_line_id INTEGER REFERENCES purchase_lines(id),
      species_id INTEGER NOT NULL REFERENCES timber_species(id),
      dimension_id INTEGER NOT NULL REFERENCES timber_dimensions(id),
      original_length_ft REAL NOT NULL CHECK (original_length_ft > 0),
      remaining_length_ft REAL NOT NULL CHECK (remaining_length_ft >= 0),
      original_pieces INTEGER NOT NULL CHECK (original_pieces > 0),
      remaining_pieces INTEGER NOT NULL CHECK (remaining_pieces >= 0),
      cost_per_ft_kes REAL NOT NULL CHECK (cost_per_ft_kes >= 0),
      received_date TEXT NOT NULL,
      storage_location TEXT NOT NULL DEFAULT 'Main Shed',
      tracking_mode TEXT NOT NULL DEFAULT 'LOT' CHECK (tracking_mode IN ('LOT', 'PIECE')),
      status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'DEPLETED')),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS timber_pieces (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lot_id INTEGER NOT NULL REFERENCES raw_timber_stock_lots(id) ON DELETE CASCADE,
      piece_code TEXT NOT NULL UNIQUE,
      species_id INTEGER NOT NULL REFERENCES timber_species(id),
      dimension_id INTEGER NOT NULL REFERENCES timber_dimensions(id),
      original_length_ft REAL NOT NULL CHECK (original_length_ft > 0),
      remaining_length_ft REAL NOT NULL CHECK (remaining_length_ft >= 0),
      cost_per_ft_kes REAL NOT NULL CHECK (cost_per_ft_kes >= 0),
      status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'CONSUMED', 'SOLD', 'WASTED')),
      storage_location TEXT NOT NULL DEFAULT 'Main Shed',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS timber_sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_no TEXT NOT NULL UNIQUE,
      customer_id INTEGER REFERENCES customers(id),
      customer_name_snapshot TEXT NOT NULL DEFAULT 'Walk-In Customer',
      sale_date TEXT NOT NULL,
      subtotal_kes REAL NOT NULL DEFAULT 0,
      discount_kes REAL NOT NULL DEFAULT 0,
      total_kes REAL NOT NULL DEFAULT 0,
      paid_kes REAL NOT NULL DEFAULT 0,
      balance_due_kes REAL NOT NULL DEFAULT 0,
      total_cogs_kes REAL NOT NULL DEFAULT 0,
      gross_profit_kes REAL NOT NULL DEFAULT 0,
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      payment_status TEXT NOT NULL DEFAULT 'PAID' CHECK (payment_status IN ('PAID', 'PARTIAL', 'CREDIT')),
      costing_method_used TEXT NOT NULL DEFAULT 'FIFO',
      price_override_reason TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS timber_sale_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES timber_sales(id) ON DELETE CASCADE,
      source_type TEXT NOT NULL DEFAULT 'RAW_LOT' CHECK (source_type IN ('RAW_LOT', 'OFFCUT')),
      lot_id INTEGER REFERENCES raw_timber_stock_lots(id),
      offcut_id INTEGER,
      species_id INTEGER NOT NULL REFERENCES timber_species(id),
      dimension_id INTEGER NOT NULL REFERENCES timber_dimensions(id),
      stock_length_ft REAL NOT NULL CHECK (stock_length_ft > 0),
      length_sold_ft REAL NOT NULL CHECK (length_sold_ft > 0),
      pieces INTEGER NOT NULL CHECK (pieces > 0),
      total_linear_ft REAL NOT NULL CHECK (total_linear_ft > 0),
      unit_price_per_ft REAL NOT NULL CHECK (unit_price_per_ft >= 0),
      catalog_price_per_ft REAL NOT NULL DEFAULT 0,
      line_total_kes REAL NOT NULL CHECK (line_total_kes >= 0),
      cost_per_ft_kes REAL NOT NULL CHECK (cost_per_ft_kes >= 0),
      cogs_kes REAL NOT NULL CHECK (cogs_kes >= 0),
      remainder_length_ft REAL NOT NULL DEFAULT 0,
      remainder_disposition TEXT NOT NULL DEFAULT 'NONE' CHECK (remainder_disposition IN ('NONE', 'OFFCUT', 'WASTAGE', 'PENDING'))
    );

    CREATE TABLE IF NOT EXISTS offcut_inventory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      offcut_code TEXT NOT NULL UNIQUE,
      species_id INTEGER NOT NULL REFERENCES timber_species(id),
      dimension_id INTEGER NOT NULL REFERENCES timber_dimensions(id),
      length_ft REAL NOT NULL CHECK (length_ft > 0),
      original_pieces INTEGER NOT NULL CHECK (original_pieces > 0),
      remaining_pieces INTEGER NOT NULL CHECK (remaining_pieces >= 0),
      cost_per_ft_kes REAL NOT NULL CHECK (cost_per_ft_kes >= 0),
      source_type TEXT NOT NULL CHECK (source_type IN ('SALE_CUT', 'MANUFACTURING', 'MANUAL')),
      source_reference TEXT NOT NULL DEFAULT '',
      lot_id INTEGER REFERENCES raw_timber_stock_lots(id),
      status TEXT NOT NULL DEFAULT 'REUSABLE' CHECK (status IN ('REUSABLE', 'PENDING_ASSESSMENT', 'WASTAGE', 'CONSUMED', 'SOLD')),
      storage_location TEXT NOT NULL DEFAULT 'Offcut Rack A',
      remarks TEXT NOT NULL DEFAULT '',
      assessed_by INTEGER REFERENCES users(id),
      assessed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wastage_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wastage_code TEXT NOT NULL UNIQUE,
      species_id INTEGER NOT NULL REFERENCES timber_species(id),
      dimension_id INTEGER NOT NULL REFERENCES timber_dimensions(id),
      length_ft REAL NOT NULL CHECK (length_ft > 0),
      pieces INTEGER NOT NULL CHECK (pieces > 0),
      total_linear_ft REAL NOT NULL CHECK (total_linear_ft > 0),
      cost_per_ft_kes REAL NOT NULL CHECK (cost_per_ft_kes >= 0),
      total_cost_kes REAL NOT NULL CHECK (total_cost_kes >= 0),
      source_type TEXT NOT NULL CHECK (source_type IN ('SALE_CUT', 'MANUFACTURING', 'OFFCUT_DISCARD', 'ADJUSTMENT')),
      source_reference TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      recorded_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS product_catalogue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Joinery',
      description TEXT NOT NULL DEFAULT '',
      default_selling_price_kes REAL NOT NULL DEFAULT 0 CHECK (default_selling_price_kes >= 0),
      production_instructions TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bom_headers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES product_catalogue(id) ON DELETE CASCADE,
      version INTEGER NOT NULL DEFAULT 1,
      name TEXT NOT NULL,
      standard_labour_cost_kes REAL NOT NULL DEFAULT 0 CHECK (standard_labour_cost_kes >= 0),
      standard_overhead_kes REAL NOT NULL DEFAULT 0 CHECK (standard_overhead_kes >= 0),
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bom_components (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bom_id INTEGER NOT NULL REFERENCES bom_headers(id) ON DELETE CASCADE,
      component_type TEXT NOT NULL CHECK (component_type IN ('TIMBER', 'ACCESSORY')),
      species_id INTEGER REFERENCES timber_species(id),
      dimension_id INTEGER REFERENCES timber_dimensions(id),
      cut_length_ft REAL NOT NULL DEFAULT 0,
      pieces_per_unit REAL NOT NULL DEFAULT 1,
      total_linear_ft_per_unit REAL NOT NULL DEFAULT 0,
      material_name TEXT NOT NULL DEFAULT '',
      unit_label TEXT NOT NULL DEFAULT 'pcs',
      quantity_per_unit REAL NOT NULL DEFAULT 1,
      estimated_unit_cost_kes REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS production_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_no TEXT NOT NULL UNIQUE,
      product_id INTEGER NOT NULL REFERENCES product_catalogue(id),
      bom_id INTEGER NOT NULL REFERENCES bom_headers(id),
      bom_snapshot_json TEXT NOT NULL,
      quantity_planned INTEGER NOT NULL CHECK (quantity_planned > 0),
      quantity_completed INTEGER NOT NULL DEFAULT 0,
      production_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'IN_PROGRESS' CHECK (status IN ('PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
      planned_timber_cost_kes REAL NOT NULL DEFAULT 0,
      gross_timber_issued_kes REAL NOT NULL DEFAULT 0,
      actual_timber_cost_kes REAL NOT NULL DEFAULT 0,
      other_materials_cost_kes REAL NOT NULL DEFAULT 0,
      labour_cost_kes REAL NOT NULL DEFAULT 0,
      other_expenses_kes REAL NOT NULL DEFAULT 0,
      offcut_recovered_value_kes REAL NOT NULL DEFAULT 0,
      wastage_cost_kes REAL NOT NULL DEFAULT 0,
      total_production_cost_kes REAL NOT NULL DEFAULT 0,
      unit_production_cost_kes REAL NOT NULL DEFAULT 0,
      shortage_override_reason TEXT NOT NULL DEFAULT '',
      shortage_approved_by INTEGER REFERENCES users(id),
      responsible_employee TEXT NOT NULL DEFAULT '',
      storage_location TEXT NOT NULL DEFAULT 'Finished Showroom',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      completed_by INTEGER REFERENCES users(id),
      completed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS production_material_consumption (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL REFERENCES production_batches(id) ON DELETE CASCADE,
      consumption_type TEXT NOT NULL CHECK (consumption_type IN ('RAW_LOT', 'OFFCUT', 'ACCESSORY')),
      lot_id INTEGER REFERENCES raw_timber_stock_lots(id),
      offcut_id INTEGER REFERENCES offcut_inventory(id),
      species_id INTEGER REFERENCES timber_species(id),
      dimension_id INTEGER REFERENCES timber_dimensions(id),
      material_name TEXT NOT NULL DEFAULT '',
      planned_linear_ft REAL NOT NULL DEFAULT 0,
      actual_linear_ft REAL NOT NULL DEFAULT 0,
      pieces_used INTEGER NOT NULL DEFAULT 0,
      cut_length_ft REAL NOT NULL DEFAULT 0,
      unit_cost_kes REAL NOT NULL DEFAULT 0,
      total_cost_kes REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS finished_goods_inventory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES product_catalogue(id),
      batch_id INTEGER NOT NULL REFERENCES production_batches(id),
      batch_no TEXT NOT NULL,
      quantity_manufactured INTEGER NOT NULL CHECK (quantity_manufactured > 0),
      quantity_sold INTEGER NOT NULL DEFAULT 0 CHECK (quantity_sold >= 0),
      quantity_remaining INTEGER NOT NULL CHECK (quantity_remaining >= 0),
      unit_production_cost_kes REAL NOT NULL CHECK (unit_production_cost_kes >= 0),
      storage_location TEXT NOT NULL DEFAULT 'Finished Showroom',
      manufactured_date TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS product_sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_no TEXT NOT NULL UNIQUE,
      customer_id INTEGER REFERENCES customers(id),
      customer_name_snapshot TEXT NOT NULL DEFAULT 'Walk-In Customer',
      sale_date TEXT NOT NULL,
      subtotal_kes REAL NOT NULL DEFAULT 0,
      discount_kes REAL NOT NULL DEFAULT 0,
      total_kes REAL NOT NULL DEFAULT 0,
      paid_kes REAL NOT NULL DEFAULT 0,
      balance_due_kes REAL NOT NULL DEFAULT 0,
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      payment_status TEXT NOT NULL DEFAULT 'PAID' CHECK (payment_status IN ('PAID', 'PARTIAL', 'CREDIT')),
      total_cogs_kes REAL NOT NULL DEFAULT 0,
      gross_profit_kes REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS product_sale_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES product_sales(id) ON DELETE CASCADE,
      finished_goods_id INTEGER NOT NULL REFERENCES finished_goods_inventory(id),
      product_id INTEGER NOT NULL REFERENCES product_catalogue(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_selling_price_kes REAL NOT NULL CHECK (unit_selling_price_kes >= 0),
      line_total_kes REAL NOT NULL CHECK (line_total_kes >= 0),
      unit_cost_kes REAL NOT NULL CHECK (unit_cost_kes >= 0),
      cogs_kes REAL NOT NULL CHECK (cogs_kes >= 0),
      gross_profit_kes REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_no TEXT NOT NULL UNIQUE,
      direction TEXT NOT NULL CHECK (direction IN ('INBOUND_CUSTOMER', 'OUTBOUND_SUPPLIER')),
      party_type TEXT NOT NULL CHECK (party_type IN ('CUSTOMER', 'SUPPLIER')),
      party_id INTEGER NOT NULL,
      reference_type TEXT NOT NULL,
      reference_id INTEGER,
      amount_kes REAL NOT NULL CHECK (amount_kes > 0),
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      payment_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      recorded_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expense_no TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      amount_kes REAL NOT NULL CHECK (amount_kes >= 0),
      expense_date TEXT NOT NULL,
      reference_type TEXT NOT NULL DEFAULT '',
      reference_id INTEGER,
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      recorded_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      movement_no TEXT NOT NULL UNIQUE,
      movement_type TEXT NOT NULL CHECK (movement_type IN (
        'PURCHASE_RECEIVED',
        'DIRECT_TIMBER_SALE',
        'TIMBER_ISSUED_TO_PRODUCTION',
        'OFFCUT_RETURNED_TO_INVENTORY',
        'OFFCUT_CONSUMED',
        'TIMBER_WASTAGE',
        'STOCK_ADJUSTMENT',
        'CUSTOMER_RETURN',
        'SUPPLIER_RETURN',
        'STOCK_TRANSFER'
      )),
      species_id INTEGER NOT NULL REFERENCES timber_species(id),
      dimension_id INTEGER NOT NULL REFERENCES timber_dimensions(id),
      lot_id INTEGER REFERENCES raw_timber_stock_lots(id),
      offcut_id INTEGER REFERENCES offcut_inventory(id),
      original_length_ft REAL NOT NULL DEFAULT 0,
      remaining_length_ft REAL NOT NULL DEFAULT 0,
      pieces_delta INTEGER NOT NULL DEFAULT 0,
      linear_ft_delta REAL NOT NULL DEFAULT 0,
      cost_per_ft_kes REAL NOT NULL DEFAULT 0,
      total_value_kes REAL NOT NULL DEFAULT 0,
      previous_pieces INTEGER NOT NULL DEFAULT 0,
      resulting_pieces INTEGER NOT NULL DEFAULT 0,
      previous_linear_ft REAL NOT NULL DEFAULT 0,
      resulting_linear_ft REAL NOT NULL DEFAULT 0,
      reference_type TEXT NOT NULL DEFAULT '',
      reference_no TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      user_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      username TEXT NOT NULL DEFAULT 'system',
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS timber_conversions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversion_no TEXT NOT NULL UNIQUE,
      species_id INTEGER NOT NULL REFERENCES timber_species(id),
      source_lot_id INTEGER NOT NULL REFERENCES raw_timber_stock_lots(id),
      source_dimension_id INTEGER NOT NULL REFERENCES timber_dimensions(id),
      source_length_ft REAL NOT NULL CHECK (source_length_ft > 0),
      source_pieces_used INTEGER NOT NULL CHECK (source_pieces_used > 0),
      source_cost_per_ft_kes REAL NOT NULL CHECK (source_cost_per_ft_kes >= 0),
      source_total_value_kes REAL NOT NULL CHECK (source_total_value_kes >= 0),
      target_lot_id INTEGER NOT NULL REFERENCES raw_timber_stock_lots(id),
      target_dimension_id INTEGER NOT NULL REFERENCES timber_dimensions(id),
      target_length_ft REAL NOT NULL CHECK (target_length_ft > 0),
      target_pieces_produced INTEGER NOT NULL CHECK (target_pieces_produced > 0),
      yield_per_source_piece REAL NOT NULL CHECK (yield_per_source_piece > 0),
      target_cost_per_ft_kes REAL NOT NULL CHECK (target_cost_per_ft_kes >= 0),
      sawing_cost_kes REAL NOT NULL DEFAULT 0 CHECK (sawing_cost_kes >= 0),
      storage_location TEXT NOT NULL DEFAULT 'Main Shed',
      notes TEXT NOT NULL DEFAULT '',
      converted_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS owner_licensing (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      owner_email TEXT NOT NULL DEFAULT '',
      owner_passcode_hash TEXT NOT NULL DEFAULT '',
      public_key_pem TEXT NOT NULL DEFAULT '',
      encrypted_private_key TEXT NOT NULL DEFAULT '',
      claimed_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS license_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      installation_id TEXT NOT NULL UNIQUE,
      trial_started_at TEXT NOT NULL,
      trial_days INTEGER NOT NULL DEFAULT 14 CHECK (trial_days >= 0),
      license_key TEXT NOT NULL DEFAULT '',
      license_id TEXT NOT NULL DEFAULT '',
      organization_id TEXT NOT NULL DEFAULT '',
      organization_name TEXT NOT NULL DEFAULT '',
      licensee_name TEXT NOT NULL DEFAULT '',
      plan TEXT NOT NULL DEFAULT 'TRIAL',
      max_users INTEGER NOT NULL DEFAULT 5 CHECK (max_users > 0),
      max_machines INTEGER NOT NULL DEFAULT 1 CHECK (max_machines > 0),
      issued_at TEXT,
      expires_at TEXT,
      is_suspended INTEGER NOT NULL DEFAULT 0 CHECK (is_suspended IN (0, 1)),
      suspension_reason TEXT NOT NULL DEFAULT '',
      last_online_check_at TEXT,
      online_status TEXT NOT NULL DEFAULT '',
      online_status_reason TEXT NOT NULL DEFAULT '',
      activated_by INTEGER REFERENCES users(id),
      activated_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS issued_licenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      license_id TEXT NOT NULL UNIQUE,
      installation_id TEXT NOT NULL,
      organization_id TEXT NOT NULL DEFAULT '',
      licensee_name TEXT NOT NULL,
      plan TEXT NOT NULL,
      max_users INTEGER NOT NULL CHECK (max_users > 0),
      max_machines INTEGER NOT NULL DEFAULT 1 CHECK (max_machines > 0),
      issued_at TEXT NOT NULL,
      expires_at TEXT,
      license_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED')),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS central_licenses (
      license_id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL,
      organization_name TEXT NOT NULL,
      plan TEXT NOT NULL,
      max_users INTEGER NOT NULL DEFAULT 5 CHECK (max_users > 0),
      max_machines INTEGER NOT NULL DEFAULT 5 CHECK (max_machines > 0),
      issued_at TEXT NOT NULL,
      expires_at TEXT,
      license_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'REVOKED')),
      status_reason TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS central_machines (
      installation_id TEXT PRIMARY KEY,
      license_id TEXT NOT NULL REFERENCES central_licenses(license_id) ON DELETE CASCADE,
      organization_id TEXT NOT NULL,
      machine_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
      last_seen_at TEXT NOT NULL,
      last_synced_version INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS central_org_snapshots (
      organization_id TEXT PRIMARY KEY,
      version INTEGER NOT NULL DEFAULT 0,
      snapshot_json TEXT NOT NULL,
      snapshot_hash TEXT NOT NULL,
      updated_by_installation_id TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      central_server_url TEXT NOT NULL DEFAULT '',
      organization_id TEXT NOT NULL DEFAULT '',
      machine_name TEXT NOT NULL DEFAULT '',
      last_synced_version INTEGER NOT NULL DEFAULT 0,
      pending_changes INTEGER NOT NULL DEFAULT 0,
      last_sync_at TEXT,
      last_sync_status TEXT NOT NULL DEFAULT 'IDLE',
      last_sync_error TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_lots_species_dim_status ON raw_timber_stock_lots(species_id, dimension_id, status, received_date);
    CREATE INDEX IF NOT EXISTS idx_offcuts_status_species_dim ON offcut_inventory(status, species_id, dimension_id);
    CREATE INDEX IF NOT EXISTS idx_movements_created ON inventory_movements(created_at);
    CREATE INDEX IF NOT EXISTS idx_movements_species_dim ON inventory_movements(species_id, dimension_id);
    CREATE INDEX IF NOT EXISTS idx_timber_sales_date ON timber_sales(sale_date);
    CREATE INDEX IF NOT EXISTS idx_product_sales_date ON product_sales(sale_date);
    CREATE INDEX IF NOT EXISTS idx_finished_goods_product ON finished_goods_inventory(product_id, quantity_remaining);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_conversions_created ON timber_conversions(created_at);
    CREATE INDEX IF NOT EXISTS idx_issued_licenses_created ON issued_licenses(created_at);
    CREATE INDEX IF NOT EXISTS idx_central_machines_org ON central_machines(organization_id, status);
  `);

  // Safe migrations for pre-existing local SQLite databases
  const ensureColumn = (table: string, column: string, definition: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  };

  ensureColumn('license_state', 'organization_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('license_state', 'organization_name', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('license_state', 'max_machines', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('license_state', 'last_online_check_at', 'TEXT');
  ensureColumn('license_state', 'online_status', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('license_state', 'online_status_reason', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('issued_licenses', 'organization_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('issued_licenses', 'max_machines', 'INTEGER NOT NULL DEFAULT 1');
}

const ALL_PERMISSIONS: Array<[string, string]> = [
  ['catalog.manage', 'Create, edit, and deactivate timber species, dimensions, and catalogue entries'],
  ['purchases.create', 'Create and edit draft timber purchases'],
  ['purchases.confirm', 'Confirm received timber deliveries into stock'],
  ['inventory.view', 'View raw timber stock lots, pieces, and valuations'],
  ['inventory.adjust', 'Perform audited stock adjustments and location transfers'],
  ['sales.timber', 'Record direct raw timber sales and cut pieces'],
  ['sales.product', 'Record finished manufactured product sales'],
  ['sales.override_price', 'Override minimum or catalogue selling prices with audit reason'],
  ['offcuts.assess', 'Assess pending offcuts as reusable or wastage'],
  ['bom.manage', 'Create and update product catalogues and Bills of Materials'],
  ['manufacturing.plan', 'Plan production runs and generate cut-list optimization'],
  ['manufacturing.execute', 'Execute and complete manufacturing batches'],
  ['manufacturing.override_shortage', 'Approve shortage overrides during production confirmation'],
  ['reports.view', 'Access financial, profitability, and ledger reports'],
  ['users.manage', 'Manage staff accounts, roles, and permissions'],
  ['backups.manage', 'Create, download, and restore database backups'],
  ['settings.manage', 'Configure costing method, business profile, and backup schedule'],
];

const ROLE_MATRIX: Record<string, string[]> = {
  Admin: ALL_PERMISSIONS.map(([code]) => code),
  'Yard Manager': [
    'catalog.manage',
    'purchases.create',
    'purchases.confirm',
    'inventory.view',
    'inventory.adjust',
    'sales.timber',
    'offcuts.assess',
    'manufacturing.plan',
    'reports.view',
  ],
  'Sales Clerk': [
    'inventory.view',
    'sales.timber',
    'sales.product',
    'offcuts.assess',
  ],
  'Production Supervisor': [
    'inventory.view',
    'offcuts.assess',
    'bom.manage',
    'manufacturing.plan',
    'manufacturing.execute',
  ],
  Accountant: [
    'inventory.view',
    'purchases.create',
    'reports.view',
    'backups.manage',
  ],
};

export function seedInitialData(db: DatabaseSync): void {
  const now = nowNairobiISO();
  const existingRoles = db.prepare('SELECT COUNT(*) AS cnt FROM roles').get() as { cnt: number };
  if (existingRoles.cnt > 0) {
    // Ensure newly added standard dimensions exist on pre-existing local databases
    const ensureDim = db.prepare(
      'INSERT OR IGNORE INTO timber_dimensions (label, width_in, thickness_in, alt_description, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)'
    );
    ensureDim.run('4 × 1', 4, 1, '100mm × 25mm Fascia / Board', now);
    ensureDim.run('12 × 2', 12, 2, '300mm × 50mm Heavy Plank', now);
    return;
  }

  runTransaction(db, () => {
    const insertPerm = db.prepare('INSERT OR IGNORE INTO permissions (code, description) VALUES (?, ?)');
    for (const [code, desc] of ALL_PERMISSIONS) {
      insertPerm.run(code, desc);
    }

    const insertRole = db.prepare('INSERT OR IGNORE INTO roles (name, description, created_at) VALUES (?, ?, ?)');
    const insertRolePerm = db.prepare('INSERT OR IGNORE INTO role_permissions (role_id, permission_code) VALUES (?, ?)');
    for (const [roleName, perms] of Object.entries(ROLE_MATRIX)) {
      insertRole.run(roleName, `${roleName} operational access`, now);
      const roleRow = db.prepare('SELECT id FROM roles WHERE name = ?').get(roleName) as { id: number };
      for (const perm of perms) {
        insertRolePerm.run(roleRow.id, perm);
      }
    }

    const defaultSettings: Array<[string, string]> = [
      ['business_name', 'Highland Timber & Joinery Ltd'],
      ['business_location', 'Enterprise Road, Industrial Area, Nairobi'],
      ['business_phone', '+254 700 412 890'],
      ['currency', 'KES'],
      ['timezone', 'Africa/Nairobi'],
      ['costing_method', 'FIFO'],
      ['auto_backup_enabled', 'true'],
      ['auto_backup_interval_hours', '24'],
      ['last_auto_backup_at', ''],
    ];
    const insertSetting = db.prepare('INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)');
    for (const [key, value] of defaultSettings) {
      insertSetting.run(key, value, now);
    }

    const insertSpecies = db.prepare(
      'INSERT OR IGNORE INTO timber_species (name, code, origin, description, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)'
    );
    insertSpecies.run('Cypress', 'CYP', 'Nakuru / Molo', 'Versatile Kenyan softwood for framing, battens, and standard joinery', now);
    insertSpecies.run('Pine', 'PIN', 'Timboroa / Eldoret', 'Light structural and furniture softwood timber', now);
    insertSpecies.run('Meru Oak', 'MOK', 'Mount Kenya / Meru', 'Dense premium hardwood for doors, frames, and high-grade furniture', now);
    insertSpecies.run('Blue Gum', 'BGU', 'Kiambu / Nyeri', 'Heavy structural eucalyptus timber for trusses and support beams', now);

    const insertDim = db.prepare(
      'INSERT OR IGNORE INTO timber_dimensions (label, width_in, thickness_in, alt_description, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)'
    );
    insertDim.run('2 × 2', 2, 2, '50mm × 50mm Square Batten', now);
    insertDim.run('2 × 1', 2, 1, '50mm × 25mm Brandering / Trim', now);
    insertDim.run('4 × 2', 4, 2, '100mm × 50mm Structural Rafter', now);
    insertDim.run('6 × 1', 6, 1, '150mm × 25mm Fascia / Board', now);
    insertDim.run('3 × 2', 3, 2, '75mm × 50mm Purlin', now);
    insertDim.run('6 × 2', 6, 2, '150mm × 50mm Heavy Frame', now);
    insertDim.run('4 × 1', 4, 1, '100mm × 25mm Fascia / Board', now);
    insertDim.run('12 × 2', 12, 2, '300mm × 50mm Heavy Plank', now);
  });
}

export function seedDemoYardData(db: DatabaseSync, userId: number | null): { seeded: boolean; message: string } {
  const existingCatalogue = db.prepare('SELECT COUNT(*) AS cnt FROM timber_catalogue').get() as { cnt: number };
  if (existingCatalogue.cnt > 0) {
    return { seeded: false, message: 'Yard operational catalogue already contains records.' };
  }

  const now = nowNairobiISO();
  const today = todayNairobi();

  return runTransaction(db, () => {
    const getSpecies = (name: string) =>
      (db.prepare('SELECT id FROM timber_species WHERE name = ?').get(name) as { id: number }).id;
    const getDim = (label: string) =>
      (db.prepare('SELECT id FROM timber_dimensions WHERE label = ?').get(label) as { id: number }).id;

    const cyp = getSpecies('Cypress');
    const pin = getSpecies('Pine');
    const mok = getSpecies('Meru Oak');

    const d2x2 = getDim('2 × 2');
    const d2x1 = getDim('2 × 1');
    const d4x2 = getDim('4 × 2');
    const d6x1 = getDim('6 × 1');

    // Timber Catalogue
    const insCat = db.prepare(`
      INSERT INTO timber_catalogue (
        product_code, name, species_id, dimension_id, default_length_ft, unit_of_measure,
        default_purchase_cost_per_ft, default_selling_price_per_ft, min_selling_price_per_ft,
        description, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'Linear Foot', ?, ?, ?, ?, 1, ?, ?)
    `);
    insCat.run('TMB-CYP-22', 'Cypress 2 × 2 Standard', cyp, d2x2, 12, 75, 120, 100, 'Kiln-dried Cypress 2×2 framing timber', now, now);
    insCat.run('TMB-CYP-21', 'Cypress 2 × 1 Batten', cyp, d2x1, 12, 48, 80, 65, 'Cypress 2×1 batten and door trim', now, now);
    insCat.run('TMB-CYP-42', 'Cypress 4 × 2 Rafter', cyp, d4x2, 12, 145, 220, 190, 'Structural Cypress 4×2 roofing rafter', now, now);
    insCat.run('TMB-PIN-22', 'Pine 2 × 2 Treated', pin, d2x2, 12, 70, 110, 95, 'Treated Pine 2×2 structural', now, now);
    insCat.run('TMB-PIN-61', 'Pine 6 × 1 Shuttering', pin, d6x1, 12, 115, 175, 150, 'Planed Pine 6×1 board', now, now);
    insCat.run('TMB-MOK-42', 'Meru Oak 4 × 2 Hardwood', mok, d4x2, 10, 320, 480, 420, 'Seasoned Meru Oak frame timber', now, now);

    // Suppliers
    const insSup = db.prepare(`
      INSERT INTO suppliers (name, contact_person, phone, email, location, kra_pin, balance_kes, notes, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, 1, ?)
    `);
    const sup1 = Number(insSup.run('Molo Sawmills Co-op', 'Peter Kamau', '+254 722 318 440', 'sales@molosawmills.co.ke', 'Molo, Nakuru County', 'P051298341K', 'Primary Cypress & Pine supplier', now).lastInsertRowid);
    const sup2 = Number(insSup.run('Timboroa Forest Products', 'Grace Chebet', '+254 733 884 120', 'dispatch@timboroafp.co.ke', 'Timboroa, Uasin Gishu', 'P051994120M', 'Bulk treated softwood deliveries', now).lastInsertRowid);
    insSup.run('Mt. Kenya Hardwood Yard', 'David Mwangi', '+254 711 509 211', 'orders@mtkenyahardwood.co.ke', 'Meru Town', 'P051442019N', 'Seasoned Meru Oak hardwood', now);

    // Customers
    const insCust = db.prepare(`
      INSERT INTO customers (name, phone, email, address, kra_pin, credit_limit_kes, balance_kes, notes, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, 1, ?)
    `);
    insCust.run('Kilimani Builders & Contractors', '+254 720 654 321', 'procurement@kilimanibuilders.co.ke', 'Ngong Road, Nairobi', 'P051882311A', 250000, '30-day trade account', now);
    insCust.run('Athi River Hardware Depot', '+254 712 440 998', 'accounts@athihardware.co.ke', 'Mombasa Road, Athi River', 'P051773109B', 150000, 'Regular door & frame wholesale buyer', now);
    insCust.run('Samuel Ochieng (Site Foreman)', '+254 724 190 332', '', 'Syokimau Estate', '', 50000, 'Cash & M-Pesa customer', now);

    // Initial Mixed-Length Purchase #1 (Confirmed into stock)
    const transport = 3500;
    const linesData = [
      { species: cyp, dim: d2x2, len: 12, pcs: 25, cost: 75, loc: 'Bay A1' },
      { species: cyp, dim: d2x2, len: 10, pcs: 18, cost: 75, loc: 'Bay A1' },
      { species: cyp, dim: d2x2, len: 8, pcs: 12, cost: 72, loc: 'Bay A2' },
      { species: cyp, dim: d2x1, len: 12, pcs: 30, cost: 48, loc: 'Bay B1' },
      { species: pin, dim: d6x1, len: 12, pcs: 16, cost: 115, loc: 'Bay C1' },
      { species: cyp, dim: d4x2, len: 12, pcs: 15, cost: 145, loc: 'Bay D1' },
    ];
    const subtotal = round2(linesData.reduce((s, l) => s + l.len * l.pcs * l.cost, 0));
    const total = round2(subtotal + transport);

    const purId = Number(
      db.prepare(`
        INSERT INTO purchase_transactions (
          reference_no, invoice_no, supplier_id, purchase_date, subtotal_kes, transport_cost_kes,
          other_expenses_kes, discount_kes, total_kes, paid_kes, payment_status, payment_method,
          status, remarks, created_by, confirmed_by, confirmed_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 'PAID', 'Bank Transfer', 'CONFIRMED', ?, ?, ?, ?, ?)
      `).run('PUR-SEED-001', 'INV-ML-4082', sup1, today, subtotal, transport, total, total, 'Opening mixed-length yard delivery', userId, userId, now, now).lastInsertRowid
    );

    const insPLine = db.prepare(`
      INSERT INTO purchase_lines (
        purchase_id, species_id, dimension_id, length_ft, pieces, total_linear_ft,
        unit_cost_per_ft, line_subtotal_kes, allocated_extra_cost_kes, effective_cost_per_ft,
        tracking_mode, storage_location
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'LOT', ?)
    `);
    const insLot = db.prepare(`
      INSERT INTO raw_timber_stock_lots (
        lot_code, purchase_id, purchase_line_id, species_id, dimension_id,
        original_length_ft, remaining_length_ft, original_pieces, remaining_pieces,
        cost_per_ft_kes, received_date, storage_location, tracking_mode, status, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'LOT', 'AVAILABLE', 'Opening purchase lot', ?)
    `);
    const insMov = db.prepare(`
      INSERT INTO inventory_movements (
        movement_no, movement_type, species_id, dimension_id, lot_id, offcut_id,
        original_length_ft, remaining_length_ft, pieces_delta, linear_ft_delta,
        cost_per_ft_kes, total_value_kes, previous_pieces, resulting_pieces,
        previous_linear_ft, resulting_linear_ft, reference_type, reference_no, notes, user_id, created_at
      ) VALUES (?, 'PURCHASE_RECEIVED', ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, 'PURCHASE', 'PUR-SEED-001', ?, ?, ?)
    `);

    linesData.forEach((l, idx) => {
      const linFt = round2(l.len * l.pcs);
      const lineSub = round2(linFt * l.cost);
      const alloc = round2((lineSub / subtotal) * transport);
      const effCost = round4((lineSub + alloc) / linFt);
      const pLineId = Number(
        insPLine.run(purId, l.species, l.dim, l.len, l.pcs, linFt, l.cost, lineSub, alloc, effCost, l.loc).lastInsertRowid
      );
      const lotCode = `LOT-SEED-0${idx + 1}`;
      const lotId = Number(
        insLot.run(lotCode, purId, pLineId, l.species, l.dim, l.len, l.len, l.pcs, l.pcs, effCost, today, l.loc, now).lastInsertRowid
      );
      insMov.run(`MOV-SEED-0${idx + 1}`, l.species, l.dim, lotId, l.len, l.len, l.pcs, linFt, effCost, round2(lineSub + alloc), l.pcs, linFt, `Received ${l.pcs} pcs × ${l.len} ft`, userId, now);
    });

    db.prepare(`
      INSERT INTO payments (payment_no, direction, party_type, party_id, reference_type, reference_id, amount_kes, payment_method, payment_date, notes, recorded_by, created_at)
      VALUES ('PAY-SEED-001', 'OUTBOUND_SUPPLIER', 'SUPPLIER', ?, 'PURCHASE', ?, ?, 'Bank Transfer', ?, 'Full payment on opening stock delivery', ?, ?)
    `).run(sup1, purId, total, today, userId, now);

    // Secondary supplier draft/confirmed purchase for Pine 2x2
    const pur2Sub = round2(15 * 12 * 70);
    const pur2Id = Number(
      db.prepare(`
        INSERT INTO purchase_transactions (
          reference_no, invoice_no, supplier_id, purchase_date, subtotal_kes, transport_cost_kes,
          other_expenses_kes, discount_kes, total_kes, paid_kes, payment_status, payment_method,
          status, remarks, created_by, confirmed_by, confirmed_at, created_at
        ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, 0, 'UNPAID', 'Credit', 'CONFIRMED', ?, ?, ?, ?, ?)
      `).run('PUR-SEED-002', 'TFP-901', sup2, today, pur2Sub, pur2Sub, 'Pine 2x2 replenishment on 14-day credit', userId, userId, now, now).lastInsertRowid
    );
    const p2Line = Number(insPLine.run(pur2Id, pin, d2x2, 12, 15, 180, 70, pur2Sub, 0, 70, 'Bay C2').lastInsertRowid);
    const lot2Id = Number(insLot.run('LOT-SEED-07', pur2Id, p2Line, pin, d2x2, 12, 12, 15, 15, 70, today, 'Bay C2', now).lastInsertRowid);
    insMov.run('MOV-SEED-07', pin, d2x2, lot2Id, 12, 12, 15, 180, 70, pur2Sub, 15, 180, 'Received 15 pcs Pine 2×2 × 12 ft', userId, now);
    db.prepare('UPDATE suppliers SET balance_kes = balance_kes + ? WHERE id = ?').run(pur2Sub, sup2);

    // Finished Product Catalogue + Configurable BOMs
    const insProd = db.prepare(`
      INSERT INTO product_catalogue (product_code, name, category, description, default_selling_price_kes, production_instructions, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);
    const prodDoor = Number(insProd.run('PRD-DOOR-STD', 'Standard Cypress Panel Door (30" × 80")', 'Doors', 'Framed flush-panel internal timber door', 6800, 'Cut stiles (6 ft) and rails (3 ft) cleanly, sand 120-grit, assemble with PVA glue & 3" nails.', now, now).lastInsertRowid);
    const prodFrame = Number(insProd.run('PRD-DFR-42', 'Standard Cypress Door Frame (4 × 2)', 'Frames', 'Rebated 4×2 door frame ready for site installation', 4200, 'Cut 2 upright jambs at 7 ft and 1 head piece at 3 ft; mortise & rebate joints.', now, now).lastInsertRowid);

    const insBom = db.prepare(`
      INSERT INTO bom_headers (product_id, version, name, standard_labour_cost_kes, standard_overhead_kes, notes, is_active, created_at)
      VALUES (?, 1, ?, ?, ?, ?, 1, ?)
    `);
    const bomDoor = Number(insBom.run(prodDoor, 'Standard Door Recipe v1', 950, 250, 'Cut-list BOM for 1 Standard Cypress Panel Door', now).lastInsertRowid);
    const bomFrame = Number(insBom.run(prodFrame, 'Door Frame 4×2 Recipe v1', 600, 150, 'Cut-list BOM for 1 Door Frame', now).lastInsertRowid);

    const insComp = db.prepare(`
      INSERT INTO bom_components (
        bom_id, component_type, species_id, dimension_id, cut_length_ft, pieces_per_unit,
        total_linear_ft_per_unit, material_name, unit_label, quantity_per_unit, estimated_unit_cost_kes, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Door BOM: 2 pcs × 6 ft Cypress 2×2 + 2 pcs × 3 ft Cypress 2×2 + 1 pc × 12 ft Cypress 2×1 + 1 pc × 6 ft Pine 6×1 + Nails + Glue
    insComp.run(bomDoor, 'TIMBER', cyp, d2x2, 6, 2, 12, 'Cypress 2 × 2 Vertical Stiles', 'pcs', 2, 0, '6 ft stiles');
    insComp.run(bomDoor, 'TIMBER', cyp, d2x2, 3, 2, 6, 'Cypress 2 × 2 Cross Rails', 'pcs', 2, 0, '3 ft rails');
    insComp.run(bomDoor, 'TIMBER', cyp, d2x1, 6, 2, 12, 'Cypress 2 × 1 Beadings', 'pcs', 2, 0, '6 ft trim');
    insComp.run(bomDoor, 'TIMBER', pin, d6x1, 6, 2, 12, 'Pine 6 × 1 Center Panels', 'pcs', 2, 0, '6 ft panel boards');
    insComp.run(bomDoor, 'ACCESSORY', null, null, 0, 0, 0, 'Wire Nails 3-inch', 'kg', 0.5, 220, 'Fasteners');
    insComp.run(bomDoor, 'ACCESSORY', null, null, 0, 0, 0, 'Wood PVA Adhesive', 'litre', 0.25, 480, 'Joinery glue');

    // Frame BOM: 2 pcs × 7 ft Cypress 4×2 + 1 pc × 3 ft Cypress 4×2 + Wood Screws
    insComp.run(bomFrame, 'TIMBER', cyp, d4x2, 7, 2, 14, 'Cypress 4 × 2 Door Jambs', 'pcs', 2, 0, '7 ft upright jambs');
    insComp.run(bomFrame, 'TIMBER', cyp, d4x2, 3, 1, 3, 'Cypress 4 × 2 Head Piece', 'pcs', 1, 0, '3 ft head');
    insComp.run(bomFrame, 'ACCESSORY', null, null, 0, 0, 0, 'Coach Screws & Hinges Pack', 'set', 1, 350, 'Hardware kit');

    db.prepare(`
      INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details_json, created_at)
      VALUES (?, 'admin', 'SEED_DEMO_YARD_DATA', 'system', 'seed', '{"lots": 7, "products": 2}', ?)
    `).run(userId, now);

    return { seeded: true, message: 'Sample Kenyan timber yard data loaded into SQLite.' };
  });
}
