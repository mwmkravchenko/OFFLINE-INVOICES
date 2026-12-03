/* Offline Invoices — core logic (money math, numbering, CSV, reports).
   No DOM access here, so Node tests can load it too. */
(function (root) {
  'use strict';

  const CURRENCIES = { CAD: '$', USD: '$', EUR: '\u20AC', GBP: '\u00A3', AUD: '$' };
  const PAY_METHODS = ['E-TRANSFER', 'CHEQUE', 'BANK', 'CASH', 'CARD', 'PAYPAL', 'OTHER'];

  // Canadian sales tax by province/territory (rates per CRA "GST/HST calculator (and rates)",
  // canada.ca, page modified 2025-04-01; NS HST 14% from 2025-04-01). Each component prints on its own line.
  const TAX_REGIONS = [
    { id: 'AB', name: 'Alberta', taxes: [{ label: 'GST', rate: 5 }] },
    { id: 'BC', name: 'British Columbia', taxes: [{ label: 'GST', rate: 5 }, { label: 'PST', rate: 7 }] },
    { id: 'MB', name: 'Manitoba', taxes: [{ label: 'GST', rate: 5 }, { label: 'RST', rate: 7 }] },
    { id: 'NB', name: 'New Brunswick', taxes: [{ label: 'HST', rate: 15 }] },
    { id: 'NL', name: 'Newfoundland and Labrador', taxes: [{ label: 'HST', rate: 15 }] },
    { id: 'NT', name: 'Northwest Territories', taxes: [{ label: 'GST', rate: 5 }] },
    { id: 'NS', name: 'Nova Scotia', taxes: [{ label: 'HST', rate: 14 }] },
    { id: 'NU', name: 'Nunavut', taxes: [{ label: 'GST', rate: 5 }] },
    { id: 'ON', name: 'Ontario', taxes: [{ label: 'HST', rate: 13 }] },
    { id: 'PE', name: 'Prince Edward Island', taxes: [{ label: 'HST', rate: 15 }] },
    { id: 'QC', name: 'Quebec', taxes: [{ label: 'GST', rate: 5 }, { label: 'QST', rate: 9.975 }] },
    { id: 'SK', name: 'Saskatchewan', taxes: [{ label: 'GST', rate: 5 }, { label: 'PST', rate: 6 }] },
    { id: 'YT', name: 'Yukon', taxes: [{ label: 'GST', rate: 5 }] },
    { id: 'NONE', name: 'No tax', taxes: [] },
    { id: 'CUSTOM', name: 'Custom rate', taxes: null }
  ];
  const regionById = (id) => TAX_REGIONS.find((r) => r.id === id) || null;
  const taxSummary = (taxes) => (taxes && taxes.length ? taxes.map((t) => t.label + ' ' + (+t.rate) + '%').join(' + ') : 'No tax');
  // The tax lines a new invoice starts with, from settings
  function defaultTaxes(S) {
    if (S.taxRegion === 'CUSTOM') return (S.customTaxes || []).filter((t) => parseFloat(t.rate) > 0).map((t) => ({ label: t.label || 'Tax', rate: parseFloat(t.rate) }));
    const r = regionById(S.taxRegion);
    return r && r.taxes ? r.taxes.map((t) => ({ label: t.label, rate: t.rate })) : [];
  }

  const DEFAULT_SETTINGS = {
    id: 'settings',
    setupDone: false,
    business: {
      name: '',
      owner: '',
      bnLabel: 'Business Number',
      bn: '',
      address: '',
      phone: '',
      web: '',
      email: ''
    },
    paymentInfo: [],
    invoicePrefix: 'INV',
    nextInvoiceNo: 1,
    estimatePrefix: 'EST',
    nextEstimateNo: 1,
    numberDigits: 4,
    taxRegion: 'ON',
    customTaxes: [{ label: 'Tax', rate: 0 }],
    defaultCurrency: 'CAD',
    presetNotes: [
      'Payment is due on receipt. Thank you for your business.',
      'The deposit is non-refundable. It is used to buy materials and to cover part of the work described in the estimate.'
    ],
    defaultNotes: '',
    lastBackup: null,
    backupReminderDays: 7
  };

  // ---- money: everything is done in integer cents ----
  const toCents = (v) => {
    if (v === null || v === undefined || v === '') return 0;
    const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
    return isFinite(n) ? Math.round(n * 100) : 0;
  };
  const fromCents = (c) => c / 100;

  function fmtMoney(cents, currency, withCode) {
    const sym = CURRENCIES[currency] || '$';
    const neg = cents < 0;
    const s = (Math.abs(cents) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (withCode ? (currency || 'CAD') + ' ' : '') + (neg ? '-' : '') + sym + s;
  }

  function lineAmountCents(it) {
    const rate = toCents(it.rate);
    const qty = parseFloat(it.qty);
    return Math.round(rate * (isFinite(qty) ? qty : 0));
  }

  // A document's tax lines. Older documents may carry a single taxRate instead.
  function docTaxes(doc) {
    if (Array.isArray(doc.taxes)) return doc.taxes.filter((t) => parseFloat(t.rate) > 0);
    const r = parseFloat(doc.taxRate) || 0;
    return r ? [{ label: doc.taxLabel || 'Tax', rate: r }] : [];
  }

  function totals(doc) {
    const items = doc.items || [];
    let sub = 0, taxable = 0;
    for (const it of items) {
      const a = lineAmountCents(it);
      sub += a;
      if (it.taxable !== false) taxable += a;
    }
    // each component is charged on the pre-tax taxable amount and rounded on its own
    const taxLines = docTaxes(doc).map((t) => ({ label: t.label || 'Tax', rate: parseFloat(t.rate), amount: Math.round(taxable * Math.round(parseFloat(t.rate) * 1000) / 100000) }));
    const tax = taxLines.reduce((s, t) => s + t.amount, 0);
    const total = sub + tax;
    const paid = (doc.payments || []).reduce((s, p) => s + toCents(p.amount), 0);
    return { subtotal: sub, taxable: taxLines.length ? taxable : 0, tax, taxLines, total, paid, balance: total - paid };
  }

  function todayISO(d) {
    d = d || new Date();
    const z = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate());
  }
  // YYYY-MM-DD -> MM/DD/YYYY (Invoice Simple style)
  function usDate(iso) {
    if (!iso) return '';
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
    return m ? m[2] + '/' + m[3] + '/' + m[1] : iso;
  }
  function isoFromUS(us) {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((us || '').trim());
    if (!m) return (us || '').trim();
    return m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0');
  }

  function status(doc, today) {
    if (doc.kind === 'estimate') return doc.convertedTo ? 'converted' : 'estimate';
    const t = totals(doc);
    if (t.total > 0 && t.balance <= 0) return 'paid';
    if (t.total === 0 && t.paid === 0) return 'draft';
    today = today || todayISO();
    if (doc.due && doc.due < today) return 'overdue';
    return t.paid > 0 ? 'partial' : 'unpaid';
  }

  function formatNumber(prefix, n, digits) {
    return prefix + String(n).padStart(digits || 4, '0');
  }

  // ---- CSV ----
  function csvEscape(v) {
    v = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }
  function toCSV(rows, header) {
    const out = [header.map(csvEscape).join(',')];
    for (const r of rows) out.push(header.map((h) => csvEscape(r[h])).join(','));
    return out.join('\r\n') + '\r\n';
  }
  function parseCSV(text) {
    text = text.replace(/^\uFEFF/, '');
    const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
        else f += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(f); f = ''; rows.push(row); row = [];
      } else f += c;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    const nonEmpty = rows.filter((r) => r.some((x) => x.trim() !== ''));
    if (!nonEmpty.length) return [];
    const head = nonEmpty[0].map((h) => h.trim());
    return nonEmpty.slice(1).map((r) => {
      const o = {}; head.forEach((h, i) => { o[h] = (r[i] || '').trim(); }); return o;
    });
  }

  const SUMMARY_COLS = ['Invoice', 'Date', 'Due', 'Client', 'Mobile', 'Phone', 'Client email', 'Tax',
    'Subtotal', 'Total', 'Taxable', 'Paid', 'Paid date', 'Balance due', 'Payment details', 'PO #'];

  const n2 = (c) => { const v = fromCents(c); return String(Math.round(v * 100) / 100); };

  // One app invoice -> Invoice Simple summary row
  function docToSummaryRow(doc) {
    const t = totals(doc);
    const c = doc.client || {};
    const pays = (doc.payments || []).slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    return {
      'Invoice': doc.number,
      'Date': usDate(doc.date),
      'Due': usDate(doc.due),
      'Client': c.name || '',
      'Mobile': c.phone || '',
      'Phone': '',
      'Client email': c.email || '',
      'Tax': n2(t.tax),
      'Subtotal': n2(t.subtotal),
      'Total': n2(t.total),
      'Taxable': n2(t.taxable),
      'Paid': n2(t.paid),
      'Paid date': pays.length ? pays[pays.length - 1].date : '',
      'Balance due': n2(t.balance),
      'Payment details': pays.map((p) => n2(toCents(p.amount)) + '; ' + p.date + '; ' + (p.method || 'OTHER')).join('| '),
      'PO #': doc.po || '',
      'Currency': doc.currency || 'CAD'
    };
  }

  // Imported Invoice Simple row -> history record (read-only)
  function summaryRowToHistory(r) {
    return {
      id: r['Invoice'] + '|' + isoFromUS(r['Date']), // Invoice Simple reused some numbers (e.g. INV0071 twice)
      number: r['Invoice'],
      date: isoFromUS(r['Date']),
      due: isoFromUS(r['Due']),
      client: r['Client'],
      mobile: r['Mobile'], phone: r['Phone'], email: r['Client email'],
      tax: toCents(r['Tax']), subtotal: toCents(r['Subtotal']), total: toCents(r['Total']),
      taxable: toCents(r['Taxable']), paid: toCents(r['Paid']), paidDate: r['Paid date'],
      balance: toCents(r['Balance due']), paymentDetails: r['Payment details'], po: r['PO #'],
      source: 'Invoice Simple'
    };
  }
  function historyToSummaryRow(h) {
    return {
      'Invoice': h.number, 'Date': usDate(h.date), 'Due': usDate(h.due), 'Client': h.client,
      'Mobile': h.mobile || '', 'Phone': h.phone || '', 'Client email': h.email || '',
      'Tax': n2(h.tax), 'Subtotal': n2(h.subtotal), 'Total': n2(h.total), 'Taxable': n2(h.taxable),
      'Paid': n2(h.paid), 'Paid date': h.paidDate || '', 'Balance due': n2(h.balance),
      'Payment details': h.paymentDetails || '', 'PO #': h.po || '', 'Currency': ''
    };
  }

  function quarterOf(iso) {
    const m = /^(\d{4})-(\d{2})/.exec(iso || '');
    if (!m) return 'unknown';
    return m[1] + '-Q' + (Math.floor((parseInt(m[2], 10) - 1) / 3) + 1);
  }

  // Sales tax charged on invoices, grouped by calendar quarter of the invoice date, with one total per tax
  // label (GST, HST, PST, QST...). Only CAD amounts are summed; non-CAD invoices are listed separately (no conversion).
  function taxByQuarter(docs, history) {
    const q = {};
    const add = (key, cur, sub, taxable, lines, total, src) => {
      const k = key + (cur && cur !== 'CAD' ? ' (' + cur + ')' : '');
      q[k] = q[k] || { quarter: key, currency: cur || 'CAD', invoices: 0, sales: 0, taxable: 0, tax: 0, byLabel: {}, total: 0, sources: {} };
      const r = q[k];
      r.invoices++; r.sales += sub; r.taxable += taxable; r.total += total;
      lines.forEach((l) => { r.tax += l.amount; r.byLabel[l.label] = (r.byLabel[l.label] || 0) + l.amount; });
      r.sources[src] = (r.sources[src] || 0) + 1;
    };
    for (const d of docs) {
      if (d.kind !== 'invoice' || d.void) continue;
      const t = totals(d);
      add(quarterOf(d.date), d.currency || 'CAD', t.subtotal, t.taxable, t.taxLines, t.total, 'app');
    }
    for (const h of history || []) add(quarterOf(h.date), 'CAD', h.subtotal, h.taxable, h.tax ? [{ label: 'Tax (imported)', amount: h.tax }] : [], h.total, 'imported');
    return Object.values(q).sort((a, b) => a.quarter.localeCompare(b.quarter) || a.currency.localeCompare(b.currency));
  }

  function taxReportCSV(rows) {
    const labels = Array.from(new Set([].concat(...rows.map((r) => Object.keys(r.byLabel))))).sort();
    const head = ['Quarter', 'Currency', 'Invoices', 'Sales (before tax)', 'Taxable sales'].concat(labels, ['Tax total', 'Total invoiced']);
    return toCSV(rows.map((r) => {
      const o = { Quarter: r.quarter, Currency: r.currency, Invoices: r.invoices, 'Sales (before tax)': n2(r.sales), 'Taxable sales': n2(r.taxable),
        'Tax total': n2(r.tax), 'Total invoiced': n2(r.total) };
      labels.forEach((l) => { o[l] = n2(r.byLabel[l] || 0); });
      return o;
    }), head);
  }

  // Clients from CSV/JSON (accepts our columns or Invoice Simple-like headers)
  function normalizeClient(o) {
    const g = (...keys) => { for (const k of keys) { for (const kk of Object.keys(o)) if (kk.toLowerCase() === k) return String(o[kk] || '').trim(); } return ''; };
    return {
      name: g('name', 'client', 'client name'),
      email: g('email', 'client email', 'e-mail'),
      phone: g('phone', 'mobile', 'telephone'),
      address: g('address', 'billing address').replace(/\\n/g, '\n'),
      notes: g('notes', 'note')
    };
  }

  // Characters jsPDF's built-in Helvetica (WinAnsi) can print; others are replaced.
  function pdfSafe(s) {
    if (!s) return '';
    return String(s)
      .replace(/[\uFF0C\u3001]/g, ', ').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2013\u2014]/g, '-').replace(/\u00A0/g, ' ').replace(/\t/g, '    ')
      .replace(/[^\x0A\x20-\x7E\u00A0-\u00FF\u20AC]/g, '?');
  }

  const api = { CURRENCIES, PAY_METHODS, TAX_REGIONS, regionById, taxSummary, defaultTaxes, docTaxes, DEFAULT_SETTINGS, toCents, fromCents, fmtMoney, lineAmountCents, totals,
    todayISO, usDate, isoFromUS, status, formatNumber, toCSV, parseCSV, SUMMARY_COLS, docToSummaryRow,
    summaryRowToHistory, historyToSummaryRow, quarterOf, taxByQuarter, taxReportCSV, normalizeClient, pdfSafe };
  root.Core = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
