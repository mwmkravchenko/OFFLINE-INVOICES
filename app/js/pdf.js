/* Offline Invoices — PDF layout (US Letter).
   makeInvoicePdf(jsPDF, doc, settings, logoDataUrl) -> jsPDF instance */
(function (root) {
  'use strict';
  const C = root.Core || (typeof require !== 'undefined' ? require('./core.js') : null);

  const L = 30, R = 582, PAGE_H = 792, BOTTOM = 752, TOP = 40;
  const GREY = [110, 110, 110], RULE = [200, 200, 200], LINK = [26, 102, 204];
  const COL_RATE = 466, COL_QTY = 512, DESC_W = 350;

  function makeInvoicePdf(jsPDF, doc, settings, logo) {
    const S = settings || C.DEFAULT_SETTINGS;
    const B = S.business || {};
    const cur = doc.currency || 'CAD';
    const t = C.totals(doc);
    const isEst = doc.kind === 'estimate';
    const safe = C.pdfSafe;
    const money = (c) => C.fmtMoney(c, cur, false);

    const pdf = new jsPDF({ unit: 'pt', format: 'letter' });
    pdf.setProperties({ title: (B.name || '') + ' - ' + (isEst ? 'Estimate ' : 'Invoice ') + doc.number, creator: 'Offline Invoices' });
    let y = 0;

    const font = (size, style, color) => {
      pdf.setFont('helvetica', style || 'normal'); pdf.setFontSize(size);
      pdf.setTextColor.apply(pdf, color || [20, 20, 20]);
    };
    const label = (txt, x, yy, align) => { font(7.5, 'bold'); pdf.text(safe(txt).toUpperCase(), x, yy, align ? { align } : undefined); };
    const rule = (yy, x1, x2, w, color, dash) => {
      pdf.setLineWidth(w || 0.6); pdf.setDrawColor.apply(pdf, color || RULE);
      pdf.setLineDashPattern(dash || [], 0); pdf.line(x1 === undefined ? L : x1, yy, x2 === undefined ? R : x2, yy);
      pdf.setLineDashPattern([], 0);
    };
    const wrap = (txt, w) => {
      const out = [];
      safe(txt).split('\n').forEach((para) => {
        if (para.trim() === '') { out.push(''); return; }
        const lead = (/^\s*/.exec(para) || [''])[0];
        pdf.splitTextToSize(para.trimStart(), (w - pdf.getTextWidth(lead)) * 0.98).forEach((ln) => out.push(lead + ln));
      });
      return out;
    };
    const newPage = () => { pdf.addPage(); y = TOP; };
    const ensure = (h) => { if (y + h > BOTTOM) { newPage(); return true; } return false; };

    // ---------- header ----------
    let hasLogo = false;
    if (logo) {
      try {
        const fmt = /^data:image\/png/.test(logo) ? 'PNG' : 'JPEG';
        const ip = pdf.getImageProperties(logo);
        const k = Math.min(146 / ip.width, 114 / ip.height);
        pdf.addImage(logo, fmt, L, 60, ip.width * k, ip.height * k);
        hasLogo = true;
      } catch (e) { /* bad logo: print without it */ }
    }
    const BX = hasLogo ? 193 : L;
    const HW = R - 180 - BX; // keep clear of the number/date column on the right
    let by = 32; const STEP = 19.5;
    font(14, 'bold');
    wrap(B.name || '', HW).forEach((ln, i) => { if (i) by += 17; pdf.text(ln, BX, by); });
    by += 25;
    font(10);
    const hline = (txt) => { wrap(txt, HW).forEach((ln) => { pdf.text(ln, BX, by); by += STEP; }); };
    if (B.owner) hline(B.owner);
    if (B.bn) {
      font(10, 'bold'); const lb = safe(B.bnLabel || 'Business Number') + ' ';
      const lw = pdf.getTextWidth(lb);
      if (lw + (font(10), pdf.getTextWidth(safe(B.bn))) <= HW) {
        font(10, 'bold'); pdf.text(lb, BX, by); font(10); pdf.text(safe(B.bn), BX + lw + 1, by); by += STEP;
      } else { font(10, 'bold'); pdf.text(lb.trim(), BX, by); by += STEP; font(10); hline(B.bn); }
    }
    font(10);
    (B.address || '').split('\n').filter((x) => x.trim()).forEach(hline);
    if (B.phone) hline(B.phone);
    if (B.web) { font(10, 'normal', LINK); wrap(B.web, HW).forEach((ln, i) => { pdf.textWithLink(ln, BX, by, { url: B.web }); by += STEP; }); font(10); }
    if (B.email) hline(B.email);

    let ry = 28;
    { let fl = (isEst ? 'Estimate from ' : 'Invoice from ') + (B.owner || B.name || ''); font(7.5, 'bold');
      if (pdf.getTextWidth(safe(fl).toUpperCase()) > 170) fl = isEst ? 'Estimate' : 'Invoice';
      label(fl, R, ry, 'right'); ry += 19; }
    font(10); pdf.text(safe(doc.number || ''), R, ry, { align: 'right' }); ry += 28;
    label('Date', R, ry, 'right'); ry += 19;
    font(10); pdf.text(C.usDate(doc.date), R, ry, { align: 'right' }); ry += 27;
    if (!isEst) {
      label('Due', R, ry, 'right'); ry += 19;
      font(10); pdf.text(doc.due ? C.usDate(doc.due) : 'On Receipt', R, ry, { align: 'right' }); ry += 27;
    }
    if (doc.po) {
      label('PO #', R, ry, 'right'); ry += 19;
      font(10); pdf.text(safe(doc.po), R, ry, { align: 'right' }); ry += 27;
    }
    label(isEst ? 'Total' : 'Balance due', R, ry, 'right'); ry += 19;
    font(10); pdf.text(C.fmtMoney(isEst ? t.total : t.balance, cur, true), R, ry, { align: 'right' }); ry += 10;

    y = Math.max(by - 6, ry, hasLogo ? 180 : 0) + 12;
    rule(y);

    // ---------- bill to ----------
    const c = doc.client || {};
    y += 18; label(isEst ? 'Estimate for' : 'Bill to', L, y);
    y += 22; font(12, 'bold'); pdf.text(safe(c.name || ''), L, y);
    font(10); y += 4;
    const cl = [];
    (c.address || '').split('\n').forEach((ln) => { if (ln.trim()) cl.push(ln.trim()); });
    if (c.phone) cl.push(c.phone);
    if (c.email) cl.push(c.email);
    cl.forEach((ln) => { wrap(ln, 300).forEach((w) => { y += 16.4; pdf.text(w, L, y); }); });

    // ---------- items table ----------
    const tableHeader = () => {
      rule(y, L, R, 1.2, [20, 20, 20]);
      label('Description', L, y + 15); label('Rate', COL_RATE, y + 15, 'right');
      label('Qty', COL_QTY, y + 15, 'right'); label('Amount', R, y + 15, 'right');
      rule(y + 26, L, R, 0.8, [20, 20, 20]);
      y += 26;
    };
    y += 30; ensure(80); tableHeader();
    const items = doc.items || [];
    items.forEach((it, i) => {
      font(10, 'bold'); const nameLines = it.name ? wrap(it.name, DESC_W) : [];
      font(10); const descLines = it.description ? wrap(it.description, DESC_W) : [];
      if (ensure(16 + 13 * Math.min(3, nameLines.length + descLines.length))) tableHeader();
      y += 16;
      const firstY = y;
      font(10);
      pdf.text(money(C.toCents(it.rate)), COL_RATE, firstY, { align: 'right' });
      pdf.text(String(it.qty === undefined || it.qty === '' ? '' : it.qty), COL_QTY, firstY, { align: 'right' });
      pdf.text(money(C.lineAmountCents(it)), R, firstY, { align: 'right' });
      if (it.taxable === false && t.taxLines.length) { font(6.5, 'normal', GREY); pdf.text('no tax', R, firstY + 9, { align: 'right' }); }
      let first = true;
      const put = (ln, bold) => {
        if (!first) { y += 14.2; if (ensure(4)) { tableHeader(); y += 14; } }
        first = false; font(10, bold ? 'bold' : 'normal'); pdf.text(ln, L, y);
      };
      nameLines.forEach((ln) => put(ln, true));
      descLines.forEach((ln) => put(ln, false));
      y += 9;
      if (i < items.length - 1) rule(y, L, R, 0.6, [170, 170, 170], [1, 1.5]);
      else rule(y);
    });

    // ---------- totals (right) and payment info (left) ----------
    const TX = 306;
    const pinfo = (!isEst && S.paymentInfo) ? S.paymentInfo.filter((p) => p.label || p.value) : [];
    font(10);
    const pinfoH = pinfo.length ? 56 + pinfo.reduce((h, p) => h + 28 + 14 * wrap(p.value || '', 255).length, 0) : 0;
    const totalsH = 44 + (t.taxLines.length ? 20 + 20 * t.taxLines.length : 0) + (isEst ? 0 : (doc.payments || []).length * 31 + 46);
    ensure(Math.min(Math.max(totalsH, pinfo.length ? 70 : 0), BOTTOM - TOP - 20)); void pinfoH;
    const startY = y, startPage = pdf.getNumberOfPages();
    let ty = startY + 20;
    const trow = (lab, val) => {
      label(lab, TX, ty); font(10); pdf.text(val, R, ty, { align: 'right' }); ty += 20;
    };
    if (t.taxLines.length) {
      trow('Subtotal', money(t.subtotal));
      t.taxLines.forEach((tl) => trow(tl.label + ' (' + (+tl.rate) + '%)', money(tl.amount)));
      ty -= 6; rule(ty, TX, R); ty += 18;
    }
    trow('Total', money(t.total));
    if (!isEst) {
      (doc.payments || []).forEach((p) => {
        if (ty + 30 > BOTTOM) { newPage(); ty = y; }
        ty -= 4; rule(ty, TX, R); ty += 14;
        font(7); pdf.text('Payment', TX + 6, ty);
        font(10); pdf.text('-' + money(C.toCents(p.amount)).replace(/^-/, ''), R, ty, { align: 'right' });
        ty += 12; font(9, 'normal', GREY);
        pdf.text(safe([p.method, p.ref].filter(Boolean).join(' - ')), TX + 6, ty);
        pdf.text(C.usDate(p.date), R, ty, { align: 'right' });
        ty += 16;
      });
      if (ty + 40 > BOTTOM) { newPage(); ty = y; }
      ty -= 4; rule(ty, TX, R); ty += 18;
      label('Balance due', R, ty, 'right'); ty += 18;
      font(13, 'bold'); pdf.text(C.fmtMoney(t.balance, cur, true), R, ty, { align: 'right' }); ty += 10;
      rule(ty, TX, R);
    }
    const endPage = pdf.getNumberOfPages();

    // Payment Info on the left, beside the totals
    let py = startY + 30;
    if (pinfo.length) {
      pdf.setPage(startPage);
      font(12); pdf.text('Payment Info', L, py); py += 26;
      pinfo.forEach((p) => {
        if (py + 26 > BOTTOM) {
          if (pdf.getCurrentPageInfo().pageNumber < pdf.getNumberOfPages()) pdf.setPage(pdf.getCurrentPageInfo().pageNumber + 1);
          else pdf.addPage();
          py = TOP;
        }
        label(p.label || '', L, py); py += 16;
        font(10);
        wrap(p.value || '', 255).forEach((ln) => {
          if (/^https?:\/\//.test(ln)) { font(10, 'normal', LINK); pdf.textWithLink(ln, L, py, { url: ln }); font(10); }
          else pdf.text(ln, L, py);
          py += 14;
        });
        py += 12;
      });
    }
    const pPage = pdf.getCurrentPageInfo().pageNumber;
    if (pPage > endPage) y = py;
    else if (pPage < endPage) { pdf.setPage(endPage); y = ty; }
    else y = Math.max(ty, py);
    pdf.setPage(pdf.getNumberOfPages());
    if (pPage !== pdf.getNumberOfPages() && endPage !== pdf.getNumberOfPages()) y = TOP;

    // ---------- notes ----------
    const notes = [doc.notes, doc.client && doc.client.notes && doc.showClientNotes !== false ? doc.client.notes : '']
      .filter((s) => s && s.trim()).join('\n\n');
    if (notes) {
      y += 24; font(10);
      wrap(notes, R - L).forEach((ln) => {
        if (ensure(14)) y += 4;
        if (/^https?:\/\/\S+$/.test(ln.trim())) { font(10, 'normal', LINK); pdf.textWithLink(ln.trim(), L, y, { url: ln.trim() }); font(10); }
        else pdf.text(ln, L, y);
        y += 14.5;
      });
    }

    // page numbers when more than one page
    const n = pdf.getNumberOfPages();
    if (n > 1) for (let i = 1; i <= n; i++) {
      pdf.setPage(i); font(7, 'normal', GREY);
      pdf.text(safe(doc.number) + '  -  page ' + i + ' of ' + n, R, PAGE_H - 20, { align: 'right' });
    }
    pdf.setPage(n);
    return pdf;
  }

  root.makeInvoicePdf = makeInvoicePdf;
  if (typeof module !== 'undefined') module.exports = { makeInvoicePdf };
})(typeof window !== 'undefined' ? window : globalThis);
