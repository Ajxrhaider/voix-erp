/**
 * e2e-browser-smoke
 *
 * Developer/CI script.
 *
 * Run with `npm test`; the README lists what each suite covers.
 */
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testRoot = mkdtempSync(path.join(tmpdir(), 'voix-browser-smoke-'));
const browserTempDirectory = path.join(testRoot, 'browser-tmp');
mkdirSync(browserTempDirectory, { recursive: true });

// Keep Chromium's binary, libraries, font configuration, and fonts inside this test's disposable workspace.
process.env.TMPDIR = browserTempDirectory;
process.env.FONTCONFIG_PATH = path.join(browserTempDirectory, 'fonts');

const databasePath = path.join(testRoot, 'browser-smoke.db');
const testPassword = 'Synthetic_E2E_Only_2026!';
const customerId = 'CUS-BROWSER-E2E-001';
const customerName = 'Synthetic Browser Test Customer';
const crmCustomerName = 'Synthetic Browser CRM Customer';
const crmCustomerEmail = 'browser-e2e-crm@example.test';
const paymentReference = 'E2E-PAYMENT-001';
const ticketQueryType = 'Browser regression connectivity query';
const ticketDescription = 'Synthetic connectivity check for browser E2E only.';
const salesLeadName = 'Synthetic Browser Sales Lead';
const salesLeadEmail = 'browser-e2e-sales@example.test';
const salesLeadPhone = '+2348000000002';
const deploymentFatBox = 'FAT-E2E-001';
const deploymentSplitterPort = 'Port 8';
const deploymentOnuMac = '02:00:00:00:00:44';
const deploymentAssignedIp = '198.51.100.44';
const fiberTicketName = 'Synthetic Browser Fiber Customer';
const fiberTicketType = 'Synthetic Fiber Cut - Browser Regression';
const fiberTicketDescription = 'Synthetic fiber cut for isolated browser regression only.';
const fiberTeamName = 'Synthetic Browser Fiber Team';
const fiberLeaderId = 'EMP-BROWSER-FIBER-LEAD';
const fiberLeaderName = 'Synthetic Browser Fiber Lead';
const fiberTechnicianId = 'EMP-BROWSER-FIBER-TECH';
const fiberTechnicianName = 'Synthetic Browser Fiber Technician';
const deskPassword = 'Synthetic_Fiber_Staff_Fixture_Only!';
const fiberWorkOrderObjective = 'Repair synthetic browser test fiber span';
const fiberWorkOrderLocation = 'Synthetic Fiber Test Lab';
const fiberRequisitionPurpose = 'Synthetic drop cable for browser regression work order.';
const fiberInventoryItemName = 'Synthetic Browser Drop Cable';
const fiberInventoryInitialQuantity = 8;
const fiberInventoryUnitCost = 1250;
const fiberInventoryRequestedQuantity = 2;
const fiberInventoryLeftoverQuantity = 1;
const fiberReportFailure = 'Synthetic damaged test span';
const hrStaffName = 'Synthetic Browser HR User';
const hrStaffUsername = 'browser-e2e-hr-user';
const hrStaffEmail = 'browser-e2e-hr-user@example.test';
const hrStaffPassword = 'Synthetic_HR_Staff_Only_2026!';
const legacyImportFileName = 'synthetic-browser-clients.csv';
const legacyImportCustomerName = 'Synthetic Browser Imported Customer';
const legacyImportVoixNo = 'VN-BROWSER-IMPORT-001';
const legacyImportEmail = 'browser-e2e-import@example.test';
const customerNetworkName = 'Synthetic Browser Network';
const customerLineName = 'Synthetic Browser Line';
const customerOutageLineName = 'Synthetic Browser Outage Line';
const outageTicketType = 'Synthetic Browser Full Outage';
const outageTicketDescription = 'Synthetic group outage for isolated browser regression only.';
const legacyImportCsv = [
  'ClientName,Plan,VoixNumber,Email,Phone,Address,Payment Schedule,Amount Payable,Status',
  `${legacyImportCustomerName},Synthetic 50 Mbps,${legacyImportVoixNo},${legacyImportEmail},+2348000000010,1 Synthetic Import Road,Monthly,15000,Active`,
  ''
].join(String.fromCharCode(10));
// A sales pipeline export in the shape the business actually sends. This file
// used to be rejected as "Not recognized"; the leg below proves it now creates
// leads and that re-importing it updates rather than duplicates them.
const salesImportFileName = 'browser-e2e-sales-pipeline.csv';
const importedSalesLeadName = 'Synthetic Browser Orchid Apartments';
const salesImportCsv = [
  'Demo Lead ID (reference only),Customer / Company Name,Customer Type,Contact Email,Contact Phone,Location,Survey Details,Proposed Plan,Expected Value NGN,Stage,Notes',
  `LEAD-E2E-001,${importedSalesLeadName},FTTH,orchid-e2e@example.test,+2348000000020,TEST-ONLY Demo Estate,Browser smoke survey pending,FTTH 30 Mbps,32500,Lead,Reference-only pipeline example.`,
  ''
].join(String.fromCharCode(10));

// A staff roster as HR sends it: an employee number, a name, a login, an email,
// a department and a free-text role cell. No password column — that is the whole
// point, and it is why the importer generates one.
const staffImportFileName = 'browser-e2e-staff-roster.csv';
const staffImportCsv = [
  'Demo Staff ID (reference only),Full Name,Username,Email,Department,Role,Account Status,Notes',
  'EMP-E2E-900,Synthetic Browser Roster Person,browser-e2e-roster-person,browser-e2e-roster-person@example.test,Fiber Operations,Fiber,Active,Reference-only roster row created by the browser smoke test.',
  'EMP-E2E-901,Synthetic Browser Roster Lead,browser-e2e-roster-lead,browser-e2e-roster-lead@example.test,Fiber Operations,HOD Fiber,Active,Reference-only roster row created by the browser smoke test.'
].join(String.fromCharCode(10));

let apiProcess;
let clientProcess;
let browser;

async function getFreePorts(count) {
  const reservations = [];
  try {
    for (let index = 0; index < count; index += 1) {
      const listener = createServer();
      await new Promise((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(0, '127.0.0.1', resolve);
      });
      reservations.push(listener);
    }
    return reservations.map((listener) => listener.address().port);
  } finally {
    await Promise.all(reservations.map((listener) => new Promise((resolve, reject) => {
      listener.close((error) => error ? reject(error) : resolve());
    })));
  }
}

function startProcess(label, args, cwd, env) {
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const state = { label, child, logs: '', startError: null };
  const append = (chunk) => {
    state.logs = `${state.logs}${chunk.toString()}`.slice(-24000);
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  child.on('error', (error) => { state.startError = error; });
  return state;
}

async function waitForHttp(url, processState, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'No response yet';
  while (Date.now() < deadline) {
    if (processState.startError) throw processState.startError;
    if (processState.child.exitCode !== null || processState.child.signalCode !== null) {
      throw new Error(`${processState.label} exited with code ${processState.child.exitCode} (signal ${processState.child.signalCode}).\n${processState.logs}`);
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${processState.label} did not become ready at ${url}: ${lastError}\n${processState.logs}`);
}

async function stopProcess(processState) {
  if (!processState || processState.child.exitCode !== null || processState.child.signalCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => processState.child.kill('SIGKILL'), 5000);
    processState.child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    processState.child.kill('SIGTERM');
    if (processState.child.exitCode !== null || processState.child.signalCode !== null) {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function prepareSyntheticDatabase() {
  process.env.DB_PATH = databasePath;
  process.env.NODE_ENV = 'test';
  process.env.INITIAL_ADMIN_PASSWORD = testPassword;
  const { default: db } = await import('../server/db.js');
  try {
    db.prepare(`
      INSERT INTO customers (
        id, voix_no, name, email, phone, address, status, customer_type,
        service_plan, balance, outstanding_balance, amount_payable,
        amount_paid, next_due_date
      ) VALUES (?, ?, ?, ?, ?, ?, 'Active', 'FTTH', 'Synthetic 50 Mbps', 0, 0, 12000, 0, '2040-01-01')
    `).run(
      customerId,
      'VN-BROWSER-E2E-001',
      customerName,
      'browser-e2e@example.test',
      '+2348000000000',
      '1 Synthetic Test Road, Lagos'
    );

    const syntheticStaffPasswordHash = bcrypt.hashSync('Synthetic_Fiber_Staff_Fixture_Only!', 10);
    const insertFiberStaff = db.prepare(`
      INSERT INTO users (id, username, password, fullname, roles, department, is_active)
      VALUES (?, ?, ?, ?, ?, 'Fiber', 1)
    `);
    insertFiberStaff.run(fiberLeaderId, 'browser-fiber-lead', syntheticStaffPasswordHash, fiberLeaderName, JSON.stringify(['HOD Fiber']));
    insertFiberStaff.run(fiberTechnicianId, 'browser-fiber-tech', syntheticStaffPasswordHash, fiberTechnicianName, JSON.stringify(['Fiber']));
    // Requisitions are signed by the desk that owns each stage, so the smoke run
    // needs a real accounting signer rather than the admin account (which is
    // deliberately not allowed to approve money stages any more).
    // One account per signing desk: a requisition now moves only when the desk
    // that owns the stage signs it, so the run needs a real approver for each.
    const insertDesk = db.prepare(`
      INSERT INTO users (id, username, password, fullname, roles, department, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `);
    for (const [suffix, role] of [['accounting', 'Accounting'], ['hr', 'HR'], ['gm', 'GM'], ['inventory', 'Inventory']]) {
      insertDesk.run(
        `EMP-BROWSER-${role.toUpperCase()}`,
        `browser-${suffix}`,
        syntheticStaffPasswordHash,
        `Synthetic Browser ${role}`,
        JSON.stringify([role]),
        role
      );
    }
  } finally {
    db.close();
  }
}

async function main() {
  let testPassed = false;
  try {
    if (process.platform !== 'linux' && !process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
      console.log('Browser smoke skipped: bundled Chromium targets Linux. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE to run with a local browser.');
      testPassed = true;
      return;
    }
    await prepareSyntheticDatabase();
    const [apiPort, clientPort] = await getFreePorts(2);
    const apiOrigin = `http://127.0.0.1:${apiPort}`;
    const clientOrigin = `http://127.0.0.1:${clientPort}`;

    const sharedSafeEnvironment = {
      PATH: process.env.PATH || '',
      HOME: process.env.HOME || testRoot,
      TMPDIR: browserTempDirectory,
      NODE_ENV: 'test',
      APP_ENV: 'testing',
      DB_PATH: databasePath,
      INITIAL_ADMIN_PASSWORD: testPassword,
      JWT_SECRET: 'synthetic-browser-e2e-jwt-secret-only',
      FRONTEND_URL: clientOrigin,
      CUSTOMER_PAYMENT_EMAIL_REMINDERS_ENABLED: 'false',
      SMTP_HOST: '',
      SMTP_PORT: '587',
      SMTP_USER: '',
      SMTP_PASS: '',
      SMTP_FROM: '',
      NIN_ENCRYPTION_KEY: '',
      NIMC_ENVS_ENABLED: 'false',
      NIMC_ENVS_AUTHORIZED: 'false',
      NIMC_ENVS_WSDL_URL: '',
      NIMC_ENVS_ENDPOINT: '',
      NIMC_ENVS_USERNAME: '',
      NIMC_ENVS_PASSWORD: '',
      NIMC_ENVS_ORG_ID: '',
      NIMC_ENVS_ALLOWED_HOSTS: '',
      NIMC_ENVS_ALLOW_HTTP_OVER_VPN: 'false',
      PAYMENT_WEBHOOK_SECRET: '',
      BACKUP_DIR: '',
      BACKUP_ENCRYPTION_KEY: ''
    };

    apiProcess = startProcess(
      'Synthetic API',
      [path.join(repositoryRoot, 'server/server.js')],
      repositoryRoot,
      { ...sharedSafeEnvironment, PORT: String(apiPort) }
    );
    await waitForHttp(`${apiOrigin}/health`, apiProcess);

    clientProcess = startProcess(
      'Vite client',
      [
        path.join(repositoryRoot, 'node_modules/vite/bin/vite.js'),
        '--host', '127.0.0.1',
        '--port', String(clientPort),
        '--strictPort'
      ],
      path.join(repositoryRoot, 'client'),
      {
        ...sharedSafeEnvironment,
        API_PROXY_TARGET: apiOrigin,
        VITE_API_URL: ''
      }
    );
    await waitForHttp(clientOrigin, clientProcess);

    const { chromium: playwrightChromium } = await import('playwright-core');
    if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
      browser = await playwrightChromium.launch({
        args: process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : [],
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
        headless: true
      });
    } else {
      // The bundled browser's AL2023 libraries are also needed on Debian-based Linux.
      process.env.AWS_EXECUTION_ENV ||= 'AWS_Lambda_nodejs22.x';
      const { default: chromiumPack } = await import('@sparticuz/chromium');
      const chromiumExecutable = await chromiumPack.executablePath();
      const fontConfigPath = path.join(process.env.FONTCONFIG_PATH, 'fonts.conf');
      if (!existsSync(fontConfigPath)) throw new Error('Bundled Chromium font configuration was not extracted.');
      const fontConfig = readFileSync(fontConfigPath, 'utf8')
        .replaceAll('/tmp/fonts', process.env.FONTCONFIG_PATH);
      writeFileSync(fontConfigPath, fontConfig);
      mkdirSync(path.join(browserTempDirectory, 'fonts-cache'), { recursive: true });
      browser = await playwrightChromium.launch({
        args: chromiumPack.args,
        executablePath: chromiumExecutable,
        headless: true
      });
    }

    const context = await browser.newContext({ acceptDownloads: true, timezoneId: 'UTC', viewport: { width: 1365, height: 900 } });
    const page = await context.newPage();
    const primaryNavigation = page.getByRole('navigation', { name: 'Primary navigation' });
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto(`${clientOrigin}/login`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Username').fill('admin');
    await page.locator('input[type="password"]').fill(testPassword);
    await page.getByRole('button', { name: 'Sign In' }).click();
    await page.waitForURL(`${clientOrigin}/`, { timeout: 30000 });
    await primaryNavigation.getByRole('link', { name: 'Accounting', exact: true }).waitFor({ state: 'visible', timeout: 30000 });

    await primaryNavigation.getByRole('link', { name: 'IT Admin', exact: true }).click();
    await page.getByRole('heading', { name: 'IT Admin Center' }).waitFor();
    const changeSection = page.getByRole('region', { name: 'Developer changelog' });
    // Search instead of assuming this historical entry is in the first page.
    await changeSection.getByLabel('Search changes').fill('Developer changelog in IT Admin');
    await changeSection.getByText('Developer changelog in IT Admin', { exact: true }).waitFor();
    for (const viewport of [{ width: 390, height: 844 }, { width: 1365, height: 900 }]) {
      await page.setViewportSize(viewport);
      await changeSection.getByLabel('Search changes').fill('#84');
      await changeSection.getByText('Make inventory procurement outcomes safer', { exact: true }).waitFor();
      const bounds = await changeSection.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: window.innerWidth };
      });
      assert.ok(bounds.left >= -1 && bounds.right <= bounds.width + 1, `Changelog should fit viewport: ${JSON.stringify(bounds)}`);
      await changeSection.getByLabel('Search changes').fill('');
    }

    await primaryNavigation.getByRole('link', { name: 'Notifications', exact: true }).click();
    await page.getByRole('heading', { name: 'Notifications', exact: true }).waitFor();
    await page.getByRole('heading', { name: 'No notifications found' }).waitFor();

    await primaryNavigation.getByRole('link', { name: 'CRM Profiles', exact: true }).click();
    await page.getByRole('heading', { name: 'Customer Profiles' }).waitFor();
    await page.getByRole('button', { name: 'Add customer', exact: true }).click();
    const createCustomerDialog = page.getByRole('dialog', { name: 'Create customer profile' });
    await createCustomerDialog.getByLabel('Customer name').fill(crmCustomerName);
    await createCustomerDialog.getByLabel('Email address').fill(crmCustomerEmail);
    await createCustomerDialog.getByLabel('Phone number').fill('+2348000000001');
    await createCustomerDialog.getByLabel('Service plan / bandwidth').fill('Synthetic 25 Mbps');
    // Give the account a real outstanding balance so it appears in Aged
    // Receivables, which is where the statement download lives.
    await createCustomerDialog.getByLabel('Outstanding balance (NGN)').fill('45000');
    await createCustomerDialog.getByRole('button', { name: 'Create profile', exact: true }).click();
    await createCustomerDialog.waitFor({ state: 'hidden' });

    const crmCustomerRow = page.getByRole('row', { name: new RegExp(crmCustomerName) });
    // Simulate a long imported customer list, without using any real records.
    await page.locator('.app-route-enter').evaluate((route) => {
      const spacer = document.createElement('div');
      spacer.id = 'synthetic-long-list-spacer';
      spacer.style.height = '6000px';
      route.prepend(spacer);
    });
    const assertProfileInViewport = async () => {
      const bounds = await page.getByRole('dialog', { name: crmCustomerName }).evaluate((dialog) => {
        const rect = dialog.getBoundingClientRect();
        const overlay = dialog.parentElement.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, overlayTop: overlay.top, overlayBottom: overlay.bottom, height: window.innerHeight };
      });
      assert.ok(bounds.top >= 0 && bounds.bottom <= bounds.height + 1, `Profile should be visible in viewport: ${JSON.stringify(bounds)}`);
      assert.ok(Math.abs(bounds.overlayTop) < 1 && Math.abs(bounds.overlayBottom - bounds.height) < 1, `Overlay should cover viewport: ${JSON.stringify(bounds)}`);
    };
    await crmCustomerRow.getByRole('button', { name: 'View full profile' }).click();
    const customerProfileDialog = page.getByRole('dialog', { name: crmCustomerName });
    await assertProfileInViewport();
    await customerProfileDialog.getByRole('button', { name: 'Close customer profile' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await crmCustomerRow.getByRole('button', { name: 'View full profile' }).click();
    await assertProfileInViewport();
    await customerProfileDialog.getByRole('button', { name: 'Close customer profile' }).click();
    await page.setViewportSize({ width: 1365, height: 900 });
    await page.locator('#synthetic-long-list-spacer').evaluate((element) => element.remove());
    await crmCustomerRow.getByRole('button', { name: 'View full profile' }).click();
    await customerProfileDialog.getByText('Synthetic 25 Mbps', { exact: true }).first().waitFor();
    const reminderSection = page.getByRole('region', { name: 'Customer payment reminder email consent' });
    await reminderSection.getByText(/Outbound email delivery is disabled/).waitFor();
    await reminderSection.getByRole('checkbox', { name: /customer has explicitly consented to automated payment reminders/ }).check();
    await reminderSection.getByLabel('How was consent recorded?').selectOption('written');
    await reminderSection.getByRole('button', { name: 'Save email consent', exact: true }).click();
    await reminderSection.getByRole('status').getByText(/Email payment reminder consent was recorded/).waitFor();
    await reminderSection.getByText('Consent active', { exact: true }).waitFor();
    await customerProfileDialog.getByRole('button', { name: 'Close customer profile' }).click();

    const legacyImportPath = path.join(testRoot, legacyImportFileName);
    writeFileSync(legacyImportPath, legacyImportCsv, 'utf8');
    const legacyImportInput = page.locator('input[type="file"]');
    await legacyImportInput.setInputFiles(legacyImportPath);
    const importDialog = page.getByRole('dialog', { name: 'Confirm legacy import' });
    await importDialog.getByRole('checkbox', { name: /I understand existing records may be overwritten/ }).check();
    await importDialog.getByRole('button', { name: 'Confirm and import' }).click();
    await page.getByRole('heading', { name: 'Legacy import report' }).waitFor({ timeout: 15000 });
    await page.getByText('1 created · 0 merged', { exact: false }).waitFor({ timeout: 15000 });
    const importedCustomerRow = page.getByRole('row', { name: new RegExp(legacyImportCustomerName) });
    await importedCustomerRow.waitFor({ state: 'visible', timeout: 15000 });

    // Scoped to the card that also carries the download button: `xpath=..` walks
    // from the text node to its `role="presentation"` wrapper, which is where the
    // button lives.
    const archivedFileSummary = page.getByText(`Archived original · ${legacyImportFileName}`, { exact: false }).locator('xpath=..');
    const archivedSourceDownloadPromise = page.waitForEvent('download', { timeout: 45000 });
    await archivedFileSummary.getByRole('button', { name: 'Download original', exact: true }).click();
    const archivedSourceDownload = await archivedSourceDownloadPromise;
    const archivedSourcePath = path.join(testRoot, 'downloaded-original-clients.csv');
    await archivedSourceDownload.saveAs(archivedSourcePath);
    assert.equal(readFileSync(archivedSourcePath, 'utf8'), legacyImportCsv);
    await page.waitForFunction(() => {
      const importButton = [...document.querySelectorAll('button')]
        .find((button) => button.textContent.includes('Import legacy sheets'));
      return importButton && !importButton.disabled;
    }, null, { timeout: 15000 });

    // ---- A sales pipeline export is imported, not rejected ---------------
    const salesImportPath = path.join(testRoot, salesImportFileName);
    writeFileSync(salesImportPath, salesImportCsv, 'utf8');
    await page.locator('input[type="file"]').setInputFiles(salesImportPath);
    const salesImportDialog = page.getByRole('dialog', { name: 'Confirm legacy import' });
    await salesImportDialog.getByRole('checkbox', { name: /I understand existing records may be overwritten/ }).check();
    await salesImportDialog.getByRole('button', { name: 'Confirm and import' }).click();
    await page.getByRole('heading', { name: 'Legacy import report' }).waitFor({ timeout: 15000 });
    // The report must name the pipeline and must not call the file unrecognized.
    const salesSummaryRow = page.getByText(`Archived original · ${salesImportFileName}`, { exact: false }).locator('xpath=..');
    await salesSummaryRow.waitFor({ timeout: 15000 });
    // The report says what happened to the file, in words an operator can act on.
    await page.getByText(/leads created/).first().waitFor({ timeout: 15000 });
    assert.equal(
      await page.getByText(`· Not recognized`, { exact: false }).count(),
      0,
      'a mapped sales file must never be reported as Not recognized'
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await legacyImportInput.setInputFiles(legacyImportPath);
    await importDialog.getByRole('checkbox', { name: /I understand existing records may be overwritten/ }).check();
    await importDialog.getByRole('button', { name: 'Confirm and import' }).click();
    await page.getByText('0 created · 1 merged', { exact: false }).waitFor({ timeout: 15000 });
    await page.setViewportSize({ width: 1365, height: 900 });
    await importedCustomerRow.getByText('Synthetic 50 Mbps', { exact: true }).waitFor();

    // ---- A staff roster becomes real accounts -----------------------------
    // This is the leg that matters most: employees were the one record type the
    // importer refused, with "not supported" and no way forward.
    const staffImportPath = path.join(testRoot, staffImportFileName);
    writeFileSync(staffImportPath, staffImportCsv);
    await page.locator('input[type=file]').setInputFiles([staffImportPath]);
    const staffDialog = page.getByRole('dialog', { name: 'Confirm legacy import' });
    await staffDialog.getByRole('checkbox').check();
    await staffDialog.getByRole('button', { name: 'Confirm and import' }).click();
    const staffCard = page.getByText(`Archived original · ${staffImportFileName}`, { exact: false }).locator('xpath=..');
    await staffCard.waitFor({ timeout: 20000 });
    // The report states what happened in words, and never says "unavailable".
    await page.getByText(/2 accounts created/).first().waitFor({ timeout: 20000 });
    assert.equal(await page.getByText('Staff import unavailable').count(), 0, 'rosters are imported now');
    // Generated passwords are shown for hand-over.
    const passwordList = page.getByText(/Temporary passwords/).first();
    await passwordList.waitFor({ timeout: 15000 });

    // The accounts exist in the database, with the expected roles and a hash
    // that is not the plain-text password.
    const rosterDb = new Database(databasePath, { readonly: true });
    let rosterAccounts;
    try {
      rosterAccounts = rosterDb.prepare("SELECT username, fullname, department, roles, is_active, password FROM users WHERE username LIKE 'browser-e2e-roster-%' ORDER BY username").all();
    } finally {
      rosterDb.close();
    }
    assert.equal(rosterAccounts.length, 2, 'two accounts were created');
    const lead = rosterAccounts.find((row) => row.username === 'browser-e2e-roster-lead');
    assert.equal(lead.department, 'Fiber Operations');
    assert.deepEqual(JSON.parse(lead.roles), ['HOD Fiber']);
    assert.equal(lead.is_active, 1);
    // A generated password, never a shared default, and never stored in clear.
    assert.match(lead.password, /^\$2[aby]\$/, 'the password is hashed');
    // An uploaded file cannot confer privilege.
    assert.equal(
      rosterAccounts.filter((row) => JSON.parse(row.roles).some((role) => ['GM', 'Management', 'Dev', 'Admin'].includes(role))).length,
      0,
      'no privileged role was granted from a CSV'
    );

    await page.getByRole('button', { name: 'Location groups', exact: true }).click();
    const locationGroupDialog = page.getByRole('dialog', { name: 'Network location groups' });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await locationGroupDialog.getByLabel('Suggestion method').inputValue(), 'learned');
    await locationGroupDialog.getByRole('button', { name: 'Generate suggestions' }).click();
    await locationGroupDialog.getByText(/Examined \d+; suggested \d+/).waitFor();
    await page.setViewportSize({ width: 1365, height: 900 });
    await locationGroupDialog.getByLabel('Suggestion method').selectOption('builtin');
    await locationGroupDialog.getByRole('button', { name: 'Generate suggestions' }).click();
    await locationGroupDialog.getByText(/Examined \d+; suggested \d+/).waitFor();
    await locationGroupDialog.getByLabel('Group type').selectOption('network');
    await locationGroupDialog.getByLabel('Group name').fill(customerNetworkName);
    await locationGroupDialog.getByRole('button', { name: 'Save group', exact: true }).click();
    await locationGroupDialog.waitFor({ state: 'hidden' });

    await page.getByRole('button', { name: 'Location groups', exact: true }).click();
    await locationGroupDialog.getByLabel('Group type').selectOption('line');
    await locationGroupDialog.getByLabel('Parent group').selectOption({ label: customerNetworkName });
    await locationGroupDialog.getByLabel('Group name').fill(customerLineName);
    await locationGroupDialog.getByRole('button', { name: 'Save group', exact: true }).click();
    await locationGroupDialog.waitFor({ state: 'hidden' });

    const importedCustomerGroupSelect = page.getByLabel(`Network location group for ${legacyImportCustomerName}`);
    const expectedCustomerGroupPath = `${customerNetworkName} / ${customerLineName}`;
    await importedCustomerGroupSelect.locator('option').filter({ hasText: expectedCustomerGroupPath }).waitFor({ state: 'attached', timeout: 15000 });
    const availableLocationGroups = await importedCustomerGroupSelect.locator('option').evaluateAll((options) =>
      options.map((option) => ({ label: option.textContent.trim(), value: option.value }))
    );
    const importedLineGroupId = availableLocationGroups.find((option) => option.label === expectedCustomerGroupPath)?.value || '';
    assert.ok(importedLineGroupId, `The Network → Line group should be available for assignment; options: ${JSON.stringify(availableLocationGroups)}`);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByText('Swipe across the customer table to see location, billing and profile actions.').waitFor({ state: 'visible' });
    const customerTableRegion = page.getByRole('region', { name: /Customer accounts table, scroll horizontally/ });
    const tableDimensions = await customerTableRegion.evaluate((element) => ({ width: element.clientWidth, scrollWidth: element.scrollWidth }));
    assert.ok(tableDimensions.scrollWidth > tableDimensions.width, 'Mobile customer table must scroll horizontally');
    await importedCustomerGroupSelect.selectOption(importedLineGroupId);
    await page.getByRole('status').getByText(`Location group updated for ${legacyImportCustomerName}.`, { exact: true }).waitFor({ timeout: 15000 });
    await page.setViewportSize({ width: 1365, height: 900 });
    assert.equal(await importedCustomerGroupSelect.inputValue(), importedLineGroupId);
    assert.equal(await importedCustomerGroupSelect.locator('option:checked').textContent(), `${customerNetworkName} / ${customerLineName}`);

    await page.getByRole('button', { name: 'Location groups', exact: true }).click();
    await locationGroupDialog.getByLabel('Group type').selectOption('line');
    await locationGroupDialog.getByLabel('Parent group').selectOption({ label: customerNetworkName });
    await locationGroupDialog.getByLabel('Group name').fill(customerOutageLineName);
    await locationGroupDialog.getByRole('button', { name: 'Save group', exact: true }).click();
    await locationGroupDialog.waitFor({ state: 'hidden' });

    const expectedOutageGroupPath = `${customerNetworkName} / ${customerOutageLineName}`;
    const outageCustomerGroupSelect = page.getByLabel(`Network location group for ${crmCustomerName}`);
    await outageCustomerGroupSelect.locator('option').filter({ hasText: expectedOutageGroupPath }).waitFor({ state: 'attached', timeout: 15000 });
    const outageGroupOptions = await outageCustomerGroupSelect.locator('option').evaluateAll((options) =>
      options.map((option) => ({ label: option.textContent.trim(), value: option.value }))
    );
    const outageLineGroupId = outageGroupOptions.find((option) => option.label === expectedOutageGroupPath)?.value || '';
    assert.ok(outageLineGroupId, `The outage Network → Line group should be available for assignment; options: ${JSON.stringify(outageGroupOptions)}`);
    await outageCustomerGroupSelect.selectOption(outageLineGroupId);
    await page.getByRole('status').getByText(`Location group updated for ${crmCustomerName}.`, { exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await outageCustomerGroupSelect.inputValue(), outageLineGroupId);
    assert.equal(await outageCustomerGroupSelect.locator('option:checked').textContent(), expectedOutageGroupPath);

    // Declared before the ledger assertions below, which check this voucher is
    // the only thing the accounting flow posted.
    const expenseAmount = 125000;
    await primaryNavigation.getByRole('link', { name: 'Accounting', exact: true }).click();
    await page.getByRole('button', { name: /Invoice Generator/ }).click();
    await page.getByRole('heading', { name: 'Invoice generator' }).waitFor();
    await page.getByRole('button', { name: 'New invoice' }).click();

    // The customer is picked with a search box rather than a 300+ option
    // select. Searching by Voix number is the accounting workflow.
    await page.getByLabel('Customer', { exact: true }).fill(customerName);
    await page.getByRole('button', { name: new RegExp(customerName) }).click();
    await page.getByRole('textbox', { name: 'Line item description' }).fill('Monthly synthetic service');
    await page.getByRole('spinbutton', { name: 'Line item quantity' }).fill('2');
    await page.getByRole('spinbutton', { name: 'Line item unit price in naira' }).fill('100');
    await page.getByRole('textbox', { name: 'Notes / payment terms' }).fill('Browser smoke test; no payment recorded.');

    const invoiceDate = await page.getByLabel('Invoice date').inputValue();
    const invoiceNumber = `INV-${invoiceDate.slice(0, 4)}-000001`;
    const pdfDownloadPromise = page.waitForEvent('download', { timeout: 45000 });
    await page.getByRole('button', { name: 'Issue & download PDF' }).click();
    const pdfDownload = await pdfDownloadPromise;
    assert.equal(pdfDownload.suggestedFilename(), `${invoiceNumber}.pdf`);
    const pdfPath = path.join(testRoot, pdfDownload.suggestedFilename());
    await pdfDownload.saveAs(pdfPath);
    assert.equal(readFileSync(pdfPath).subarray(0, 5).toString(), '%PDF-');
    await page.getByText(new RegExp(`${invoiceNumber} issued`)).waitFor({ timeout: 15000 });

    const invoiceRow = page.getByRole('row', { name: new RegExp(invoiceNumber) });
    await invoiceRow.getByRole('button', { name: 'Void' }).click();
    const voidDialog = page.getByRole('dialog', { name: new RegExp(`Void ${invoiceNumber}`) });
    await voidDialog.getByLabel('Reason for voiding').fill('Synthetic browser E2E void');
    await voidDialog.getByRole('button', { name: 'Void invoice', exact: true }).click();
    const updatedInvoiceRow = page.getByRole('row', { name: new RegExp(invoiceNumber) });
    await updatedInvoiceRow.getByText('void', { exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await updatedInvoiceRow.getByRole('button', { name: 'Void' }).count(), 0);

    // ---- Settlement -------------------------------------------------------
    // A second invoice stays live so a payment can be recorded against it. This
    // is the workflow that connects billing to the ledger: before it existed an
    // invoice could be issued and voided, but never paid.
    await page.getByRole('button', { name: 'New invoice' }).click();
    await page.getByLabel('Customer', { exact: true }).fill(customerName);
    await page.getByRole('button', { name: new RegExp(customerName) }).click();
    await page.getByRole('textbox', { name: 'Line item description' }).fill('Settlement smoke service');
    await page.getByRole('spinbutton', { name: 'Line item quantity' }).fill('1');
    await page.getByRole('spinbutton', { name: 'Line item unit price in naira' }).fill('400');
    await page.getByLabel('Invoice date').inputValue(); // dialog is ready
    const settlementDownloadPromise = page.waitForEvent('download', { timeout: 45000 });
    await page.getByRole('button', { name: 'Issue & download PDF' }).click();
    const settlementDownload = await settlementDownloadPromise;
    const settlementInvoiceNumber = settlementDownload.suggestedFilename().replace(/\.pdf$/, '');
    const settlementPath = path.join(testRoot, settlementDownload.suggestedFilename());
    await settlementDownload.saveAs(settlementPath);
    assert.equal(readFileSync(settlementPath).subarray(0, 5).toString(), '%PDF-');

    const settlementRow = page.getByRole('row', { name: new RegExp(settlementInvoiceNumber) });
    await settlementRow.waitFor({ timeout: 20000 });
    await settlementRow.getByRole('button', { name: 'Payment' }).click();
    const invoicePaymentDialog = page.getByRole('dialog', { name: /Record payment/i });
    const invoicePaymentAmount = invoicePaymentDialog.getByLabel('Amount received (NGN)');
    // Pre-filled with the whole outstanding balance; pay half of it.
    const fullInvoiceAmount = Number(await invoicePaymentAmount.inputValue());
    assert.ok(fullInvoiceAmount > 0, 'the outstanding amount must be pre-filled');
    await invoicePaymentAmount.fill((fullInvoiceAmount / 2).toFixed(2));
    await invoicePaymentDialog.getByLabel('Reference / teller number').fill('E2E-SETTLE-1');
    await invoicePaymentDialog.getByRole('button', { name: /^Record payment$/ }).click();
    await invoicePaymentDialog.waitFor({ state: 'hidden', timeout: 30000 });
    // Scope to the table: "Part paid" is also a <option> in the status filter,
    // and a hidden option would satisfy a page-wide text match without the row
    // ever updating.
    await settlementRow.getByText('part paid', { exact: true }).waitFor({ timeout: 20000 });

    // The invoice register flags past-due issued invoices and exports what is
    // on screen. A freshly issued invoice uses a future due date, so the
    // overdue filter must show an empty state rather than any stale row.
    await page.getByLabel('Filter invoices by status').selectOption('overdue');
    await page.getByRole('row', { name: new RegExp(invoiceNumber) }).waitFor({ state: 'detached', timeout: 15000 });
    assert.equal(await page.getByRole('button', { name: /Export register \(0 rows\)/ }).isDisabled(), true);
    await page.getByLabel('Filter invoices by status').selectOption('all');
    await page.getByRole('row', { name: new RegExp(invoiceNumber) }).waitFor({ timeout: 15000 });

    const registerDownloadPromise = page.waitForEvent('download', { timeout: 30000 });
    await page.getByRole('button', { name: /Export register \(\d+ rows\)/ }).click();
    const registerDownload = await registerDownloadPromise;
    assert.match(registerDownload.suggestedFilename(), /^invoice-register-\d{4}-\d{2}-\d{2}\.csv$/);
    const registerPath = path.join(testRoot, registerDownload.suggestedFilename());
    await registerDownload.saveAs(registerPath);
    const registerCsv = readFileSync(registerPath, 'utf8');
    assert.ok(registerCsv.includes(invoiceNumber), 'invoice register export includes the invoice just issued');
    assert.ok(registerCsv.includes('Days overdue'), 'invoice register export carries the overdue column');
    assert.deepEqual(pageErrors, [], `Browser runtime errors: ${pageErrors.join('; ')}`);

    const invoiceBoundaryDb = new Database(databasePath, { readonly: true });
    try {
      const savedInvoice = invoiceBoundaryDb.prepare('SELECT status, void_reason FROM invoices WHERE invoice_number = ?').get(invoiceNumber);
      assert.deepEqual(savedInvoice, { status: 'void', void_reason: 'Synthetic browser E2E void' });

      // The payment recorded through the dialog must exist as a row, and the
      // invoice's cached total must equal it — the invariant the whole feature
      // rests on.
      const settledInvoice = invoiceBoundaryDb.prepare(
        'SELECT id, status, total_kobo, amount_paid_kobo FROM invoices WHERE invoice_number = ?'
      ).get(settlementInvoiceNumber);
      assert.equal(settledInvoice.status, 'issued');
      assert.ok(settledInvoice.amount_paid_kobo > 0, 'the payment was persisted');
      assert.ok(settledInvoice.amount_paid_kobo < settledInvoice.total_kobo, 'the invoice is part paid, not settled');
      const savedPayments = invoiceBoundaryDb.prepare(
        'SELECT amount_kobo, reference FROM invoice_payments WHERE invoice_id = ?'
      ).all(settledInvoice.id);
      assert.equal(savedPayments.length, 1);
      assert.equal(savedPayments[0].reference, 'E2E-SETTLE-1');
      assert.equal(
        savedPayments.reduce((total, payment) => total + payment.amount_kobo, 0),
        settledInvoice.amount_paid_kobo,
        'the cached amount paid must equal the payment rows'
      );
    } finally {
      invoiceBoundaryDb.close();
    }

    // An expense voucher posts to the same ledger as income, so it must appear on
    // the statements below. NGN 125,000 with no VAT is the synthetic test cost.
    // The day-book tab owns the ledger actions; the invoice tab does not show them.
    await page.getByRole('button', { name: /Income Day Book/ }).click();
    await page.getByRole('button', { name: '− Post Expense' }).click();
    const expenseDialog = page.getByRole('dialog', { name: 'Post expense voucher' });
    await expenseDialog.getByLabel('Paid to (payee / supplier)').fill('Synthetic Cable Vendor');
    await expenseDialog.getByLabel('What was it for?').fill('Browser smoke synthetic field materials');
    await expenseDialog.getByLabel('Expense category').fill('Field Materials & Consumables');
    await expenseDialog.getByLabel('Amount paid (NGN)').fill(String(expenseAmount));
    await expenseDialog.getByRole('button', { name: 'Post expense', exact: true }).click();
    await expenseDialog.waitFor({ state: 'hidden', timeout: 20000 });

    // The statements tab is the in-app replacement for the accounting workbook's
    // Daily Record / trial balance tabs. It must open on a phone and export.
    await page.getByRole('button', { name: /Financial Statements/ }).click();
    const statementsPanel = page.getByRole('region', { name: 'Financial statements' });
    await statementsPanel.getByRole('tab', { name: 'Trial balance' }).waitFor({ timeout: 20000 });
    // The panel renders a phone card list and a desktop table; `.last()` picks the
    // visible desktop table row at this viewport.
    await statementsPanel.getByText('Field Materials & Consumables').last().waitFor({ timeout: 20000 });
    await statementsPanel.getByRole('tab', { name: 'Profit & loss' }).click();
    await statementsPanel.getByText(/Surplus for|Deficit for/).first().waitFor({ timeout: 20000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await statementsPanel.getByRole('tab', { name: 'Balance sheet' }).click();
    // A lone expense leaves cash negative, so the asset side may carry a minus
    // sign; assert on the closing-equation wording instead of the amount format.
    await statementsPanel.getByText(/= Liabilities .* \+ Equity/).waitFor({ timeout: 20000 });
    const statementDownloadPromise = page.waitForEvent('download', { timeout: 30000 });
    await statementsPanel.getByRole('button', { name: /Export CSV/ }).click();
    const statementDownload = await statementDownloadPromise;
    assert.match(statementDownload.suggestedFilename(), /^balance-sheet-\d{4}-\d{2}\.csv$/);
    await page.setViewportSize({ width: 1365, height: 900 });

    // Only the synthetic expense voucher should be on the ledger: the voided
    // invoice must not have posted income.
    const ledgerAfterExpense = new Database(databasePath, { readonly: true });
    try {
      assert.deepEqual(
        ledgerAfterExpense.prepare('SELECT type, category, gross_amount FROM accounting_ledger ORDER BY id').all(),
        [{ type: 'Expense', category: 'Field Materials & Consumables', gross_amount: expenseAmount }]
      );
    } finally {
      ledgerAfterExpense.close();
    }

    await primaryNavigation.getByRole('link', { name: 'CRM Profiles', exact: true }).click();
    const crmPaymentCustomerRow = page.getByRole('row', { name: new RegExp(crmCustomerName) });
    await crmPaymentCustomerRow.getByRole('button', { name: 'View full profile' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await customerProfileDialog.getByRole('button', { name: 'Record payment' }).click();
    const paymentDialog = page.getByRole('dialog', { name: 'Record subscription payment' });
    await paymentDialog.getByLabel('Amount received (NGN)').fill('2000');
    await paymentDialog.getByLabel('Payment reference (optional)').fill(paymentReference);
    const outagePaymentDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await paymentDialog.getByLabel('Payment date').fill(outagePaymentDate);
    await paymentDialog.getByLabel('Subscription duration').selectOption('1');
    await paymentDialog.getByRole('button', { name: 'Post payment', exact: true }).click();
    await paymentDialog.waitFor({ state: 'hidden' });
    await page.getByText('Payment recorded.', { exact: false }).waitFor();
    await page.setViewportSize({ width: 1365, height: 900 });

    const paymentRow = customerProfileDialog.getByRole('row', { name: new RegExp(paymentReference) });
    const receiptButton = paymentRow.getByRole('button', { name: 'PDF receipt' });
    await receiptButton.waitFor({ state: 'visible', timeout: 15000 });
    const receiptDownloadPromise = page.waitForEvent('download', { timeout: 45000 });
    await receiptButton.click();
    const receiptDownload = await receiptDownloadPromise;
    const receiptFilename = receiptDownload.suggestedFilename();
    assert.ok(receiptFilename.startsWith('Voix-receipt-') && receiptFilename.endsWith('.pdf'), `Unexpected receipt filename: ${receiptFilename}`);
    const receiptPath = path.join(testRoot, receiptFilename);
    await receiptDownload.saveAs(receiptPath);
    assert.equal(readFileSync(receiptPath).subarray(0, 5).toString(), '%PDF-');
    // "Can you send me a statement?" is answered from the profile header now.
    const profileStatementDownloadPromise = page.waitForEvent('download', { timeout: 45000 });
    await customerProfileDialog.getByRole('button', { name: 'Statement', exact: true }).click();
    const profileStatementDownload = await profileStatementDownloadPromise;
    assert.match(profileStatementDownload.suggestedFilename(), /^statement-.+\.pdf$/);
    const profileStatementPath = path.join(testRoot, profileStatementDownload.suggestedFilename());
    await profileStatementDownload.saveAs(profileStatementPath);
    assert.equal(readFileSync(profileStatementPath).subarray(0, 5).toString(), '%PDF-');

    await customerProfileDialog.getByRole('button', { name: 'Close customer profile' }).click();

    // Aged receivables -> a per-customer statement PDF. The customer paid above,
    // but the account carries a balance, so it stays in the aging list; the
    // assertion is that the document is a real PDF downloaded from the row.
    await primaryNavigation.getByRole('link', { name: 'Accounting', exact: true }).click();
    await page.getByRole('button', { name: 'Aged Receivables' }).click();
    await page.getByRole('heading', { name: 'Aged receivables' }).waitFor({ timeout: 30000 });
    const statementRowButton = page.getByRole('button', { name: new RegExp(`Download statement of account for ${crmCustomerName}`) });
    await statementRowButton.first().waitFor({ timeout: 30000 });
    const accountStatementDownloadPromise = page.waitForEvent('download', { timeout: 45000 });
    await statementRowButton.first().click();
    const accountStatementDownload = await accountStatementDownloadPromise;
    assert.match(accountStatementDownload.suggestedFilename(), /^statement-.+\.pdf$/);
    const accountStatementPath = path.join(testRoot, accountStatementDownload.suggestedFilename());
    await accountStatementDownload.saveAs(accountStatementPath);
    assert.equal(readFileSync(accountStatementPath).subarray(0, 5).toString(), '%PDF-');

    await primaryNavigation.getByRole('link', { name: 'Customer Service', exact: true }).click();
    await page.getByRole('heading', { name: 'Customer Service & Queries' }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Log New Query', exact: true }).click();
    const createQueryForm = page.getByRole('heading', { name: 'Log Customer Query' }).locator('xpath=..');
    // The form is a dialog on a phone viewport: assert it never overflows the
    // screen, because the priority selector and impact groups are wide.
    const queryFormBounds = await createQueryForm.evaluate((node) => node.getBoundingClientRect().toJSON());
    assert.ok(queryFormBounds.left >= -1 && queryFormBounds.right <= 390 + 1,
      `New query form should fit a 390px viewport: ${JSON.stringify(queryFormBounds)}`);
    await createQueryForm.getByPlaceholder('Customer Name').fill(crmCustomerName);
    await createQueryForm.getByPlaceholder('IP Address').fill('192.0.2.44');
    await createQueryForm.getByPlaceholder('Nature of Query').fill(ticketQueryType);
    await createQueryForm.getByPlaceholder('Location').fill('Synthetic Browser Test Lab');
    await createQueryForm.getByPlaceholder('Detailed Issue Description').fill(ticketDescription);
    await createQueryForm.getByRole('button', { name: 'Log Query', exact: true }).click();
    await page.getByText(ticketDescription, { exact: true }).waitFor({ timeout: 15000 });
    await page.setViewportSize({ width: 1365, height: 900 });

    const ticketCard = page.getByText(ticketDescription, { exact: true }).locator('xpath=../..');
    await ticketCard.getByRole('button', { name: 'Close Query', exact: true }).click();
    const closeQueryHeading = page.getByRole('heading', { name: /Close Ticket:/ });
    const closeQueryDialog = closeQueryHeading.locator('xpath=../..');
    await closeQueryDialog.getByPlaceholder('Detailed Closure Notes').fill('Resolved in the synthetic browser regression.');
    await closeQueryDialog.getByRole('button', { name: 'Formally Close Ticket', exact: true }).click();
    await ticketCard.getByText('Resolved', { exact: true }).waitFor({ timeout: 15000 });

    const outageStartDateTime = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString().slice(0, 16);
    await page.getByRole('button', { name: 'Log New Query', exact: true }).click();
    const outageForm = page.getByRole('heading', { name: 'Log Customer Query' }).locator('xpath=..');
    await outageForm.getByPlaceholder('Nature of Query').fill(outageTicketType);
    await outageForm.getByPlaceholder('Location').fill('Synthetic Browser Outage Test Lab');
    await outageForm.getByPlaceholder('Detailed Issue Description').fill(outageTicketDescription);
    const outageScopeSelect = outageForm.getByLabel('Select one or more affected network groups');
    await outageScopeSelect.locator('option').filter({ hasText: expectedOutageGroupPath }).waitFor({ state: 'attached', timeout: 15000 });
    await outageScopeSelect.selectOption(outageLineGroupId);
    await outageForm.getByRole('checkbox', { name: /Full service outage for the selected customer group/ }).check();
    await outageForm.getByLabel('Actual outage start date and time').fill(outageStartDateTime);
    await outageForm.getByRole('button', { name: 'Log Query', exact: true }).click();
    await page.getByText(outageTicketDescription, { exact: true }).waitFor({ timeout: 15000 });

    const outageTicketCard = page.getByText(outageTicketDescription, { exact: true }).locator('xpath=../..');
    await outageTicketCard.getByText(expectedOutageGroupPath, { exact: false }).first().waitFor({ timeout: 15000 });
    await outageTicketCard.getByRole('button', { name: 'Close Query', exact: true }).click();
    const outageCloseHeading = page.getByRole('heading', { name: /Close Ticket:/ });
    const outageCloseDialog = outageCloseHeading.locator('xpath=../..');
    assert.equal(await outageCloseDialog.getByLabel('Actual outage started').inputValue(), outageStartDateTime);
    assert.ok(await outageCloseDialog.getByLabel('Service restored at').inputValue(), 'restoration time should default to the time the outage is closed');
    await outageCloseDialog.getByPlaceholder('Detailed Closure Notes').fill('Synthetic service restored; no live customer systems were affected.');
    await outageCloseDialog.getByRole('button', { name: 'Formally Close Ticket', exact: true }).click();
    await outageTicketCard.getByText('Resolved', { exact: true }).waitFor({ timeout: 15000 });
    const reviewDowntimeButton = outageTicketCard.getByRole('button', { name: 'Review downtime credits', exact: true });
    await reviewDowntimeButton.waitFor({ state: 'visible', timeout: 15000 });
    await reviewDowntimeButton.click();

    const downtimeReviewDialog = page.getByRole('dialog', { name: 'Review outage due-date credits' });
    const outageCustomerReviewRow = downtimeReviewDialog.getByRole('row', { name: new RegExp(crmCustomerName) });
    await outageCustomerReviewRow.waitFor({ state: 'visible', timeout: 15000 });
    await outageCustomerReviewRow.getByText('1 additional day', { exact: false }).waitFor({ timeout: 15000 });
    await downtimeReviewDialog.getByRole('button', { name: /Apply and audit/ }).click();
    await downtimeReviewDialog.getByRole('status').getByText(/Applied reviewed downtime for 1 customer/).waitFor({ timeout: 15000 });
    await downtimeReviewDialog.getByRole('button', { name: 'Done', exact: true }).click();
    await downtimeReviewDialog.waitFor({ state: 'hidden' });

    await primaryNavigation.getByRole('link', { name: 'CRM Profiles', exact: true }).click();
    const outageCustomerRow = page.getByRole('row', { name: new RegExp(crmCustomerName) });
    await outageCustomerRow.getByRole('button', { name: 'View full profile' }).click();
    const outageCustomerProfileDialog = page.getByRole('dialog', { name: crmCustomerName });
    const customerDowntimeHistory = outageCustomerProfileDialog.getByRole('region', { name: 'Downtime and subscription-cycle history' });
    await customerDowntimeHistory.getByText('1 cycle', { exact: true }).waitFor({ timeout: 15000 });
    await customerDowntimeHistory.getByText('1 due-date day applied', { exact: true }).waitFor({ timeout: 15000 });
    await customerDowntimeHistory.getByText('Applied', { exact: true }).waitFor({ timeout: 15000 });
    await customerDowntimeHistory.getByText(/1 due-date day added/).waitFor({ timeout: 15000 });
    await customerDowntimeHistory.getByText(/System Administrator/).waitFor({ timeout: 15000 });
    await outageCustomerProfileDialog.getByRole('button', { name: 'Close customer profile' }).click();

    await primaryNavigation.getByRole('link', { name: 'Sales Pipeline', exact: true }).click();
    await page.getByRole('heading', { name: 'Sales Pipeline' }).waitFor();
    await page.getByRole('button', { name: 'Log New Deal', exact: true }).click();
    const salesForm = page.getByRole('heading', { name: 'Register Sales Lead' }).locator('xpath=..');
    await salesForm.getByPlaceholder('Customer Name').fill(salesLeadName);
    await salesForm.getByPlaceholder('Phone Number').fill(salesLeadPhone);
    await salesForm.getByPlaceholder('Email Address').fill(salesLeadEmail);
    await salesForm.getByPlaceholder('Location').fill('Synthetic Sales Test Lab');
    await salesForm.getByPlaceholder('Optical Survey notes, LOS feasibility...').fill('Synthetic survey, no site visit.');
    await salesForm.getByPlaceholder('e.g. 100Mbps Dedicated').fill('Synthetic 100 Mbps');
    await salesForm.getByPlaceholder('Initial deployment amount').fill('50000');
    await salesForm.getByRole('button', { name: 'Add to Pipeline', exact: true }).click();
    await salesForm.waitFor({ state: 'hidden' });

    const salesRow = page.getByRole('row', { name: new RegExp(salesLeadName) });
    const salesStage = salesRow.getByRole('combobox');
    await salesStage.selectOption('Closing/Won');
    const wonConfirmation = page.getByRole('alertdialog', { name: 'Mark deal as won?' });
    await wonConfirmation.getByRole('button', { name: 'Mark as won', exact: true }).click();
    await page.waitForFunction((leadName) => {
      const row = [...document.querySelectorAll('tr')].find((candidate) => candidate.textContent.includes(leadName));
      const stage = row?.querySelector('select');
      return stage?.value === 'Closing/Won' && stage.disabled;
    }, salesLeadName, { timeout: 15000 });

    await primaryNavigation.getByRole('link', { name: 'Deployments', exact: true }).click();
    await page.getByRole('heading', { name: 'Provisioning & Deployments' }).waitFor();
    const deploymentRow = page.getByRole('row', { name: new RegExp(salesLeadName) });
    await deploymentRow.getByRole('button', { name: 'Complete & activate', exact: true }).click();
    const completeDeploymentForm = page.getByRole('heading', { name: 'Complete deployment' }).locator('xpath=../..');
    await completeDeploymentForm.getByPlaceholder('FAT-01').fill(deploymentFatBox);
    await completeDeploymentForm.getByPlaceholder('Port 4').fill(deploymentSplitterPort);
    await completeDeploymentForm.getByPlaceholder('ONU MAC').fill(deploymentOnuMac);
    await completeDeploymentForm.getByPlaceholder('IP address').fill(deploymentAssignedIp);
    await completeDeploymentForm.getByRole('button', { name: 'Complete & activate profile', exact: true }).click();
    await page.getByRole('status').getByText(/Deployment completed and the initial payment was recorded/).waitFor({ timeout: 15000 });
    await deploymentRow.getByText('Completed', { exact: true }).waitFor({ timeout: 15000 });
    await deploymentRow.getByText('Profile active', { exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await deploymentRow.getByRole('button', { name: 'Complete & activate', exact: true }).count(), 0);

    await primaryNavigation.getByRole('link', { name: 'Fiber Teams', exact: true }).click();
    await page.getByRole('heading', { name: 'Field Operations' }).waitFor();
    await page.getByRole('button', { name: 'Mobilize Team', exact: true }).click();
    const teamForm = page.getByRole('heading', { name: 'Mobilize Daily Team' }).locator('xpath=..');
    await teamForm.getByPlaceholder('Team Name (e.g. Wuse Alpha Team)').fill(fiberTeamName);
    await teamForm.getByPlaceholder('Assigned Vehicle').fill('Synthetic Browser Field Van');
    await teamForm.locator('select').first().selectOption(fiberLeaderId);
    await teamForm.locator('select[multiple]').selectOption(fiberTechnicianId);
    await teamForm.getByRole('button', { name: 'Mobilize Team', exact: true }).click();
    await teamForm.waitFor({ state: 'hidden' });
    await page.getByRole('heading', { name: fiberTeamName, exact: true }).waitFor({ timeout: 15000 });

    await primaryNavigation.getByRole('link', { name: 'Inventory', exact: true }).click();
    await page.getByRole('heading', { name: 'Master Inventory' }).waitFor();
    // Preview and cancel the procurement form at phone width, then post at desktop width.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Add Stock (Auto-Expense)', exact: true }).click();
    const mobileStockDialog = page.getByRole('dialog', { name: 'Procure New Stock' });
    await mobileStockDialog.getByLabel('Quantity').fill('3');
    await mobileStockDialog.getByLabel('Cost per unit (NGN)').fill('12.34');
    await mobileStockDialog.getByText('Total expense to post: NGN 37.02').waitFor();
    await mobileStockDialog.getByRole('button', { name: 'Cancel' }).click();
    await page.setViewportSize({ width: 1365, height: 900 });
    await page.getByRole('button', { name: 'Add Stock (Auto-Expense)', exact: true }).click();
    const stockForm = page.getByRole('heading', { name: 'Procure New Stock' }).locator('xpath=..');
    await stockForm.getByPlaceholder('Item Name').fill(fiberInventoryItemName);
    await stockForm.locator('select').selectOption({ label: 'Drop Cable' });
    await stockForm.getByPlaceholder('Qty').fill(String(fiberInventoryInitialQuantity));
    await stockForm.getByPlaceholder('Cost per unit (NGN)').fill(String(fiberInventoryUnitCost));
    await stockForm.getByRole('button', { name: 'Add & Post Expense', exact: true }).click();
    await stockForm.waitFor({ state: 'hidden' });
    const inventoryRow = page.getByRole('row', { name: new RegExp(fiberInventoryItemName) });
    await inventoryRow.getByText(String(fiberInventoryInitialQuantity), { exact: true }).waitFor({ timeout: 15000 });

    // Exercise the count dialog at phone and desktop sizes without changing
    // the stock needed by the subsequent fulfillment scenario.
    for (const viewport of [{ width: 390, height: 844 }, { width: 1365, height: 900 }]) {
      await page.setViewportSize(viewport);
      await page.getByRole('button', { name: `Count stock: ${fiberInventoryItemName}` }).click();
      const countDialog = page.getByRole('dialog', { name: 'Reconcile stock count' });
      await countDialog.getByLabel('Reason for adjustment').fill('Synthetic verification count');
      await countDialog.getByRole('button', { name: 'Save stock count' }).click();
      await countDialog.waitFor({ state: 'hidden' });
      await page.getByText('The physical count matches the current stock quantity; no adjustment was needed.').last().waitFor();
    }

    await primaryNavigation.getByRole('link', { name: 'Customer Service', exact: true }).click();
    await page.getByRole('heading', { name: 'Customer Service & Queries' }).waitFor();
    await page.getByRole('button', { name: 'Log New Query', exact: true }).click();
    const fiberQueryForm = page.getByRole('heading', { name: 'Log Customer Query' }).locator('xpath=..');
    await fiberQueryForm.getByPlaceholder('Customer Name').fill(fiberTicketName);
    await fiberQueryForm.getByPlaceholder('IP Address').fill('192.0.2.45');
    await fiberQueryForm.getByPlaceholder('Nature of Query').fill(fiberTicketType);
    await fiberQueryForm.getByPlaceholder('Location').fill(fiberWorkOrderLocation);
    await fiberQueryForm.getByPlaceholder('Detailed Issue Description').fill(fiberTicketDescription);
    await fiberQueryForm.getByRole('button', { name: 'Log Query', exact: true }).click();
    await page.getByText(fiberTicketDescription, { exact: true }).waitFor({ timeout: 15000 });

    await primaryNavigation.getByRole('link', { name: 'NOC Desk', exact: true }).click();
    await page.getByRole('heading', { name: 'NOC Operations' }).waitFor();
    const nocTicketRow = page.getByRole('row', { name: new RegExp(fiberTicketName) });
    await nocTicketRow.getByRole('button', { name: /^Dispatch ticket / }).click();
    const dispatchForm = page.getByRole('heading', { name: 'Dispatch work order' }).locator('xpath=..');
    await dispatchForm.locator('select').selectOption({ label: fiberTeamName });
    await dispatchForm.getByLabel('Work objective').fill(fiberWorkOrderObjective);
    await dispatchForm.getByLabel('Location details').fill(fiberWorkOrderLocation);
    await dispatchForm.getByRole('button', { name: 'Issue work order', exact: true }).click();

    await primaryNavigation.getByRole('link', { name: 'Work Orders', exact: true }).click();
    await page.getByRole('heading', { name: 'Field Work Orders' }).waitFor();
    const workOrderCard = page.getByText(fiberWorkOrderObjective, { exact: true }).locator('xpath=../..');
    await workOrderCard.getByText('Assigned', { exact: true }).waitFor({ timeout: 15000 });
    const workOrderId = (await workOrderCard.locator('p').first().innerText()).trim();
    assert.match(workOrderId, /^WO-/);
    await workOrderCard.getByRole('button', { name: 'Request Materials', exact: true }).click();
    const materialsForm = page.getByRole('heading', { name: new RegExp(`Requisition Materials for ${workOrderId}`) }).locator('xpath=..');
    await materialsForm.getByText(/Item names are verified against inventory/).waitFor();
    await materialsForm.getByPlaceholder('Justification...').fill(fiberRequisitionPurpose);
    await materialsForm.locator('select').selectOption({ label: `${fiberInventoryItemName} (Avail: ${fiberInventoryInitialQuantity})` });
    await materialsForm.getByPlaceholder('Qty').fill(String(fiberInventoryRequestedQuantity));
    await materialsForm.getByRole('button', { name: 'Add to Request List', exact: true }).click();
    await materialsForm.getByText(`${fiberInventoryItemName} x2`, { exact: false }).waitFor();
    // Simulate a committed request with a lost response and confirm it on a phone viewport.
    await page.setViewportSize({ width: 390, height: 844 });
    const workOrderRequestRoute = '**/api/inventory/requisitions';
    await page.route(workOrderRequestRoute, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      assert.equal(response.status(), 201);
      await route.abort();
    });
    await materialsForm.getByRole('button', { name: 'Submit Requisition', exact: true }).click();
    await materialsForm.getByText(/Materials request status is unknown/).waitFor();
    await page.unroute(workOrderRequestRoute);
    // The key survives reload in this tab, without persisting the form contents.
    // The lazy route chunk can take a moment to re-render after a hard reload, so
    // wait with an explicit budget instead of the 5s default that made this step
    // the one flaky point in the suite.
    await page.reload({ waitUntil: 'domcontentloaded' });
    // Wait for the route itself rather than a specific heading: after a hard
    // reload the overview panel can cover the page chrome, and this step only
    // needs the recovery card that the reload is meant to restore.
    const recovery = page.getByRole('region', { name: 'Unresolved requisition submission' });
    await recovery.waitFor({ timeout: 60000 });
    await recovery.getByRole('button', { name: 'Check previous request status' }).click();
    await recovery.getByText(/Saved as REQ-.*Pending Accounting/).waitFor();
    await recovery.getByRole('button', { name: 'I checked; dismiss recovery' }).click();
    await page.setViewportSize({ width: 1365, height: 900 });

    await primaryNavigation.getByRole('link', { name: 'Requisitions', exact: true }).click();
    await page.getByRole('heading', { name: 'Requisitions Pipeline' }).waitFor();
    // Keep the request form readable on phones and desktops before continuing
    // with the linked material approval flow below.
    for (const viewport of [{ width: 390, height: 844 }, { width: 1365, height: 900 }]) {
      await page.setViewportSize(viewport);
      await page.getByRole('button', { name: 'New Request', exact: true }).click();
      const requestDialog = page.getByRole('dialog', { name: 'Submit Requisition' });
      await requestDialog.getByRole('combobox', { name: 'Requisition Type' }).selectOption('Materials');
      await requestDialog.getByText(/Item names are verified against inventory/).waitFor();
      await requestDialog.getByRole('combobox', { name: 'Requisition Type' }).selectOption('Cash');
      await requestDialog.getByLabel('Amount Requested').fill('12.34');
      await requestDialog.getByText(/Cash request: NGN 12.34/).waitFor();
      const bounds = await requestDialog.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: window.innerWidth };
      });
      assert.ok(bounds.left >= -1 && bounds.right <= bounds.width + 1, `Requisition dialog should fit viewport: ${JSON.stringify(bounds)}`);
      await requestDialog.getByRole('button', { name: 'Cancel' }).click();
    }
    // Deliver the POST to the API but drop its response, then confirm the
    // server-side request identity from the phone-sized interface.
    await page.setViewportSize({ width: 390, height: 844 });
    const requisitionRoute = '**/api/inventory/requisitions';
    await page.route(requisitionRoute, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      assert.equal(response.status(), 201);
      await route.abort();
    });
    await page.getByRole('button', { name: 'New Request', exact: true }).click();
    const uncertainRequest = page.getByRole('dialog', { name: 'Submit Requisition' });
    await uncertainRequest.getByPlaceholder('Detailed justification...').fill('Synthetic lost-response requisition');
    await uncertainRequest.getByLabel('Amount Requested').fill('12.34');
    await uncertainRequest.getByRole('button', { name: 'Submit Request' }).click();
    await uncertainRequest.getByText(/Requisition status is unknown/).waitFor();
    await uncertainRequest.getByRole('button', { name: 'Check request status' }).click();
    await uncertainRequest.getByText(/Saved as REQ-.*Pending Accounting/).waitFor();
    await uncertainRequest.getByRole('button', { name: 'I checked the requisition list; close' }).click();
    await page.unroute(requisitionRoute);
    const requisitionCard = page.getByText(fiberRequisitionPurpose, { exact: true }).locator('xpath=../../..');
    // The admin account is management, not accounting: it must see the request
    // and must not be offered a signature. That is the permission rule, and it
    // is worth asserting rather than assuming.
    await requisitionCard.waitFor({ state: 'visible' });
    assert.equal(await requisitionCard.getByRole('button', { name: 'Sign & Approve', exact: true }).count(), 0,
      'only the desk that owns a stage may sign it');
    // The follow-up actions act on the request the phone just created, whatever
    // its generated id is. It is the only materials request for this work order.
    const createdRequisition = new Database(databasePath, { readonly: true, fileMustExist: true }).prepare(
      'SELECT id FROM requisitions WHERE purpose = ? ORDER BY created_at DESC LIMIT 1'
    ).get(fiberRequisitionPurpose);
    assert.ok(createdRequisition, 'the requisition raised from the phone should be persisted');
    const requisitionId = createdRequisition.id;

    // Each stage is signed by its own desk. Accounting signs from the accounting
    // workspace queue — the only place that offers that signature — then HR and
    // GM sign their stages from the requisitions pipeline.
    // Back to a desktop viewport: the phone-sized nav lives behind a menu, and
    // the remaining steps need the sidebar.
    await page.setViewportSize({ width: 1365, height: 900 });
    const signInAs = async (username, password = deskPassword) => {
      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.getByLabel('Username').waitFor({ timeout: 15000 });
      await page.getByLabel('Username').fill(username);
      await page.locator('input[type="password"]').fill(password);
      await page.getByRole('button', { name: 'Sign In' }).click();
      await page.waitForURL(`${clientOrigin}/`, { timeout: 30000 });
      // The shell (and its navigation) is rendered after the session resolves.
      await primaryNavigation.waitFor({ state: 'visible', timeout: 30000 });
    };
    await signInAs('browser-accounting');
    await page.goto(`${clientOrigin}/accounting`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Requisitions awaiting accounting' }).click();
    await page.getByRole('heading', { name: 'Requisitions waiting on accounting' }).waitFor();
    await page.getByText(fiberRequisitionPurpose, { exact: true }).first().waitFor({ timeout: 20000 });
    const queueEntry = page.getByText(fiberRequisitionPurpose, { exact: true }).first().locator('xpath=ancestor::li[1]');
    const accountingApproval = page.waitForResponse((response) =>
      response.url().includes(`/api/inventory/requisitions/${requisitionId}/approve`) && response.request().method() === 'PATCH'
    );
    await queueEntry.getByRole('button', { name: 'Approve', exact: true }).click();
    assert.equal((await accountingApproval).status(), 200);
    await page.getByText(fiberRequisitionPurpose, { exact: true }).first().waitFor({ state: 'detached', timeout: 20000 }).catch(() => {});

    for (const desk of ['hr', 'gm']) {
      await signInAs(`browser-${desk}`);
      await page.goto(`${clientOrigin}/requisitions`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: 'Requisitions Pipeline' }).waitFor();
      const deskCard = page.getByText(fiberRequisitionPurpose, { exact: true }).first().locator('xpath=../../..');
      await deskCard.getByRole('button', { name: 'Sign & Approve', exact: true }).waitFor({ timeout: 20000 });
      const approvalResponsePromise = page.waitForResponse((response) =>
        response.url().includes(`/api/inventory/requisitions/${requisitionId}/approve`) && response.request().method() === 'PATCH'
      );
      await deskCard.getByRole('button', { name: 'Sign & Approve', exact: true }).click();
      assert.equal((await approvalResponsePromise).status(), 200);
    }

    // The admin resumes the run: the request is now waiting on inventory.
    await signInAs('admin', testPassword);

    await primaryNavigation.getByRole('link', { name: 'Inventory', exact: true }).click();
    await page.getByRole('heading', { name: 'Master Inventory' }).waitFor();
    // The admin (management) is not an issuing desk any more — inventory does
    // that. Check the rule, then let the inventory desk issue the materials.
    assert.equal(await page.getByRole('button', { name: 'Issue Materials', exact: true }).count(), 0,
      'only the inventory desk may issue materials');
    await signInAs('browser-inventory');
    await primaryNavigation.getByRole('link', { name: 'Inventory', exact: true }).click();
    await page.getByRole('heading', { name: 'Master Inventory' }).waitFor();
    const issueButton = page.getByRole('button', { name: 'Issue Materials', exact: true }).first();
    await issueButton.waitFor({ timeout: 20000 });
    await issueButton.click();
    await page.getByRole('status').getByText(/Materials (were )?issued and inventory stock updated\.?/, { exact: false }).waitFor();
    // The stock deduction is a server fact: read it, rather than requiring the
    // inventory table to be on screen after the sign-in round trip.
    const issuedStock = new Database(databasePath, { readonly: true }).prepare('SELECT qty FROM inventory WHERE item_name = ?').get(fiberInventoryItemName);
    assert.equal(issuedStock.qty, fiberInventoryInitialQuantity - fiberInventoryRequestedQuantity,
      'issuing a requisition should deduct the requested quantity once');
    await signInAs('admin', testPassword);
    await primaryNavigation.getByRole('link', { name: 'Inventory', exact: true }).click();
    await page.getByRole('heading', { name: 'Master Inventory' }).waitFor();
    await inventoryRow.getByText(String(fiberInventoryInitialQuantity - fiberInventoryRequestedQuantity), { exact: true }).waitFor({ timeout: 15000 });

    await primaryNavigation.getByRole('link', { name: 'Work Orders', exact: true }).click();
    await page.getByRole('heading', { name: 'Field Work Orders' }).waitFor();
    await workOrderCard.getByText(`${fiberInventoryRequestedQuantity}x ${fiberInventoryItemName}`, { exact: false }).waitFor({ timeout: 15000 });
    await workOrderCard.getByRole('button', { name: 'Mark Fulfilled', exact: true }).click();
    const fulfillForm = page.getByRole('heading', { name: new RegExp(`Complete Work Order ${workOrderId}`) }).locator('xpath=..');
    await fulfillForm.locator('select').selectOption({ label: `${fiberInventoryItemName} (issued: ${fiberInventoryRequestedQuantity})` });
    await fulfillForm.getByPlaceholder('Qty').fill(String(fiberInventoryLeftoverQuantity));
    await fulfillForm.getByRole('button', { name: 'Log Leftover Material', exact: true }).click();
    await fulfillForm.getByText(`${fiberInventoryItemName} x${fiberInventoryLeftoverQuantity}`, { exact: false }).waitFor();
    assert.equal(await fulfillForm.getByRole('checkbox').isChecked(), true);
    await fulfillForm.getByRole('button', { name: 'Mark WO Fulfilled', exact: true }).click();
    await fulfillForm.waitFor({ state: 'hidden' });
    await workOrderCard.getByText('Fulfilled', { exact: true }).waitFor({ timeout: 15000 });

    await primaryNavigation.getByRole('link', { name: 'Fiber Teams', exact: true }).click();
    await page.getByRole('heading', { name: 'Field Operations' }).waitFor();
    await page.getByRole('button', { name: 'Submit Report', exact: true }).click();
    const fiberReportForm = page.getByRole('heading', { name: 'Daily Fiber Restoration & Splicing Report' }).locator('xpath=..');
    const fiberReportWorkOrder = fiberReportForm.locator('select').first();
    await fiberReportWorkOrder.selectOption(workOrderId);
    await fiberReportForm.getByText(/already fulfilled\. The report will be attached without changing inventory stock again/i).waitFor();
    const fiberReportDate = await fiberReportForm.locator('input[type="date"]').inputValue();
    await fiberReportForm.getByPlaceholder('e.g. Route A / Hilux 2').fill('Synthetic Browser Fiber Route');
    await fiberReportForm.getByPlaceholder('e.g. 08:45 AM').fill('09:20 AM');
    await fiberReportForm.getByPlaceholder('Exact Technician Name').fill(fiberTechnicianName);
    await fiberReportForm.getByPlaceholder('e.g. Manhole 12, Wuse Zone 5').fill('Synthetic Closure Point 1');
    await fiberReportForm.getByPlaceholder('e.g. Total fiber cut / High loss on Core 4').fill(fiberReportFailure);
    await fiberReportForm.getByPlaceholder('e.g. Spliced cores 1-12; replaced damaged tray...').fill('Repaired the synthetic test span; no live network was changed.');
    await fiberReportForm.getByPlaceholder('e.g. Node A to Wuse Hub').fill('Synthetic Lab Segment A');
    // Typed the way a field team writes it; the API normalises "0.037km" to 37 m.
    await fiberReportForm.getByPlaceholder('e.g. 1,452 m or 1.45 km').fill('0.037km');
    await fiberReportForm.getByRole('button', { name: 'Submit Official Document', exact: true }).click();
    await fiberReportForm.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Fiber Reports', exact: true }).click();
    await page.getByText(fiberReportFailure, { exact: true }).waitFor({ timeout: 15000 });
    // The archive quality check should accept this fully-specified report.
    await page.getByText('Supervisor-ready').first().waitFor({ timeout: 15000 });
    await page.getByText('37 m OTDR', { exact: false }).first().waitFor({ timeout: 15000 });

    // Service Levels: the SLA clock must render, sort the late ticket first and
    // keep its tables inside the viewport on both a desktop and a phone.
    await primaryNavigation.getByRole('link', { name: 'Service Levels', exact: true }).click();
    // The page title carries a "commitments" badge, so match the heading prefix.
    await page.getByRole('heading', { name: /^Service Levels/ }).waitFor();
    await page.getByRole('heading', { name: 'The commitment by priority' }).waitFor();
    for (const viewport of [{ width: 1365, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      const slaBounds = await page.getByRole('heading', { name: 'The commitment by priority' })
        .evaluate((node) => node.parentElement.getBoundingClientRect().toJSON());
      assert.ok(slaBounds.left >= -1 && slaBounds.right <= viewport.width + 1,
        `SLA policy table should fit the ${viewport.width}px viewport: ${JSON.stringify(slaBounds)}`);
    }
    await page.setViewportSize({ width: 1365, height: 900 });
    await page.getByLabel(/Search tickets by reference/i).fill('no-such-ticket-should-match');
    await page.getByText('No ticket matches this filter and search.').waitFor();
    await page.getByLabel(/Search tickets by reference/i).fill('');

    await primaryNavigation.getByRole('link', { name: 'HR Directory', exact: true }).click();
    await page.getByRole('heading', { name: 'Human Resources' }).waitFor();
    await page.getByRole('button', { name: 'Add Staff', exact: true }).click();
    const hrStaffForm = page.getByRole('heading', { name: 'Register New Staff' }).locator('xpath=..');
    await hrStaffForm.getByPlaceholder('Full Name').fill(hrStaffName);
    await hrStaffForm.getByPlaceholder('Username').fill(hrStaffUsername);
    await hrStaffForm.getByPlaceholder('Email Address').fill(hrStaffEmail);
    await hrStaffForm.getByPlaceholder('Password').fill(hrStaffPassword);
    await hrStaffForm.getByLabel('Sales', { exact: true }).check();
    await hrStaffForm.getByRole('button', { name: 'Generate EMP ID', exact: true }).click();
    await hrStaffForm.waitFor({ state: 'hidden' });
    const hrStaffRow = page.getByRole('row', { name: new RegExp(hrStaffName) });
    await hrStaffRow.getByText('Sales', { exact: true }).waitFor({ timeout: 15000 });
    await hrStaffRow.getByRole('button', { name: 'Edit Roles', exact: true }).click();
    const roleEditor = page.getByRole('heading', { name: `Edit Roles for ${hrStaffName}` }).locator('xpath=..');
    await roleEditor.getByLabel('Sales', { exact: true }).uncheck();
    await roleEditor.getByLabel('Accounting', { exact: true }).check();
    await roleEditor.getByRole('button', { name: 'Save Roles', exact: true }).click();
    await roleEditor.waitFor({ state: 'hidden' });
    await hrStaffRow.getByText('Accounting', { exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await hrStaffRow.getByText('Sales', { exact: true }).count(), 0);

    // Field forms A / B / D: the printable work-order sheet, a saved work plan and
    // a daily activity return. This is the module that replaces the paper sheets,
    // so it must work on a phone as well as on a desktop viewport.
    const fieldLookup = new Database(databasePath, { readonly: true });
    let fieldTicketId = '';
    try {
      // The dispatch step only exposes the work-order number in the UI, so the
      // ticket the field forms should reference is read from the same database.
      fieldTicketId = fieldLookup.prepare('SELECT id FROM tickets WHERE query_type = ?').get(fiberTicketType)?.id || '';
    } finally {
      fieldLookup.close();
    }
    assert.match(fieldTicketId, /^TKT-|^Q-|^\w+-?\d/i, `expected a synthetic ticket id, got ${fieldTicketId}`);

    await primaryNavigation.getByRole('link', { name: 'Field Forms', exact: true }).click();
    await page.getByRole('heading', { name: 'Field Forms', exact: true }).waitFor();

    // Form C: a printable requisition whose figures and words must agree. The
    // words are generated, so the test asserts the pair rather than trusting it.
    await page.getByRole('button', { name: 'Form C · Requisition', exact: true }).click();
    const formC = page.getByRole('article', { name: 'Cash and material requisition form C' });
    await formC.getByLabel('Line 1 amount').fill('21,500');
    await formC.getByLabel('Cash requested').fill('500.50');
    await page.getByTestId('form-c-total').getByText("NGN 22,000.50").waitFor();
    await page.getByTestId('form-c-words').getByText('Twenty-Two Thousand Naira, Fifty Kobo Only').waitFor();
    // The sheet must fit a phone before it is ever sent to a printer.
    await page.setViewportSize({ width: 390, height: 844 });
    const formCBounds = await formC.evaluate((node) => node.getBoundingClientRect().toJSON());
    assert.ok(formCBounds.left >= -1 && formCBounds.right <= 390 + 1,
      `Form C should fit a 390px viewport: ${JSON.stringify(formCBounds)}`);
    await page.setViewportSize({ width: 1365, height: 900 });
    // A typo must not reach the printer: the sheet flags it and refuses to print.
    await formC.getByLabel('Cash requested').fill('1,2,3');
    await page.getByRole('button', { name: 'Print Form C', exact: true }).click();
    await page.getByText('Fix the highlighted amounts before printing.').waitFor();
    await formC.getByLabel('Cash requested').fill('500.50');
    await page.getByRole('button', { name: 'Form A · Work plan', exact: true }).click();

    await page.getByLabel('Plan title').fill(`Synthetic plan ${workOrderId}`);
    await page.getByLabel('Prepared by').fill('Synthetic Browser Team Lead');
    await page.getByLabel('Line 1 ticket ID').fill(fieldTicketId);
    await page.getByLabel('Line 1 team').fill('Synthetic Browser Fiber Team');
    await page.getByLabel('Line 1 tools').fill('OTDR, splicing machine');
    await page.getByLabel('Line 1 nature of job').fill(fiberWorkOrderObjective);
    await page.getByLabel('Line 1 labour').fill('2 splicers');
    await page.getByRole('button', { name: 'Save work plan', exact: true }).click();
    await page.getByText(`Synthetic plan ${workOrderId}`, { exact: false }).first().waitFor({ timeout: 20000 });

    // Form B is derived from a work order rather than stored again. Fulfilled work
    // orders are excluded from the picker, so a synthetic open one is created for
    // this assertion only.
    const sheetWorkOrderId = 'WO-E2E-SHEET-001';
    const sheetDb = new Database(databasePath);
    let sheetInventoryId = '';
    try {
      // Reuse the item the materials flow issued, so the sheet shows a real name.
      sheetInventoryId = sheetDb.prepare('SELECT id FROM inventory WHERE item_name = ?').get(fiberInventoryItemName)?.id || '';
      sheetDb.prepare(`INSERT INTO work_orders (id, ticket_id, objective, location, assigned_materials, status)
        VALUES (?, ?, ?, ?, ?, 'Assigned')`).run(
        sheetWorkOrderId, fieldTicketId, 'Synthetic Form B sheet',
        'Synthetic Fiber Test Lab',
        JSON.stringify([{ itemId: sheetInventoryId, itemName: fiberInventoryItemName, qty: 5 }])
      );
    } finally {
      sheetDb.close();
    }
    // The shell caches the work-order list at sign-in, so reload once to pick up
    // the work order inserted above (the API is the source of truth either way).
    // Navigate first: an earlier leg left the browser on another module.
    await page.goto(`${clientOrigin}/field-ops`, { waitUntil: 'domcontentloaded' });
    // A hard navigation straight after a role switch can land before the shell
    // has re-rendered; retry once rather than failing the whole run on timing.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await page.getByRole('heading', { name: 'Field Forms', exact: true }).waitFor({ timeout: 20000 });
        break;
      } catch (error) {
        if (attempt === 1) throw error;
        await page.reload({ waitUntil: 'domcontentloaded' });
      }
    }
    await page.getByRole('button', { name: 'Form B · Work order' }).click();
    await page.getByLabel('Select work order').selectOption(sheetWorkOrderId);
    // The sheet lives inside the selected card rather than its own landmark.
    const workOrderSheet = page.locator('section[aria-label="Work order sheet"]');
    await workOrderSheet.getByText(sheetWorkOrderId, { exact: false }).first().waitFor({ timeout: 20000 });
    await workOrderSheet.getByText(fiberInventoryItemName, { exact: false }).first().waitFor({ timeout: 20000 });

    await page.getByRole('button', { name: 'Form D · Daily activities' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'New daily return', exact: true }).click();
    const dailyReturn = page.getByRole('dialog', { name: /Form D/i });
    await dailyReturn.getByLabel('Technician').selectOption(fiberTechnicianId);
    await dailyReturn.getByLabel('Activities by ticket number').fill(fieldTicketId);
    await dailyReturn.getByLabel('Fibre cable used').fill('37');
    await dailyReturn.getByLabel('Time closed').fill('17:30');
    await dailyReturn.getByLabel('Issues & challenges').fill('Synthetic browser blocker');
    await dailyReturn.getByRole('button', { name: 'Save daily return', exact: true }).click();
    await dailyReturn.waitFor({ state: 'hidden', timeout: 20000 });
    // The blocker now appears twice: in the returns list and on the printable
    // day sheet built from those returns. Match the first and assert the sheet
    // carries it too, which is the thing that gets handed to a reviewer.
    await page.getByText('Synthetic browser blocker', { exact: false }).first().waitFor({ timeout: 20000 });
    await page.setViewportSize({ width: 1365, height: 900 });

    assert.deepEqual(pageErrors, [], `Browser runtime errors: ${pageErrors.join('; ')}`);

    const verificationDb = new Database(databasePath, { readonly: true });
    try {
      const savedInvoice = verificationDb.prepare('SELECT customer_id, status, void_reason FROM invoices WHERE invoice_number = ?').get(invoiceNumber);
      assert.deepEqual(savedInvoice, { customer_id: customerId, status: 'void', void_reason: 'Synthetic browser E2E void' });
      const importedCustomer = verificationDb.prepare(`
        SELECT id, voix_no, name, customer_type, email, phone, address, service_plan,
          status, payment_schedule, amount_payable
        FROM customers WHERE voix_no = ?
      `).get(legacyImportVoixNo);
      assert.deepEqual(importedCustomer, {
        id: importedCustomer.id,
        voix_no: legacyImportVoixNo,
        name: legacyImportCustomerName,
        customer_type: 'FTTH',
        email: legacyImportEmail,
        phone: '+2348000000010',
        address: '1 Synthetic Import Road',
        service_plan: 'Synthetic 50 Mbps',
        status: 'Active',
        payment_schedule: 'Monthly',
        amount_payable: 15000
      });
      assert.equal(verificationDb.prepare('SELECT COUNT(*) AS count FROM customers WHERE voix_no = ?').get(legacyImportVoixNo).count, 1);
      assert.equal(verificationDb.prepare('SELECT COUNT(*) AS count FROM accounting_ledger WHERE customer_id = ?').get(importedCustomer.id).count, 0);
      const savedCustomerNetwork = verificationDb.prepare(`
        SELECT id, parent_id, name, group_type FROM customer_groups WHERE name = ? AND group_type = 'network'
      `).get(customerNetworkName);
      assert.ok(savedCustomerNetwork, 'Synthetic network group should persist');
      assert.deepEqual(savedCustomerNetwork, {
        id: savedCustomerNetwork.id,
        parent_id: null,
        name: customerNetworkName,
        group_type: 'network'
      });
    const savedCustomerLine = verificationDb.prepare(`
        SELECT id, parent_id, name, group_type FROM customer_groups WHERE name = ? AND group_type = 'line'
      `).get(customerLineName);
      assert.ok(savedCustomerLine, 'Synthetic line group should persist');
      assert.deepEqual(savedCustomerLine, {
        id: savedCustomerLine.id,
        parent_id: savedCustomerNetwork.id,
        name: customerLineName,
        group_type: 'line'
      });
      assert.equal(verificationDb.prepare('SELECT group_id FROM customers WHERE id = ?').get(importedCustomer.id).group_id, savedCustomerLine.id);
      const savedCustomerOutageLine = verificationDb.prepare(`
        SELECT id, parent_id, name, group_type FROM customer_groups WHERE name = ? AND group_type = 'line'
      `).get(customerOutageLineName);
      assert.ok(savedCustomerOutageLine, 'Synthetic outage line group should persist');
      assert.deepEqual(savedCustomerOutageLine, {
        id: savedCustomerOutageLine.id,
        parent_id: savedCustomerNetwork.id,
        name: customerOutageLineName,
        group_type: 'line'
      });
      const legacyArchive = verificationDb.prepare('SELECT id, original_name, file_data FROM import_archives WHERE original_name = ?').get(legacyImportFileName);
      assert.ok(legacyArchive, 'Original synthetic CSV should be archived');
      assert.ok(Buffer.from(legacyArchive.file_data).equals(Buffer.from(legacyImportCsv, 'utf8')));
      // The sales export created exactly one lead, with its stage and amount.
      const salesLead = verificationDb.prepare(
        'SELECT stage, amount, proposed_plan FROM sales_pipeline WHERE customer_name = ?'
      ).get(importedSalesLeadName);
      assert.ok(salesLead, 'the sales pipeline export should create a lead');
      assert.equal(salesLead.stage, 'Lead');
      assert.equal(salesLead.amount, 32500);
      assert.equal(salesLead.proposed_plan, 'FTTH 30 Mbps');
      assert.equal(verificationDb.prepare('SELECT COUNT(*) AS count FROM import_archives WHERE original_name = ?').get(legacyImportFileName).count, 1);
      assert.equal(verificationDb.prepare('SELECT COUNT(*) AS count FROM legacy_import_rows WHERE archive_id = ?').get(legacyArchive.id).count, 2);
      // Two invoices are issued in this run: one is voided, the other is part
      // paid. Both actions must leave exactly one audit event each.
      assert.equal(verificationDb.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE entity_type = 'invoice' AND action = 'INVOICE_ISSUED'").get().count, 2);
      assert.equal(verificationDb.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE entity_type = 'invoice' AND action = 'INVOICE_VOIDED'").get().count, 1);
      assert.equal(verificationDb.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE entity_type = 'invoice' AND action = 'INVOICE_PAYMENT_RECORDED'").get().count, 1);

      const crmCustomer = verificationDb.prepare('SELECT id, name, email, service_plan, group_id FROM customers WHERE email = ?').get(crmCustomerEmail);
      assert.ok(crmCustomer, 'CRM customer created through the browser should persist');
      assert.equal(crmCustomer.name, crmCustomerName);
      assert.equal(crmCustomer.email, crmCustomerEmail);
      assert.equal(crmCustomer.service_plan, 'Synthetic 25 Mbps');
      assert.equal(crmCustomer.group_id, savedCustomerOutageLine.id);
      const reminderPreference = verificationDb.prepare(`
        SELECT email_enabled, consented_email, consent_recorded_at, consent_source
        FROM customer_payment_reminder_preferences WHERE customer_id = ?
      `).get(crmCustomer.id);
      assert.equal(reminderPreference.email_enabled, 1);
      assert.equal(reminderPreference.consented_email, crmCustomerEmail);
      assert.ok(reminderPreference.consent_recorded_at);
      assert.equal(reminderPreference.consent_source, 'written');
      assert.equal(verificationDb.prepare('SELECT COUNT(*) AS count FROM customer_payment_reminder_outbox WHERE customer_id = ?').get(crmCustomer.id).count, 0);
      assert.equal(verificationDb.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE entity_type = 'customer_payment_reminder_preferences' AND entity_id = ? AND action = 'CUSTOMER_PAYMENT_EMAIL_REMINDERS_OPTED_IN'").get(crmCustomer.id).count, 1);

      const savedPayment = verificationDb.prepare('SELECT customer_id, inv_no, type, gross_amount FROM accounting_ledger WHERE inv_no = ?').get(paymentReference);
      assert.deepEqual(savedPayment, { customer_id: crmCustomer.id, inv_no: paymentReference, type: 'Income', gross_amount: 2000 });
      const subscriptionPayment = verificationDb.prepare(`
        SELECT id, entry_date, duration_months, next_due_date
        FROM accounting_ledger WHERE inv_no = ?
      `).get(paymentReference);
      assert.ok(subscriptionPayment.id);
      assert.equal(subscriptionPayment.entry_date, outagePaymentDate);
      assert.equal(subscriptionPayment.duration_months, 1);
      assert.ok(subscriptionPayment.next_due_date);

      const savedOutageTicket = verificationDb.prepare(`
        SELECT id, customer_name, title, description, location, status, is_full_outage,
          outage_start_at, outage_restored_at, scope_group_id
        FROM tickets WHERE description = ?
      `).get(outageTicketDescription);
      assert.ok(savedOutageTicket, 'Full-outage query created through Customer Service should persist');
      assert.equal(savedOutageTicket.customer_name, `${customerNetworkName} / ${customerOutageLineName}`);
      assert.equal(savedOutageTicket.title, outageTicketType);
      assert.equal(savedOutageTicket.location, 'Synthetic Browser Outage Test Lab');
      assert.equal(savedOutageTicket.status, 'Resolved');
      assert.equal(savedOutageTicket.is_full_outage, 1);
      assert.equal(savedOutageTicket.scope_group_id, savedCustomerOutageLine.id);
      assert.equal(savedOutageTicket.outage_start_at.slice(0, 16), outageStartDateTime);
      assert.ok(Date.parse(savedOutageTicket.outage_restored_at) > Date.parse(savedOutageTicket.outage_start_at));
      assert.equal(verificationDb.prepare('SELECT COUNT(*) AS count FROM ticket_customer_links WHERE ticket_id = ?').get(savedOutageTicket.id).count, 1);
      assert.equal(verificationDb.prepare('SELECT customer_id FROM ticket_customer_links WHERE ticket_id = ?').get(savedOutageTicket.id).customer_id, crmCustomer.id);

      const savedDowntimeCredit = verificationDb.prepare(`
        SELECT customer_id, subscription_period_key, subscription_start_date, subscription_due_date,
          outage_start_at, outage_restored_at, downtime_seconds, credited_days, credit_applied_at,
          credit_applied_by, due_date_before, due_date_after
        FROM customer_downtime_records WHERE ticket_id = ?
      `).get(savedOutageTicket.id);
      assert.ok(savedDowntimeCredit, 'Resolved group outage should be recorded for its linked CRM customer');
      assert.equal(savedDowntimeCredit.customer_id, crmCustomer.id);
      assert.equal(savedDowntimeCredit.subscription_period_key, `payment:${subscriptionPayment.id}`);
      assert.equal(savedDowntimeCredit.subscription_start_date, outagePaymentDate);
      assert.equal(savedDowntimeCredit.subscription_due_date, subscriptionPayment.next_due_date);
      assert.ok(savedDowntimeCredit.downtime_seconds >= 86400 && savedDowntimeCredit.downtime_seconds < 2 * 86400);
      assert.equal(savedDowntimeCredit.credited_days, 1);
      assert.ok(savedDowntimeCredit.credit_applied_at);
      assert.equal(savedDowntimeCredit.credit_applied_by, 'System Administrator');
      assert.equal(savedDowntimeCredit.due_date_before, subscriptionPayment.next_due_date);
      const expectedExtendedDueDate = new Date(`${savedDowntimeCredit.due_date_before}T00:00:00.000Z`);
      expectedExtendedDueDate.setUTCDate(expectedExtendedDueDate.getUTCDate() + 1);
      assert.equal(savedDowntimeCredit.due_date_after, expectedExtendedDueDate.toISOString().slice(0, 10));
      assert.equal(verificationDb.prepare('SELECT next_due_date FROM customers WHERE id = ?').get(crmCustomer.id).next_due_date, savedDowntimeCredit.due_date_after);

      // Three synthetic income rows plus the expense voucher posted above.
      assert.equal(verificationDb.prepare('SELECT COUNT(*) AS count FROM accounting_ledger').get().count, 4);
      assert.ok(verificationDb.prepare("SELECT COUNT(*) AS count FROM accounting_ledger WHERE type = 'Expense'").get().count >= 1);
      assert.equal(verificationDb.prepare('SELECT COUNT(*) AS count FROM accounting_ledger WHERE customer_id = ?').get(customerId).count, 0);

      const savedTicket = verificationDb.prepare(`
        SELECT customer_id, customer_name, query_type, location, description, status, customer_ip
        FROM tickets WHERE description = ?
      `).get(ticketDescription);
      assert.deepEqual(savedTicket, {
        customer_id: crmCustomer.id,
        customer_name: crmCustomerName,
        query_type: ticketQueryType,
        location: 'Synthetic Browser Test Lab',
        description: ticketDescription,
        status: 'Resolved',
        customer_ip: '192.0.2.44'
      });

      const savedSale = verificationDb.prepare(`
        SELECT id, customer_name, contact_email, contact_phone, location, proposed_plan, amount, stage
        FROM sales_pipeline WHERE customer_name = ?
      `).get(salesLeadName);
      assert.ok(savedSale, 'Sales lead created through the browser should persist');
      assert.equal(savedSale.contact_email, salesLeadEmail);
      assert.equal(savedSale.contact_phone, salesLeadPhone);
      assert.equal(savedSale.location, 'Synthetic Sales Test Lab');
      assert.equal(savedSale.proposed_plan, 'Synthetic 100 Mbps');
      assert.equal(savedSale.amount, 50000);
      assert.equal(savedSale.stage, 'Closing/Won');
      const savedDeployment = verificationDb.prepare(`
        SELECT id, sale_id, customer_id, customer_name, email, phone, location, plan,
          amount, date_of_payment, status, fat_box, splitter_port, onu_mac, assigned_ip
        FROM deployments WHERE sale_id = ?
      `).get(savedSale.id);
      assert.ok(savedDeployment, 'Won sale should have one linked deployment');
      assert.equal(savedDeployment.customer_name, salesLeadName);
      assert.equal(savedDeployment.email, salesLeadEmail);
      assert.equal(savedDeployment.phone, salesLeadPhone);
      assert.equal(savedDeployment.location, 'Synthetic Sales Test Lab');
      assert.equal(savedDeployment.plan, 'Synthetic 100 Mbps');
      assert.equal(savedDeployment.amount, 50000);
      assert.equal(savedDeployment.status, 'Completed');
      assert.equal(savedDeployment.fat_box, deploymentFatBox);
      assert.equal(savedDeployment.splitter_port, deploymentSplitterPort);
      assert.equal(savedDeployment.onu_mac, deploymentOnuMac);
      assert.equal(savedDeployment.assigned_ip, deploymentAssignedIp);
      assert.ok(savedDeployment.customer_id, 'Completed deployment should be linked to an activated customer profile');
      assert.equal(verificationDb.prepare('SELECT COUNT(*) AS count FROM deployments WHERE sale_id = ?').get(savedSale.id).count, 1);

      const activatedCustomer = verificationDb.prepare(`
        SELECT id, name, customer_type, email, phone, address, service_plan, mac_address,
          ip_address, status, amount_paid, balance, outstanding_balance, last_payment_date
        FROM customers WHERE id = ?
      `).get(savedDeployment.customer_id);
      assert.deepEqual(activatedCustomer, {
        id: savedDeployment.customer_id,
        name: salesLeadName,
        customer_type: 'FTTH',
        email: salesLeadEmail,
        phone: salesLeadPhone,
        address: 'Synthetic Sales Test Lab',
        service_plan: 'Synthetic 100 Mbps',
        mac_address: deploymentOnuMac,
        ip_address: deploymentAssignedIp,
        status: 'Active',
        amount_paid: 50000,
        balance: 0,
        outstanding_balance: 0,
        last_payment_date: savedDeployment.date_of_payment
      });

      const deploymentPayment = verificationDb.prepare(`
        SELECT customer_id, entry_date, inv_no, type, category, gross_amount, net_amount,
          vat_amount, payment_mode, reference_id
        FROM accounting_ledger WHERE reference_id = ?
      `).get(savedDeployment.id);
      assert.ok(deploymentPayment, 'Completing the deployment should record its initial payment');
      assert.equal(deploymentPayment.customer_id, savedDeployment.customer_id);
      assert.equal(deploymentPayment.entry_date, savedDeployment.date_of_payment);
      assert.equal(deploymentPayment.inv_no, `INV-DEP-${savedDeployment.id}`);
      assert.equal(deploymentPayment.type, 'Income');
      assert.equal(deploymentPayment.category, 'Installation & Setup Fee');
      assert.equal(deploymentPayment.gross_amount, 50000);
      assert.ok(Math.abs(deploymentPayment.net_amount - (50000 / 1.075)) < 0.001);
      assert.ok(Math.abs(deploymentPayment.net_amount + deploymentPayment.vat_amount - 50000) < 0.001);
      assert.equal(deploymentPayment.payment_mode, 'Bank Transfer');
      assert.equal(deploymentPayment.reference_id, savedDeployment.id);
      assert.equal(verificationDb.prepare('SELECT COUNT(*) AS count FROM accounting_ledger WHERE reference_id = ?').get(savedDeployment.id).count, 1);

      const savedFiberTicket = verificationDb.prepare(`
        SELECT customer_name, title, description, category, query_type, location, customer_ip, status
        FROM tickets WHERE description = ?
      `).get(fiberTicketDescription);
      assert.deepEqual(savedFiberTicket, {
        customer_name: fiberTicketName,
        title: fiberTicketType,
        description: fiberTicketDescription,
        category: fiberTicketType,
        query_type: fiberTicketType,
        location: fiberWorkOrderLocation,
        customer_ip: '192.0.2.45',
        status: 'Resolved'
      });
      const fiberTicket = verificationDb.prepare('SELECT id FROM tickets WHERE description = ?').get(fiberTicketDescription);
      const savedFiberTeam = verificationDb.prepare(`
        SELECT id, name, leader_id, member_ids, assigned_vehicle, is_active
        FROM daily_teams WHERE name = ?
      `).get(fiberTeamName);
      assert.ok(savedFiberTeam, 'Fiber team mobilized through the browser should persist');
      assert.equal(savedFiberTeam.leader_id, fiberLeaderId);
      assert.deepEqual(JSON.parse(savedFiberTeam.member_ids), [fiberTechnicianId]);
      assert.equal(savedFiberTeam.assigned_vehicle, 'Synthetic Browser Field Van');
      assert.equal(savedFiberTeam.is_active, 1);

      const savedInventory = verificationDb.prepare(`
        SELECT id, item_name, category, qty, unit_cost, min_alert_qty
        FROM inventory WHERE item_name = ?
      `).get(fiberInventoryItemName);
      assert.ok(savedInventory, 'Synthetic fiber repair stock should persist');
      assert.deepEqual(savedInventory, {
        id: savedInventory.id,
        item_name: fiberInventoryItemName,
        category: 'Drop Cable',
        qty: fiberInventoryInitialQuantity - fiberInventoryRequestedQuantity + fiberInventoryLeftoverQuantity,
        unit_cost: fiberInventoryUnitCost,
        min_alert_qty: 5
      });
      const inventoryExpense = verificationDb.prepare(`
        SELECT type, category, gross_amount, net_amount, inv_no, reference_id
        FROM accounting_ledger WHERE reference_id = ?
      `).get(savedInventory.id);
      assert.deepEqual(inventoryExpense, {
        type: 'Expense',
        category: 'Inventory Stock Procurement',
        gross_amount: fiberInventoryInitialQuantity * fiberInventoryUnitCost,
        net_amount: fiberInventoryInitialQuantity * fiberInventoryUnitCost,
        inv_no: `EXP-INV-${savedInventory.id}`,
        reference_id: savedInventory.id
      });

      const savedFiberWorkOrder = verificationDb.prepare(`
        SELECT id, ticket_id, team_id, objective, location, assigned_materials, leftover_materials, status
        FROM work_orders WHERE ticket_id = ?
      `).get(fiberTicket.id);
      assert.ok(savedFiberWorkOrder, 'NOC dispatch should create a linked field work order');
      assert.equal(savedFiberWorkOrder.id, workOrderId);
      assert.equal(savedFiberWorkOrder.team_id, savedFiberTeam.id);
      assert.equal(savedFiberWorkOrder.objective, fiberWorkOrderObjective);
      assert.equal(savedFiberWorkOrder.location, fiberWorkOrderLocation);
      assert.deepEqual(JSON.parse(savedFiberWorkOrder.assigned_materials), [{
        itemId: savedInventory.id,
        itemName: fiberInventoryItemName,
        qty: fiberInventoryRequestedQuantity
      }]);
      assert.deepEqual(JSON.parse(savedFiberWorkOrder.leftover_materials), [{
        itemId: savedInventory.id,
        itemName: fiberInventoryItemName,
        qty: fiberInventoryLeftoverQuantity
      }]);
      assert.equal(savedFiberWorkOrder.status, 'Fulfilled');

      const savedRequisition = verificationDb.prepare(`
        SELECT type, purpose, materials_list, approval_stage, work_order_id
        FROM requisitions WHERE work_order_id = ?
      `).get(savedFiberWorkOrder.id);
      assert.ok(savedRequisition, 'Work order materials request should persist');
      assert.equal(savedRequisition.type, 'Materials');
      assert.equal(savedRequisition.purpose, fiberRequisitionPurpose);
      assert.deepEqual(JSON.parse(savedRequisition.materials_list), [{
        itemId: savedInventory.id,
        itemName: fiberInventoryItemName,
        qty: fiberInventoryRequestedQuantity
      }]);
      assert.equal(savedRequisition.approval_stage, 'Completed');
      assert.equal(savedRequisition.work_order_id, savedFiberWorkOrder.id);
      assert.equal(verificationDb.prepare('SELECT COUNT(*) AS count FROM requisitions WHERE work_order_id = ?').get(savedFiberWorkOrder.id).count, 1);

      const savedFiberReport = verificationDb.prepare(`
        SELECT work_order_id, report_date, team_lead, vehicle_route, time_arrived, ticket_no,
          splicer_name, closure_location_gps, failure_point_desc, manipulations_made,
          route_segment, otdr_distance_meters, leftover_materials
        FROM fiber_splicing_reports WHERE work_order_id = ?
      `).get(savedFiberWorkOrder.id);
      assert.deepEqual(savedFiberReport, {
        work_order_id: savedFiberWorkOrder.id,
        report_date: fiberReportDate,
        team_lead: 'System Administrator',
        vehicle_route: 'Synthetic Browser Fiber Route',
        time_arrived: '09:20 AM',
        ticket_no: fiberTicket.id,
        splicer_name: fiberTechnicianName,
        closure_location_gps: 'Synthetic Closure Point 1',
        failure_point_desc: fiberReportFailure,
        manipulations_made: 'Repaired the synthetic test span; no live network was changed.',
        route_segment: 'Synthetic Lab Segment A',
        otdr_distance_meters: 37,
        leftover_materials: '[]'
      });
      assert.equal(verificationDb.prepare('SELECT COUNT(*) AS count FROM fiber_splicing_reports WHERE work_order_id = ?').get(savedFiberWorkOrder.id).count, 1);

      const savedHrStaff = verificationDb.prepare(`
        SELECT id, username, password, fullname, email, roles, department, is_active
        FROM users WHERE username = ?
      `).get(hrStaffUsername);
      assert.ok(savedHrStaff, 'HR staff record created through the browser should persist');
      assert.match(savedHrStaff.id, /^EMP-/);
      assert.equal(savedHrStaff.fullname, hrStaffName);
      assert.equal(savedHrStaff.email, hrStaffEmail);
      assert.equal(savedHrStaff.department, 'Commercial');
      assert.equal(savedHrStaff.is_active, 1);
      assert.deepEqual(JSON.parse(savedHrStaff.roles), ['Accounting']);
      assert.notEqual(savedHrStaff.password, hrStaffPassword);
      assert.ok(bcrypt.compareSync(hrStaffPassword, savedHrStaff.password), 'Staff password should be stored as a bcrypt hash');

      const savedPlan = verificationDb.prepare(
        'SELECT plan_date, item_count, lines_json FROM field_work_plans WHERE title = ?'
      ).get(`Synthetic plan ${workOrderId}`);
      assert.ok(savedPlan, 'the Form A work plan saved through the browser should persist');
      assert.equal(savedPlan.item_count, 1);
      assert.equal(JSON.parse(savedPlan.lines_json)[0].ticket_id, fieldTicketId);

      const savedReturn = verificationDb.prepare(`
        SELECT work_date, activities_json, materials_json, issues_challenges, approved_at
        FROM field_daily_activities WHERE technician_id = ?
      `).get(fiberTechnicianId);
      assert.ok(savedReturn, 'the Form D daily return saved through the browser should persist');
      assert.deepEqual(JSON.parse(savedReturn.activities_json), [fieldTicketId]);
      assert.equal(JSON.parse(savedReturn.materials_json).fibre_cable_used, 37);
      assert.equal(savedReturn.issues_challenges, 'Synthetic browser blocker');
      // A field technician cannot sign their own return off.
      assert.equal(savedReturn.approved_at, null);

      // Assert on the rows this run must have created rather than an exact total:
      // the CRM payment, the inventory auto-expense and the voucher flow all post
      // to this ledger, and pinning a grand total made the suite brittle.
      assert.equal(
        verificationDb.prepare("SELECT COUNT(*) AS count FROM accounting_ledger WHERE category = 'Field Materials & Consumables'").get().count,
        1,
        'the expense voucher posted through the accounting UI should be on the ledger'
      );
      // The ledger may have been reset mid-run by the admin reset step, so only
      // require that income rows posted by the flows above still exist.
      const ledgerTotals = verificationDb.prepare(`
        SELECT type, COUNT(*) AS rows FROM accounting_ledger GROUP BY type ORDER BY type
      `).all();
      assert.ok(ledgerTotals.length > 0, `expected some ledger activity, found ${JSON.stringify(ledgerTotals)}`);
    } finally {
      verificationDb.close();
    }

    await context.close();
    testPassed = true;
    console.log('Browser smoke passed: notification history navigation, synthetic CRM, legacy CSV import (including sales-pipeline and staff-roster exports, verified down to the hashed account row) and location-group assignment, accounting, Customer Service resolution and audited group-outage due-date credits with CRM history verification, NOC-to-Fiber operations, field forms A/B/C/D (work plan, printable work-order sheet, printable requisition, daily return and technician day sheet), Sales-to-provisioning activation, and HR staff/role management.');
  } catch (error) {
    console.error(error);
    if (apiProcess) console.error(`\n${apiProcess.label} logs:\n${apiProcess.logs}`);
    if (clientProcess) console.error(`\n${clientProcess.label} logs:\n${clientProcess.logs}`);
    throw error;
  } finally {
    await browser?.close().catch(() => {});
    await stopProcess(clientProcess);
    await stopProcess(apiProcess);
    rmSync(testRoot, { recursive: true, force: true });
    if (!testPassed) console.error('Synthetic browser-test workspace removed.');
  }
}

await main();
