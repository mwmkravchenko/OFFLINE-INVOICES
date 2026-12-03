// End-to-end test of Offline Invoices in headless Chromium (phone-sized screen), with made-up sample data only.
// Needs: Node 18+, `npm install` (playwright, then `npx playwright install chromium`), and poppler-utils
// (pdftotext, pdfinfo, pdftoppm, pdfimages) on the PATH.
// Run:   node test/run-tests.js            (output goes to ./test-output, which git ignores)
//        TEST_OUT=/some/dir node test/run-tests.js
const path = require('path');
const fs = require('fs');
const http = require('http');
const { execSync } = require('child_process');
const { chromium, devices } = require('playwright');
const Core = require('../app/js/core.js');

const ROOT = path.join(__dirname, '../app');
const OUT = process.env.TEST_OUT || path.join(__dirname, '../test-output');
const SHOTS = path.join(OUT, 'screens');
const LOGO = path.join(__dirname, 'fixtures/sample-logo.png');
fs.mkdirSync(SHOTS, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg' };

const results = [];
const check = (name, ok, extra) => { results.push({ name, ok: !!ok, extra }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  — ' + extra : '')); };

function serve() {
  return new Promise((res) => {
    const srv = http.createServer((req, rsp) => {
      let p = decodeURIComponent(req.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
      const f = path.join(ROOT, p);
      if (!f.startsWith(ROOT) || !fs.existsSync(f)) { rsp.writeHead(404); rsp.end(); return; }
      rsp.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(rsp);
    }).listen(0, '127.0.0.1', () => res(srv));
  });
}

// Layout check: every word inside the page margins and no two words overlapping.
function layoutProblems(pdfPath) {
  const html = execSync('pdftotext -bbox "' + pdfPath + '" -').toString();
  const problems = [];
  const pages = html.split('<page ').slice(1);
  pages.forEach((pg, pi) => {
    const W = parseFloat(/width="([\d.]+)"/.exec(pg)[1]), H = parseFloat(/height="([\d.]+)"/.exec(pg)[1]);
    const words = [];
    const re = /<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g;
    let m;
    while ((m = re.exec(pg))) words.push({ x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4], t: m[5] });
    words.forEach((w) => { if (w.x0 < 18 || w.x1 > W - 18 || w.y0 < 10 || w.y1 > H - 10) problems.push('p' + (pi + 1) + ' outside margins: ' + w.t); });
    for (let i = 0; i < words.length; i++) for (let j = i + 1; j < words.length; j++) {
      const a = words[i], b = words[j];
      const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (ox > 1 && oy > 2) problems.push('p' + (pi + 1) + ' overlap: "' + a.t + '" / "' + b.t + '"');
    }
  });
  return { pages: pages.length, problems };
}

(async () => {
  // ---- tax table (CRA rates) ----
  const R = Object.fromEntries(Core.TAX_REGIONS.map((r) => [r.id, r.taxes && r.taxes.map((t) => t.label + t.rate).join('+')]));
  const want = { AB: 'GST5', BC: 'GST5+PST7', MB: 'GST5+RST7', NB: 'HST15', NL: 'HST15', NT: 'GST5', NS: 'HST14', NU: 'GST5', ON: 'HST13',
    PE: 'HST15', QC: 'GST5+QST9.975', SK: 'GST5+PST6', YT: 'GST5', NONE: '' };
  const bad = Object.keys(want).filter((k) => R[k] !== want[k]);
  check('tax table: 13 provinces/territories + No tax + Custom, CRA rates', !bad.length && Core.TAX_REGIONS.length === 15 && R.CUSTOM === null, bad.join(','));
  const tq = Core.totals({ items: [{ rate: 1500, qty: 1 }], taxes: [{ label: 'GST', rate: 5 }, { label: 'QST', rate: 9.975 }] });
  check('QC math: GST and QST each on the pre-tax amount, rounded separately', tq.taxLines[0].amount === 7500 && tq.taxLines[1].amount === 14963 && tq.total === 172463);

  const srv = await serve();
  const base = 'http://127.0.0.1:' + srv.address().port + '/';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['Pixel 7'], acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  const shot = (n) => page.screenshot({ path: path.join(SHOTS, n + '.png'), fullPage: false });
  const ready = async () => page.waitForSelector('body[data-ready="1"]');
  const go = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(350); };
  const fill = async (sel, v) => { await page.fill(sel, String(v)); await page.dispatchEvent(sel, 'change'); };
  const downloadOf = async (clickSel, dest) => {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click(clickSel)]);
    await dl.saveAs(dest); return dest;
  };
  const pdfText = (p) => execSync('pdftotext -layout "' + p + '" -').toString();

  // ---- first-run setup ----
  await page.goto(base + 'index.html#/invoices');
  await ready();
  check('fresh install opens the setup screen', /Set up your business/.test(await page.textContent('#title')) && await page.isHidden('#tabs'));
  await shot('01-setup');
  await page.click('#setupDone'); await page.waitForTimeout(300);
  check('setup refuses to finish without a business name', /business name/.test(await page.textContent('#toast')) && /Set up/.test(await page.textContent('#title')));
  await fill('[data-s="business.name"]', 'Maple Sample Woodworks');
  await fill('[data-s="business.owner"]', 'Alex Example');
  await fill('[data-s="business.bnLabel"]', 'GST/HST No.');
  await fill('[data-s="business.bn"]', '123456789 RT0001');
  await fill('[data-s="business.address"]', '100 Sample Street\nExampleton ON\nA1A 1A1');
  await fill('[data-s="business.phone"]', '555-0100');
  await fill('[data-s="business.web"]', 'https://example.com');
  await fill('[data-s="business.email"]', 'billing@example.com');
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#logoUp')]);
  await fc.setFiles(LOGO); await page.waitForTimeout(600);
  check('logo upload shows a preview', await page.isVisible('#logoBox img'));
  await page.selectOption('#taxRegion', 'ON');
  await page.click('#addPI'); await page.waitForTimeout(200);
  await fill('[data-pi="0"][data-f="label"]', 'E-TRANSFER'); await fill('[data-pi="0"][data-f="value"]', 'billing@example.com');
  await page.click('#addPI'); await page.waitForTimeout(200);
  await fill('[data-pi="1"][data-f="label"]', 'DELETE ME'); await fill('[data-pi="1"][data-f="value"]', 'x');
  await page.click('#addPI'); await page.waitForTimeout(200);
  await fill('[data-pi="2"][data-f="label"]', 'BY CHEQUE'); await fill('[data-pi="2"][data-f="value"]', 'Payable to Alex Example');
  await page.click('[data-delpi="1"]'); await page.waitForTimeout(300);
  await page.selectOption('[data-s="defaultCurrency"]', 'CAD');
  await fill('[data-s="invoicePrefix"]', 'INV-');
  await fill('[data-s="nextInvoiceNo"]', '1001');
  await fill('[data-s="defaultNotes"]', 'Payment due within 30 days. Thank you!');
  await page.waitForTimeout(600);
  check('next-number preview updates', /INV-1001/.test(await page.textContent('#nextNo')));
  await page.locator('#setupDone').scrollIntoViewIfNeeded(); await shot('02-setup-filled');
  await page.click('#setupDone'); await page.waitForTimeout(600);
  check('setup done -> invoice list with tabs', /Invoices/.test(await page.textContent('#title')) && await page.isVisible('#tabs'));
  await page.reload(); await ready();
  const s = await page.evaluate(() => App.settings());
  check('settings saved in IndexedDB (survive reload)', s.setupDone && s.business.name === 'Maple Sample Woodworks' && s.business.bn === '123456789 RT0001' &&
    /^data:image\/png/.test(s.logo || '') && s.paymentInfo.length === 2 && s.paymentInfo[1].label === 'BY CHEQUE' && s.nextInvoiceNo === 1001 && s.invoicePrefix === 'INV-' && s.taxRegion === 'ON',
    JSON.stringify({ name: s.business.name, pi: s.paymentInfo.map((p) => p.label), next: s.nextInvoiceNo, tax: s.taxRegion }));

  // ---- clients ----
  const addClient = async (c) => {
    await go('#/clients'); await page.click('.fab'); await page.waitForTimeout(400);
    for (const [k, v] of Object.entries(c)) await fill('[data-k="' + k + '"]', v);
    await page.waitForTimeout(500);
  };
  await addClient({ name: 'Sample Client Inc.', email: 'ap@client.example', phone: '555-0111', address: '200 Rue Exemple\nMontreal QC\nH0H 0H0' });
  await addClient({ name: 'Test Customer Ltd.', email: 'pay@customer.example', address: '300 Demo Avenue\nToronto ON\nM0M 0M0' });
  await addClient({ name: 'Example Export GmbH', email: 'buy@export.example', address: 'Musterstrasse 1\n10115 Berlin\nGermany', notes: 'VAT ID DE000000000 (sample)' });

  const newInvoiceFor = async (q) => {
    await go('#/invoices'); await page.click('.fab'); await page.waitForTimeout(500);
    await page.click('#pickClient'); await page.fill('.sheet #q', q); await page.waitForTimeout(200);
    await page.click('.sheet [data-id]'); await page.waitForTimeout(400);
  };

  // ---- QC invoice: GST + QST ----
  await newInvoiceFor('sample client');
  check('first invoice is INV-1001', (await page.inputValue('[data-k="number"]')) === 'INV-1001');
  check('new invoice starts with the default tax (ON HST 13%)', (await page.inputValue('#taxSel')) === 'ON' && /HST \(13%\)/.test(await page.textContent('#totals')));
  await page.selectOption('#taxSel', 'QC'); await page.waitForTimeout(400);
  await fill('[data-k="date"]', '2026-11-20');
  await fill('[data-k="items.0.name"]', 'Custom walnut cabinet');
  await fill('[data-k="items.0.description"]', 'Solid walnut, oil finish.\nDelivered and installed.');
  await fill('[data-k="items.0.rate"]', '1000');
  await page.click('#addItem'); await page.waitForTimeout(300);
  await fill('[data-k="items.1.name"]', 'Design hours'); await fill('[data-k="items.1.rate"]', '250'); await fill('[data-k="items.1.qty"]', '2');
  await page.waitForTimeout(600);
  const tqc = (await page.textContent('#totals')).replace(/\s+/g, ' ');
  check('QC totals on screen: GST 75.00 + QST 149.63 = 1,724.63', /GST \(5%\)\s*\$75\.00/.test(tqc) && /QST \(9\.975%\)\s*\$149\.63/.test(tqc) && /CAD \$1,724\.63/.test(tqc), tqc);
  await page.locator('#totals').scrollIntoViewIfNeeded(); await shot('03-qc-totals');
  const pQC = await downloadOf('#dlPdf', path.join(OUT, 'qc-gst-qst.pdf'));
  const tQC = pdfText(pQC);
  check('QC PDF: GST and QST on separate lines', /GST \(5%\)\s+\$75\.00/.test(tQC) && /QST \(9\.975%\)\s+\$149\.63/.test(tQC) && /TOTAL\s+\$1,724\.63/.test(tQC));
  check('QC PDF: business block, number label, payment info, terms', /Maple Sample Woodworks/.test(tQC) && /GST\/HST No\. 123456789 RT0001/.test(tQC) &&
    /E-TRANSFER/.test(tQC) && /BY CHEQUE/.test(tQC) && !/DELETE ME/.test(tQC) && /Payment due within 30 days/.test(tQC));
  const imgs = execSync('pdfimages -list "' + pQC + '"').toString();
  check('QC PDF: logo embedded', imgs.split('\n').length > 3, imgs.split('\n')[2]);

  // ---- ON invoice: HST, one non-taxable line ----
  await newInvoiceFor('test customer');
  check('second invoice is INV-1002', (await page.inputValue('[data-k="number"]')) === 'INV-1002');
  await fill('[data-k="items.0.name"]', 'Shelving unit'); await fill('[data-k="items.0.rate"]', '800');
  await page.click('#addItem'); await page.waitForTimeout(300);
  await fill('[data-k="items.1.name"]', 'Disbursement (no tax)'); await fill('[data-k="items.1.rate"]', '200');
  await page.uncheck('[data-k="items.1.taxable"]'); await page.dispatchEvent('[data-k="items.1.taxable"]', 'change');
  await page.waitForTimeout(600);
  const ton = (await page.textContent('#totals')).replace(/\s+/g, ' ');
  check('ON totals: HST 13% on 800 = 104.00, total 1,104.00', /HST \(13%\)\s*\$104\.00/.test(ton) && /CAD \$1,104\.00/.test(ton), ton);
  const pON = await downloadOf('#dlPdf', path.join(OUT, 'on-hst.pdf'));
  const tON = pdfText(pON);
  check('ON PDF: HST line and "no tax" marker', /HST \(13%\)\s+\$104\.00/.test(tON) && /no tax/.test(tON) && !/GST \(/.test(tON));

  // ---- custom rate ----
  await page.selectOption('#taxSel', 'CUSTOM'); await page.waitForTimeout(300);
  await fill('[data-k="taxes.0.label"]', 'Levy'); await fill('[data-k="taxes.0.rate"]', '8');
  await page.waitForTimeout(500);
  const tcu = (await page.textContent('#totals')).replace(/\s+/g, ' ');
  check('custom tax line (Levy 8% of 800 = 64.00) after HST was removed', /Levy \(8%\)\s*\$64\.00/.test(tcu) && !/HST/.test(tcu), tcu);
  await page.selectOption('#taxSel', 'ON'); await page.waitForTimeout(400);

  // ---- no-tax export invoice, USD, long text -> 2 pages ----
  await newInvoiceFor('export gmbh');
  await page.selectOption('[data-k="currency"]', 'USD');
  await page.click('[data-taxreg="NONE"]'); await page.waitForTimeout(300);
  await fill('[data-k="items.0.name"]', 'Prototype enclosure, export');
  await fill('[data-k="items.0.description"]', Array.from({ length: 34 }, (_, i) => 'Line ' + (i + 1) + ': specification detail that wraps to check page breaks — 48 × 48 × 29 cm, 10 kg.').join('\n'));
  await fill('[data-k="items.0.rate"]', '1470');
  await page.click('#addItem'); await page.waitForTimeout(300);
  await fill('[data-k="items.1.name"]', 'Professional fee'); await fill('[data-k="items.1.rate"]', '73.50');
  await page.waitForTimeout(600);
  const tex = (await page.textContent('#totals')).replace(/\s+/g, ' ');
  check('export totals: USD $1,543.50, no tax lines', /USD \$1,543\.50/.test(tex) && !/Subtotal/.test(tex) && (await page.inputValue('#taxSel')) === 'NONE', tex);
  const pEX = await downloadOf('#dlPdf', path.join(OUT, 'export-no-tax.pdf'));
  const tEX = pdfText(pEX);
  check('export PDF: USD, no tax line, client VAT note, × survives', /USD \$1,543\.50/.test(tEX) && !/(GST|HST|QST|PST|TAX) \(/.test(tEX) && /DE000000000/.test(tEX) && /48 × 48 × 29 cm/.test(tEX));

  // ---- PDF layout: overflow / overlap ----
  for (const [n, p] of [['QC', pQC], ['ON', pON], ['export', pEX]]) {
    const L = layoutProblems(p);
    check('PDF layout ' + n + ': ' + L.pages + ' page(s), nothing outside margins or overlapping', !L.problems.length, L.problems.slice(0, 5).join(' | '));
  }
  // stress: very long business details, no logo
  const stress = await page.evaluate(async () => {
    const S = App.settings(); const keep = JSON.stringify(S);
    S.business.name = 'The Extremely Long Named Sample Fine Furniture and Cabinetry Company of Exampleton'; S.business.owner = 'Alexandra Maximiliana Example-Placeholder';
    S.business.address = '123456 Very Long Concession Road Number Nineteen, Unit 400\nExampleton ON\nA1A 1A1';
    S.business.web = 'https://www.an-unusually-long-example-domain-name.example.com/invoices'; delete S.logo;
    const d = (await DB.all('docs')).find((x) => x.number === 'INV-1001');
    const b = await App.pdfBlob(d);
    Object.assign(S, JSON.parse(keep)); if (!JSON.parse(keep).logo) delete S.logo;
    const buf = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i++) s += String.fromCharCode(buf[i]); return btoa(s);
  });
  const pST = path.join(OUT, 'stress-long-header.pdf'); fs.writeFileSync(pST, Buffer.from(stress, 'base64'));
  const LS = layoutProblems(pST);
  check('PDF layout stress (long name/address/web, no logo): no overflow or overlap', !LS.problems.length, LS.problems.slice(0, 5).join(' | '));

  // ---- list, reports ----
  await go('#/invoices'); await page.waitForTimeout(400); await shot('04-invoice-list');
  const list = await page.textContent('#view');
  check('list shows the 3 invoices and owing per currency', /INV-1001/.test(list) && /INV-1003/.test(list) && /CAD \$2,828\.63/.test(list) && /USD \$1,543\.50/.test(list), list.match(/Owing to you.{0,60}/s) && list.match(/Owing to you.{0,60}/s)[0].replace(/\s+/g, ' '));
  await go('#/reports'); await page.selectOption('#yr', 'all'); await page.waitForTimeout(500); await shot('05-tax-report');
  const rcsv = fs.readFileSync(await downloadOf('#hcsv', path.join(OUT, 'sales-tax-by-quarter.csv')), 'utf8');
  check('tax report CSV has GST, HST, QST columns', /GST/.test(rcsv.split('\r\n')[0]) && /HST/.test(rcsv) && /QST/.test(rcsv) && /149\.63/.test(rcsv) && /104/.test(rcsv), rcsv.split('\r\n').slice(0, 3).join(' / '));

  // ---- backup / restore ----
  await go('#/backup');
  const bj = JSON.parse(fs.readFileSync(await downloadOf('#dl', path.join(OUT, 'backup-test.json')), 'utf8'));
  check('backup JSON (app id offline-invoices) has settings, logo, clients, docs', bj.app === 'offline-invoices' && bj.data.docs.length === 3 && bj.data.clients.length === 3 && /^data:image/.test(bj.data.settings[0].logo));
  await page.evaluate(async () => { for (const st of DB.STORES) await DB.clear(st); await App.reloadSettings(); sessionStorage.clear(); });
  await page.goto(base + 'index.html#/invoices'); await ready();
  check('after wipe the setup screen returns', /Set up/.test(await page.textContent('#title')));
  await page.click('#setupRestore'); await page.waitForTimeout(400);
  const [fc2] = await Promise.all([page.waitForEvent('filechooser'), page.click('#rs')]);
  await fc2.setFiles(path.join(OUT, 'backup-test.json')); await page.waitForTimeout(500);
  await page.click('.sheet [data-y]'); await page.waitForTimeout(1000);
  const after = await page.evaluate(async () => ({ docs: (await DB.all('docs')).length, clients: (await DB.all('clients')).length, name: App.settings().business.name, done: App.settings().setupDone }));
  check('restore from the setup screen', after.docs === 3 && after.clients === 3 && after.name === 'Maple Sample Woodworks' && after.done && /Invoices/.test(await page.textContent('#title')), JSON.stringify(after));

  // ---- offline ----
  await page.goto(base + 'index.html#/invoices'); await ready();
  await page.evaluate(() => navigator.serviceWorker.ready); await page.waitForTimeout(800);
  await ctx.setOffline(true);
  await page.reload(); await ready();
  check('works offline after first load (service worker)', /INV-1001/.test(await page.textContent('#view')));
  await ctx.setOffline(false);
  await go('#/settings'); await shot('06-settings');

  check('no JS errors during run', errors.length === 0, errors.join(' | '));
  await browser.close(); srv.close();

  fs.copyFileSync(pQC, path.join(OUT, 'sample-invoice.pdf'));
  execSync('pdftoppm -r 80 -png "' + pQC + '" "' + path.join(OUT, 'sample-invoice') + '"');
  execSync('pdftoppm -r 80 -png "' + pEX + '" "' + path.join(OUT, 'export-no-tax') + '"');
  execSync('pdftoppm -r 80 -png "' + pST + '" "' + path.join(OUT, 'stress-long-header') + '"');
  const failed = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
