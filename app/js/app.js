/* Offline Invoices — app screens. Vanilla JS, hash routing, data in IndexedDB. */
(function () {
  'use strict';
  const C = window.Core;
  const view = document.getElementById('view');
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  let S = null;            // settings
  let flushPending = null; // autosave hook of the open editor

  // ---------------- settings ----------------
  async function loadSettings() {
    S = await DB.get('settings', 'settings');
    const d = clone(C.DEFAULT_SETTINGS);
    if (!S) { S = d; await DB.put('settings', S); return; }
    for (const k of Object.keys(d)) if (S[k] === undefined) S[k] = d[k];
    for (const k of Object.keys(d.business)) if (S.business[k] === undefined) S.business[k] = d.business[k];
  }
  const saveSettings = () => DB.put('settings', S);

  // ---------------- small UI helpers ----------------
  let toastT;
  function toast(msg, ms) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms || 2600);
  }
  function setTop(title, back) {
    $('#title').textContent = title;
    const b = $('#backBtn'); b.hidden = !back;
    b.onclick = () => { if (typeof back === 'string') location.hash = back; else history.back(); };
  }
  function setTab(tab) { $$('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab)); }
  function sheet(html, wire) {
    const bg = document.createElement('div'); bg.className = 'sheet-bg';
    bg.innerHTML = '<div class="sheet">' + html + '</div>';
    bg.addEventListener('click', (e) => { if (e.target === bg) close(); });
    document.body.appendChild(bg);
    function close() { bg.remove(); }
    if (wire) wire(bg.firstChild, close);
    return close;
  }
  function confirmBig(msg, yes) {
    return new Promise((res) => {
      sheet('<p class="big">' + esc(msg) + '</p><button class="btn primary block" data-y>' + esc(yes || 'Yes') +
        '</button><button class="btn block" data-n>Cancel</button>', (el, close) => {
        $('[data-y]', el).onclick = () => { close(); res(true); };
        $('[data-n]', el).onclick = () => { close(); res(false); };
      });
    });
  }
  function fab(label, onClick) {
    const b = document.createElement('button'); b.className = 'fab'; b.textContent = label; b.onclick = onClick;
    view.appendChild(b);
  }
  const pill = (st) => '<span class="pill ' + st + '">' + esc(st === 'partial' ? 'part paid' : st) + '</span>';

  // ---------------- files: share sheet / download ----------------
  function download(file) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  async function shareOrDownload(files, meta) {
    meta = meta || {};
    if (navigator.canShare && navigator.share) {
      let ok = false; try { ok = navigator.canShare({ files }); } catch (e) { ok = false; }
      if (ok) {
        try { await navigator.share({ files, title: meta.title, text: meta.text }); return 'shared'; }
        catch (e) {
          if (e.name === 'AbortError') return 'cancelled';
          if (e.name === 'NotAllowedError') {
            // building the files took too long for Chrome; one more tap opens the share sheet
            return new Promise((res) => sheet('<p class="big">Ready to share</p><button class="btn primary block huge" data-go>Share now</button>' +
              '<button class="btn block" data-dl>Download instead</button>', (el, close) => {
              $('[data-go]', el).onclick = async () => {
                try { await navigator.share({ files, title: meta.title, text: meta.text }); close(); res('shared'); }
                catch (e2) { close(); res(e2.name === 'AbortError' ? 'cancelled' : 'failed'); }
              };
              $('[data-dl]', el).onclick = () => { files.forEach(download); close(); res('downloaded'); };
            }));
          }
        }
      }
    }
    files.forEach(download);
    return 'downloaded';
  }
  const blobToDataURL = (b) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(b); });
  const readText = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsText(f); });
  const readBytes = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(new Uint8Array(r.result)); r.onerror = rej; r.readAsArrayBuffer(f); });
  function pickFile(accept) {
    return new Promise((res) => {
      const i = document.createElement('input'); i.type = 'file'; i.accept = accept || '';
      i.onchange = () => res(i.files[0] || null); i.click();
    });
  }

  // ---------------- PDF ----------------
  // The logo is kept as a data URL inside the settings record in IndexedDB (and so travels with backups).
  async function getLogo() { return S.logo || null; }
  async function pdfBlob(doc) {
    const pdf = window.makeInvoicePdf(window.jspdf.jsPDF, doc, S, await getLogo());
    return pdf.output('blob');
  }
  const pdfName = (doc) => (doc.number + ' ' + (S.business.name || '')).replace(/[^\w .-]+/g, '').trim() + '.pdf';
  async function pdfFile(doc) { return new File([await pdfBlob(doc)], pdfName(doc), { type: 'application/pdf' }); }

  // ---------------- documents ----------------
  async function createDoc(kind, clientId) {
    const isEst = kind === 'estimate';
    const n = await freeNumber(kind);
    const doc = {
      id: DB.uid(), kind,
      number: C.formatNumber(isEst ? S.estimatePrefix : S.invoicePrefix, n, S.numberDigits),
      date: C.todayISO(), due: '', po: '', currency: S.defaultCurrency || 'CAD',
      taxRegion: S.taxRegion, taxes: C.defaultTaxes(S), clientId: null, client: { name: '', address: '', phone: '', email: '', notes: '' },
      items: [{ name: '', description: '', rate: '', qty: 1, taxable: true }],
      payments: [], notes: S.defaultNotes || '', showClientNotes: true,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    doc.autoNumber = doc.number;
    if (clientId) { const c = await DB.get('clients', clientId); if (c) setClient(doc, c); }
    if (isEst) S.nextEstimateNo = n + 1; else S.nextInvoiceNo = n + 1;
    await saveSettings();
    await DB.put('docs', doc);
    return doc;
  }
  // Next free number: starts at the counter and skips any number already used (app or imported history)
  async function freeNumber(kind) {
    const isEst = kind === 'estimate';
    const prefix = isEst ? S.estimatePrefix : S.invoicePrefix;
    const used = new Set((await DB.all('docs')).map((d) => d.number));
    if (!isEst) (await DB.all('history')).forEach((h) => used.add(h.number));
    let n = isEst ? S.nextEstimateNo : S.nextInvoiceNo;
    while (used.has(C.formatNumber(prefix, n, S.numberDigits))) n++;
    return n;
  }
  // If a just-created document is renumbered by hand, give its automatic number back
  async function releaseAutoNumber(doc) {
    if (!doc.autoNumber || doc.number === doc.autoNumber) return;
    const isEst = doc.kind === 'estimate';
    const key = isEst ? 'nextEstimateNo' : 'nextInvoiceNo';
    if (C.formatNumber(isEst ? S.estimatePrefix : S.invoicePrefix, S[key] - 1, S.numberDigits) === doc.autoNumber) { S[key]--; await saveSettings(); }
    doc.autoNumber = null;
  }
  async function numberTaken(doc) {
    const docs = await DB.all('docs');
    if (docs.some((d) => d.id !== doc.id && d.number === doc.number)) return true;
    return doc.kind === 'invoice' && (await DB.all('history')).some((h) => h.number === doc.number);
  }
  function setClient(doc, c) {
    doc.clientId = c.id;
    doc.client = { name: c.name || '', address: c.address || '', phone: c.phone || '', email: c.email || '', notes: c.notes || '' };
  }
  async function convertEstimate(est) {
    const n = await freeNumber('invoice');
    const inv = clone(est);
    Object.assign(inv, {
      id: DB.uid(), kind: 'invoice', number: C.formatNumber(S.invoicePrefix, n, S.numberDigits),
      date: C.todayISO(), due: '', payments: [], fromEstimate: est.number, convertedTo: undefined,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    });
    inv.autoNumber = inv.number;
    S.nextInvoiceNo = n + 1; await saveSettings();
    est.convertedTo = inv.number; await DB.put('docs', est);
    await DB.put('docs', inv);
    return inv;
  }

  // ---------------- backup reminder ----------------
  function daysSinceBackup() {
    if (!S.lastBackup) return null;
    return Math.floor((Date.now() - new Date(S.lastBackup).getTime()) / 86400000);
  }
  async function showBanner(on) {
    const b = $('#banner');
    if (!on || sessionStorage.getItem('bannerLater')) { b.hidden = true; return; }
    const d = daysSinceBackup();
    const count = (await DB.all('docs')).length + (await DB.all('clients')).length;
    if (count === 0 || (d !== null && d < (S.backupReminderDays || 7))) { b.hidden = true; return; }
    b.hidden = false;
    b.innerHTML = (d === null ? 'This phone has never been backed up.' : 'Last backup was ' + d + ' days ago.') +
      ' Your invoices live only on this phone.<div class="btns"><button class="btn primary" data-b>Back up now</button><button class="btn" data-l>Later</button></div>';
    $('[data-b]', b).onclick = () => { location.hash = '#/backup'; };
    $('[data-l]', b).onclick = () => { sessionStorage.setItem('bannerLater', '1'); b.hidden = true; };
  }

  // ================= SCREENS =================
  const listFilter = { invoices: sessionStorage.getItem('f-inv') || 'all', estimates: 'all' };

  async function viewDocs(kind) {
    const isInv = kind === 'invoice';
    setTop(isInv ? 'Invoices' : 'Estimates'); setTab(isInv ? 'invoices' : 'estimates');
    showBanner(true);
    const today = C.todayISO();
    let docs = (await DB.all('docs')).filter((d) => d.kind === kind);
    docs.sort((a, b) => (b.number || '').localeCompare(a.number || '', undefined, { numeric: true }));
    const showHist = sessionStorage.getItem('showHist') === '1';
    const hist = isInv && showHist ? (await DB.all('history')).sort((a, b) => b.number.localeCompare(a.number, undefined, { numeric: true })) : [];
    const f = isInv ? listFilter.invoices : 'all';
    const owing = {};
    docs.forEach((d) => { const t = C.totals(d); if (isInv && t.balance > 0) owing[d.currency] = (owing[d.currency] || 0) + t.balance; });
    const st = (d) => C.status(d, today);
    const shown = docs.filter((d) => f === 'all' || (f === 'unpaid' ? ['unpaid', 'partial', 'overdue'].includes(st(d)) : st(d) === f));

    let h = '';
    if (isInv) {
      h += '<div class="card"><div class="muted">Owing to you</div><div class="big">' +
        (Object.keys(owing).length ? Object.entries(owing).map(([cur, c]) => esc(C.fmtMoney(c, cur, true))).join(' &nbsp; ') : '$0.00') + '</div></div>';
      h += '<div class="chips">' + ['all', 'unpaid', 'overdue', 'paid'].map((k) =>
        '<button class="chip' + (f === k ? ' on' : '') + '" data-f="' + k + '">' + k[0].toUpperCase() + k.slice(1) + '</button>').join('') + '</div>';
    }
    if (!shown.length && !hist.length) h += '<div class="empty">No ' + (isInv ? 'invoices' : 'estimates') + ' here yet.<br>Tap <b>+ New</b> to start one.</div>';
    shown.forEach((d) => {
      const t = C.totals(d); const s = st(d);
      h += '<a class="card" href="#/doc/' + esc(d.id) + '"><div class="row"><div class="big">' + esc(d.number) + '</div>' + pill(s) + '</div>' +
        '<div class="row"><div>' + esc(d.client && d.client.name || '(no client)') + '</div><div class="right amount">' +
        esc(C.fmtMoney(isInv && s !== 'paid' ? t.balance : t.total, d.currency, d.currency !== 'CAD')) + '</div></div>' +
        '<div class="row muted"><div>' + esc(C.usDate(d.date)) + (d.due ? ' · due ' + esc(C.usDate(d.due)) : '') + '</div><div>' +
        (isInv && s !== 'paid' && t.paid > 0 ? 'of ' + esc(C.fmtMoney(t.total, d.currency)) : (d.convertedTo ? '→ ' + esc(d.convertedTo) : '')) + '</div></div></a>';
    });
    if (isInv) {
      h += '<label class="check"><input type="checkbox" id="histT"' + (showHist ? ' checked' : '') + '>Show imported history (Invoice Simple)</label>';
      hist.forEach((x) => {
        h += '<a class="card" href="#/history/' + esc(encodeURIComponent(x.id)) + '"><div class="row"><div class="big">' + esc(x.number) + '</div>' +
          pill(x.balance > 0 ? 'unpaid' : 'imported') + '</div><div class="row"><div>' + esc(x.client) + '</div><div class="right amount">' +
          esc(C.fmtMoney(x.balance > 0 ? x.balance : x.total, 'CAD')) + '</div></div><div class="muted">' + esc(C.usDate(x.date)) + ' · imported</div></a>';
      });
    }
    view.innerHTML = h;
    $$('[data-f]').forEach((b) => b.onclick = () => { listFilter.invoices = b.dataset.f; sessionStorage.setItem('f-inv', b.dataset.f); viewDocs(kind); });
    const ht = $('#histT'); if (ht) ht.onchange = () => { sessionStorage.setItem('showHist', ht.checked ? '1' : ''); viewDocs(kind); };
    fab('+ New', async () => { const d = await createDoc(kind); location.hash = '#/doc/' + d.id; });
  }

  async function viewHistory(id) {
    const x = await DB.get('history', decodeURIComponent(id));
    setTop(x ? x.number : 'Not found', '#/invoices'); setTab('invoices');
    if (!x) { view.innerHTML = '<div class="empty">Not found</div>'; return; }
    const r = (k, v) => '<div class="row"><div class="muted">' + k + '</div><div class="right">' + esc(v) + '</div></div>';
    view.innerHTML = '<div class="card"><div class="big">' + esc(x.client) + '</div>' +
      r('Date', C.usDate(x.date)) + r('Due', x.due ? C.usDate(x.due) : 'On Receipt') + r('Subtotal', C.fmtMoney(x.subtotal)) +
      r('Tax', C.fmtMoney(x.tax)) + r('Total', C.fmtMoney(x.total)) + r('Paid', C.fmtMoney(x.paid)) + r('Paid date', x.paidDate) +
      r('Balance due', C.fmtMoney(x.balance)) + (x.po ? r('PO #', x.po) : '') +
      '<p class="muted small">' + esc(x.paymentDetails) + '</p><p class="muted small">Imported summary from Invoice Simple (no line items). Read-only.</p></div>';
  }

  // ---------------- invoice / estimate editor ----------------
  async function viewDoc(id) {
    let doc = await DB.get('docs', id);
    if (!doc) { setTop('Not found', '#/invoices'); view.innerHTML = '<div class="empty">Not found</div>'; return; }
    const isEst = doc.kind === 'estimate';
    const back = isEst ? '#/estimates' : '#/invoices';
    setTab(isEst ? 'estimates' : 'invoices'); showBanner(false);
    let saveT = null;
    const save = () => { doc.updatedAt = new Date().toISOString(); return DB.put('docs', doc); };
    const saveSoon = () => { clearTimeout(saveT); saveT = setTimeout(save, 400); };
    flushPending = () => { if (saveT) { clearTimeout(saveT); saveT = null; return save(); } };

    function setPath(path, v) {
      const ks = path.split('.'); let o = doc;
      for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]];
      o[ks[ks.length - 1]] = v;
    }
    function totalsHTML() {
      const t = C.totals(doc), cur = doc.currency;
      const r = (a, b, cls) => '<div class="row ' + (cls || '') + '"><div>' + a + '</div><div class="right">' + b + '</div></div>';
      return (t.taxLines.length ? r('Subtotal', esc(C.fmtMoney(t.subtotal, cur))) + t.taxLines.map((tl) => r(esc(tl.label) + ' (' + (+tl.rate) + '%)', esc(C.fmtMoney(tl.amount, cur)))).join('') : '') +
        r('<b>Total</b>', '<b>' + esc(C.fmtMoney(t.total, cur, true)) + '</b>', 'total') +
        (isEst ? '' : r('Paid', esc(C.fmtMoney(t.paid, cur))) + r('<b>Balance due</b>', '<span class="bal">' + esc(C.fmtMoney(t.balance, cur, true)) + '</span>', 'total'));
    }
    function refreshNumbers() {
      (doc.items || []).forEach((it, i) => { const el = $('#amt-' + i); if (el) el.textContent = C.fmtMoney(C.lineAmountCents(it), doc.currency); });
      const tt = $('#totals'); if (tt) tt.innerHTML = totalsHTML();
      setTop(doc.number + (doc.client.name ? ' · ' + doc.client.name : ''), back);
    }

    if (!Array.isArray(doc.taxes)) { doc.taxes = C.docTaxes(doc); delete doc.taxRate; }
    if (!doc.taxRegion) doc.taxRegion = doc.taxes.length ? 'CUSTOM' : 'NONE';
    function taxHTML() {
      const reg = doc.taxRegion;
      let h = '<label>Sales tax</label><select id="taxSel">' + C.TAX_REGIONS.map((r) => '<option value="' + r.id + '"' + (r.id === reg ? ' selected' : '') + '>' +
        esc(r.id === 'NONE' ? 'No tax (0% / export)' : r.id === 'CUSTOM' ? 'Custom rate' : r.name + ' \u2014 ' + C.taxSummary(r.taxes)) + '</option>').join('') + '</select>';
      if (reg === 'CUSTOM') {
        doc.taxes.forEach((t, i) => {
          h += '<div class="grid3"><div><label>Tax name</label><input data-k="taxes.' + i + '.label" value="' + esc(t.label) + '"></div>' +
            '<div><label>Rate %</label><input type="number" inputmode="decimal" step="0.001" data-k="taxes.' + i + '.rate" value="' + esc(t.rate) + '"></div>' +
            '<div><label>&nbsp;</label><button class="btn danger block" style="margin:0" data-deltax="' + i + '">Remove</button></div></div>';
        });
        h += '<button class="btn block" id="addTax">+ Add tax line</button>';
      }
      const def = C.regionById(S.taxRegion);
      h += '<div class="btns">' + (S.taxRegion !== 'NONE' ? '<button class="btn" data-taxreg="' + esc(S.taxRegion) + '">' + esc(S.taxRegion === 'CUSTOM' ? 'My usual tax' : C.taxSummary(def && def.taxes)) + '</button>' : '<span></span>') +
        '<button class="btn" data-taxreg="NONE">0% export</button></div>';
      return h;
    }
    function setRegion(id) {
      doc.taxRegion = id;
      if (id === 'CUSTOM') { if (!doc.taxes.length) doc.taxes = [{ label: 'Tax', rate: '' }]; }
      else if (id === S.taxRegion && id !== 'NONE') doc.taxes = C.defaultTaxes(S);
      else { const r = C.regionById(id); doc.taxes = r && r.taxes ? clone(r.taxes) : []; }
    }

    function render() {
      setTop(doc.number + (doc.client.name ? ' · ' + doc.client.name : ''), back);
      const opt = (v, cur) => '<option' + (v === cur ? ' selected' : '') + '>' + v + '</option>';
      let h = '';
      if (isEst && doc.convertedTo) h += '<div class="card">Converted to invoice <b>' + esc(doc.convertedTo) + '</b></div>';
      if (!isEst) h += '<div class="card"><div class="row"><div class="muted">Status</div>' + pill(C.status(doc)) + '</div></div>';
      // client
      h += '<h3>' + (isEst ? 'Estimate for' : 'Bill to') + '</h3><div class="card">' +
        '<button class="btn block primary" id="pickClient">' + (doc.client.name ? esc(doc.client.name) + ' — change' : 'Choose client') + '</button>' +
        '<details><summary class="muted" style="min-height:48px;padding-top:10px">Edit bill-to on this ' + (isEst ? 'estimate' : 'invoice') + ' only</summary>' +
        '<label>Name</label><input data-k="client.name" value="' + esc(doc.client.name) + '">' +
        '<label>Address</label><textarea data-k="client.address" rows="3">' + esc(doc.client.address) + '</textarea>' +
        '<label>Phone</label><input data-k="client.phone" type="tel" value="' + esc(doc.client.phone) + '">' +
        '<label>Email</label><input data-k="client.email" type="email" value="' + esc(doc.client.email) + '">' +
        '<label>Client notes (VAT / EORI)</label><textarea data-k="client.notes" rows="2">' + esc(doc.client.notes) + '</textarea></details>' +
        (doc.client.notes ? '<label class="check"><input type="checkbox" data-k="showClientNotes"' + (doc.showClientNotes !== false ? ' checked' : '') + '>Print client notes (VAT/EORI)</label>' : '') +
        '</div>';
      // details
      h += '<h3>Details</h3><div class="card"><div class="grid2"><div><label>Number</label><input data-k="number" value="' + esc(doc.number) + '"></div>' +
        '<div><label>Date</label><input type="date" data-k="date" value="' + esc(doc.date) + '"></div></div>' +
        (isEst ? '' : '<label>Due</label><div class="grid2"><input type="date" data-k="due" value="' + esc(doc.due) + '"><button class="btn" id="onReceipt">' + (doc.due ? 'Make On Receipt' : 'On Receipt ✓') + '</button></div>') +
        '<div class="grid2"><div><label>Currency</label><select data-k="currency">' + Object.keys(C.CURRENCIES).map((c) => opt(c, doc.currency)).join('') + '</select></div>' +
        '<div><label>PO #</label><input data-k="po" value="' + esc(doc.po) + '"></div></div>' + taxHTML() + '</div>';
      // items
      h += '<h3>Items</h3>';
      (doc.items || []).forEach((it, i) => {
        h += '<div class="card item"><label>Item</label><input data-k="items.' + i + '.name" value="' + esc(it.name) + '" placeholder="e.g. Professional fee">' +
          '<label>Description (more lines)</label><textarea data-k="items.' + i + '.description" rows="3">' + esc(it.description) + '</textarea>' +
          '<div class="grid2"><div><label>Rate</label><input type="number" inputmode="decimal" step="0.01" data-k="items.' + i + '.rate" value="' + esc(it.rate) + '"></div>' +
          '<div><label>Qty</label><input type="number" inputmode="decimal" step="any" data-k="items.' + i + '.qty" value="' + esc(it.qty) + '"></div></div>' +
          '<div class="row" style="margin-top:10px"><div class="muted">Amount</div><div class="amount" id="amt-' + i + '"></div></div>' +
          '<label class="check"><input type="checkbox" data-k="items.' + i + '.taxable"' + (it.taxable !== false ? ' checked' : '') + '>Taxable</label>' +
          '<div class="btns"><button class="btn" data-saveitem="' + i + '">Save for reuse</button><button class="btn danger" data-delitem="' + i + '">Remove</button></div></div>';
      });
      h += '<div class="btns"><button class="btn primary" id="addItem">+ Add item</button><button class="btn" id="addSaved">+ Saved item</button></div>';
      // payments
      if (!isEst) {
        h += '<h3>Payments</h3>';
        (doc.payments || []).forEach((p, i) => {
          h += '<div class="card"><div class="grid2"><div><label>Date</label><input type="date" data-k="payments.' + i + '.date" value="' + esc(p.date) + '"></div>' +
            '<div><label>Amount</label><input type="number" inputmode="decimal" step="0.01" data-k="payments.' + i + '.amount" value="' + esc(p.amount) + '"></div></div>' +
            '<div class="grid2"><div><label>Method</label><select data-k="payments.' + i + '.method">' + C.PAY_METHODS.map((m) => opt(m, p.method)).join('') + '</select></div>' +
            '<div><label>Reference</label><input data-k="payments.' + i + '.ref" value="' + esc(p.ref) + '"></div></div>' +
            '<button class="btn danger block" data-delpay="' + i + '">Remove payment</button></div>';
        });
        h += '<div class="btns"><button class="btn primary" id="addPay">+ Payment</button><button class="btn" id="paidFull">Paid in full</button></div>';
      }
      // notes
      h += '<h3>Notes / terms</h3><div class="card"><textarea data-k="notes" rows="5">' + esc(doc.notes) + '</textarea>' +
        (S.presetNotes || []).map((n, i) => '<button class="btn block small" data-preset="' + i + '">+ ' + esc(n.length > 48 ? n.slice(0, 46) + '…' : n) + '</button>').join('') + '</div>';
      h += '<h3>Totals</h3><div class="card totals" id="totals"></div>';
      h += '<div class="sticky-actions"><button class="btn primary" id="sharePdf">Share</button><button class="btn" id="dlPdf">PDF</button><button class="btn" id="moreAct">More…</button></div>';
      view.innerHTML = h;
      refreshNumbers();
      wire();
    }

    function wire() {
      view.oninput = view.onchange = (e) => {
        const el = e.target; const k = el.dataset && el.dataset.k; if (!k || !el.isConnected) return;
        if (/^taxes\./.test(k) && doc.taxRegion !== 'CUSTOM') return; // late event from a custom-tax field after the tax was switched
        let v = el.type === 'checkbox' ? el.checked : el.value;
        setPath(k, v);
        if (k === 'number' && e.type === 'change') {
          releaseAutoNumber(doc);
          numberTaken(doc).then((t) => { if (t) toast(doc.number + ' is already used — check the number', 4500); });
        }
        if (k === 'due' && e.type === 'change') { render(); }
        else if (k === 'currency' && e.type === 'change' && v !== 'CAD' && C.docTaxes(doc).length) toast('Export invoice? Tap "0% export" if no sales tax applies.', 4000);
        refreshNumbers(); saveSoon();
      };
      $('#pickClient').onclick = () => pickClient((c) => { setClient(doc, c); if (!c.notes) doc.showClientNotes = true; save(); render(); });
      const orc = $('#onReceipt'); if (orc) orc.onclick = () => { doc.due = ''; save(); render(); };
      $('#taxSel').onchange = (e) => { e.stopPropagation(); setRegion(e.target.value); save(); render(); };
      $$('[data-taxreg]').forEach((b) => b.onclick = () => { setRegion(b.dataset.taxreg); save(); render(); });
      $$('[data-deltax]').forEach((b) => b.onclick = () => { doc.taxes.splice(+b.dataset.deltax, 1); save(); render(); });
      const at = $('#addTax'); if (at) at.onclick = () => { doc.taxes.push({ label: '', rate: '' }); save(); render(); };
      $('#addItem').onclick = () => { doc.items.push({ name: '', description: '', rate: '', qty: 1, taxable: true }); save(); render(); };
      $('#addSaved').onclick = () => pickSavedItem((it) => { doc.items.push({ name: it.name, description: it.description || '', rate: it.rate, qty: 1, taxable: it.taxable !== false }); save(); render(); });
      $$('[data-delitem]').forEach((b) => b.onclick = async () => {
        if (await confirmBig('Remove this item?', 'Remove')) { doc.items.splice(+b.dataset.delitem, 1); save(); render(); }
      });
      $$('[data-saveitem]').forEach((b) => b.onclick = async () => {
        const it = doc.items[+b.dataset.saveitem];
        if (!it.name) { toast('Give the item a name first'); return; }
        await DB.put('items', { id: DB.uid(), name: it.name, description: it.description, rate: it.rate, taxable: it.taxable !== false });
        toast('Saved for reuse');
      });
      const ap = $('#addPay');
      if (ap) {
        ap.onclick = () => { const bal = C.totals(doc).balance; doc.payments.push({ date: C.todayISO(), method: 'E-TRANSFER', ref: '', amount: bal > 0 ? (bal / 100).toFixed(2) : '' }); save(); render(); };
        $('#paidFull').onclick = () => {
          const bal = C.totals(doc).balance; if (bal <= 0) { toast('Nothing owing'); return; }
          doc.payments.push({ date: C.todayISO(), method: 'E-TRANSFER', ref: '', amount: (bal / 100).toFixed(2) }); save(); render(); toast('Marked paid — check the method');
        };
        $$('[data-delpay]').forEach((b) => b.onclick = async () => {
          if (await confirmBig('Remove this payment?', 'Remove')) { doc.payments.splice(+b.dataset.delpay, 1); save(); render(); }
        });
      }
      $$('[data-preset]').forEach((b) => b.onclick = () => {
        const n = S.presetNotes[+b.dataset.preset];
        doc.notes = (doc.notes ? doc.notes.replace(/\s+$/, '') + '\n\n' : '') + n; save(); render();
      });
      $('#dlPdf').onclick = async () => { await save(); download(await pdfFile(doc)); toast('PDF saved to Downloads'); };
      $('#sharePdf').onclick = async () => {
        await save();
        const t = C.totals(doc);
        const r = await shareOrDownload([await pdfFile(doc)], {
          title: (isEst ? 'Estimate ' : 'Invoice ') + doc.number,
          text: (isEst ? 'Estimate ' : 'Invoice ') + doc.number + ' from ' + S.business.name + ' — ' +
            (isEst ? 'total ' + C.fmtMoney(t.total, doc.currency, true) : 'balance due ' + C.fmtMoney(t.balance, doc.currency, true))
        });
        if (r === 'downloaded') toast('Sharing not available here — PDF downloaded');
      };
      $('#moreAct').onclick = () => sheet(
        (isEst && !doc.convertedTo ? '<button class="opt big" data-a="convert">Make invoice from this estimate</button>' : '') +
        '<button class="opt" data-a="dup">Duplicate as new ' + (isEst ? 'estimate' : 'invoice') + '</button>' +
        (doc.client.email ? '<button class="opt" data-a="mail">Email client (attach the PDF yourself)</button>' : '') +
        '<button class="opt" data-a="del" style="color:var(--overdue)">Delete</button>' +
        '<button class="opt" data-a="x">Close</button>', (el, close) => {
          $$('[data-a]', el).forEach((b) => b.onclick = async () => {
            close(); const a = b.dataset.a;
            if (a === 'convert') { await save(); const inv = await convertEstimate(doc); toast('Invoice ' + inv.number + ' created'); location.hash = '#/doc/' + inv.id; }
            if (a === 'dup') {
              await save(); const d = await createDoc(doc.kind);
              Object.assign(d, clone(doc), { id: d.id, number: d.number, date: C.todayISO(), due: '', payments: [], convertedTo: undefined, createdAt: d.createdAt });
              await DB.put('docs', d); location.hash = '#/doc/' + d.id;
            }
            if (a === 'mail') {
              const t = C.totals(doc);
              location.href = 'mailto:' + encodeURIComponent(doc.client.email) + '?subject=' + encodeURIComponent((isEst ? 'Estimate ' : 'Invoice ') + doc.number + ' from ' + S.business.name) +
                '&body=' + encodeURIComponent('Hello,\n\nPlease find ' + (isEst ? 'estimate ' : 'invoice ') + doc.number + ' attached. ' + (isEst ? '' : 'Balance due: ' + C.fmtMoney(t.balance, doc.currency, true) + '.') + '\n\nThank you,\n' + (S.business.owner || S.business.name));
            }
            if (a === 'del' && await confirmBig('Delete ' + doc.number + '? This cannot be undone.', 'Delete')) {
              clearTimeout(saveT); saveT = null; flushPending = null;
              await DB.del('docs', doc.id); toast('Deleted'); location.hash = back;
            }
          });
        });
    }
    render();
  }

  async function pickClient(onPick) {
    const clients = (await DB.all('clients')).sort((a, b) => a.name.localeCompare(b.name));
    sheet('<input id="q" placeholder="Search clients" autocomplete="off"><button class="btn primary block" id="newC">+ New client</button><div id="lst"></div>', (el, close) => {
      const draw = (q) => {
        q = (q || '').toLowerCase();
        $('#lst', el).innerHTML = clients.filter((c) => !q || (c.name + ' ' + c.email).toLowerCase().includes(q)).map((c) =>
          '<button class="opt" data-id="' + esc(c.id) + '"><b>' + esc(c.name) + '</b><br><span class="muted">' + esc(c.email || c.phone || '') + '</span></button>').join('') ||
          '<div class="empty">No clients found</div>';
        $$('[data-id]', el).forEach((b) => b.onclick = () => { close(); onPick(clients.find((c) => c.id === b.dataset.id)); });
      };
      $('#q', el).oninput = (e) => draw(e.target.value); draw('');
      $('#newC', el).onclick = async () => {
        close(); const c = { id: DB.uid(), name: '', email: '', phone: '', address: '', notes: '' };
        await DB.put('clients', c); sessionStorage.setItem('returnTo', location.hash); location.hash = '#/client/' + c.id;
      };
    });
  }
  async function pickSavedItem(onPick) {
    const items = (await DB.all('items')).sort((a, b) => a.name.localeCompare(b.name));
    sheet(items.length ? items.map((it) => '<button class="opt" data-id="' + esc(it.id) + '"><b>' + esc(it.name) + '</b><br><span class="muted">' +
      esc(C.fmtMoney(C.toCents(it.rate), 'CAD')) + (it.taxable === false ? ' · no tax' : '') + '</span></button>').join('') :
      '<div class="empty">No saved items yet. Use "Save for reuse" on an item.</div>', (el, close) => {
      $$('[data-id]', el).forEach((b) => b.onclick = () => { close(); onPick(items.find((i) => i.id === b.dataset.id)); });
    });
  }

  // ---------------- clients ----------------
  async function viewClients() {
    setTop('Clients'); setTab('clients'); showBanner(true);
    const clients = (await DB.all('clients')).sort((a, b) => a.name.localeCompare(b.name));
    const q = sessionStorage.getItem('cq') || '';
    view.innerHTML = '<input id="q" placeholder="Search ' + clients.length + ' clients" value="' + esc(q) + '" autocomplete="off"><div id="lst" style="margin-top:12px"></div>';
    const draw = (q) => {
      q = q.toLowerCase(); sessionStorage.setItem('cq', q);
      const rows = clients.filter((c) => !q || (c.name + ' ' + c.email + ' ' + c.phone).toLowerCase().includes(q));
      $('#lst').innerHTML = rows.map((c) => '<a class="card" href="#/client/' + esc(c.id) + '"><div class="big">' + esc(c.name || '(no name)') +
        '</div><div class="muted">' + esc([c.email, c.phone].filter(Boolean).join(' · ')) + '</div></a>').join('') ||
        '<div class="empty">' + (clients.length ? 'No match' : 'No clients yet. Import them under More → Import, or tap + New.') + '</div>';
    };
    $('#q').oninput = (e) => draw(e.target.value); draw(q);
    fab('+ New', async () => { const c = { id: DB.uid(), name: '', email: '', phone: '', address: '', notes: '' }; await DB.put('clients', c); location.hash = '#/client/' + c.id; });
  }

  async function viewClient(id) {
    const c = await DB.get('clients', id);
    const ret = sessionStorage.getItem('returnTo');
    setTop(c ? (c.name || 'New client') : 'Not found', ret || '#/clients'); setTab('clients'); showBanner(false);
    if (!c) { view.innerHTML = '<div class="empty">Not found</div>'; return; }
    const docs = (await DB.all('docs')).filter((d) => d.clientId === c.id).sort((a, b) => b.number.localeCompare(a.number));
    const f = (k, lab, type) => '<label>' + lab + '</label>' + (type === 'area' ? '<textarea data-k="' + k + '" rows="3">' + esc(c[k]) + '</textarea>' :
      '<input data-k="' + k + '" type="' + (type || 'text') + '" value="' + esc(c[k]) + '">');
    view.innerHTML = ('contacts' in navigator && 'ContactsManager' in window ? '<button class="btn block" id="fromPhone">Fill from phone contacts</button>' : '') +
      '<div class="card">' + f('name', 'Name') + f('email', 'Email', 'email') + f('phone', 'Phone', 'tel') + f('address', 'Address (several lines)', 'area') +
      f('notes', 'Notes printed on invoices (VAT / EORI)', 'area') + '</div>' +
      '<div class="btns"><button class="btn primary" id="newInv">New invoice</button><button class="btn" id="newEst">New estimate</button></div>' +
      (ret ? '<button class="btn primary block" id="useC">Use this client on the invoice</button>' : '') +
      (docs.length ? '<h3>Their invoices</h3>' + docs.map((d) => '<a class="card" href="#/doc/' + esc(d.id) + '"><div class="row"><div>' + esc(d.number) + '</div>' + pill(C.status(d)) + '</div></a>').join('') : '') +
      '<p class="muted small">Changes here apply to new invoices. Existing invoices keep the details they were made with.</p>' +
      '<button class="btn danger block" id="delC">Delete client</button>';
    let t = null;
    const save = () => DB.put('clients', c);
    flushPending = () => { if (t) { clearTimeout(t); t = null; return save(); } };
    view.oninput = (e) => { const k = e.target.dataset.k; if (!k) return; c[k] = e.target.value; setTop(c.name || 'New client', ret || '#/clients'); clearTimeout(t); t = setTimeout(save, 400); };
    view.onchange = null;
    const fp = $('#fromPhone');
    if (fp) fp.onclick = async () => {
      try {
        const [p] = await navigator.contacts.select(['name', 'email', 'tel', 'address'], { multiple: false });
        if (!p) return;
        if (p.name && p.name[0]) c.name = p.name[0];
        if (p.email && p.email[0]) c.email = p.email[0];
        if (p.tel && p.tel[0]) c.phone = p.tel[0];
        if (p.address && p.address[0]) { const a = p.address[0]; c.address = [(a.addressLine || []).join('\n'), [a.city, a.region].filter(Boolean).join(', '), a.postalCode, a.country].filter(Boolean).join('\n'); }
        await save(); viewClient(id);
      } catch (e) { toast('Could not read contacts'); }
    };
    $('#newInv').onclick = async () => { await save(); const d = await createDoc('invoice', c.id); location.hash = '#/doc/' + d.id; };
    $('#newEst').onclick = async () => { await save(); const d = await createDoc('estimate', c.id); location.hash = '#/doc/' + d.id; };
    const uc = $('#useC');
    if (uc) uc.onclick = async () => {
      await save(); sessionStorage.removeItem('returnTo');
      const m = /#\/doc\/(.+)$/.exec(ret);
      if (m) { const d = await DB.get('docs', m[1]); if (d) { setClient(d, c); await DB.put('docs', d); } }
      location.hash = ret;
    };
    $('#delC').onclick = async () => {
      if (await confirmBig('Delete ' + (c.name || 'this client') + '? Their invoices stay.', 'Delete')) {
        clearTimeout(t); t = null; flushPending = null; await DB.del('clients', c.id); sessionStorage.removeItem('returnTo'); location.hash = '#/clients';
      }
    };
  }

  // ---------------- more ----------------
  function viewMore() {
    setTop('More'); setTab('more'); showBanner(true);
    const d = daysSinceBackup();
    const link = (h, t, sub) => '<a class="card" href="' + h + '"><div class="big">' + t + '</div>' + (sub ? '<div class="muted">' + sub + '</div>' : '') + '</a>';
    view.innerHTML = link('#/backup', 'Back up / restore', S.lastBackup ? 'Last backup ' + C.usDate(S.lastBackup.slice(0, 10)) + (d ? ' (' + d + ' days ago)' : ' (today)') : 'Never backed up') +
      link('#/reports', 'Sales tax report & CSV export', 'Tax collected by quarter; summary CSV for the accountant') +
      link('#/import', 'Import', 'Clients (CSV/JSON) and Invoice Simple history') +
      link('#/saved', 'Saved items', 'Items you reuse on invoices') +
      link('#/settings', 'Business & invoice settings', 'Name, tax number, logo, payment info, numbering, tax') +
      '<p class="muted small">Offline Invoices v1 · works offline · data stays on this phone</p>';
  }

  // Settings; with setup=true it is the first-run setup screen (same fields, plus a "Start" button).
  async function viewSettings(setup) {
    setTop(setup ? 'Set up your business' : 'Settings', setup ? null : '#/more'); setTab('more'); showBanner(false);
    $('#tabs').hidden = !!setup;
    const B = S.business;
    const f = (path, lab, val, type, ph) => '<label>' + lab + '</label>' + (type === 'area' ? '<textarea data-s="' + path + '" rows="3"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '>' + esc(val) + '</textarea>' :
      '<input data-s="' + path + '" type="' + (type || 'text') + '" value="' + esc(val) + '"' + (type === 'number' ? ' inputmode="decimal"' : '') + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '>');
    const regOpts = C.TAX_REGIONS.map((r) => '<option value="' + r.id + '"' + (r.id === S.taxRegion ? ' selected' : '') + '>' +
      esc(r.id === 'NONE' ? 'No tax (not registered)' : r.id === 'CUSTOM' ? 'Custom rate' : r.name + ' \u2014 ' + C.taxSummary(r.taxes)) + '</option>').join('');
    view.innerHTML = (setup ? '<div class="card"><div class="big">Welcome</div><p class="muted">Fill in what should print on your invoices. Everything stays on this phone. You can change any of it later under More \u2192 Settings.</p>' +
        '<button class="btn block" id="setupRestore">Moving phones? Restore a backup instead</button></div>' : '') +
      '<h3>Business</h3><div class="card">' + f('business.name', 'Business name', B.name, 'text', 'e.g. Smith Woodworking') + f('business.owner', 'Your name', B.owner) +
      f('business.bn', 'Tax / business number', B.bn, 'text', '123456789 RT0001') + f('business.bnLabel', 'Printed before the number', B.bnLabel, 'text', 'GST/HST No.') +
      f('business.address', 'Address', B.address, 'area', 'Street\nCity Province\nPostal code') + f('business.phone', 'Phone', B.phone, 'tel') + f('business.web', 'Website', B.web, 'url') + f('business.email', 'Email', B.email, 'email') +
      '<label>Logo</label><div id="logoBox"></div><div class="btns"><button class="btn" id="logoUp">' + (S.logo ? 'Change logo' : 'Add logo') + '</button><button class="btn" id="logoReset">Remove logo</button></div></div>' +
      '<h3>Sales tax</h3><div class="card"><label>Where you charge tax (province / territory)</label><select id="taxRegion">' + regOpts + '</select><div id="customTax"></div>' +
      '<p class="muted small">New invoices start with this tax. You can change it on any invoice, and pick "0% export" for clients outside Canada. Check which rate applies with the CRA if you sell across provinces.</p></div>' +
      '<h3>Payment info (printed on invoices)</h3><div id="pinfo"></div><button class="btn block" id="addPI">+ Add payment line</button>' +
      '<h3>Numbering</h3><div class="card"><div class="grid2"><div>' + f('invoicePrefix', 'Invoice prefix', S.invoicePrefix) + '</div><div>' + f('nextInvoiceNo', 'Next invoice no.', S.nextInvoiceNo, 'number') + '</div>' +
      '<div>' + f('estimatePrefix', 'Estimate prefix', S.estimatePrefix) + '</div><div>' + f('nextEstimateNo', 'Next estimate no.', S.nextEstimateNo, 'number') + '</div></div>' +
      '<p class="muted small" id="nextNo"></p></div>' +
      '<h3>Defaults</h3><div class="card">' +
      '<label>Currency</label><select data-s="defaultCurrency">' + Object.keys(C.CURRENCIES).map((c) => '<option' + (c === S.defaultCurrency ? ' selected' : '') + '>' + c + '</option>').join('') + '</select>' +
      f('defaultNotes', 'Terms / notes on every new invoice', S.defaultNotes, 'area', 'e.g. Payment due within 30 days.') + '</div>' +
      '<h3>Note presets (one tap to add)</h3><div id="presets"></div><button class="btn block" id="addPre">+ Add preset</button>' +
      f('backupReminderDays', 'Remind me to back up after (days)', S.backupReminderDays, 'number') +
      (setup ? '<button class="btn primary block huge" id="setupDone">Save and start</button>' : '');
    const drawLogo = () => {
      $('#logoBox').innerHTML = S.logo ? '<img src="' + S.logo + '" alt="Logo" style="max-width:180px;max-height:120px;display:block;margin:6px 0">' : '<p class="muted small">No logo. Invoices print fine without one.</p>';
    };
    const drawNext = () => { $('#nextNo').textContent = 'Next invoice will be ' + C.formatNumber(S.invoicePrefix, S.nextInvoiceNo, S.numberDigits); };
    const drawCustom = () => {
      const box = $('#customTax');
      if (S.taxRegion !== 'CUSTOM') { box.innerHTML = ''; return; }
      if (!S.customTaxes || !S.customTaxes.length) S.customTaxes = [{ label: 'Tax', rate: 0 }];
      box.innerHTML = S.customTaxes.map((t, i) => '<div class="grid3"><div><label>Tax name</label><input data-ct="' + i + '" data-f="label" value="' + esc(t.label) + '"></div>' +
        '<div><label>Rate %</label><input type="number" inputmode="decimal" step="0.001" data-ct="' + i + '" data-f="rate" value="' + esc(t.rate) + '"></div>' +
        '<div><label>&nbsp;</label><button class="btn danger block" style="margin:0" data-delct="' + i + '">Remove</button></div></div>').join('') +
        '<button class="btn block" id="addCT">+ Add tax line</button>';
      $$('[data-delct]').forEach((b) => b.onclick = async () => { S.customTaxes.splice(+b.dataset.delct, 1); await saveSettings(); drawCustom(); });
      $('#addCT').onclick = async () => { S.customTaxes.push({ label: '', rate: 0 }); await saveSettings(); drawCustom(); };
    };
    const drawPI = () => {
      $('#pinfo').innerHTML = S.paymentInfo.map((p, i) => '<div class="card"><div class="grid2"><div><label>Heading</label><input data-pi="' + i + '" data-f="label" value="' + esc(p.label) + '" placeholder="E-TRANSFER"></div>' +
        '<div><label>Details</label><input data-pi="' + i + '" data-f="value" value="' + esc(p.value) + '" placeholder="you@example.com"></div></div><button class="btn danger block" data-delpi="' + i + '">Remove</button></div>').join('') ||
        '<p class="muted small">How clients can pay you, e.g. heading "E-TRANSFER", details "you@example.com".</p>';
      $$('[data-delpi]').forEach((b) => b.onclick = async () => { S.paymentInfo.splice(+b.dataset.delpi, 1); await saveSettings(); drawPI(); });
      $('#presets').innerHTML = S.presetNotes.map((n, i) => '<div class="card"><textarea data-pre="' + i + '" rows="3">' + esc(n) + '</textarea><button class="btn danger block" data-delpre="' + i + '">Remove</button></div>').join('');
      $$('[data-delpre]').forEach((b) => b.onclick = async () => { S.presetNotes.splice(+b.dataset.delpre, 1); await saveSettings(); drawPI(); });
    };
    drawLogo(); drawNext(); drawCustom(); drawPI();
    let t;
    view.oninput = (e) => {
      const el = e.target;
      if (el.dataset.s) {
        const ks = el.dataset.s.split('.'); let o = S; for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]];
        o[ks[ks.length - 1]] = el.type === 'number' ? (el.value === '' ? 0 : parseFloat(el.value)) : el.value;
        if (/Invoice/.test(el.dataset.s) || el.dataset.s === 'invoicePrefix') drawNext();
      } else if (el.dataset.pi) S.paymentInfo[+el.dataset.pi][el.dataset.f] = el.value;
      else if (el.dataset.pre) S.presetNotes[+el.dataset.pre] = el.value;
      else if (el.dataset.ct) S.customTaxes[+el.dataset.ct][el.dataset.f] = el.dataset.f === 'rate' ? (parseFloat(el.value) || 0) : el.value;
      else return;
      clearTimeout(t); t = setTimeout(saveSettings, 400);
    };
    view.onchange = view.oninput;
    flushPending = () => { if (t) { clearTimeout(t); t = null; return saveSettings(); } };
    $('#taxRegion').onchange = async (e) => { e.stopPropagation(); S.taxRegion = e.target.value; await saveSettings(); drawCustom(); };
    $('#addPI').onclick = async () => { S.paymentInfo.push({ label: '', value: '' }); await saveSettings(); drawPI(); };
    $('#addPre').onclick = async () => { S.presetNotes.push(''); await saveSettings(); drawPI(); };
    $('#logoUp').onclick = async () => {
      const file = await pickFile('image/png,image/jpeg'); if (!file) return;
      S.logo = await blobToDataURL(file); await saveSettings(); drawLogo(); toast('Logo saved');
    };
    $('#logoReset').onclick = async () => { delete S.logo; await saveSettings(); drawLogo(); toast('Logo removed'); };
    const sr = $('#setupRestore'); if (sr) sr.onclick = () => { location.hash = '#/backup'; };
    const sd = $('#setupDone');
    if (sd) sd.onclick = async () => {
      if (flushPending) await flushPending();
      if (!(S.business.name || '').trim()) { toast('Please enter your business name'); $('[data-s="business.name"]').focus(); return; }
      S.setupDone = true; await saveSettings(); $('#tabs').hidden = false; toast('All set');
      if (location.hash === '#/invoices') route(); else location.hash = '#/invoices';
    };
  }

  async function viewSaved() {
    setTop('Saved items', '#/more'); setTab('more');
    const items = (await DB.all('items')).sort((a, b) => a.name.localeCompare(b.name));
    view.innerHTML = (items.length ? '' : '<div class="empty">No saved items yet.</div>') + items.map((it) => '<div class="card"><label>Item</label><input data-id="' + esc(it.id) + '" data-f="name" value="' + esc(it.name) + '">' +
      '<label>Description</label><textarea data-id="' + esc(it.id) + '" data-f="description" rows="3">' + esc(it.description) + '</textarea>' +
      '<label>Rate</label><input type="number" inputmode="decimal" data-id="' + esc(it.id) + '" data-f="rate" value="' + esc(it.rate) + '">' +
      '<label class="check"><input type="checkbox" data-id="' + esc(it.id) + '" data-f="taxable"' + (it.taxable !== false ? ' checked' : '') + '>Taxable</label>' +
      '<button class="btn danger block" data-del="' + esc(it.id) + '">Delete</button></div>').join('') +
      '<button class="btn primary block" id="addI">+ New saved item</button>';
    view.oninput = view.onchange = async (e) => {
      const el = e.target; if (!el.dataset.id) return;
      const it = items.find((x) => x.id === el.dataset.id);
      it[el.dataset.f] = el.type === 'checkbox' ? el.checked : el.value; await DB.put('items', it);
    };
    $$('[data-del]').forEach((b) => b.onclick = async () => { if (await confirmBig('Delete this saved item?', 'Delete')) { await DB.del('items', b.dataset.del); viewSaved(); } });
    $('#addI').onclick = async () => { await DB.put('items', { id: DB.uid(), name: 'New item', description: '', rate: '', taxable: true }); viewSaved(); };
  }

  // ---------------- backup / restore ----------------
  async function buildBackup() {
    const data = {};
    for (const s of DB.STORES) data[s] = await DB.all(s);
    return { app: 'offline-invoices', format: 1, exportedAt: new Date().toISOString(), data };
  }
  async function backupNow(withPdfs, forceDownload) {
    const b = await buildBackup();
    const json = JSON.stringify(b, null, 1);
    const stamp = C.todayISO();
    // Android's share sheet only accepts certain file types; .txt is allowed, .json and .zip are not.
    const main = new File([json], 'invoices-backup-' + stamp + '.txt', { type: 'text/plain' });
    let pdfs = [];
    if (withPdfs) {
      const docs = (b.data.docs || []).slice().sort((x, y) => x.number.localeCompare(y.number));
      for (const d of docs) pdfs.push(await pdfFile(d));
    }
    let r;
    if (forceDownload) {
      if (withPdfs) {
        const z = {}; z['backup-' + stamp + '.json'] = fflate.strToU8(json);
        for (const p of pdfs) z['pdf/' + p.name] = new Uint8Array(await p.arrayBuffer());
        download(new File([fflate.zipSync(z, { level: 6 })], 'invoices-backup-' + stamp + '.zip', { type: 'application/zip' }));
      } else download(new File([json], 'invoices-backup-' + stamp + '.json', { type: 'application/json' }));
      r = 'downloaded';
    } else r = await shareOrDownload([main].concat(pdfs), { title: 'Invoices backup ' + stamp, text: (S.business.name ? S.business.name + ' ' : '') + 'invoices backup ' + stamp });
    if (r === 'shared' || r === 'downloaded') {
      S.lastBackup = new Date().toISOString(); await saveSettings();
      toast(r === 'shared' ? 'Backup handed to the app you picked' : 'Backup saved to Downloads', 3500);
    } else if (r === 'cancelled') toast('Backup cancelled');
    return r;
  }
  async function restoreFromFile(file) {
    let text;
    if (/\.zip$/i.test(file.name)) {
      const files = fflate.unzipSync(await readBytes(file));
      const k = Object.keys(files).find((n) => /\.(json|txt)$/i.test(n));
      if (!k) throw new Error('No backup inside the zip');
      text = fflate.strFromU8(files[k]);
    } else text = await readText(file);
    const b = JSON.parse(text);
    if (!b || b.app !== 'offline-invoices' || !b.data) throw new Error('Not an Offline Invoices backup');
    const d = b.data;
    const msg = 'Replace everything on this phone with the backup from ' + C.usDate((b.exportedAt || '').slice(0, 10)) + '? (' +
      (d.docs || []).length + ' invoices/estimates, ' + (d.clients || []).length + ' clients)';
    if (!await confirmBig(msg, 'Restore')) return false;
    const keepBackupDate = S.lastBackup;
    for (const s of DB.STORES) { await DB.clear(s); if ((d[s] || []).length) await DB.putMany(s, d[s]); }
    await loadSettings();
    S.lastBackup = keepBackupDate || b.exportedAt; await saveSettings();
    return true;
  }
  function viewBackup() {
    setTop('Back up / restore', '#/more'); setTab('more'); showBanner(false);
    const d = daysSinceBackup();
    view.innerHTML = '<div class="card"><div class="muted">Last backup</div><div class="big">' + (S.lastBackup ? esc(C.usDate(S.lastBackup.slice(0, 10))) + (d ? ' — ' + d + ' days ago' : ' — today') : 'Never') + '</div></div>' +
      '<button class="btn primary block huge" id="bk">Back up now</button>' +
      '<label class="check"><input type="checkbox" id="wp">Include a PDF of every invoice</label>' +
      '<p class="muted small">Opens the share sheet: pick <b>Drive</b> (Google Drive) or <b>Proton Drive</b> and save. The backup file ends in .txt so Android will share it.</p>' +
      '<button class="btn block" id="dl">Download backup file instead</button>' +
      '<h2>Restore</h2><p class="muted small">Pick a backup file (.txt, .json or .zip) from Drive, Proton Drive or Downloads. This replaces what is on this phone.</p>' +
      '<button class="btn danger block" id="rs">Restore from a backup file</button>';
    $('#bk').onclick = () => backupNow($('#wp').checked, false).then(() => viewBackup());
    $('#dl').onclick = () => backupNow($('#wp').checked, true).then(() => viewBackup());
    $('#rs').onclick = async () => {
      const f = await pickFile('.txt,.json,.zip,text/plain,application/json,application/zip'); if (!f) return;
      try { if (await restoreFromFile(f)) { toast('Restored'); location.hash = '#/invoices'; } }
      catch (e) { toast('Restore failed: ' + e.message, 5000); }
    };
  }

  // ---------------- import ----------------
  async function importClients(file) {
    const text = await readText(file);
    let rows;
    if (/^\s*[[{]/.test(text)) { const j = JSON.parse(text); rows = Array.isArray(j) ? j : (j.clients || (j.data && j.data.clients) || []); }
    else rows = C.parseCSV(text);
    const existing = await DB.all('clients');
    const seen = new Set(existing.map((c) => (c.name + '|' + c.email).toLowerCase()));
    const add = []; let skipped = 0;
    for (const r of rows) {
      const c = C.normalizeClient(r);
      if (!c.name) { skipped++; continue; }
      const key = (c.name + '|' + c.email).toLowerCase();
      if (seen.has(key)) { skipped++; continue; }
      seen.add(key); add.push(Object.assign({ id: DB.uid() }, c));
    }
    if (add.length) await DB.putMany('clients', add);
    return { added: add.length, skipped };
  }
  async function importSummary(file) {
    const rows = C.parseCSV(await readText(file));
    if (!rows.length || !('Invoice' in rows[0]) || !('Total' in rows[0])) throw new Error('This does not look like an Invoice Simple summary CSV');
    const hist = rows.filter((r) => r.Invoice).map(C.summaryRowToHistory);
    await DB.putMany('history', hist);
    const nums = hist.map((h) => parseInt((h.number.match(/(\d+)$/) || [0, 0])[1], 10)).filter((n) => n);
    const max = Math.max(0, ...nums);
    let bumped = false;
    if (max >= S.nextInvoiceNo) { S.nextInvoiceNo = max + 1; await saveSettings(); bumped = true; }
    return { count: hist.length, max, bumped };
  }
  function viewImport() {
    setTop('Import', '#/more'); setTab('more'); showBanner(false);
    view.innerHTML = '<div class="card"><div class="big">Clients</div><p class="muted small">CSV with columns name, email, phone, address, notes — or a JSON list. Duplicates (same name and email) are skipped.</p>' +
      '<button class="btn primary block" id="ic">Pick clients file</button><div id="resc"></div></div>' +
      '<div class="card"><div class="big">Invoice Simple history</div><p class="muted small">The Invoice Summary CSV exported from Invoice Simple. Kept as read-only history for reports.</p>' +
      '<button class="btn primary block" id="ih">Pick summary CSV</button><div id="res"></div></div>';
    $('#ic').onclick = async () => {
      const f = await pickFile('.csv,.json,.txt,text/csv,application/json,text/plain'); if (!f) return;
      try {
        const r = await importClients(f);
        const total = (await DB.all('clients')).length;
        const msg = 'Added ' + r.added + ' clients' + (r.skipped ? ', skipped ' + r.skipped + ' already there' : '') + '. You now have ' + total + ' clients.';
        $('#resc').innerHTML = '<div class="big" style="margin-top:12px">' + esc(msg) + '</div>'; toast(msg, 5000);
      } catch (e) { toast('Import failed: ' + e.message, 5000); }
    };
    $('#ih').onclick = async () => {
      const f = await pickFile('.csv,text/csv,text/plain'); if (!f) return;
      try {
        const r = await importSummary(f);
        toast('Imported ' + r.count + ' invoices', 5000);
        $('#res').innerHTML = '<div style="margin-top:12px"><div class="big">Imported ' + r.count + ' invoices</div><div class="muted">Highest number ' + r.max +
          (r.bumped ? '. Next invoice number moved to ' + esc(C.formatNumber(S.invoicePrefix, S.nextInvoiceNo, S.numberDigits)) : '') + '</div></div>';
      } catch (e) { toast('Import failed: ' + e.message, 5000); }
    };
  }

  // ---------------- reports / export ----------------
  async function viewReports() {
    setTop('Sales tax report & export', '#/more'); setTab('more'); showBanner(false);
    const docs = await DB.all('docs');
    const hist = await DB.all('history');
    const years = Array.from(new Set(docs.filter((d) => d.kind === 'invoice').map((d) => (d.date || '').slice(0, 4)).concat(hist.map((h) => (h.date || '').slice(0, 4))))).filter(Boolean).sort().reverse();
    const y = sessionStorage.getItem('repYear') || (years[0] || '');
    const inYear = (dt) => !y || y === 'all' || (dt || '').startsWith(y);
    const rows = C.taxByQuarter(docs.filter((d) => inYear(d.date)), hist.filter((h) => inYear(h.date)));
    view.innerHTML = '<label>Year</label><select id="yr"><option value="all">All years</option>' + years.map((x) => '<option' + (x === y ? ' selected' : '') + '>' + x + '</option>').join('') + '</select>' +
      '<h3>Sales tax charged on invoices, by quarter</h3>' +
      (rows.length ? rows.map((r) => '<div class="card"><div class="row"><div class="big">' + esc(r.quarter) + (r.currency !== 'CAD' ? ' · ' + esc(r.currency) : '') + '</div><div class="muted">' + r.invoices + ' invoices</div></div>' +
        '<div class="row"><div>Sales before tax</div><div class="right">' + esc(C.fmtMoney(r.sales, r.currency)) + '</div></div>' +
        Object.keys(r.byLabel).sort().map((l) => '<div class="row"><div>' + esc(l) + ' collected</div><div class="right">' + esc(C.fmtMoney(r.byLabel[l], r.currency)) + '</div></div>').join('') +
        '<div class="row"><div>Tax total</div><div class="right big">' + esc(C.fmtMoney(r.tax, r.currency)) + '</div></div>' +
        '<div class="row muted"><div>Total invoiced</div><div class="right">' + esc(C.fmtMoney(r.total, r.currency)) + '</div></div></div>').join('') : '<div class="empty">No invoices in this period</div>') +
      '<p class="muted small">By invoice date. Imported Invoice Simple history counted as CAD. USD/EUR invoices are shown separately, not converted. Not tax advice: check your return with the CRA or your accountant.</p>' +
      '<button class="btn primary block" id="hcsv">Share tax report (CSV)</button>' +
      '<h3>Summary CSV (Invoice Simple columns)</h3><label class="check"><input type="checkbox" id="wh" checked>Include imported history</label>' +
      '<button class="btn primary block" id="scsv">Share summary CSV</button>';
    $('#yr').onchange = (e) => { sessionStorage.setItem('repYear', e.target.value); viewReports(); };
    const tag = y && y !== 'all' ? y : 'all';
    $('#hcsv').onclick = () => shareOrDownload([new File([C.taxReportCSV(rows)], 'Sales-tax-by-quarter-' + tag + '.csv', { type: 'text/csv' })], { title: 'Sales tax by quarter ' + tag });
    $('#scsv').onclick = () => {
      const out = docs.filter((d) => d.kind === 'invoice' && inYear(d.date)).map(C.docToSummaryRow)
        .concat($('#wh').checked ? hist.filter((h) => inYear(h.date)).map(C.historyToSummaryRow) : []);
      out.sort((a, b) => b.Invoice.localeCompare(a.Invoice, undefined, { numeric: true }));
      shareOrDownload([new File([C.toCSV(out, C.SUMMARY_COLS.concat(['Currency']))], 'Invoice-Summary-' + tag + '.csv', { type: 'text/csv' })], { title: 'Invoice summary ' + tag });
    };
  }

  // ---------------- router ----------------
  async function route() {
    if (flushPending) { try { await flushPending(); } catch (e) { /* ignore */ } flushPending = null; }
    view.oninput = view.onchange = null;
    const h = location.hash || '#/invoices';
    const m = /^#\/([a-z]+)(?:\/(.+))?$/.exec(h) || [];
    const [, page, arg] = m;
    window.scrollTo(0, 0);
    if (page !== 'client' && page !== 'doc') sessionStorage.removeItem('returnTo');
    $('#tabs').hidden = false;
    if (!S.setupDone && page !== 'backup') return viewSettings(true);
    switch (page) {
      case 'setup': return viewSettings(true);
      case 'estimates': return viewDocs('estimate');
      case 'doc': return viewDoc(arg);
      case 'history': return viewHistory(arg);
      case 'clients': return viewClients();
      case 'client': return viewClient(arg);
      case 'more': return viewMore();
      case 'settings': return viewSettings(false);
      case 'saved': return viewSaved();
      case 'backup': return viewBackup();
      case 'import': return viewImport();
      case 'reports': return viewReports();
      default: return viewDocs('invoice');
    }
  }

  window.addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', () => { if (document.hidden && flushPending) flushPending(); });

  async function start() {
    await loadSettings();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
    await route();
    document.body.dataset.ready = '1';
  }
  // hooks for automated tests
  window.App = { createDoc, convertEstimate, pdfBlob, pdfFile, buildBackup, importClients, importSummary, restoreFromFile,
    settings: () => S, reloadSettings: loadSettings, route };
  start();
})();
