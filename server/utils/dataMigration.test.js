/**
 * data Migration (test)
 *
 * Server helper used by routes and services.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';

const tempDirectory = mkdtempSync(path.join(tmpdir(), 'voix-legacy-migration-'));
process.env.DB_PATH = path.join(tempDirectory, 'migration-test.db');
process.env.NODE_ENV = 'test';

const { default: db } = await import('../db.js');
const { importLegacyFiles, readMigrationFile } = await import('./dataMigration.js');

after(() => {
  db.close();
  rmSync(tempDirectory, { recursive: true, force: true });
});

function workbookFile(originalname, rows, sheetName = 'Sheet1') {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), sheetName);
  return { originalname, buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) };
}

function csvFile(originalname, rows) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Sheet1');
  return { originalname, buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'csv' }) };
}

function htmlIncomeFile(grossAmount = 10750) {
  const record = `{
    date: "1/12/2025", invNo: "HTML-INV-001", customerName: "Amina Test",
    customerType: "Enterprise", category: "Monthly Bandwidth Subscription",
    description: "HTML day-book subscription", grossAmount: ${grossAmount},
    isVatExempt: false, vatRate: 7.5, vatAmount: 750, netAmount: 10000,
    paymentMode: "Cash", durationMonths: 1, nextDueDate: "2/12/2025", receivedBy: "Ada"
  }`;
  return {
    originalname: 'IncomeDayBook.html',
    buffer: Buffer.from(`<script>const INITIAL_INCOME_RECORDS = [${record}];</script>`, 'utf8')
  };
}

function excelDateSerial(isoDate) {
  const [year, month, day] = isoDate.split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000) + 25569;
}

function profileHistoryTab(name, voixNo, address, dateSerial, reference) {
  const rows = Array.from({ length: 11 }, () => []);
  rows[2][0] = 'Customer Name';
  rows[2][1] = name;
  rows[3][0] = 'Voix Number';
  rows[3][1] = voixNo;
  rows[4][0] = 'Physical Address';
  rows[4][1] = address;
  rows[5][0] = 'Account Status';
  rows[5][1] = 'Active';
  rows[10][4] = dateSerial;
  rows[10][5] = 14000;
  rows[10][6] = 'Cash';
  rows[10][7] = reference;
  rows[10][8] = dateSerial + 30;
  rows[10][11] = dateSerial;
  rows[10][12] = '9:30 AM';
  rows[10][13] = 'Operator';
  rows[10][14] = 'Connectivity';
  rows[10][15] = 'Customer reported an outage';
  rows[10][16] = 'Replaced damaged drop cable';
  rows[10][17] = 'Resolved';
  return XLSX.utils.aoa_to_sheet(rows);
}

function legacyFiles({
  monthlyPayment = 9000,
  incomeGross = 10750,
  expenseAmount = 5000,
  unvoucheredExpenseAmount = 2000,
  queryStatus = 'Closed',
  sparseIssue = 'Old ticket description',
  deploymentStatus = 'In Progress',
  oldDeploymentStatus = 'Awaiting Splicing',
  includeInvalidExpense = true
} = {}) {
  const profileRows = [
    ['Name', 'VoixNumber', 'MAC', 'ServiceType', 'Payment Schedule', 'Amount Payable', 'Last Payment Date', 'Next Due Date', 'January 2025'],
    ['Amina Test', 'VN-C-001', 'AA:BB:CC:DD', 'Enterprise', 'Monthly', 12000, '31/12/2024', '15/01/2025', monthlyPayment]
  ];
  const expenseRows = [
    ['Date', 'Particulars', 'Amount', 'Voucher No', 'Category', 'Approved By'],
    ['1/10/2025', 'Field transport', expenseAmount, 'VCH-001', 'Field Maintenance', 'Musa'],
    ['1/11/2025', 'Unvouchered utility expense', unvoucheredExpenseAmount, '', 'Utilities', 'Musa'],
    ...(includeInvalidExpense ? [['31/02/2025', 'Invalid date entry', 100, 'VCH-INVALID', 'Other Expenses', 'Musa']] : [])
  ];

  return [
    workbookFile('Profiles.xlsx', profileRows),
    csvFile('Clients.csv', [['ClientName', 'Plan'], ['Sample Client', '25 Mbps']]),
    workbookFile('Income.xlsx', [
      ['Date', 'Invoice No', 'Customer Name', 'Customer Type', 'Category', 'Description', 'Gross Amount', 'VAT Exempt', 'VAT Rate', 'VAT Amount', 'Net Amount', 'Payment Mode', 'Duration Months', 'Next Due Date', 'Received By'],
      ['1/9/2025', 'INC-001', 'Amina Test', 'Enterprise', 'Monthly Bandwidth Subscription', 'Legacy income record', incomeGross, 'No', 7.5, 750, incomeGross - 750, 'Bank Transfer', 1, '2/9/2025', 'Ada']
    ]),
    htmlIncomeFile(),
    workbookFile('Deployment.xlsx', [
      ['VND', 'Customer', 'Location', 'Status', 'Service Type', 'Amount Paid', 'Date of Payment', 'Payment Method', 'Email'],
      ['VND-001', 'Amina Test', 'Ikoyi Road', deploymentStatus, 'Dedicated Internet', 50000, '1/10/2025', 'Cash', 'amina@example.test']
    ]),
    workbookFile('OldDeployment.xlsx', [
      ['Customer', 'Location', 'Status'],
      ['Sample Client', 'Lekki', oldDeploymentStatus]
    ]),
    workbookFile('Queries.xlsx', [
      ['VNQ', 'Date Received', 'Issue', 'Status', 'Customer Name', 'Customer IP', 'Resolution Date Time', 'Resolution By'],
      ['VNQ-001', '1/8/2025', 'Fiber outage', queryStatus, 'Amina Test', '10.0.0.1', '1/8/2025 11:20 AM', 'NOC']
    ]),
    workbookFile('OldQueries.xlsx', [
      ['Issue', 'Status'],
      [sparseIssue, 'Open']
    ]),
    workbookFile('ExpenseDayBook.xlsx', expenseRows)
  ];
}

test('a staff roster creates real accounts, never customer profiles', async () => {
  // This used to assert that rosters were refused outright. Refusing a staff
  // list with "not supported" was the least useful thing the importer did:
  // an employee list is exactly what an ERP is for.
  const file = csvFile('synthetic-roster.csv', [
    ['Employee ID', 'Name', 'Email', 'Service Plan'],
    ['EMP-SYNTH-EXAMPLE', 'Synthetic Staff Example', 'synthetic-staff-example@example.test', 'Network']
  ]);
  assert.equal(readMigrationFile(file)[0].kind, 'staff');
  const result = await importLegacyFiles([file]);
  const staff = result.summaries.find((summary) => summary.type === 'Staff accounts');
  assert.ok(staff, 'the roster reports as staff accounts');
  assert.equal(staff.staffCreated, 1);
  assert.equal(staff.rejectedRows, undefined);
  // The account exists, carries a generated password exactly once, and granted
  // no privileged role from the file.
  const created = staff.newAccounts[0];
  assert.equal(created.fullname, 'Synthetic Staff Example');
  assert.match(created.password, /^[A-HJ-NP-Z2-9]{12}$/);
  assert.ok(!['GM', 'Management', 'Dev', 'Admin'].some((role) => created.roles.includes(role)));
  const stored = db.prepare("SELECT * FROM users WHERE lower(username) = 'synthetic-staff-example'").get();
  assert.ok(stored, 'the account was written');
  assert.ok(!JSON.stringify(stored).includes(created.password), 'the password is never stored in clear text');
  // And it did not become a subscriber.
  assert.equal(db.prepare("SELECT count(*) AS n FROM customers WHERE name = 'Synthetic Staff Example'").get().n, 0);
});

test('re-importing a roster updates people instead of duplicating them', async () => {
  const roster = (department, role) => csvFile('synthetic-roster-update.csv', [
    ['Employee ID', 'Full Name', 'Username', 'Email', 'Department', 'Role'],
    ['EMP-SYNTH-7001', 'Synthetic Roster Person', 'synthetic-roster-person', 'synthetic-roster-person@example.test', department, role]
  ]);
  const first = await importLegacyFiles([roster('Fiber Operations', 'Fiber')]);
  assert.equal(first.summaries.find((s) => s.type === 'Staff accounts').staffCreated, 1);

  const second = await importLegacyFiles([roster('Customer Care', 'Customer Service')]);
  const staff = second.summaries.find((s) => s.type === 'Staff accounts');
  assert.equal(staff.staffCreated, 0, 'no duplicate account is created');
  assert.equal(staff.staffUpdated, 1);
  // One human, one row.
  const count = db.prepare("SELECT count(*) AS n FROM users WHERE lower(username) = 'synthetic-roster-person'").get().n;
  assert.equal(count, 1);
  const stored = db.prepare("SELECT department, roles FROM users WHERE lower(username) = 'synthetic-roster-person'").get();
  assert.equal(stored.department, 'Customer Care');
  assert.deepEqual(JSON.parse(stored.roles), ['Customer Service']);
});

test('a roster row that clashes with an existing person is reported, not silently duplicated', async () => {
  const file = csvFile('roster-clash.csv', [
    ['Full Name', 'Username', 'Email', 'Department', 'Role'],
    ['Synthetic Complete Stranger', 'synthetic-roster-person', 'stranger@example.test', 'Fiber Operations', 'Fiber']
  ]);
  const result = await importLegacyFiles([file]);
  const staff = result.summaries.find((s) => s.type === 'Staff accounts');
  assert.equal(staff.staffCreated, 0);
  assert.equal(staff.rejectedRows[0].reason, 'username "synthetic-roster-person" already belongs to Synthetic Roster Person');
});

test('a staff roster that also carries customer columns imports the staff, not the customers', async () => {
  // Regression: the roster guard only fired when *no* customer column was
  // present, so a roster listing each technician's assigned accounts fell
  // through to the customer importer and created fake subscribers from staff
  // rows — the most expensive mistake this importer can make. It must now
  // import the staff and still refuse to invent customers from the same rows.
  const file = csvFile('roster-with-accounts.csv', [
    ['Employee ID', 'Full Name', 'Department', 'Customer Name', 'Voix Number'],
    ['EMP-SYNTH-9001', 'Synthetic Technician', 'Fiber Operations', 'Synthetic Subscriber Ltd', 'VN-SYNTH-0001']
  ]);
  assert.equal(readMigrationFile(file)[0].kind, 'staff');
  const result = await importLegacyFiles([file]);
  assert.equal(result.summaries.find((s) => s.type === 'Staff accounts').staffCreated, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM customers WHERE name = 'Synthetic Subscriber Ltd'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM customers WHERE name = 'Synthetic Technician'").get().n, 0);
});

test('roster shapes that real HR exports produce all import', async () => {
  // The reported failure was a roster that produced "Not recognized". Each shape
  // below is a real export convention; every one must create accounts, and none
  // may be mistaken for customers.
  const shapes = [
    // Split names — the most common HR layout, and the one that failed first.
    ['split names', ['Surname', 'First Name', 'Department', 'Role'], ['Obi', 'Ada Obi Split', 'Fiber Operations', 'Fiber']],
    // Split names from a system that says Last/First.
    ['last/first', ['Employee ID', 'First Name', 'Last Name', 'Department'], ['EMP-ROSTR-1', 'Ada Last First', 'Obi', 'Fiber']],
    // Payroll vocabulary: no "employee", no "department".
    ['personnel', ['Personnel No', 'Personnel Name', 'Grade', 'Section'], ['P-1', 'Ken Bello', 'Officer', 'Finance']],
    // The shape that started this: full name, role, and the accounts covered.
    ['with accounts', ['Full Name', 'Department', 'Role', 'Customer Name'], ['Jane Doe Accounts', 'Fiber Operations', 'Fiber', 'Synthetic Account Owner Ltd']],
    // A payroll export that names people with one column.
    ['payroll', ['Payroll ID', 'Name', 'Designation', 'Status'], ['PR-1', 'Musa Ali', 'Technician', 'Active']]
  ];

  for (const [label, headers, values] of shapes) {
    const file = csvFile(`roster-${label.replace(/[^a-z]+/g, '-')}.csv`, [headers, values]);
    assert.equal(readMigrationFile(file)[0].kind, 'staff', `${label} must be classified as a staff roster`);
    const result = await importLegacyFiles([file]);
    const staff = result.summaries.find((summary) => summary.type === 'Staff accounts');
    assert.equal(staff?.staffCreated, 1, `${label} must create exactly one account`);
    // Whatever the name convention, a person is not a subscriber.
    assert.equal(
      db.prepare('SELECT count(*) AS n FROM customers WHERE name LIKE ?').get(`%${values[1]}%`).n,
      0,
      `${label} must not create a customer from a staff name`
    );
  }
});

test('an employee sheet that also lists customer accounts still imports staff, not subscribers', async () => {
  const file = csvFile('technician-accounts.csv', [
    ['Employee ID', 'Full Name', 'Department', 'Customer Name', 'Voix Number'],
    ['EMP-SYNTH-ROSTR', 'Synthetic Roster Technician', 'Fiber Operations', 'Synthetic Roster Account Ltd', 'VN-ROSTR-1']
  ]);
  assert.equal(readMigrationFile(file)[0].kind, 'staff');
  const result = await importLegacyFiles([file]);
  assert.equal(result.summaries.find((s) => s.type === 'Staff accounts')?.staffCreated, 1);
  // The whole reason the staff guard outranks the customer one.
  assert.equal(db.prepare("SELECT count(*) AS n FROM customers WHERE name = 'Synthetic Roster Account Ltd'").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM customers WHERE name = 'Synthetic Roster Technician'").get().n, 0);
});

test('a sales pipeline export is recognized, imported once, and updated on re-import', async () => {
  const file = csvFile('sales-pipeline.csv', [
    ['Demo Lead ID (reference only)', 'Customer / Company Name', 'Customer Type', 'Contact Email', 'Contact Phone', 'Location', 'Survey Details', 'Proposed Plan', 'Expected Value NGN', 'Stage', 'Notes'],
    ['SALE-SYNTH-001', 'Synthetic Orchid Apartments', 'FTTH', 'orchid@example.test', '08000000001', 'Synthetic Estate', 'Survey pending', 'FTTH 30 Mbps', '32500', 'Lead', 'Synthetic'],
    ['SALE-SYNTH-002', 'Synthetic Cedar Park', 'Enterprise', 'cedar@example.test', '08000000002', 'Synthetic Park', 'Fiber check requested', 'Dedicated 50 Mbps', '80000', 'closing/won', 'Synthetic']
  ]);
  assert.equal(readMigrationFile(file)[0]?.kind, 'sales', 'recognizes a sales pipeline export by its Stage column');

  const first = await importLegacyFiles([file]);
  const summary = first.summaries.find((entry) => entry.type === 'Sales pipeline');
  assert.ok(summary, JSON.stringify(first.summaries));
  assert.equal(summary.salesCreated, 2);
  assert.equal(summary.rowsSkipped, 0);

  // Stage vocabulary is normalised: the sheet said "closing/won".
  const won = db.prepare("SELECT stage, amount, proposed_plan FROM sales_pipeline WHERE customer_name = 'Synthetic Cedar Park'").get();
  assert.equal(won.stage, 'Closing/Won');
  assert.equal(won.amount, 80000);

  // Re-importing the same export updates rather than duplicating: a pipeline
  // with the same lead twice cannot be worked.
  const second = await importLegacyFiles([file]);
  const secondSummary = second.summaries.find((entry) => entry.type === 'Sales pipeline');
  assert.equal(secondSummary.salesCreated, 0);
  assert.equal(secondSummary.salesUpdated, 2);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sales_pipeline WHERE customer_name LIKE 'Synthetic %Park' OR customer_name LIKE 'Synthetic Orchid%'").get().n, 2);
});

test('a recognized file never produces a "Not recognized" row, and an unknown one explains itself', async () => {
  const known = csvFile('income-ok.csv', [
    ['Date', 'Invoice Number', 'Customer Name', 'Customer Type', 'Category', 'Gross Amount'],
    ['2026-01-15', 'INV-SYNTH-NOTREC-1', 'Synthetic NotRec Customer', 'FTTH', 'Imported Income', '2500']
  ]);
  // Parse only: this test is about classification, and importing here would
  // create a customer that the exact-count tests later in this file assert on.
  const knownSheets = readMigrationFile(known);
  assert.equal(knownSheets[0]?.kind, 'income', 'an income export is mapped');

  // An unmapped file must say what was seen, so the operator can act on it.
  // The header is deliberately unrelated to every mapped type *and* to the
  // fixtures the later tests in this file count, so this test cannot change
  // their totals.
  const unknown = csvFile('mystery.csv', [['Widget Code', 'Gizmo Serial', 'Colour Shade'], ['W-1', 'S-1', 'Blue']]);
  const unknownReport = await importLegacyFiles([unknown]);
  const note = unknownReport.summaries.find((summary) => summary.type === 'Not recognized');
  assert.ok(note, 'an unmapped file is reported');
  assert.ok(note.observedHeaders.includes('Widget Code'), `expected observed headers, got ${JSON.stringify(note.observedHeaders)}`);
  // The unmapped file is archived (so it is never lost) but creates no records.
  const archived = db.prepare('SELECT count(*) AS count FROM import_archives WHERE original_name = ?').get('mystery.csv');
  assert.equal(archived.count, 1, 'an unrecognised file is still archived');
  assert.match(note.message, /Recognised files are/);
});

test('imports the supported legacy account, payment, income, expense, query and deployment formats repeatably', async () => {
  const files = legacyFiles();

  const profiles = readMigrationFile(files[0]);
  assert.equal(profiles[0]?.kind, 'customers', 'recognizes the legacy Name / VoixNumber profile layout');
  assert.equal(readMigrationFile(files[1])[0]?.kind, 'customers', 'recognizes a client list with ClientName and Plan');
  assert.equal(readMigrationFile(files[3])[0]?.kind, 'income', 'recognizes the embedded HTML income export');
  assert.equal(readMigrationFile(files[4])[0]?.kind, 'deployments', 'recognizes a VND deployment export');
  assert.equal(readMigrationFile(files[5])[0]?.kind, 'deployments', 'recognizes the older Customer / Location / Status layout');
  assert.equal(readMigrationFile(files[6])[0]?.kind, 'queries', 'recognizes a VNQ query export');
  assert.equal(readMigrationFile(files[7])[0]?.kind, 'queries', 'recognizes the older Issue / Status query layout');
  assert.equal(readMigrationFile(files[8])[0]?.kind, 'daybook', 'recognizes an expense day book with an Amount column');

  const firstImport = await importLegacyFiles(files);
  assert.ok(firstImport.summaries.every((summary) => summary.type !== 'Import error'), JSON.stringify(firstImport.summaries));

  const amina = db.prepare('SELECT * FROM customers WHERE voix_no = ?').get('VN-C-001');
  const sample = db.prepare('SELECT * FROM customers WHERE name = ?').get('Sample Client');
  assert.ok(amina);
  assert.equal(amina.customer_type, 'Enterprise');
  assert.equal(amina.last_payment_date, '2025-01-10');
  assert.equal(amina.next_due_date, '2025-01-15');
  assert.equal(amina.service_plan, 'Enterprise');
  assert.equal(amina.email, 'amina@example.test');
  assert.equal(sample.service_plan, '25 Mbps');

  const monthlyHistory = db.prepare("SELECT * FROM accounting_ledger WHERE inv_no LIKE 'MIG-%-202501'").get();
  assert.equal(monthlyHistory?.gross_amount, 9000);
  assert.equal(monthlyHistory?.customer_id, amina.id);
  assert.equal(db.prepare("SELECT count(*) AS count FROM accounting_ledger WHERE inv_no = 'INC-001'").get().count, 1);
  assert.equal(db.prepare("SELECT count(*) AS count FROM accounting_ledger WHERE inv_no = 'HTML-INV-001'").get().count, 1);
  assert.equal(db.prepare("SELECT count(*) AS count FROM accounting_ledger WHERE inv_no = 'MIG-DAYBOOK-VCH-001'").get().count, 1);
  assert.equal(db.prepare("SELECT count(*) AS count FROM accounting_ledger WHERE type = 'Expense'").get().count, 2);
  assert.equal(db.prepare("SELECT count(*) AS count FROM accounting_ledger WHERE category = 'Installation & Setup Fee'").get().count, 1);
  assert.equal(db.prepare('SELECT count(*) AS count FROM deployments').get().count, 2);
  assert.equal(db.prepare("SELECT customer_id FROM deployments WHERE external_ref = 'VND-001'").get().customer_id, amina.id);
  assert.equal(db.prepare("SELECT customer_type FROM deployments WHERE external_ref = 'VND-001'").get().customer_type, 'Enterprise');
  const deploymentPayment = db.prepare(`
    SELECT * FROM accounting_ledger
    WHERE type = 'Income' AND category = 'Installation & Setup Fee'
      AND reference_id = (SELECT id FROM deployments WHERE external_ref = 'VND-001')
  `).get();
  assert.equal(deploymentPayment?.gross_amount, 50000);
  assert.equal(deploymentPayment?.payment_mode, 'Cash');
  assert.equal(deploymentPayment?.entry_date, '2025-01-10');
  assert.equal(db.prepare("SELECT amount_paid FROM customers WHERE id = ?").get(amina.id).amount_paid, 50000);
  assert.equal(db.prepare("SELECT count(*) AS count FROM deployments WHERE external_ref LIKE 'MIG-DEPLOYMENT-%'").get().count, 1);
  assert.ok(db.prepare("SELECT inv_no FROM accounting_ledger WHERE description = 'Unvouchered utility expense'").get()?.inv_no.startsWith('MIG-DAYBOOK-'));
  assert.equal(db.prepare('SELECT count(*) AS count FROM tickets').get().count, 2);
  assert.equal(db.prepare("SELECT customer_id FROM tickets WHERE external_ref = 'VNQ-001'").get().customer_id, amina.id);
  assert.equal(db.prepare("SELECT status FROM tickets WHERE external_ref = 'VNQ-001'").get().status, 'Closed');
  assert.equal(
    db.prepare("SELECT resolution_datetime FROM tickets WHERE external_ref = 'VNQ-001'").get().resolution_datetime,
    '2025-01-08 11:20 AM'
  );
  assert.equal(db.prepare("SELECT count(*) AS count FROM tickets WHERE external_ref LIKE 'MIG-QUERY-%'").get().count, 1);
  assert.equal(firstImport.summaries.find((summary) => summary.source === 'ExpenseDayBook.xlsx')?.rowsSkipped, 1);

  const secondImport = await importLegacyFiles(legacyFiles({
    monthlyPayment: 9500,
    incomeGross: 11750,
    expenseAmount: 5500,
    unvoucheredExpenseAmount: 2500,
    queryStatus: 'Escalated',
    sparseIssue: 'Updated old ticket description',
    deploymentStatus: 'Completed',
    oldDeploymentStatus: 'Completed'
  }));
  assert.ok(secondImport.summaries.every((summary) => summary.type !== 'Import error'), JSON.stringify(secondImport.summaries));

  assert.equal(db.prepare("SELECT count(*) AS count FROM customers").get().count, 2);
  assert.equal(db.prepare("SELECT count(*) AS count FROM accounting_ledger").get().count, 6);
  assert.equal(db.prepare('SELECT count(*) AS count FROM deployments').get().count, 2);
  assert.equal(db.prepare('SELECT count(*) AS count FROM tickets').get().count, 2);
  assert.equal(db.prepare("SELECT gross_amount FROM accounting_ledger WHERE inv_no LIKE 'MIG-%-202501'").get().gross_amount, 9500);
  assert.equal(db.prepare("SELECT gross_amount FROM accounting_ledger WHERE inv_no = 'INC-001'").get().gross_amount, 11750);
  assert.equal(db.prepare("SELECT gross_amount FROM accounting_ledger WHERE inv_no = 'MIG-DAYBOOK-VCH-001'").get().gross_amount, 5500);
  assert.equal(db.prepare("SELECT gross_amount FROM accounting_ledger WHERE description = 'Unvouchered utility expense'").get().gross_amount, 2500);
  assert.equal(db.prepare("SELECT status FROM tickets WHERE external_ref = 'VNQ-001'").get().status, 'Escalated');
  assert.equal(db.prepare("SELECT description FROM tickets WHERE external_ref LIKE 'MIG-QUERY-%'").get().description, 'Updated old ticket description');
  assert.equal(db.prepare("SELECT status FROM deployments WHERE external_ref = 'VND-001'").get().status, 'Completed');
  assert.equal(db.prepare("SELECT status FROM deployments WHERE external_ref LIKE 'MIG-DEPLOYMENT-%'").get().status, 'Completed');

  const unchangedImport = await importLegacyFiles(legacyFiles({
    monthlyPayment: 9500,
    incomeGross: 11750,
    expenseAmount: 5500,
    unvoucheredExpenseAmount: 2500,
    queryStatus: 'Escalated',
    sparseIssue: 'Updated old ticket description',
    deploymentStatus: 'Completed',
    oldDeploymentStatus: 'Completed'
  }));
  assert.ok(unchangedImport.summaries.every((summary) => summary.type !== 'Import error'), JSON.stringify(unchangedImport.summaries));
  assert.equal(unchangedImport.totals.paymentEntriesImported || 0, 0);
  assert.equal(unchangedImport.totals.ledgerEntriesImported || 0, 0);
  assert.equal(db.prepare("SELECT count(*) AS count FROM accounting_ledger").get().count, 6);
});

test('batches profile tabs, parses numeric Excel dates, and preserves the original workbook on repeat imports', async () => {
  const workbook = XLSX.utils.book_new();
  const dateSerial = excelDateSerial('2025-01-15');
  XLSX.utils.book_append_sheet(workbook, profileHistoryTab('Profile History One', 'VN-PROFILE-TEST-001', 'House 12', dateSerial, 'PROFILE-REF-001'), '001');
  XLSX.utils.book_append_sheet(workbook, profileHistoryTab('Profile History Two', 'VN-PROFILE-TEST-002', 'House 14', dateSerial + 1, 'PROFILE-REF-002'), '002');
  const file = {
    originalname: 'VOIX Customer Profile Sheet - profile-history-fixture.xlsx',
    buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' })
  };

  const firstImport = await importLegacyFiles([file]);
  assert.equal(firstImport.summaries.filter((summary) => summary.type === 'Customer profile history').length, 1);
  const summary = firstImport.summaries.find((item) => item.type === 'Customer profile history');
  assert.equal(summary.profileTabsImported, 2);
  assert.equal(summary.profileTabsFailed, 0);
  assert.equal(summary.paymentRowsImported, 2);
  assert.equal(summary.supportRowsImported, 2);
  assert.equal(summary.unlinkedProfiles, 0);

  const payments = db.prepare(`
    SELECT source_sheet, date_paid, amount, expiry_date
    FROM legacy_customer_payments
    WHERE source_name = ?
    ORDER BY source_sheet
  `).all(file.originalname);
  assert.deepEqual(payments, [
    { source_sheet: '001', date_paid: '2025-01-15', amount: 14000, expiry_date: '2025-02-14' },
    { source_sheet: '002', date_paid: '2025-01-16', amount: 14000, expiry_date: '2025-02-15' }
  ]);
  const support = db.prepare(`
    SELECT source_sheet, event_date, details, status
    FROM legacy_customer_support_history
    WHERE source_name = ?
    ORDER BY source_sheet
  `).all(file.originalname);
  assert.deepEqual(support, [
    { source_sheet: '001', event_date: '2025-01-15', details: 'Customer reported an outage', status: 'Resolved' },
    { source_sheet: '002', event_date: '2025-01-16', details: 'Customer reported an outage', status: 'Resolved' }
  ]);

  const archive = db.prepare('SELECT file_data FROM import_archives WHERE sha256 = ?')
    .get(firstImport.summaries.find((item) => item.type === 'Original file archived').fileSha256);
  assert.ok(Buffer.from(archive.file_data).equals(file.buffer), 'archived bytes should match the submitted workbook');

  const secondImport = await importLegacyFiles([file]);
  assert.equal(secondImport.summaries.find((item) => item.type === 'Customer profile history')?.profileTabsFailed, 0);
  assert.equal(db.prepare('SELECT count(*) AS count FROM legacy_customer_payments WHERE source_name = ?').get(file.originalname).count, 2);
  assert.equal(db.prepare('SELECT count(*) AS count FROM legacy_customer_support_history WHERE source_name = ?').get(file.originalname).count, 2);
  assert.equal(db.prepare('SELECT count(*) AS count FROM import_archives WHERE sha256 = ?').get(firstImport.summaries.find((item) => item.type === 'Original file archived').fileSha256).count, 1);
});

test('client-list duplicate placeholder headers keep the first address and preserve both raw cells', async () => {
  const file = workbookFile('VOIX NETWORKS CLIENT LIST.xlsx', [
    ['Column 1', 'Service Type', 'Customer ID', 'MAC Address', 'Name', 'Column 1', 'Novemeber 2026'],
    ['Synthetic house 44', 'FTTH', 'VN-TEST-HEADER-01', 'AA:BB', 'Header Fixture', 'formula-result', 12000]
  ], 'SALES SHEET');
  const sheet = readMigrationFile(file)[0];
  assert.equal(sheet.rows[0]['column 1'], 'Synthetic house 44');
  assert.equal(sheet.rows[0].__rawCells[5], 'formula-result');
  const result = await importLegacyFiles([file]);
  assert.ok(result.summaries.every((summary) => summary.type !== 'Import error'));
  assert.equal(db.prepare('SELECT address FROM customers WHERE voix_no = ?').get('VN-TEST-HEADER-01').address, 'Synthetic house 44');
  assert.equal(db.prepare("SELECT gross_amount FROM accounting_ledger WHERE inv_no = 'MIG-VN-TEST-HEADER-01-202611'").get().gross_amount, 12000);
});

test('customers with distinct identifiers but the same name are not overwritten during import', async () => {
  const file = workbookFile('Duplicate names.xlsx', [
    ['Customer ID', 'Name', 'Service Type'],
    ['VN-TEST-NAME-01', 'Same Name Fixture', 'FTTH'],
    ['VN-TEST-NAME-02', 'Same Name Fixture', 'FTTH']
  ]);
  for (let i = 0; i < 2; i += 1) {
    const result = await importLegacyFiles([file]);
    assert.ok(result.summaries.every((summary) => summary.type !== 'Import error'));
  }
  const rows = db.prepare("SELECT voix_no FROM customers WHERE name = 'Same Name Fixture' ORDER BY voix_no").all();
  assert.deepEqual(rows.map((row) => row.voix_no), ['VN-TEST-NAME-01', 'VN-TEST-NAME-02']);
});

test('ambiguous names do not update arbitrary customers or attach profile history to a conflicting identifier', async () => {
  const customers = workbookFile('Ambiguous Customers.xlsx', [
    ['Customer ID', 'Name', 'Service Type'],
    ['VN-AMBIG-01', 'Ambiguous Name Fixture', 'FTTH'],
    ['VN-AMBIG-02', 'Ambiguous Name Fixture', 'FTTH']
  ]);
  importLegacyFiles([customers]);
  const noId = workbookFile('Name Only.xlsx', [
    ['Name', 'Service Type', 'Phone Number'],
    ['Ambiguous Name Fixture', 'FTTH', 'synthetic-phone']
  ]);
  const result = await importLegacyFiles([noId]);
  assert.equal(result.summaries.find((entry) => entry.type === 'Customer accounts').rowsSkipped, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM customers WHERE name = ? AND phone = ?").get('Ambiguous Name Fixture', 'synthetic-phone').count, 0);

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, profileHistoryTab('Ambiguous Name Fixture', 'VN-AMBIG-03', 'Synthetic address', excelDateSerial('2025-01-01'), 'SYNTHETIC-REFERENCE'), '001');
  XLSX.utils.book_append_sheet(workbook, profileHistoryTab('Ambiguous Name Fixture', '', 'Synthetic address', excelDateSerial('2025-01-02'), 'SYNTHETIC-REFERENCE-2'), '002');
  const profile = { originalname: 'VOIX Customer Profile Sheet - ambiguous fixture.xlsx', buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) };
  const profileResult = await importLegacyFiles([profile]);
  assert.equal(profileResult.summaries.find((entry) => entry.type === 'Customer profile history').unlinkedProfiles, 1);
  const third = db.prepare('SELECT id FROM customers WHERE voix_no = ?').get('VN-AMBIG-03');
  assert.ok(third);
  const history = db.prepare('SELECT source_sheet, customer_id FROM legacy_customer_payments WHERE source_name = ? ORDER BY source_sheet').all(profile.originalname);
  assert.deepEqual(history, [{ source_sheet: '001', customer_id: third.id }, { source_sheet: '002', customer_id: null }]);
});

test('conflicting query identifiers stay unlinked and unmatched deployments are reported', async () => {
  importLegacyFiles([workbookFile('conflict-customers.xlsx', [
    ['Customer ID', 'Name', 'Service Type', 'IP Address'],
    ['VN-CONFLICT-A', 'Conflict Fixture A', 'FTTH', '192.0.2.11'],
    ['VN-CONFLICT-B', 'Conflict Fixture B', 'FTTH', '192.0.2.12']
  ])]);
  const files = [
    workbookFile('conflict-queries.xlsx', [
      ['VNQ', 'Issue', 'Status', 'Customer Name', 'Customer IP'],
      ['VNQ-CONFLICT', 'Synthetic problem', 'Open', 'Conflict Fixture A', '192.0.2.12'],
      ['VNQ-AGREE', 'Synthetic problem', 'Open', 'Conflict Fixture A', '192.0.2.11'],
      ['VNQ-NAME', 'Synthetic problem', 'Open', 'Conflict Fixture A', '']
    ]),
    workbookFile('unmatched-deployments.xlsx', [
      ['VND', 'Customer', 'Location', 'Status', 'Amount Paid', 'Date of Payment'],
      ['VND-UNMATCHED', 'Missing Synthetic Customer', 'Synthetic location', 'Completed', 1000, '1/10/2025']
    ])
  ];
  const result = await importLegacyFiles(files);
  assert.equal(result.summaries.find((item) => item.type === 'Customer queries / tickets').unlinkedCustomers, 1);
  assert.equal(result.summaries.find((item) => item.type === 'Deployments').unlinkedCustomers, 1);
  const customer = db.prepare('SELECT id FROM customers WHERE voix_no = ?').get('VN-CONFLICT-A');
  const tickets = db.prepare("SELECT external_ref, customer_id FROM tickets WHERE external_ref LIKE 'VNQ-%' AND external_ref IN ('VNQ-CONFLICT','VNQ-AGREE','VNQ-NAME') ORDER BY external_ref").all();
  assert.deepEqual(tickets, [
    { external_ref: 'VNQ-AGREE', customer_id: customer.id },
    { external_ref: 'VNQ-CONFLICT', customer_id: null },
    { external_ref: 'VNQ-NAME', customer_id: customer.id }
  ]);
  assert.equal(db.prepare('SELECT customer_id FROM deployments WHERE external_ref = ?').get('VND-UNMATCHED').customer_id, null);
});

test('deployment payments do not overwrite unrelated or ambiguous ledger entries', async () => {
  importLegacyFiles([workbookFile('ledger-fixture-customers.xlsx', [
    ['Customer ID', 'Name', 'Service Type'],
    ['VN-LEDGER-A', 'Ledger Fixture A', 'FTTH'],
    ['VN-LEDGER-B', 'Ledger Fixture B', 'FTTH'],
    ['VN-LEDGER-C', 'Ledger Fixture C', 'FTTH']
  ])]);
  const ids = Object.fromEntries(db.prepare("SELECT voix_no, id FROM customers WHERE voix_no LIKE 'VN-LEDGER-%'").all().map((row) => [row.voix_no, row.id]));
  const insert = db.prepare(`INSERT INTO accounting_ledger (customer_id, entry_date, inv_no, customer_name, type, category, description, gross_amount, net_amount, reference_id)
    VALUES (?, '2025-01-10', ?, ?, 'Income', 'Installation service', 'Original ledger row', 4200, 4200, ?)`);
  insert.run(ids['VN-LEDGER-B'], 'FOREIGN-FIXTURE', 'Ledger Fixture A', null);
  insert.run(ids['VN-LEDGER-C'], 'AMBIG-FIXTURE-1', 'Ledger Fixture C', null);
  insert.run(ids['VN-LEDGER-C'], 'AMBIG-FIXTURE-2', 'Ledger Fixture C', null);
  const file = workbookFile('ledger-fixture-deployments.xlsx', [
    ['VND', 'Customer', 'Location', 'Status', 'Amount Paid', 'Date of Payment'],
    ['VND-LEDGER-1', 'Ledger Fixture A', 'Fixture location', 'Completed', 4200, '1/10/2025'],
    ['VND-LEDGER-2', 'Ledger Fixture A', 'Fixture location', 'Completed', 4200, '1/10/2025'],
    ['VND-LEDGER-3', 'Ledger Fixture C', 'Fixture location', 'Completed', 4200, '1/10/2025']
  ]);
  for (let i = 0; i < 2; i += 1) {
    const result = await importLegacyFiles([file]);
    const summary = result.summaries.find((item) => item.type === 'Deployments');
    assert.equal(summary.ambiguousPayments, 1);
    assert.equal(summary.paymentEntriesImported, i === 0 ? 2 : 0);
  }
  const foreign = db.prepare('SELECT customer_id, description, reference_id FROM accounting_ledger WHERE inv_no = ?').get('FOREIGN-FIXTURE');
  assert.deepEqual(foreign, { customer_id: ids['VN-LEDGER-B'], description: 'Original ledger row', reference_id: null });
  assert.equal(db.prepare("SELECT count(*) AS count FROM accounting_ledger WHERE reference_id IN (SELECT id FROM deployments WHERE external_ref IN ('VND-LEDGER-1', 'VND-LEDGER-2'))").get().count, 2);
  assert.equal(db.prepare("SELECT count(*) AS count FROM accounting_ledger WHERE reference_id = (SELECT id FROM deployments WHERE external_ref = 'VND-LEDGER-3')").get().count, 0);
});

test('income rows with ambiguous customer names remain unlinked and are reported', async () => {
  importLegacyFiles([workbookFile('income-ambiguous-customers.xlsx', [
    ['Customer ID', 'Name', 'Service Type'],
    ['VN-INCOME-A', 'Income Ambiguous Fixture', 'FTTH'],
    ['VN-INCOME-B', 'Income Ambiguous Fixture', 'FTTH']
  ])]);
  const result = await importLegacyFiles([workbookFile('income-ambiguous.xlsx', [
    ['Date', 'Invoice No', 'Customer Name', 'Gross Amount'],
    ['1/10/2025', 'INC-AMBIG-FIXTURE', 'Income Ambiguous Fixture', 4200]
  ])]);
  assert.equal(result.summaries.find((item) => item.type === 'Income day book').unlinkedCustomers, 1);
  assert.equal(db.prepare('SELECT customer_id FROM accounting_ledger WHERE inv_no = ?').get('INC-AMBIG-FIXTURE').customer_id, null);
});

test('income and expense imports preserve conflicting ledger invoices', async () => {
  importLegacyFiles([workbookFile('invoice-guard-customers.xlsx', [
    ['Customer ID', 'Name', 'Service Type'],
    ['VN-INV-GUARD-A', 'Invoice Guard A', 'FTTH'],
    ['VN-INV-GUARD-B', 'Invoice Guard B', 'FTTH']
  ])]);
  const customer = db.prepare('SELECT id FROM customers WHERE voix_no = ?').get('VN-INV-GUARD-B');
  const insert = db.prepare(`INSERT INTO accounting_ledger (customer_id, entry_date, inv_no, customer_name, type, category, description, gross_amount, net_amount)
    VALUES (?, '2025-01-10', ?, ?, ?, 'Existing category', 'Original entry', 500, 500)`);
  insert.run(null, 'CONFLICT-EXPENSE', '', 'Expense');
  insert.run(customer.id, 'CONFLICT-INCOME', 'Invoice Guard B', 'Income');
  insert.run(customer.id, 'CONFLICT-SAME-NAME', 'Invoice Guard A', 'Income');
  insert.run(customer.id, 'MIG-DAYBOOK-CONFLICT', 'Invoice Guard B', 'Income');
  const result = await importLegacyFiles([
    workbookFile('invoice-collision-income.xlsx', [
      ['Date', 'Invoice No', 'Customer Name', 'Gross Amount'],
      ['1/10/2025', 'CONFLICT-EXPENSE', 'No Customer Created Fixture', 900],
      ['1/10/2025', 'CONFLICT-INCOME', 'Invoice Guard A', 900],
      ['1/10/2025', 'CONFLICT-SAME-NAME', 'Invoice Guard A', 900],
      ['1/10/2025', 'NEW-INVOICE-GUARD', 'Invoice Guard A', 900]
    ]),
    workbookFile('invoice-collision-expense.xlsx', [
      ['Date', 'Particulars', 'Amount', 'Voucher No'],
      ['1/10/2025', 'Different expense', 900, 'CONFLICT']
    ])
  ]);
  assert.equal(result.summaries.find((item) => item.type === 'Income day book').invoiceConflicts, 3);
  assert.equal(result.summaries.find((item) => item.type === 'Day book expenses').invoiceConflicts, 1);
  assert.equal(db.prepare("SELECT count(*) AS count FROM customers WHERE name = 'No Customer Created Fixture'").get().count, 0);
  assert.equal(db.prepare("SELECT count(*) AS count FROM accounting_ledger WHERE inv_no IN ('CONFLICT-EXPENSE','CONFLICT-INCOME','CONFLICT-SAME-NAME','MIG-DAYBOOK-CONFLICT') AND description = 'Original entry' AND gross_amount = 500").get().count, 4);
  assert.equal(db.prepare('SELECT gross_amount FROM accounting_ledger WHERE inv_no = ?').get('NEW-INVOICE-GUARD').gross_amount, 900);
});

test('formula results are reported and missing or error caches block the entire workbook without losing original bytes', async () => {
  const workbook = XLSX.utils.book_new();
  const accounts = XLSX.utils.aoa_to_sheet([
    ['Name', 'VoixNumber', 'ServiceType', 'Amount Payable'],
    ['Synthetic Formula Blocked', 'VN-FORMULA-BLOCKED', 'FTTH', 100]
  ]);
  accounts.D2 = { t: 'n', f: '50+50' }; // Missing cached result.
  XLSX.utils.book_append_sheet(workbook, accounts, 'Accounts');
  const another = XLSX.utils.aoa_to_sheet([
    ['Name', 'VoixNumber', 'ServiceType'], ['Synthetic Other Tab', 'VN-FORMULA-OTHER', 'FTTH']
  ]);
  another.D2 = { t: 'e', v: 7, f: '1/0' };
  another['!ref'] = 'A1:D2';
  XLSX.utils.book_append_sheet(workbook, another, 'Other');
  const file = { originalname: 'Synthetic Formula Blocked.xlsx', buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) };
  const report = await importLegacyFiles([file]);
  const formula = report.summaries.find((summary) => summary.type === 'Formula review');
  assert.equal(formula.formulaCells, 2);
  assert.equal(formula.unavailableFormulaCells, 2);
  assert.equal(formula.importBlocked, true);
  assert.deepEqual(formula.formulaLocations, [{ sheet: 'Accounts', cell: 'D2' }, { sheet: 'Other', cell: 'D2' }]);
  assert.equal(db.prepare("SELECT count(*) AS count FROM customers WHERE voix_no IN ('VN-FORMULA-BLOCKED', 'VN-FORMULA-OTHER')").get().count, 0);
  const archived = report.summaries.find((summary) => summary.type === 'Original file archived');
  assert.ok(Buffer.from(db.prepare('SELECT file_data FROM import_archives WHERE id = ?').get(archived.archiveId).file_data).equals(file.buffer));
});

test('cached formula values, including zero, are imported with an explicit stale-data warning', async () => {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Name', 'VoixNumber', 'ServiceType', 'Amount Payable'],
    ['Synthetic Cached Formula', 'VN-FORMULA-CACHED', 'FTTH', 100]
  ]);
  sheet.D2 = { t: 'n', f: '50+50', v: 100 };
  sheet.E2 = { t: 'n', f: '1-1', v: 0 };
  sheet['!ref'] = 'A1:E2';
  XLSX.utils.book_append_sheet(workbook, sheet, 'Accounts');
  const file = { originalname: 'Synthetic Formula Cached.xlsx', buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) };
  const report = await importLegacyFiles([file]);
  const formula = report.summaries.find((summary) => summary.type === 'Formula review');
  assert.equal(formula.formulaCells, 2);
  assert.equal(formula.unavailableFormulaCells, 0);
  assert.equal(formula.importBlocked, false);
  assert.match(formula.message, /stale/);
  assert.equal(db.prepare('SELECT amount_payable FROM customers WHERE voix_no = ?').get('VN-FORMULA-CACHED').amount_payable, 100);
});

test('CSV spreadsheet errors block only the affected file and preserve existing financial values', async () => {
  const id = 'VN-CSV-ERROR-SAFETY';
  importLegacyFiles([csvFile('csv-before.csv', [
    ['Name', 'VoixNumber', 'ServiceType', 'Amount Payable'],
    ['Synthetic CSV Error Account', id, 'FTTH', 1234]
  ])]);
  const bad = csvFile('csv-errors.csv', [
    ['Name', 'VoixNumber', 'ServiceType', 'Amount Payable'],
    ['Synthetic CSV Error Account', id, 'FTTH', '#DIV/0!'],
    ['Synthetic CSV Error Other', 'VN-CSV-ERROR-OTHER', 'FTTH', '#REF!']
  ]);
  const good = csvFile('csv-good.csv', [
    ['Name', 'VoixNumber', 'ServiceType', 'Amount Payable'],
    ['Synthetic CSV Valid Account', 'VN-CSV-VALID', 'FTTH', 0]
  ]);
  const report = await importLegacyFiles([bad, good]);
  const review = report.summaries.find((summary) => summary.type === 'CSV error review');
  assert.equal(review.errorCells, 2);
  assert.deepEqual(review.errorLocations.map((location) => location.cell), ['D2', 'D3']);
  assert.equal(db.prepare('SELECT amount_payable FROM customers WHERE voix_no = ?').get(id).amount_payable, 1234);
  assert.equal(db.prepare('SELECT count(*) AS count FROM customers WHERE voix_no = ?').get('VN-CSV-ERROR-OTHER').count, 0);
  assert.equal(db.prepare('SELECT amount_payable FROM customers WHERE voix_no = ?').get('VN-CSV-VALID').amount_payable, 0);
  const archived = report.summaries.find((summary) => summary.originalName === 'csv-errors.csv');
  assert.ok(Buffer.from(db.prepare('SELECT file_data FROM import_archives WHERE id = ?').get(archived.archiveId).file_data).equals(bad.buffer));
});
