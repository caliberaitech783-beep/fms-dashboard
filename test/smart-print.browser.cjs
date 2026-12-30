// Run after "npm run build". Serves dist with the live site's security headers and made-up fleet data; no real API is called.
// Set SMART_PRINT_OUTPUT to a folder to keep the screenshots and PDFs.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const output = process.env.SMART_PRINT_OUTPUT || fs.mkdtempSync(path.join(os.tmpdir(), 'smart-print-'));
const policy = fs.readFileSync(path.join(root, 'public/.htaccess'), 'utf8').match(/Content-Security-Policy "([^"]+)"/)[1];
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((request, response) => {
  const name = path.join(root, 'dist', path.normalize(new URL(request.url, 'http://x').pathname));
  const file = fs.existsSync(name) && fs.statSync(name).isFile() ? name : path.join(root, 'dist/index.html');
  response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Content-Security-Policy': policy, 'X-Frame-Options': 'DENY' });
  fs.createReadStream(file).pipe(response);
});

const now = new Date('2026-09-16T18:15:00+05:30').toISOString();
const sites = ['Sasti OC', 'Dhoptala OC (2nd)', 'Majri OC'];
const models = ['FMX 460 8x4', 'FMX 500 10x4', 'FM 440'];
const fleet = Array.from({ length: 64 }, (_, i) => ({ vin: `YV2SAMPLE000${String(i).padStart(5, '0')}`, door: `V-${601 + i}`, model: models[i % 3], site: sites[i % 3], driver: `Sample Driver ${i + 1}` }));
const equipment = fleet.map((v, i) => ({ id: `e${i}`, equipment: v.door, serialNumber: v.vin, category: 'Tipper', model: v.model, oem: 'Volvo', location: v.site, roadStatus: 'On road', subscription: 'Subscribed' }));
const live = { vehicles: fleet.map((v, i) => ({ vin: v.vin, eventType: 'TIMER', eventContext: null, eventTime: now, receivedTime: now, odometerKm: 41000 + i * 137.4, engineHours: 5200 + i * 11.3, totalFuelLitres: 61000 + i * 220.5,
  grossWeightKg: null, maskedDriverId: null, driverName: v.driver, ignitionState: i % 4 ? 'ON' : 'OFF', movementState: ['PARKED', 'MOVING', 'STANDSTILL'][i % 3], speedKph: i % 3 === 1 ? 22.4 : 0, fuelPercent: 35 + i % 60, adBluePercent: null,
  ambientTemperatureC: 31, latitude: 19.8, longitude: 79.3, heading: 0, altitudeMetres: 200, positionTime: now, lifetimeStandstillSeconds: 4e6, lifetimeStandstillFuelLitres: 2000, lifetimeRunningSeconds: 1.4e7, lifetimeRunningFuelLitres: 58000,
  currentStandstillStartedAt: null, currentStandstillSeconds: 600, dataAgeSeconds: 60, locationAgeSeconds: 60, isStale: false, freshness: { state: 'fresh', ageMinutes: 1 }, eventHistory: [],
  master: { vehicleNumber: v.door, model: v.model, siteId: null, siteName: v.site, contractType: 'Coal', commissioningDate: null } })),
  summary: { total: 64, moving: 21, standstill: 21, parked: 22, unknown: 0, stale: 0 }, meta: { fetchedAt: now, lastSuccessfulSyncAt: now }, sync: { status: 'healthy', positionsLastSyncedAt: now, statusLastSyncedAt: now } };
const driverRow = (v, i) => ({ Vehicles: v.door, Drivers: v.driver, 'Total time (hh:mm)': `${5 + i % 3}:${String(i % 60).padStart(2, '0')}`, 'Driving (km)': 48.2 + i, 'Diesel engine on (l)': 81.5 + i * 1.3, 'Avg diesel engine on (km/l)': 0.52 + (i % 9) / 20,
  'Standstill (%)': 14 + i % 22, 'Standstill (hh:mm)': `1:${String(i % 60).padStart(2, '0')}`, 'Engine load % time of Total time (%)': 2 + i % 5, 'Coasting (%)': 15 + i % 15, 'Avg diesel (l/h)': 18.4 + i % 8 });
const user = { id: 'u1', name: 'Print Tester', mobile: '', userId: 'tester', passwordHash: '', role: 'Super Admin', siteAccess: [], department: null, isActive: true, isPending: false, mustChangePassword: false };

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
  try {
    const context = await browser.newContext({ viewport: { width: 1500, height: 950 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
    const problems = [];
    await context.addInitScript(role => {
      localStorage.setItem('mining.auth.cleanSlatePurge.v1', '2026-07-09-users-wiped-v1');
      sessionStorage.setItem('mining.auth.session.v1', JSON.stringify({ token: 'fixture', userId: 'tester', role, appVersion: '0.2.0', mustChangePassword: false, loginAt: new Date().toISOString() }));
    }, user.role);
    let role = user.role;
    await context.route(url => url.hostname !== '127.0.0.1', async route => {
      const url = new URL(route.request().url()), name = url.pathname.replace(/^\/api/, ''), q = url.searchParams;
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const json = name === '/auth/me' ? { ...user, role } : name === '/users' ? [{ ...user, role }] : name === '/equipment-master' || name === '/equipment-master/fleet' ? { rows: equipment }
        : name === '/vehicles/live' ? live : name === '/integrations/volvo/driver-standstill' ? (() => {
          const rows = fleet.map(driverRow);
          return { reportType: 'Driverwise Standstill Tracking', oem: 'Volvo', live: true, generatedAt: now, columns: Object.keys(rows[0]), rows, period: { date: q.get('date'), shift: q.get('shift'), site: 'Sasti OC', start: q.get('startTime') || q.get('date') + 'T05:00:00+05:30', end: q.get('stopTime') || q.get('date') + 'T13:00:00+05:30', timezone: 'Asia/Kolkata' } };
        })() : null;
      return route.fulfill(json ? { json, headers } : { status: 404, json: { message: 'Not in fixture' }, headers });
    });
    context.setDefaultTimeout(10_000);
    const page = await context.newPage();
    page.on('console', message => { if (/Content Security Policy|Refused to/.test(message.text())) problems.push(message.text()); });
    page.on('pageerror', error => problems.push(error.message));

    const frame = () => page.frameLocator('iframe[title="Print preview"]');
    const ready = async () => {
      await page.waitForFunction(() => /\d+ pages? ·/.test(document.querySelector('.smart-print [role=status]')?.textContent || ''));
      return page.locator('.smart-print [role=status]').innerText();
    };
    const settle = async action => { await action(); await page.waitForTimeout(120); return ready(); };
    const cells = () => frame().locator('body').evaluate(body => [...body.querySelectorAll('tbody tr')].map(row => row.cells[0].textContent));
    /** Print the preview document itself and compare the real PDF with the promised page count. */
    const pdf = async (name, status) => {
      const html = await frame().locator('html').evaluate(node => '<!doctype html>' + node.outerHTML);
      const print = await context.newPage();
      await print.route('**/print-check', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
      await print.goto(base + '/print-check');
      const file = path.join(output, name + '.pdf');
      await print.pdf({ path: file, preferCSSPageSize: true, printBackground: true });
      await print.close();
      const pages = Number(execFileSync('pdfinfo', [file], { encoding: 'utf8' }).match(/Pages:\s+(\d+)/)[1]);
      assert.equal(pages, Number(status.match(/(\d+) pages?/)[1]), `${name}: printed pages must match the preview`);
      const spill = await frame().locator('body').evaluate(body => [...body.querySelectorAll('td, th')].filter(cell => cell.scrollWidth > cell.clientWidth + 1).map(cell => cell.textContent));
      assert.deepEqual(spill, [], `${name}: text must stay inside its cell`);
      return execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
    };
    const open = async () => { await page.getByRole('button', { name: /^Smart Print/ }).first().click(); return ready(); };
    const close = async () => { await page.keyboard.press('Escape'); await page.locator('.smart-print').waitFor({ state: 'detached' }); };

    // 1. Report: every row, summary, highlights and options.
    await page.goto(base + '/reports/operations-utilization/driver-standstill');
    await page.getByText('V-664', { exact: true }).waitFor();
    let status = await open();
    console.log('driver report:', status);
    let printed = await cells();
    assert.equal(printed.length, 65);
    assert.match(printed[0], /^Summary/);
    assert.deepEqual([...printed.slice(1)].sort(), fleet.map(v => v.door).sort());
    assert.ok(await frame().locator('td.bad').count() > 0);
    await page.screenshot({ path: path.join(output, 'report-preview.png') });
    const text = await pdf('driver-report', status);
    fleet.forEach(v => assert.ok(text.includes(v.door), v.door));
    status = await settle(() => page.getByLabel('Direction').selectOption('portrait'));
    assert.match(status, /portrait/);
    await pdf('driver-report-portrait', status);
    status = await settle(() => page.getByLabel('Paper').selectOption('A3'));
    assert.match(status, /A3/);
    await pdf('driver-report-a3', status);
    await settle(() => page.getByLabel('Paper').selectOption('A4'));
    await settle(() => page.getByLabel('Direction').selectOption('auto'));
    status = await settle(() => page.getByLabel('Save ink (black and white)').check());
    await pdf('driver-report-ink', status);
    await settle(() => page.getByLabel('Save ink (black and white)').uncheck());
    await settle(() => page.getByLabel('Coasting (%)').uncheck());
    assert.equal(await frame().getByText('Coasting (%)').count(), 0);
    // Print reaches the browser's print window once, with a useful file name.
    await page.evaluate(() => { const w = document.querySelector('.smart-print iframe').contentWindow; w.print = () => { window.printed = (window.printed || 0) + 1; window.printTitle = document.title; w.dispatchEvent(new Event('afterprint')); }; });
    const title = await page.title();
    await page.getByRole('button', { name: 'Print or save PDF' }).click();
    assert.equal(await page.evaluate(() => window.printed), 1);
    assert.match(await page.evaluate(() => window.printTitle), /Standstill/);
    assert.equal(await page.title(), title);
    await close();

    // 2. Dashboard: numbers, charts and full tables.
    await page.goto(base + '/?section=management');
    await page.locator('.recharts-bar-rectangle').first().waitFor();
    await page.getByText('V-664', { exact: true }).first().waitFor({ state: 'attached' });
    status = await open();
    console.log('dashboard:', status);
    assert.ok(await frame().locator('.kpis > div').count() >= 4);
    assert.ok(await frame().locator('.charts svg').count() >= 1);
    await page.screenshot({ path: path.join(output, 'dashboard-preview.png') });
    await pdf('dashboard', status);
    status = await settle(() => page.getByLabel('Charts').uncheck());
    assert.equal(await frame().locator('.charts svg').count(), 0);
    await close();

    // 3. Vehicle list: 19 columns.
    await page.goto(base + '/?section=fleet');
    await page.getByText('V-664', { exact: true }).waitFor();
    status = await open();
    console.log('vehicle list:', status);
    // The dashboard opens on one site, so compare with the rows on screen.
    const shown = await page.locator('.portal-section table').first().evaluate(node => [...node.tBodies[0].rows].map(row => row.cells[0].innerText.split(/\s/)[0]));
    assert.ok(shown.length > 20);
    assert.deepEqual([...new Set((await cells()).map(value => value.split(' ')[0]))], shown);
    assert.ok(await frame().getByText('Left out because no row has a value: AdBlue', { exact: false }).count());
    await pdf('vehicle-list', status);
    await close();

    // 4. Equipment Master prints all filtered records, not only the first screen page, or the ticked ones.
    await page.goto(base + '/?section=equipment-master');
    await page.getByText('V-601', { exact: true }).waitFor();
    status = await open();
    console.log('equipment master:', status);
    assert.equal((await cells()).length, 64);
    await pdf('equipment-master', status);
    await close();
    await page.getByLabel('Select V-601').check();
    await page.getByLabel('Select V-603').check();
    await open();
    assert.deepEqual(await cells(), ['V-601', 'V-603']);
    await close();

    // 5. Phone width stays usable.
    await page.setViewportSize({ width: 390, height: 800 });
    await open();
    assert.ok(await page.getByRole('button', { name: 'Print or save PDF' }).isVisible());
    await page.screenshot({ path: path.join(output, 'phone.png') });
    await close();
    await page.setViewportSize({ width: 1500, height: 950 });

    // 6. A role without export permission does not get report printing.
    role = 'Viewer';
    await page.goto(base + '/reports/operations-utilization/driver-standstill');
    await page.getByText('V-664', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: /^Smart Print/ }).count(), 0);

    assert.deepEqual(problems, []);
    console.log('Smart Print passed: complete rows, page counts, options, charts, selection, phone, permission and live security headers. Files:', output);
  } finally { await browser.close(); server.close(); }
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
