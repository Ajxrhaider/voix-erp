/**
 * Mobile overflow audit (developer script).
 *
 * The complaint that keeps coming back is "the table/page is too wide to see".
 * A jsdom test cannot answer that, and a single screenshot only looks at one
 * page, so this script walks every routed module at a phone viewport and at a
 * laptop viewport, and reports any element whose box spills past the viewport
 * horizontally.
 *
 * It deliberately starts a disposable API + Vite pair against a temporary
 * SQLite file, signs in with the synthetic administrator, and touches nothing
 * outside its own temp directories.
 *
 * It also asks for print media (`page.emulateMedia({ media: 'print' })`) at an
 * A4 content width and reports the same overflow, so a table that fits on the
 * laptop but squeezes past the page edge when printed is caught here rather
 * than on somebody's paper. Print findings are reported as warnings by default
 * — a table with `whitespace-nowrap` cells is a candidate for a column-width
 * fix, not an automatic regression — and become failures with
 * `MOBILE_AUDIT_PRINT_STRICT=1`.
 *
 * Warning: browsers render wide content as `overflow-x` *inside* a scroll
 * container, which is legitimate (a data table on a phone must scroll). So the
 * check walks up from each offending element looking for an ancestor that
 * actually scrolls (`overflow-x: auto|scroll`) and only reports elements with no
 * such ancestor — i.e. content that genuinely cannot be reached.
 *
 * Usage:  node scripts/mobile-overflow-audit.js
 *         MOBILE_AUDIT_SHOT_DIR=/tmp/audit node scripts/mobile-overflow-audit.js
 */
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testRoot = mkdtempSync(path.join(tmpdir(), 'voix-mobile-audit-'));
const browserTempDirectory = path.join(testRoot, 'browser-tmp');
mkdirSync(browserTempDirectory, { recursive: true });
process.env.TMPDIR = browserTempDirectory;
process.env.FONTCONFIG_PATH = path.join(browserTempDirectory, 'fonts');

const desktopPassword = 'Mobile_Audit_Only_2026!';
const routes = [
  '/', '/sales', '/deployments', '/customers', '/cs', '/noc', '/fiber', '/work-orders',
  '/fiber-kpi', '/field-ops', '/inventory', '/requisitions', '/accounting', '/sla',
  '/hr', '/management', '/admin', '/notifications', '/profile'
];
const viewports = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'laptop', width: 1365, height: 900 }
];
// A4 is 210mm wide; the print stylesheet sets a 12mm page margin, so the
// printable content box is 186mm = 703 CSS px (96 dpi). Checking the same
// page-width overflow at that width catches a table or button row that fits
// the laptop but is clipped on paper — the one thing a print control cannot
// fix for the user.
const PRINT_CONTENT_WIDTH = 703;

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
    JWT_SECRET: 'voix_mobile_audit_secret',
    INITIAL_ADMIN_PASSWORD: desktopPassword,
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
    '--host', '127.0.0.1', '--port', String(clientPort), '--strictPort'
  ], path.join(repositoryRoot, 'client'), {
    ...sharedEnv,
    API_PROXY_TARGET: apiOrigin,
    VITE_API_URL: ''
  });
  await waitForHttp(clientOrigin, clientProcess);

  const { chromium: playwrightChromium } = await import('playwright-core');
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
    browser = await playwrightChromium.launch({ args: ['--no-sandbox'], executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  } else {
    process.env.AWS_EXECUTION_ENV ||= 'AWS_Lambda_nodejs22.x';
    const { default: chromiumPack } = await import('@sparticuz/chromium');
    const executablePath = await chromiumPack.executablePath();
    const fontConfigPath = path.join(process.env.FONTCONFIG_PATH, 'fonts.conf');
    if (existsSync(fontConfigPath)) {
      writeFileSync(fontConfigPath, readFileSync(fontConfigPath, 'utf8').replaceAll('/tmp/fonts', process.env.FONTCONFIG_PATH));
    }
    mkdirSync(path.join(browserTempDirectory, 'fonts-cache'), { recursive: true });
    browser = await playwrightChromium.launch({ args: chromiumPack.args, executablePath });
  }

  const context = await browser.newContext({ timezoneId: 'UTC', viewport: { width: 1365, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${clientOrigin}/login`, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Username').fill('admin');
  await page.locator('input[type="password"]').fill(desktopPassword);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL(`${clientOrigin}/`, { timeout: 30000 });

  const findings = [];
  // One shared measurement: anything whose box spills past the viewport with no
  // scrollable ancestor is content a user cannot reach.
  const measureSpills = () => page.evaluate(() => {
    const viewportWidth = document.documentElement.clientWidth;
    const scrollable = (node) => {
      for (let current = node.parentElement; current; current = current.parentElement) {
        const style = getComputedStyle(current);
        if (/(auto|scroll)/.test(style.overflowX)) return true;
      }
      return false;
    };
    const offenders = [];
    for (const node of document.querySelectorAll('body *')) {
      if (node.closest('.sr-only') || node.closest('[aria-hidden="true" i]')) continue;
      // The navigation drawer is parked off-canvas to the left on purpose
      // (it slides in). It is not overflow, so it must not be reported.
      if (node.closest('.app-sidebar')) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.right <= viewportWidth + 1 && rect.left >= -1) continue;
      if (scrollable(node)) continue;
      offenders.push({
        tag: node.tagName.toLowerCase(),
        className: String(node.className || '').slice(0, 120),
        text: (node.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
        left: Math.round(rect.left),
        right: Math.round(rect.right)
      });
    }
    return { viewportWidth, offenders: offenders.slice(0, 5) };
  });

  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ media: 'screen' });
    for (const route of routes) {
      await page.goto(`${clientOrigin}${route}`, { waitUntil: 'domcontentloaded' });
      // Let the module fetch its data and settle its layout.
      await page.waitForTimeout(900);
      const spills = await measureSpills();
      if (spills.offenders.length) {
        findings.push({ viewport: viewport.name, route, ...spills });
      }
      if (process.env.MOBILE_AUDIT_SHOT_DIR) {
        mkdirSync(process.env.MOBILE_AUDIT_SHOT_DIR, { recursive: true });
        await page.screenshot({ path: path.join(process.env.MOBILE_AUDIT_SHOT_DIR, `${viewport.name}-${route.replaceAll('/', '_') || 'root'}.png`) });
      }
    }
  }

  // Print pass: emulate print media at the A4 content width. A print-only
  // overflow here means a page prints clipped even though it looks fine on
  // screen; the 'no-print' hero is hidden so only the sheet content is judged.
  const printFindings = [];
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: PRINT_CONTENT_WIDTH, height: 1000 });
  for (const route of routes) {
    await page.goto(`${clientOrigin}${route}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(900);
    const spills = await measureSpills();
    if (spills.offenders.length) {
      printFindings.push({ viewport: 'print', route, ...spills });
    }
  }
  await page.emulateMedia({ media: 'screen' });

  if (findings.length === 0) {
    console.log(`Mobile overflow audit passed: ${routes.length} routes at ${viewports.map((v) => `${v.width}px`).join(' and ')}.`);
  } else {
    for (const finding of findings) {
      console.error(`\n${finding.viewport} ${finding.route} (viewport ${finding.viewportWidth}px)`);
      for (const offender of finding.offenders) {
        console.error(`  <${offender.tag}> ${offender.left}→${offender.right} ${offender.className} :: ${offender.text}`);
      }
    }
    process.exitCode = 1;
  }

  if (printFindings.length) {
    const strict = process.env.MOBILE_AUDIT_PRINT_STRICT === '1';
    console.error(`\nPrint-width check (${PRINT_CONTENT_WIDTH}px, A4 content width): ${printFindings.length} route(s) overflow on paper${strict ? '' : ' (warning — set MOBILE_AUDIT_PRINT_STRICT=1 to fail)'}.`);
    for (const finding of printFindings) {
      console.error(`  ${finding.route} (${finding.viewportWidth}px)`);
      for (const offender of finding.offenders) {
        console.error(`    <${offender.tag}> ${offender.left}→${offender.right} ${offender.className} :: ${offender.text}`);
      }
    }
    if (strict) process.exitCode = 1;
  } else {
    console.log(`Print-width check passed at ${PRINT_CONTENT_WIDTH}px across ${routes.length} routes.`);
  }

  await context.close();
}

try {
  await main();
} finally {
  await browser?.close().catch(() => {});
  await stopProcess(clientProcess);
  await stopProcess(apiProcess);
  rmSync(testRoot, { recursive: true, force: true });
}
