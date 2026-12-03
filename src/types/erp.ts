export interface AuthUser {
  id: number;
  username: string;
  fullName: string;
  email: string;
  roleId: number;
  roleName: string;
  permissions: string[];
}

export interface TimberSpecies {
  id: number;
  name: string;
  code: string;
  origin: string;
  description: string;
  is_active: number;
  created_at: string;
}

export interface TimberDimension {
  id: number;
  label: string;
  width_in: number;
  thickness_in: number;
  alt_description: string;
  is_active: number;
  created_at: string;
}

export interface TimberCatalogueItem {
  id: number;
  product_code: string;
  name: string;
  species_id: number;
  dimension_id: number;
  species_name: string;
  species_code: string;
  dimension_label: string;
  width_in: number;
  thickness_in: number;
  default_length_ft: number;
  unit_of_measure: string;
  default_purchase_cost_per_ft: number;
  default_selling_price_per_ft: number;
  min_selling_price_per_ft: number;
  description: string;
  is_active: number;
}

export interface Supplier {
  id: number;
  name: string;
  contact_person: string;
  phone: string;
  email: string;
  location: string;
  kra_pin: string;
  balance_kes: number;
  notes: string;
  is_active: number;
}

export interface Customer {
  id: number;
  name: string;
  phone: string;
  email: string;
  address: string;
  kra_pin: string;
  credit_limit_kes: number;
  balance_kes: number;
  notes: string;
  is_active: number;
}

export interface StockLot {
  id: number;
  lot_code: string;
  purchase_id: number | null;
  purchase_reference: string | null;
  purchase_invoice: string | null;
  species_id: number;
  dimension_id: number;
  species_name: string;
  species_code: string;
  dimension_label: string;
  original_length_ft: number;
  remaining_length_ft: number;
  original_pieces: number;
  remaining_pieces: number;
  cost_per_ft_kes: number;
  received_date: string;
  storage_location: string;
  tracking_mode: 'LOT' | 'PIECE';
  status: 'AVAILABLE' | 'DEPLETED';
  available_linear_ft: number;
  stock_value_kes: number;
  notes: string;
}

export interface RawCategorySummary {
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
    lots: StockLot[];
  }>;
}

export interface TimberConversionRecord {
  id: number;
  conversion_no: string;
  species_id: number;
  species_name: string;
  species_code: string;
  source_lot_id: number;
  source_lot_code: string;
  source_dimension_id: number;
  source_dimension_label: string;
  source_length_ft: number;
  source_pieces_used: number;
  source_cost_per_ft_kes: number;
  source_total_value_kes: number;
  target_lot_id: number;
  target_lot_code: string;
  target_dimension_id: number;
  target_dimension_label: string;
  target_length_ft: number;
  target_pieces_produced: number;
  yield_per_source_piece: number;
  target_cost_per_ft_kes: number;
  sawing_cost_kes: number;
  storage_location: string;
  notes: string;
  converted_by_name: string | null;
  created_at: string;
}

export interface OffcutRecord {
  id: number;
  offcut_code: string;
  species_id: number;
  dimension_id: number;
  species_name: string;
  dimension_label: string;
  length_ft: number;
  original_pieces: number;
  remaining_pieces: number;
  remaining_linear_ft: number;
  cost_per_ft_kes: number;
  estimated_value_kes: number;
  source_type: string;
  source_reference: string;
  status: 'REUSABLE' | 'PENDING_ASSESSMENT' | 'WASTAGE' | 'CONSUMED' | 'SOLD';
  storage_location: string;
  remarks: string;
  created_at: string;
}

export interface ProductRecord {
  id: number;
  product_code: string;
  name: string;
  category: string;
  description: string;
  default_selling_price_kes: number;
  production_instructions: string;
  is_active: number;
  active_bom_count: number;
  finished_stock_qty: number;
}

export interface BomComponentRecord {
  id: number;
  bom_id: number;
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
}

export interface BomHeaderRecord {
  id: number;
  product_id: number;
  product_name: string;
  product_code: string;
  version: number;
  name: string;
  standard_labour_cost_kes: number;
  standard_overhead_kes: number;
  notes: string;
  is_active: number;
  components: BomComponentRecord[];
}

export type NavSectionId =
  | 'dashboard'
  | 'timber-catalogue'
  | 'suppliers'
  | 'purchases'
  | 'raw-inventory'
  | 'timber-sales'
  | 'offcuts'
  | 'product-catalogue'
  | 'bom'
  | 'production-planning'
  | 'manufacturing'
  | 'finished-goods'
  | 'product-sales'
  | 'customers'
  | 'ledger'
  | 'reports'
  | 'users'
  | 'settings';

export type LicensePlan = 'TRIAL' | 'STANDARD' | 'PRO_YARD' | 'ENTERPRISE';

export type LicenseStatusCode =
  | 'ACTIVE'
  | 'TRIAL'
  | 'TRIAL_EXPIRED'
  | 'EXPIRED'
  | 'SUSPENDED'
  | 'REVOKED'
  | 'INVALID';

export interface OwnerControlStatus {
  ownerClaimed: boolean;
  envKeyConfigured: boolean;
  envPrivateKeyConfigured: boolean;
  canIssueLicenses: boolean;
  ownerEmail: string;
  publicKeyPem: string;
}

export interface LicenseStatusSummary {
  installationId: string;
  status: LicenseStatusCode;
  isOperational: boolean;
  reason: string;
  plan: LicensePlan;
  licenseId: string;
  organizationId: string;
  licenseeName: string;
  maxUsers: number;
  maxMachines: number;
  activeUsers: number;
  issuedAt: string | null;
  expiresAt: string | null;
  daysRemaining: number | null;
  trialStartedAt: string;
  trialDays: number;
  isSuspended: boolean;
  suspensionReason: string;
  lastOnlineCheckAt: string | null;
  onlineStatus: string;
  onlineStatusReason: string;
  activatedAt: string | null;
  hasSignedKey: boolean;
  ownerControl?: OwnerControlStatus;
}

export interface IssuedLicenseRecord {
  id: number;
  license_id: string;
  installation_id: string;
  organization_id: string;
  licensee_name: string;
  plan: LicensePlan;
  max_users: number;
  max_machines: number;
  issued_at: string;
  expires_at: string | null;
  license_key: string;
  status: 'ACTIVE' | 'REVOKED';
  notes: string;
  created_at: string;
}

export interface SyncStatusSummary {
  centralServerUrl: string;
  organizationId: string;
  machineName: string;
  lastSyncedVersion: number;
  pendingChanges: number;
  lastSyncAt: string | null;
  lastSyncStatus: string;
  lastSyncError: string;
  isConfigured: boolean;
}

export interface CentralLicenseRecord {
  license_id: string;
  organization_id: string;
  organization_name: string;
  plan: LicensePlan;
  max_users: number;
  max_machines: number;
  active_machines: number;
  sync_version: number;
  last_snapshot_at: string | null;
  issued_at: string;
  expires_at: string | null;
  status: 'ACTIVE' | 'SUSPENDED' | 'REVOKED';
  status_reason: string;
  updated_at: string;
}

export interface CentralMachineRecord {
  installation_id: string;
  license_id: string;
  organization_id: string;
  organization_name: string | null;
  plan: LicensePlan | null;
  machine_name: string;
  status: 'ACTIVE' | 'DISABLED';
  last_seen_at: string;
  last_synced_version: number;
  created_at: string;
}

