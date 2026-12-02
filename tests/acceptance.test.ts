import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../server/db/database.ts';
import { bootstrapFirstAdmin, getAuthStatus } from '../server/services/authService.ts';
import * as timber from '../server/services/timberService.ts';
import * as mfg from '../server/services/manufacturingService.ts';
import * as reports from '../server/services/reportsService.ts';
import * as licensing from '../server/services/licenseService.ts';

function setupIsolatedDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'timber-erp-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const db = openDatabase(dbPath);
  const { user } = bootstrapFirstAdmin(db, {
    username: 'testadmin',
    fullName: 'Test Director',
    password: 'StrongPassword123',
  });
  const actor = { id: user.id, username: user.username, permissions: user.permissions };
  return { db, dbPath, tmpDir, actor };
}

test('End-to-End Acceptance Suite (Tests 1 through 7)', () => {
  const { db, dbPath, tmpDir, actor } = setupIsolatedDb();

  const speciesRow = db.prepare("SELECT id FROM timber_species WHERE name = 'Cypress'").get() as { id: number };
  const pineRow = db.prepare("SELECT id FROM timber_species WHERE name = 'Pine'").get() as { id: number };
  const dim2x2 = db.prepare("SELECT id FROM timber_dimensions WHERE label = '2 × 2'").get() as { id: number };
  const dim2x1 = db.prepare("SELECT id FROM timber_dimensions WHERE label = '2 × 1'").get() as { id: number };

  const supplier = timber.upsertSupplier(db, actor, { name: 'Nakuru Sawmills', phone: '+254700000001' }) as { id: number };
  const customer = timber.upsertCustomer(db, actor, { name: 'Kilimani Contractors', phone: '+254700000002' }) as { id: number };

  // =========================================================================
  // TEST 1: MIXED-LENGTH PURCHASE
  // 10 pcs Cypress 2x2 x 12 ft, 10 pcs x 10 ft, 5 pcs x 8 ft = 25 pcs, 260 ft
  // =========================================================================
  timber.createPurchase(db, actor, {
    supplierId: supplier.id,
    invoiceNo: 'INV-TEST-01',
    confirmImmediately: true,
    paidKes: 20800,
    lines: [
      { speciesId: speciesRow.id, dimensionId: dim2x2.id, lengthFt: 12, pieces: 10, unitCostPerFt: 80 },
      { speciesId: speciesRow.id, dimensionId: dim2x2.id, lengthFt: 10, pieces: 10, unitCostPerFt: 80 },
      { speciesId: speciesRow.id, dimensionId: dim2x2.id, lengthFt: 8, pieces: 5, unitCostPerFt: 80 },
    ],
  });

  const inv1 = timber.getRawInventorySummary(db, { speciesId: speciesRow.id, dimensionId: dim2x2.id });
  assert.equal(inv1.categories.length, 1);
  assert.equal(inv1.categories[0].totalPieces, 25);
  assert.equal(inv1.categories[0].totalLinearFt, 260);
  const len12 = inv1.categories[0].lengths.find((l) => l.lengthFt === 12);
  const len10 = inv1.categories[0].lengths.find((l) => l.lengthFt === 10);
  const len8 = inv1.categories[0].lengths.find((l) => l.lengthFt === 8);
  assert.equal(len12?.pieces, 10);
  assert.equal(len12?.linearFt, 120);
  assert.equal(len10?.pieces, 10);
  assert.equal(len10?.linearFt, 100);
  assert.equal(len8?.pieces, 5);
  assert.equal(len8?.linearFt, 40);

  // =========================================================================
  // TEST 2: DIFFERENT SELLING PRICES PER SPECIES & DIMENSION
  // =========================================================================
  timber.upsertTimberCatalogueItem(db, actor, {
    productCode: 'CAT-CYP-22',
    name: 'Cypress 2x2',
    speciesId: speciesRow.id,
    dimensionId: dim2x2.id,
    defaultLengthFt: 12,
    defaultPurchaseCostPerFt: 80,
    defaultSellingPricePerFt: 120,
    minSellingPricePerFt: 100,
  });
  timber.upsertTimberCatalogueItem(db, actor, {
    productCode: 'CAT-PIN-22',
    name: 'Pine 2x2',
    speciesId: pineRow.id,
    dimensionId: dim2x2.id,
    defaultLengthFt: 12,
    defaultPurchaseCostPerFt: 70,
    defaultSellingPricePerFt: 110,
    minSellingPricePerFt: 95,
  });
  timber.upsertTimberCatalogueItem(db, actor, {
    productCode: 'CAT-CYP-21',
    name: 'Cypress 2x1',
    speciesId: speciesRow.id,
    dimensionId: dim2x1.id,
    defaultLengthFt: 12,
    defaultPurchaseCostPerFt: 50,
    defaultSellingPricePerFt: 85,
    minSellingPricePerFt: 70,
  });

  const catList = timber.listCatalogueData(db).catalogue as Array<Record<string, unknown>>;
  assert.equal(catList.find((c) => c.product_code === 'CAT-CYP-22')?.default_selling_price_per_ft, 120);
  assert.equal(catList.find((c) => c.product_code === 'CAT-PIN-22')?.default_selling_price_per_ft, 110);
  assert.equal(catList.find((c) => c.product_code === 'CAT-CYP-21')?.default_selling_price_per_ft, 85);

  // =========================================================================
  // TEST 3: PARTIAL-LENGTH SALE (8 ft sold from 12 ft piece -> 4 ft offcut)
  // =========================================================================
  const partialSale = timber.createTimberSale(db, actor, {
    customerId: customer.id,
    paymentMethod: 'M-Pesa',
    lines: [
      {
        sourceType: 'RAW_LOT',
        speciesId: speciesRow.id,
        dimensionId: dim2x2.id,
        stockLengthFt: 12,
        lengthSoldFt: 8,
        pieces: 1,
        sellingPricePerFt: 120,
        remainderDisposition: 'OFFCUT',
      },
    ],
  }) as Record<string, unknown>;

  assert.equal(partialSale.total_kes, 960); // 8 * 120
  assert.equal(partialSale.total_cogs_kes, 640); // 8 * 80

  const invAfterPartial = timber.getRawInventorySummary(db, { speciesId: speciesRow.id, dimensionId: dim2x2.id });
  assert.equal(invAfterPartial.categories[0].totalPieces, 24);
  assert.equal(invAfterPartial.categories[0].totalLinearFt, 248);

  const offcutData = timber.listOffcutsAndWastage(db, 'REUSABLE');
  assert.equal(offcutData.summary.reusablePieces, 1);
  assert.equal(offcutData.summary.reusableFeet, 4);
  assert.equal(offcutData.summary.reusableValueKes, 320); // 4 ft * KES 80/ft preserved!

  // =========================================================================
  // TEST 4: MANUFACTURING (Door with configurable BOM + cut-list + wastage)
  // =========================================================================
  const doorProd = mfg.upsertProduct(db, actor, {
    productCode: 'PRD-DOOR-T4',
    name: 'Test Cypress Door',
    category: 'Doors',
    defaultSellingPriceKes: 5500,
  }) as { id: number };

  mfg.createBom(db, actor, {
    productId: doorProd.id,
    name: 'Test Door BOM',
    standardLabourCostKes: 800,
    standardOverheadKes: 200,
    components: [
      { componentType: 'TIMBER', speciesId: speciesRow.id, dimensionId: dim2x2.id, cutLengthFt: 6, piecesPerUnit: 2 },
      { componentType: 'TIMBER', speciesId: speciesRow.id, dimensionId: dim2x2.id, cutLengthFt: 3, piecesPerUnit: 1 },
      { componentType: 'ACCESSORY', materialName: 'Nails & Glue', unitLabel: 'set', quantityPerUnit: 1, estimatedUnitCostKes: 300 },
    ],
  });

  const plan = mfg.planProductionRun(db, { productId: doorProd.id, quantity: 1, preferOffcuts: true });
  assert.equal(plan.canFulfill, true);

  const batch1 = mfg.createProductionBatch(db, actor, {
    productId: doorProd.id,
    quantityPlanned: 1,
    preferOffcuts: false,
  }) as Record<string, unknown>;

  const lot12 = invAfterPartial.lots.find((l) => l.remaining_length_ft === 12)!;
  const lot8 = invAfterPartial.lots.find((l) => l.remaining_length_ft === 8)!;

  // Issue 1 pc of 12ft (KES 960) + 1 pc of 8ft (KES 640) = KES 1600 gross
  // Recover 1 pc of 3ft reusable offcut (KES 240) + record 2ft wastage (KES 160)
  // Net absorbed timber cost = 1600 - 240 = KES 1360 + 300 accessories + 800 labour + 200 overhead = KES 2660
  const completed1 = mfg.completeProductionBatch(db, actor, Number(batch1.id), {
    quantityCompleted: 1,
    otherMaterialsCostKes: 300,
    labourCostKes: 800,
    otherExpensesKes: 200,
    consumptions: [
      { sourceType: 'RAW_LOT', sourceId: Number(lot12.id), piecesUsed: 1 },
      { sourceType: 'RAW_LOT', sourceId: Number(lot8.id), piecesUsed: 1 },
    ],
    recoveredOffcuts: [
      { speciesId: speciesRow.id, dimensionId: dim2x2.id, lengthFt: 3, pieces: 1, costPerFtKes: 80, status: 'REUSABLE' },
    ],
    wastages: [
      { speciesId: speciesRow.id, dimensionId: dim2x2.id, lengthFt: 2, pieces: 1, costPerFtKes: 80, reason: 'End trim waste' },
    ],
  }) as Record<string, unknown>;

  assert.equal(completed1.actual_timber_cost_kes, 1360);
  assert.equal(completed1.offcut_recovered_value_kes, 240);
  assert.equal(completed1.wastage_cost_kes, 160);
  assert.equal(completed1.total_production_cost_kes, 2660);
  assert.equal(completed1.unit_production_cost_kes, 2660);

  const fg1 = mfg.listFinishedGoods(db);
  assert.equal((fg1.summaryByProduct[0] as Record<string, unknown>).total_remaining, 1);

  // =========================================================================
  // TEST 5: OFFCUT REUSE IN SUBSEQUENT MANUFACTURING BATCH
  // =========================================================================
  const offcutsAvail = timber.listOffcutsAndWastage(db, 'REUSABLE').offcuts as Array<{ id: number; length_ft: number; cost_per_ft_kes: number }>;
  const offcut4ft = offcutsAvail.find((o) => o.length_ft === 4)!;
  const offcut3ft = offcutsAvail.find((o) => o.length_ft === 3)!;

  const batch2 = mfg.createProductionBatch(db, actor, {
    productId: doorProd.id,
    quantityPlanned: 1,
    preferOffcuts: true,
  }) as Record<string, unknown>;

  const completed2 = mfg.completeProductionBatch(db, actor, Number(batch2.id), {
    quantityCompleted: 1,
    otherMaterialsCostKes: 300,
    labourCostKes: 800,
    otherExpensesKes: 200,
    consumptions: [
      { sourceType: 'OFFCUT', sourceId: offcut4ft.id, piecesUsed: 1 }, // 4 * 80 = 320
      { sourceType: 'OFFCUT', sourceId: offcut3ft.id, piecesUsed: 1 }, // 3 * 80 = 240
      { sourceType: 'RAW_LOT', sourceId: Number(lot12.id), piecesUsed: 1 },   // 12 * 80 = 960
    ],
  }) as Record<string, unknown>;

  // Both offcuts consumed -> 0 reusable offcuts left; original offcut cost (320 + 240 = 560) transferred cleanly!
  assert.equal(completed2.actual_timber_cost_kes, 1520);
  assert.equal(timber.listOffcutsAndWastage(db, 'REUSABLE').summary.reusablePieces, 0);

  // =========================================================================
  // TEST 6: FINISHED PRODUCT SALE (Does not touch raw timber inventory!)
  // =========================================================================
  const rawBeforeSale = timber.getRawInventorySummary(db).categories[0].totalLinearFt;
  const prodSale = mfg.createProductSale(db, actor, {
    customerId: customer.id,
    paymentMethod: 'Cash',
    lines: [{ productId: doorProd.id, quantity: 1, unitSellingPriceKes: 5500 }],
  }) as Record<string, unknown>;

  const rawAfterSale = timber.getRawInventorySummary(db).categories[0].totalLinearFt;
  assert.equal(rawAfterSale, rawBeforeSale); // Raw timber untouched!
  assert.equal(prodSale.total_kes, 5500);
  assert.equal(prodSale.total_cogs_kes, 2660); // FIFO from batch1
  assert.equal(prodSale.gross_profit_kes, 2840);

  // =========================================================================
  // TEST 7: OFFLINE PERSISTENCE ACROSS DATABASE REOPEN
  // =========================================================================
  db.close();
  const reopenedDb = openDatabase(dbPath);
  const finReport = reports.getFinancialReport(reopenedDb, { period: 'monthly' });
  assert.equal(finReport.sections.A_directRawTimberSales.revenueKes, 960);
  assert.equal(finReport.sections.B_manufacturedProductSales.revenueKes, 5500);
  assert.equal(finReport.sections.H_profitabilitySummary.combinedGrossProfitKes, 320 + 2840); // 3160

  reopenedDb.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Test 8: Timber Dimension Conversion (12 x 2 -> 4 x 1) & Direct Sale', () => {
  const { db, tmpDir, actor } = setupIsolatedDb();

  const speciesRow = db.prepare("SELECT id FROM timber_species WHERE name = 'Cypress'").get() as { id: number };
  const dim12x2 = db.prepare("SELECT id FROM timber_dimensions WHERE label = '12 × 2'").get() as { id: number };
  const dim4x1 = db.prepare("SELECT id FROM timber_dimensions WHERE label = '4 × 1'").get() as { id: number };
  assert.ok(dim12x2, '12 × 2 dimension should be seeded');
  assert.ok(dim4x1, '4 × 1 dimension should be seeded');

  const supplier = timber.upsertSupplier(db, actor, { name: 'Eldoret Mills', phone: '+254700000010' }) as { id: number };
  const customer = timber.upsertCustomer(db, actor, { name: 'Westlands Builders', phone: '+254700000011' }) as { id: number };

  // Purchase 2 pcs of Cypress 12x2 x 12 ft @ KES 300/ft (Total 24 ft = KES 7,200)
  timber.createPurchase(db, actor, {
    supplierId: supplier.id,
    invoiceNo: 'INV-CONV-01',
    confirmImmediately: true,
    paidKes: 7200,
    lines: [{ speciesId: speciesRow.id, dimensionId: dim12x2.id, lengthFt: 12, pieces: 2, unitCostPerFt: 300 }],
  });

  const before4x1 = timber.getRawInventorySummary(db, { speciesId: speciesRow.id, dimensionId: dim4x1.id });
  assert.equal(before4x1.categories.length, 0);

  const inv12x2Before = timber.getRawInventorySummary(db, { speciesId: speciesRow.id, dimensionId: dim12x2.id });
  const sourceLot = inv12x2Before.lots[0] as { id: number; remaining_pieces: number };
  assert.equal(sourceLot.remaining_pieces, 2);

  // Convert 1 pc of 12x2 (12 ft) into 4 pcs of 4x1 (12 ft each = 48 ft)
  const convRes = timber.convertTimberDimension(db, actor, {
    sourceLotId: sourceLot.id,
    sourcePiecesUsed: 1,
    targetDimensionId: dim4x1.id,
    yieldPerSourcePiece: 4,
    notes: 'Ripped for customer requesting 4 x 1',
  });

  assert.equal(convRes.sourceLotRemainingPieces, 1);

  const inv12x2After = timber.getRawInventorySummary(db, { speciesId: speciesRow.id, dimensionId: dim12x2.id });
  assert.equal(inv12x2After.categories[0].totalPieces, 1);
  assert.equal(inv12x2After.categories[0].totalLinearFt, 12);
  assert.equal(inv12x2After.categories[0].totalValueKes, 3600);

  const inv4x1After = timber.getRawInventorySummary(db, { speciesId: speciesRow.id, dimensionId: dim4x1.id });
  assert.equal(inv4x1After.categories[0].totalPieces, 4);
  assert.equal(inv4x1After.categories[0].totalLinearFt, 48);
  assert.equal(inv4x1After.categories[0].weightedAvgCostPerFt, 75); // 3600 / 48
  assert.equal(inv4x1After.categories[0].totalValueKes, 3600);

  // Verify conversion history & movement ledger
  const convList = timber.listTimberConversions(db) as Array<Record<string, unknown>>;
  assert.equal(convList.length, 1);
  assert.equal(convList[0].source_dimension_label, '12 × 2');
  assert.equal(convList[0].target_dimension_label, '4 × 1');
  assert.equal(convList[0].source_pieces_used, 1);
  assert.equal(convList[0].target_pieces_produced, 4);

  const convMovements = db
    .prepare("SELECT * FROM inventory_movements WHERE reference_type = 'DIMENSION_CONVERSION' ORDER BY id ASC")
    .all() as Array<Record<string, unknown>>;
  assert.equal(convMovements.length, 2);
  assert.equal(convMovements[0].pieces_delta, -1);
  assert.equal(convMovements[1].pieces_delta, 4);

  // Sell 2 pcs of the newly created 4x1 (24 ft @ KES 110/ft = 2,640; COGS = 24 * 75 = 1,800)
  const sale = timber.createTimberSale(db, actor, {
    customerId: customer.id,
    paymentMethod: 'Cash',
    lines: [
      {
        sourceType: 'RAW_LOT',
        speciesId: speciesRow.id,
        dimensionId: dim4x1.id,
        stockLengthFt: 12,
        lengthSoldFt: 12,
        pieces: 2,
        sellingPricePerFt: 110,
      },
    ],
  }) as unknown as { total_kes: number; total_cogs_kes: number; gross_profit_kes: number };

  assert.equal(sale.total_kes, 2640);
  assert.equal(sale.total_cogs_kes, 1800);
  assert.equal(sale.gross_profit_kes, 840);

  const inv4x1PostSale = timber.getRawInventorySummary(db, { speciesId: speciesRow.id, dimensionId: dim4x1.id });
  assert.equal(inv4x1PostSale.categories[0].totalPieces, 2);
  assert.equal(inv4x1PostSale.categories[0].totalLinearFt, 24);

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Test 9: Business Name & Optional Logo Branding Persistence', () => {
  const { db, tmpDir } = setupIsolatedDb();

  const initialStatus = getAuthStatus(db);
  assert.equal(initialStatus.branding.businessName, 'Highland Timber & Joinery Ltd');
  assert.equal(initialStatus.branding.businessLogo, '');

  const samplePng =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  db.prepare(
    "INSERT INTO app_settings (key, value, updated_at) VALUES ('business_name', ?, '2026-12-02'), ('business_logo', ?, '2026-12-02') ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run('Rift Valley Timber Yard', samplePng);

  const updatedStatus = getAuthStatus(db);
  assert.equal(updatedStatus.branding.businessName, 'Rift Valley Timber Yard');
  assert.equal(updatedStatus.branding.businessLogo, samplePng);

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Test 10: App Owner-Controlled Ed25519 Licensing, Tamper Detection & Revocation', () => {
  const { db, tmpDir, actor } = setupIsolatedDb();

  // 1. Fresh DB starts in 14-day evaluation trial
  const trialStatus = licensing.getLicenseStatus(db);
  assert.equal(trialStatus.status, 'TRIAL');
  assert.equal(trialStatus.isOperational, true);
  assert.equal(trialStatus.daysRemaining, 14);
  assert.ok(trialStatus.installationId.startsWith('HTJ-'));

  // 2. App Owner claims authority (private key encrypted at rest with scrypt + AES-256-GCM)
  const claimRes = licensing.claimOwnerAuthority(db, actor, {
    ownerEmail: 'owner@buildersbench.co.ke',
    passcode: 'OwnerSecretMaster99!',
  });
  assert.ok(claimRes.ownerToken);
  assert.ok(claimRes.publicKeyPem.includes('BEGIN PUBLIC KEY'));

  // Wrong owner passcode rejected
  assert.throws(() => licensing.loginOwner(db, actor, { passcode: 'WrongPasscode' }));

  // Valid owner login unlocks in-memory session
  const loginRes = licensing.loginOwner(db, actor, { passcode: 'OwnerSecretMaster99!' });
  const ownerSession = licensing.getOwnerSession(loginRes.ownerToken);
  assert.ok(ownerSession);

  // 3. Issue a key for another installation -> rejected when activating on this installation
  const foreignIssue = licensing.issueOwnerLicense(db, ownerSession!, actor, {
    installationId: 'HTJ-0000-0000-0000',
    licenseeName: 'Other Yard',
    plan: 'STANDARD',
    maxUsers: 5,
    applyImmediately: false,
  });
  assert.throws(() => licensing.activateLicenseKey(db, actor, foreignIssue.licenseKey), /Installation ID/);

  // 4. Issue valid PRO_YARD key for this installation
  const issued = licensing.issueOwnerLicense(db, ownerSession!, actor, {
    installationId: trialStatus.installationId,
    licenseeName: 'The Builders Bench',
    plan: 'PRO_YARD',
    maxUsers: 8,
    expiresAt: '2099-12-31',
    applyImmediately: false,
  });

  // Tampered key must fail Ed25519 signature verification
  const tamperedKey = issued.licenseKey.slice(0, -4) + 'AAAA';
  assert.throws(() => licensing.activateLicenseKey(db, actor, tamperedKey), /signature verification failed/i);

  // Activate genuine key
  const active = licensing.activateLicenseKey(db, actor, issued.licenseKey);
  assert.equal(active.status, 'ACTIVE');
  assert.equal(active.isOperational, true);
  assert.equal(active.plan, 'PRO_YARD');
  assert.equal(active.maxUsers, 8);
  assert.equal(active.licenseeName, 'The Builders Bench');

  // 5. App Owner suspension & reinstatement
  const suspended = licensing.setInstallationSuspension(db, actor, {
    suspended: true,
    reason: 'Subscription payment overdue',
  });
  assert.equal(suspended.status, 'SUSPENDED');
  assert.equal(suspended.isOperational, false);

  const reinstated = licensing.setInstallationSuspension(db, actor, { suspended: false });
  assert.equal(reinstated.status, 'ACTIVE');
  assert.equal(reinstated.isOperational, true);

  // 6. Revoking the active licence immediately locks the installation and blocks re-activation
  const rev = licensing.revokeOwnerLicense(db, actor, issued.licenseKey ? active.licenseId : '', 'Contract cancelled');
  assert.equal(rev.licenseStatus.isOperational, false);
  assert.throws(() => licensing.activateLicenseKey(db, actor, issued.licenseKey), /revoked/i);

  licensing.logoutOwnerSession(loginRes.ownerToken);
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Test 11: Fresh Windows Installation Starts at Registration & Saves Business Branding', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'timber-erp-fresh-'));
  const dbPath = path.join(tmpDir, 'fresh.db');
  const db = openDatabase(dbPath);

  // Fresh install must report bootstrapped=false so new Windows users register from scratch
  const beforeReg = getAuthStatus(db);
  assert.equal(beforeReg.bootstrapped, false);

  const registered = bootstrapFirstAdmin(db, {
    businessName: 'Eldoret Sawmills & Joinery Ltd',
    businessLocation: 'Uganda Road, Eldoret',
    businessPhone: '+254 711 222 333',
    username: 'director1',
    fullName: 'Jane Kiprop',
    email: 'jane@eldoretsawmills.co.ke',
    password: 'FreshPassword123',
  });
  assert.ok(registered.token);
  assert.equal(registered.user.username, 'director1');
  assert.equal(registered.user.roleName, 'Admin');

  const afterReg = getAuthStatus(db);
  assert.equal(afterReg.bootstrapped, true);
  assert.equal(afterReg.branding.businessName, 'Eldoret Sawmills & Joinery Ltd');

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
