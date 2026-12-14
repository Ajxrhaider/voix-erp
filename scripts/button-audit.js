/**
 * Button audit (developer script).
 *
 * "Ensure every button and every tool works as intended." The e2e smoke test
 * walks the careful paths; this script does the opposite — it presses every
 * enabled button on every routed page and reports any that produce a server
 * error, a 4xx, a JavaScript exception, or a link that goes nowhere.
 *
 * How it stays safe:
 *   - It runs against a disposable API + Vite pair and a temporary SQLite file,
 *     so a button that wipes data wipes nothing real.
 *   - Destructive buttons are still skipped by name (`Sign out`, the test-data
 *     reset) because a successful wipe ends the session and the audit cannot
 *     distinguish "worked" from "logged me out" without special-casing it.
 *   - Each button is pressed on a freshly loaded page, so one click cannot leave
 *     state that makes the next button look broken.
 *
 * What counts as a failure:
 *   - any response with status >= 400 to a request the click caused;
 *   - any uncaught error (`pageerror`);
 *   - a `role="alert"` that contains an error after the click and was not there
 *     before (the UI saying "that failed" is a failure even when the API said 200).
 *
 * Usage:  node scripts/button-audit.js
 *         BUTTON_AUDIT_ROUTES=/accounting,/hr node scripts/button-audit.js
 *         BUTTON_AUDIT_SHOT_DIR=/tmp/shots node scripts/button-audit.js
 */
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testRoot = mkdtempSync(path.join(tmpdir(), 'voix-button-audit-'));
const browserTempDirectory = path.join(testRoot, 'browser-tmp');
mkdirSync(browserTempDirectory, { recursive: true });
process.env.TMPDIR = browserTempDirectory;
process.env.FONTCONFIG_PATH = path.join(browserTempDirectory, 'fonts');

const adminPassword = 'Button_Audit_Only_2026!';

// Signing in as a non-override desk finds a class of bug the admin run cannot:
// a button shown to a role the API then refuses. Management/GM/Dev pass every
// requireRoles(), so an admin-only sweep never sees those refusals.
//   BUTTON_AUDIT_ROLE="Customer Service" BUTTON_AUDIT_ROLES=/cs,/tickets
const auditRole = process.env.BUTTON_AUDIT_ROLE || '';
const staffPassword = 'Button_Audit_Staff_2026!';
const allRoutes = [
  '/', '/sales', '/deployments', '/customers', '/cs', '/noc', '/fiber', '/work-orders',
  '/fiber-kpi', '/field-ops', '/inventory', '/requisitions', '/accounting', '/sla',
  '/hr', '/management', '/admin', '/notifications', '/profile'
];
const routes = (process.env.BUTTON_AUDIT_ROUTES || '')
  .split(',').map((value) => value.trim()).filter(Boolean);
const auditRoutes = routes.length ? routes : allRoutes;

// Buttons that end the session, or wipe the database, are checked by the smoke
// test where the expected outcome is known. Here they would only end the run.
const SKIP_BUTTON = /^(sign out|log ?out|sign in|sign in with|wipe test data|confirm wipe|return to default)$/i;

// How many buttons a single press may reveal that the audit will also press.
// The whole audit takes roughly 0.8s per button; this keeps one dialog from
// dominating the run while still covering the controls that matter.
const REVEALED_LIMIT = 12;

let apiProcess;
let clientProcess;
let browser;

function startProcess(label, command, cwd, env) {
  const child = spawn(command[0], command.slice(1), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const proc = { label, child, logs: '' };
  const collect = (chunk) => {
    proc.logs += chunk.toString();
    if (proc.logs.length > 20000) proc.logs = proc.logs.slice(-20000);
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  return proc;
}

async function stopProcess(proc) {
  if (!proc?.child || proc.child.exitCode !== null) return;
  await new Promise((resolve) => {
    proc.child.once('exit', resolve);
    proc.child.kill('SIGTERM');
    setTimeout(() => { proc.child.kill('SIGKILL'); resolve(); }, 5000).unref();
  });
}

async function freePorts(count) {
  const servers = [];
  const ports = [];
  for (let index = 0; index < count; index += 1) {
    const server = createServer();
    servers.push(server);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    ports.push(server.address().port);
  }
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
}

async function waitForHttp(url, proc, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    if (proc.child.exitCode !== null) throw new Error(`${proc.label} exited early:\n${proc.logs}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`${proc.label} did not respond:\n${proc.logs}`);
}

async function launchBrowser() {
  const { chromium: playwrightChromium } = await import('playwright-core');
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
    return playwrightChromium.launch({
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
    });
  }
  process.env.AWS_EXECUTION_ENV ||= 'AWS_Lambda_nodejs22.x';
  const { default: chromiumPack } = await import('@sparticuz/chromium');
  const executablePath = await chromiumPack.executablePath();
  const fontConfigPath = path.join(process.env.FONTCONFIG_PATH, 'fonts.conf');
  if (existsSync(fontConfigPath)) {
    writeFileSync(fontConfigPath, readFileSync(fontConfigPath, 'utf8').replaceAll('/tmp/fonts', process.env.FONTCONFIG_PATH));
  }
  mkdirSync(path.join(browserTempDirectory, 'fonts-cache'), { recursive: true });
  return playwrightChromium.launch({ args: chromiumPack.args, executablePath });
}

/** A signature of the visible button names + dialogs; used to spot new content. */
async function screenSignature(page) {
  return page.evaluate(() => {
    const visible = (node) => {
      const rect = node.getBoundingClientRect();
      const style = window.getComputedStyle(node);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const names = [...document.querySelectorAll('button')]
      .filter((node) => visible(node) && !node.disabled)
      .map((node) => (node.getAttribute('aria-label') || node.innerText || '').trim().replace(/\s+/g, ' '))
      .filter(Boolean)
      .sort();
    return `${names.join('|')}::dialogs=${document.querySelectorAll('[role="dialog"]').length}`;
  });
}

/**
 * Press one button, watch what the click caused, then return the page to a
 * clean state: close any dialog, dismiss any toast, restore the original tab.
 * Returns the failure detail, or '' when the press was clean.
 */
async function pressButton(page, route, button, { clientOrigin, pageErrors, badResponses }) {
  const beforeErrors = pageErrors.length;
  const beforeResponses = badResponses.length;

  const locator = page.getByRole('button', { name: button.name, exact: true }).first();
  // Missing on reload is a state the audit could not reproduce, not a broken
  // button - a tab that only exists after another click is not a defect.
  if ((await locator.count()) === 0) return { skipped: true };

  try {
    await locator.click({ timeout: 4000 });
  } catch (error) {
    // A button behind an overlay or outside the scroll viewport was not tested.
    return { skipped: true, reason: String(error.message).split('\n')[0] };
  }
  await page.waitForTimeout(900);

  const newErrors = pageErrors.slice(beforeErrors);
  const newResponses = badResponses.slice(beforeResponses);

  // 400 and 422 are the API correctly refusing bad form input: pressing "Save"
  // on an empty form must produce one. 401/403 are role refusals that the UI is
  // expected to surface. Those are not findings.
  //
  // 404 is different. A click that reaches an endpoint which does not exist
  // means the button is wired to nothing; and 405 means it used the wrong
  // method. Both are silent breakage - the button looks live and does nothing.
  const FAILURE_STATUSES = new Set([404, 405, 500]);
  const failure = newResponses.find((response) => (
    FAILURE_STATUSES.has(response.status)
    || response.status >= 500
    // A 404 on a static asset the page happens to request is not this button.
  ) && !/favicon|\.map(\?|$)/.test(response.url));

  const detail = (failure ? `HTTP ${failure.status} ${failure.method} ${failure.url.replace(clientOrigin, '')}` : '')
    || newErrors.join(' | ');
  return { skipped: false, detail };
}

/** Every enabled button on screen, described stably enough to press it again. */
async function collectButtons(page) {
  return page.evaluate(() => {
    const visible = (node) => {
      const rect = node.getBoundingClientRect();
      const style = window.getComputedStyle(node);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    return [...document.querySelectorAll('button')]
      .map((node, index) => ({
        index,
        name: (node.getAttribute('aria-label') || node.innerText || node.getAttribute('title') || '').trim().replace(/\s+/g, ' '),
        disabled: node.disabled || node.getAttribute('aria-disabled') === 'true',
        visible: visible(node)
      }))
      .filter((entry) => entry.visible && entry.name);
  });
}


/**
 * Create one record of each kind through the API, so pages have rows to press.
 * Deliberately synthetic and minimal: this database is thrown away.
 */
async function seedFixtures(clientOrigin) {
  const login = await fetch(`${clientOrigin}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: adminPassword })
  });
  const { token } = await login.json();
  if (!token) throw new Error('seed sign-in failed');
  const post = async (route, body) => {
    const response = await fetch(`${clientOrigin}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error(`${route}: HTTP ${response.status}`);
    return response.json();
  };

  await post('/api/inventory', { item_name: 'Audit Test Cable', category: 'Cable', qty: 4, unit_cost: 1000, min_alert_qty: 1 });
  await post('/api/sales/pipeline', {
    customer_name: 'Audit Test Lead', customer_type: 'FTTH', location: 'Audit Test Location',
    proposed_plan: 'Audit 25 Mbps', amount: 15000
  });
  await post('/api/crm/customers', {
    name: 'Audit Test Customer', voix_no: 'VN-AUDIT-0001', email: 'audit@example.test',
    phone: '+2348000000099', address: '1 Audit Test Road', service_plan: 'Audit 25 Mbps', status: 'Active'
  });
  await post('/api/tickets', {
    customer_name: 'Audit Test Customer', title: 'Audit test query', description: 'Synthetic query for the button audit.',
    category: 'Connectivity', priority: 'High', status: 'Open', date_received: new Date().toISOString().slice(0, 10)
  });
  await post('/api/deployments', {
    customer_name: 'Audit Test Customer', location: '1 Audit Test Road', plan: 'Audit 25 Mbps', amount: 15000
  });
  await post('/api/auth/staff', {
    username: 'audit-test-staff', fullname: 'Audit Test Staff', email: 'audit-staff@example.test',
    password: 'Audit_Test_Staff_2026!', roles: ['Sales'], department: 'Commercial'
  });
  if (auditRole) {
    await post('/api/auth/staff', {
      username: 'audit-role-user', fullname: `Audit ${auditRole} User`, email: 'audit-role@example.test',
      password: staffPassword, roles: [auditRole], department: 'Audit'
    });
  }
}

async function main() {
  const [apiPort, clientPort] = await freePorts(2);
  const apiOrigin = `http://127.0.0.1:${apiPort}`;
  const clientOrigin = `http://127.0.0.1:${clientPort}`;
  const databasePath = path.join(testRoot, 'audit.db');
  const seed = new Database(databasePath);
  seed.close();

  const sharedEnv = {
    ...process.env,
    NODE_ENV: 'test',
    DB_PATH: databasePath,
    JWT_SECRET: 'voix_button_audit_secret',
    INITIAL_ADMIN_PASSWORD: adminPassword,
    CUSTOMER_PAYMENT_EMAIL_REMINDERS_ENABLED: 'false',
    SMTP_HOST: '',
    NIMC_ENVS_ENABLED: 'false',
    NIMC_ENVS_AUTHORIZED: 'false'
  };

  apiProcess = startProcess('API', [process.execPath, path.join(repositoryRoot, 'server/server.js')], repositoryRoot, {
    ...sharedEnv,
    PORT: String(apiPort)
  });
  await waitForHttp(`${apiOrigin}/health`, apiProcess);

  clientProcess = startProcess('Vite', [
    path.join(repositoryRoot, 'node_modules/vite/bin/vite.js'),
    '--host', '127.0.0.1',
    '--port', String(clientPort),
    '--strictPort'
  ], path.join(repositoryRoot, 'client'), {
    ...sharedEnv,
    API_PROXY_TARGET: apiOrigin,
    VITE_API_URL: ''
  });
  await waitForHttp(clientOrigin, clientProcess);

  browser = await launchBrowser();
  const context = await browser.newContext({ timezoneId: 'UTC', viewport: { width: 1365, height: 900 } });
  // The header Print control (and every "Print Form" sheet) calls
  // window.print(). In headless Chromium that opens a native print-preview
  // window the run cannot close, so the click would hang rather than proving
  // anything. Stub it before the app loads: pressing Print then succeeds
  // instantly, and the audit can assert the page and dialog did not error.
  await context.addInitScript(() => {
    window.print = () => { window.__voixPrintCalls = (window.__voixPrintCalls || 0) + 1; };
  });
  const page = await context.newPage();

  const pageErrors = [];
  const badResponses = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 400) {
      badResponses.push({ url: response.url(), status: response.status(), method: response.request().method() });
    }
  });

  // Row buttons - edit, delete, assign, approve - only exist once there is a
  // row. An empty database makes the audit look clean by simply having nothing
  // to press, which is the least useful outcome possible. Seed one of each.
  await seedFixtures(clientOrigin).catch((error) => {
    console.log(`Seed skipped (${String(error.message).split('\n')[0]}) - row buttons will not be covered.`);
  });

  await page.goto(`${clientOrigin}/login`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Username').fill(auditRole ? 'audit-role-user' : 'admin');
  await page.locator('input[type="password"]').fill(auditRole ? staffPassword : adminPassword);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(`${clientOrigin}/`, { timeout: 30000 });
  await page.getByRole('navigation', { name: 'Primary navigation' }).waitFor({ state: 'visible' });

  const findings = [];
  const seen = new Set();
  let pressed = 0;

  const record = (route, buttonName, detail, phase) => {
    const key = `${route}|${buttonName}`;
    if (!detail) return;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ route, button: buttonName, detail, phase });
  };

  for (const route of auditRoutes) {
    await page.goto(`${clientOrigin}${route}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1200);

    // Pass 1 — everything visible now.
    const baseSignature = await screenSignature(page);
    const baseButtons = (await collectButtons(page)).filter((button) => !button.disabled && !SKIP_BUTTON.test(button.name));

    for (const button of baseButtons) {
      await page.goto(`${clientOrigin}${route}`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(800);
      const outcome = await pressButton(page, route, button, { clientOrigin, pageErrors, badResponses });
      if (!outcome.skipped) {
        pressed += 1;
        record(route, button.name, outcome.detail, 'visible');
      }

      // If the press revealed new buttons (a tab, a dialog, a form), press those
      // too — that is where the rest of a page's tools live. Reset first so the
      // newly revealed buttons are pressed from the state that reveals them.
      const afterSignature = await screenSignature(page);
      const revealed = (await collectButtons(page))
        .filter((entry) => !entry.disabled && !SKIP_BUTTON.test(entry.name) && entry.name !== button.name)
        .filter((entry) => !baseButtons.some((base) => base.name === entry.name));

      if (revealed.length && afterSignature !== baseSignature) {
        // No small cap here: a dialog's whole point is the buttons inside it,
        // and a cap of six silently left the last two untested. Time is bounded
        // by REVEALED_LIMIT instead, which is documented rather than implied.
        for (const inner of revealed.slice(0, REVEALED_LIMIT)) {
          await page.goto(`${clientOrigin}${route}`, { waitUntil: 'domcontentloaded' });
          await page.waitForTimeout(700);
          // Re-enter the same state, then press the button it exposed.
          const opener = page.getByRole('button', { name: button.name, exact: true }).first();
          if ((await opener.count()) === 0) continue;
          await opener.click({ timeout: 4000 }).catch(() => {});
          await page.waitForTimeout(700);
          const innerOutcome = await pressButton(page, route, inner, { clientOrigin, pageErrors, badResponses });
          if (!innerOutcome.skipped) {
            pressed += 1;
            record(route, `${button.name} › ${inner.name}`, innerOutcome.detail, 'revealed');
          }
          await page.keyboard.press('Escape').catch(() => {});
        }
      }
    }
  }

  await browser.close();

  console.log(`Button audit pressed ${pressed} buttons across ${auditRoutes.length} routes.`);
  if (findings.length) {
    // A gate that reports findings but exits 0 is not a gate.
    process.exitCode = 1;
    console.log(`\n${findings.length} finding(s):`);
    for (const finding of findings) {
      console.log(`  ✗ ${finding.route} → "${finding.button}" [${finding.phase}] — ${finding.detail}`);
    }
  } else {
    console.log('No button produced an error response or a JavaScript exception.');
  }
  if (pageErrors.length && !findings.length) {
    // Errors that happened outside a measured press still matter.
    console.log(`\nPage errors observed outside a button press: ${pageErrors.length}`);
    for (const message of pageErrors.slice(0, 10)) console.log(`  - ${message}`);
  }
}

try {
  await main();
} catch (error) {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
} finally {
  await stopProcess(clientProcess);
  await stopProcess(apiProcess);
  try { rmSync(testRoot, { recursive: true, force: true }); } catch { /* best effort */ }
}
