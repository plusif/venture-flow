// ============================================
// ORDERS VIEWS
// The Orders tab: summary, filters, and three ways to look at the same data
//   Cards  - one card per order
//   Tables - Orders / Order items / Payments (client interactions)
//   Gantt  - orders and their items on a time axis (export as PNG, SVG, CSV)
// ============================================
(function () {
    'use strict';

    const E = () => window.OrdersEngine;
    const C = () => E().Core;
    const U = () => E().util;

    const S = { view: 'cards', table: 'orders', filter: 'all', query: '', range: 'all', dayW: 24, showItems: true,
        lq: '', lclient: '', lorder: '', ltype: 'all', lfrom: '', lto: '', lrev: false, lmore: false };
    const FILTERS = [['all', 'All'], ['active', 'Active'], ['overdue', 'Overdue'], ['owing', 'Owing'], ['postponed', 'Postponed'], ['closed', 'Closed']];
    const DAY_W = [10, 14, 18, 24, 32, 44];

    // Colours are explicit hex so the exported image looks the same as the screen
    const COL = { bg: '#1a1a2e', panel: '#16213e', line: '#2c3e50', text: '#e0e0e0', dim: '#868e96', run: '#3498db', paused: '#f39c12', late: '#e74c3c', done: '#2ecc71', closed: '#6c757d', today: '#e67e22', gold: '#f1c40f' };

    // ---------- filtering ----------
    // Every word typed must start a word in the text, so "alan" finds Alan but not "balance"
    function hits(text, q) {
        const hay = ' ' + String(text).toLowerCase().replace(/[^a-z0-9]+/g, ' ');
        return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.indexOf(' ' + w.replace(/[^a-z0-9]+/g, '')) !== -1);
    }
    function matches(o, f, t) {
        const c = C();
        switch (f) {
            case 'active': return o.status === 'active';
            case 'overdue': return c.isOverdue(o, t);
            case 'owing': return o.status === 'delivered' && c.outstanding(o) > 0;
            case 'postponed': return o.status === 'postponed';
            case 'closed': return c.isClosed(o);
            default: return true;
        }
    }
    function sorted(list) {
        const c = C();
        return list.slice().sort((a, b) => {
            const ao = c.isOpen(a) ? 0 : 1, bo = c.isOpen(b) ? 0 : 1;
            if (ao !== bo) return ao - bo;
            if (ao === 0) return (a.dueDate || '9999') < (b.dueDate || '9999') ? -1 : 1;
            return (b.orderDate || '') < (a.orderDate || '') ? -1 : 1;
        });
    }
    function visibleOrders(t) {
        const q = S.query.trim().toLowerCase();
        return sorted(E().orders().filter(o => matches(o, S.filter, t) &&
            (!q || hits(o.clientName + ' ' + o.orderNo + ' ' + E().itemsSummary(o) + ' ' + E().itemsOf(o).map(i => i.name).join(' '), q))));
    }

    // ---------- cards ----------
    function cardHTML(o, t) {
        const c = C(), u = U(), st = E().stateOf(o, t), si = c.stageIndex(o.stage), stages = E().STAGES;
        const total = c.total(o), net = c.netPaid(o), out = c.outstanding(o);
        const pct = total > 0 ? Math.max(0, Math.min(100, Math.round(net / total * 100))) : 0;
        const fin = o.stage === 'delivered';
        const steps = stages.map((s, i) => '<i class="' + (i < si || fin ? 'done' : i === si ? 'cur' : '') + '" title="' + s.label + '"></i>').join('');
        let due = '';
        if (o.dueDate && c.isOpen(o)) {
            const left = u.daysBetween(t, o.dueDate);
            due = left < 0 ? '<span class="late">' + Math.abs(left) + 'd overdue</span>' : 'Due ' + u.shortDate(o.dueDate);
        }
        const nItems = c.items(o).length;
        const moneyLine = (o.status === 'cancelled' || o.status === 'terminated')
            ? '<span>Value ' + u.money(total) + '</span><span>Kept ' + u.money(net) + '</span>'
            : '<span>Value ' + u.money(total) + '</span><span>Paid ' + u.money(net) + '</span><span class="' + (out > 0 ? 'owed' : 'ok') + '">' + (out > 0 ? 'Owes ' + u.money(out) : 'Paid in full') + '</span>';
        return '<div class="order-card st-' + st.cls + (o.lateEntry ? ' is-late' : '') + '" data-oact="open" data-id="' + o.id + '">' +
            '<div class="oc-top"><div><span class="oc-no">' + u.esc(o.orderNo) + '</span>' + (o.lateEntry ? ' <span class="o-late-tag">📝 Late entry</span>' : '') +
            '<div class="oc-client">' + u.esc(o.clientName) + '</div></div><span class="o-badge ' + st.cls + '">' + st.label + '</span></div>' +
            '<div class="oc-items">' + u.esc(E().itemsSummary(o)) + (nItems > 1 ? ' · ' + c.units(o) + ' units' : '') + '</div>' +
            '<div class="o-steps">' + steps + '</div>' +
            '<div class="oc-money">' + moneyLine + '</div>' +
            '<div class="o-bar"><i style="width:' + pct + '%"></i></div>' +
            '<div class="oc-foot"><span>' + stages[si].icon + ' ' + stages[si].label + (o.stage === 'production' ? ' · ' + c.percent(o) + '%' : '') + '</span><span>' + due + '</span></div></div>';
    }

    // ---------- tables ----------
    // One model feeds both the on-screen table and the CSV export
    function tableModel(kind, list, t) {
        const c = C(), e = E(), u = U();
        const stageName = o => e.STAGES[c.stageIndex(o.stage)].label;
        const sumCols = (rows, idxs) => idxs.map(i => rows.reduce((s, r) => s + (typeof r.raw[i] === 'number' ? r.raw[i] : 0), 0));
        let head, nums, rows, foot = null;

        if (kind === 'orders') {
            head = ['Order', 'Client', 'Items', 'Ordered', 'Due', 'Value', 'Paid', 'Balance', 'Cost', 'Profit', 'Stage', 'Status'];
            nums = [2, 5, 6, 7, 8, 9];
            rows = list.map(o => {
                const total = c.total(o), cost = c.costs(o).total, closed = o.status === 'cancelled' || o.status === 'terminated';
                const raw = [o.orderNo, o.clientName, c.items(o).length, o.orderDate, o.dueDate || '', total, c.netPaid(o), c.outstanding(o), cost, (closed ? c.netPaid(o) : total) - cost, stageName(o), e.stateOf(o, t).label];
                const disp = [o.orderNo, o.clientName, raw[2], u.shortDate(o.orderDate), o.dueDate ? u.shortDate(o.dueDate) : '—', u.money(total), u.money(raw[6]), u.money(raw[7]), u.money(cost), u.money(raw[9]), raw[10], raw[11]];
                return { raw: raw, disp: disp, attrs: 'data-oact="open" data-id="' + o.id + '"' };
            });
            const s = sumCols(rows, [5, 6, 7, 8, 9]);
            foot = { label: 'Total', at: { 5: s[0], 6: s[1], 7: s[2], 8: s[3], 9: s[4] } };
        } else if (kind === 'items') {
            head = ['Order', 'Item', 'Qty', 'Size', 'Made %', 'Price each', 'Value', 'Materials', 'Other costs', 'Total cost', 'Cost per unit', 'Profit', 'Status'];
            nums = [2, 4, 5, 6, 7, 8, 9, 10, 11];
            rows = [];
            list.forEach(o => c.items(o).forEach(i => {
                const ic = c.itemCosts(i), line = c.line(i);
                const raw = [o.orderNo, i.name, Number(i.qty), e.measurementsText(i), c.itemPercent(i), Number(i.unitPrice), line, ic.material, ic.total - ic.material, ic.total, Math.round(c.unitCost(i) * 100) / 100, line - ic.total, e.ITEM_STATUS[c.itemStatus(i)]];
                const disp = [o.orderNo, i.name, raw[2], raw[3] || '—', raw[4] + '%', u.money(raw[5]), u.money(line), u.money(raw[7]), u.money(raw[8]), u.money(raw[9]), u.money(raw[10]), u.money(raw[11]), raw[12]];
                rows.push({ raw: raw, disp: disp, attrs: 'data-oact="open-item" data-iid="' + i.id + '"' });
            }));
            const s = sumCols(rows, [6, 7, 8, 9, 11]);
            foot = { label: 'Total', at: { 6: s[0], 7: s[1], 8: s[2], 9: s[3], 11: s[4] } };
        } else {
            head = ['Date', 'Order', 'Client', 'Type', 'Method', 'Reference', 'Amount'];
            nums = [6];
            rows = [];
            list.forEach(o => {
                const labels = e.payLabels(o);
                (o.payments || []).forEach(p => {
                    const raw = [p.date, o.orderNo, o.clientName, labels[p.id], p.method, p.ref || '', Number(p.amount)];
                    rows.push({ raw: raw, disp: [u.shortDate(p.date), o.orderNo, o.clientName, labels[p.id], p.method === 'mpesa' ? 'M-Pesa' : p.method.charAt(0).toUpperCase() + p.method.slice(1), p.ref || '—', u.money(p.amount)], attrs: 'data-oact="open" data-id="' + o.id + '"' });
                });
                if (o.refund) {
                    const raw = [o.refund.date, o.orderNo, o.clientName, 'Refund', '', '', -Number(o.refund.amount)];
                    rows.push({ raw: raw, disp: [u.shortDate(o.refund.date), o.orderNo, o.clientName, 'Refund', '—', '—', u.money(raw[6])], attrs: 'data-oact="open" data-id="' + o.id + '"' });
                }
            });
            rows.sort((a, b) => a.raw[0] < b.raw[0] ? 1 : -1);
            foot = { label: 'Net received', at: { 6: rows.reduce((s, r) => s + r.raw[6], 0) } };
        }
        return { head: head, nums: nums, rows: rows, foot: foot };
    }

    function tableHTML(m) {
        const u = U();
        if (!m.rows.length) return '<div class="empty-state"><p>Nothing to show in this table yet.</p></div>';
        let h = '<div class="o-tablewrap"><table class="o-table"><thead><tr>' + m.head.map((x, i) => '<th class="' + (m.nums.includes(i) ? 'n' : '') + '">' + x + '</th>').join('') + '</tr></thead><tbody>';
        m.rows.forEach(r => {
            h += '<tr ' + r.attrs + '>' + r.disp.map((d, i) => {
                const v = r.raw[i];
                return '<td class="' + (m.nums.includes(i) ? 'n' : '') + (typeof v === 'number' && v < 0 ? ' neg' : '') + '">' + u.esc(d) + '</td>';
            }).join('') + '</tr>';
        });
        if (m.foot) {
            h += '<tr class="foot">' + m.head.map((x, i) => {
                if (i === 0) return '<td>' + m.foot.label + '</td>';
                return m.foot.at[i] != null ? '<td class="n' + (m.foot.at[i] < 0 ? ' neg' : '') + '">' + u.esc(u.money(m.foot.at[i])) + '</td>' : '<td></td>';
            }).join('') + '</tr>';
        }
        return h + '</tbody></table></div>';
    }

    // ---------- Gantt data ----------
    function orderSpan(o, t) {
        const c = C(), segs = [], marks = [];
        const start = o.orderDate;
        const firstPay = (o.payments || []).map(p => p.date).sort()[0];
        if (firstPay) marks.push({ d: firstPay, k: 'pay', tip: 'First payment' });
        let end = start;
        if (o.status === 'delivered' && o.delivered) {
            const dd = o.delivered.date;
            segs.push({ a: start, b: dd, k: 'done' });
            marks.push({ d: dd, k: 'deliver', tip: 'Delivered' });
            const tail = o.completedDate || (c.outstanding(o) > 0 ? t : null);
            if (tail && tail > dd) segs.push({ a: dd, b: tail, k: 'tail' });
            if (o.completedDate) marks.push({ d: o.completedDate, k: 'paid', tip: 'Paid in full' });
            end = tail && tail > dd ? tail : dd;
        } else if ((o.status === 'cancelled' || o.status === 'terminated') && o.closed) {
            segs.push({ a: start, b: o.closed.date, k: 'closed' });
            marks.push({ d: o.closed.date, k: 'closed', tip: o.status === 'terminated' ? 'Terminated' : 'Cancelled' });
            end = o.closed.date;
        } else {
            const due = o.dueDate && o.dueDate > start ? o.dueDate : null;
            const stop = due || (t > start ? t : start);
            const elapsed = t < stop ? t : stop;
            segs.push({ a: start, b: elapsed < start ? start : elapsed, k: o.status === 'postponed' ? 'paused' : 'run' });
            if (stop > elapsed) segs.push({ a: elapsed, b: stop, k: 'plan' });
            if (due && t > due && o.status === 'active') segs.push({ a: due, b: t, k: 'late' });
            if (due) marks.push({ d: due, k: 'due', tip: 'Due date' });
            if (o.status === 'postponed' && o.postponed) marks.push({ d: o.postponed.date, k: 'pause', tip: 'Postponed' });
            end = stop > t ? stop : t;
        }
        return { start: start, end: end, segs: segs, marks: marks };
    }
    function itemSpan(i, o, t) {
        const c = C();
        const first = c.firstProgressDate(i), last = c.lastItemProgressDate(i), done = c.itemStatus(i) === 'done';
        let a = null, b = null;
        if (first) { a = first; b = done ? last : (c.isOpen(o) ? t : last); if (b < a) b = a; }
        const planned = i.plannedStart && i.plannedEnd && i.plannedEnd >= i.plannedStart ? { a: i.plannedStart, b: i.plannedEnd } : null;
        return { a: a, b: b, pct: c.itemPercent(i), done: done, planned: planned };
    }
    function ganttRows(list, t) {
        const rows = [];
        list.forEach(o => {
            rows.push({ kind: 'order', o: o, sp: orderSpan(o, t) });
            if (S.showItems) E().itemsOf(o).forEach(i => rows.push({ kind: 'item', o: o, i: i, sp: itemSpan(i, o, t) }));
        });
        return rows;
    }
    function ganttWindow(rows, t) {
        const dates = [t];
        rows.forEach(r => {
            if (r.kind === 'order') { dates.push(r.sp.start, r.sp.end); } else {
                if (r.sp.a) dates.push(r.sp.a, r.sp.b);
                if (r.sp.planned) dates.push(r.sp.planned.a, r.sp.planned.b);
            }
        });
        dates.sort();
        let a = dates[0], b = dates[dates.length - 1];
        if (S.range !== 'all') {
            const n = Number(S.range);
            a = U().shiftDay(t, -(n - 1));
            b = b > U().shiftDay(t, 14) ? U().shiftDay(t, 14) : (b < U().shiftDay(t, 7) ? U().shiftDay(t, 7) : b);
        } else { a = U().shiftDay(a, -1); b = U().shiftDay(b, 3); }
        return { a: a, b: b };
    }

    // ---------- Gantt drawing (SVG) ----------
    const trunc = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
    const x2 = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    function rowLabel(r) {
        const c = C();
        if (r.kind === 'order') return { main: r.o.orderNo + ' · ' + r.o.clientName, sub: E().stateOf(r.o, U().localToday()).label + ' · ' + c.percent(r.o) + '% made' };
        return { main: '↳ ' + r.i.qty + ' × ' + r.i.name, sub: E().ITEM_STATUS[c.itemStatus(r.i)] + ' · ' + r.sp.pct + '%' };
    }

    function buildSVG(rows, win, t, opt) {
        const u = U();
        const rowH = 34, hdrH = 40, dayW = opt.dayW, labW = opt.labels ? 220 : 0, titleH = opt.labels ? 34 : 0;
        const days = u.daysBetween(win.a, win.b) + 1, W = days * dayW, H = hdrH + rows.length * rowH;
        const X = d => u.daysBetween(win.a, d) * dayW;
        const clip = (a, b) => { const l = Math.max(0, X(a)), r = Math.min(W, X(b) + dayW); return r > l ? { x: l, w: r - l } : null; };
        const totalW = labW + W, totalH = titleH + H + (opt.labels ? 10 : 0);
        let s = '<svg xmlns="http://www.w3.org/2000/svg" width="' + totalW + '" height="' + totalH + '" viewBox="0 0 ' + totalW + ' ' + totalH + '" font-family="system-ui, -apple-system, Segoe UI, Roboto, sans-serif">';
        s += '<defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="' + COL.paused + '" fill-opacity="0.25"/><line x1="0" y1="0" x2="0" y2="6" stroke="' + COL.paused + '" stroke-width="2"/></pattern></defs>';
        s += '<rect width="' + totalW + '" height="' + totalH + '" fill="' + COL.bg + '"/>';
        if (opt.labels) s += '<text x="10" y="22" fill="' + COL.text + '" font-size="14" font-weight="700">' + x2(opt.title) + '</text>';
        s += '<g transform="translate(' + labW + ',' + titleH + ')">';
        // header + grid
        s += '<rect width="' + W + '" height="' + hdrH + '" fill="' + COL.panel + '"/>';
        const step = dayW >= 22 ? 1 : dayW >= 14 ? 2 : 7;
        for (let i = 0; i < days; i++) {
            const d = u.shiftDay(win.a, i), dt = u.parseDay(d), x = i * dayW, dow = dt.getDay();
            if (dow === 0 || dow === 6) s += '<rect x="' + x + '" y="' + hdrH + '" width="' + dayW + '" height="' + (H - hdrH) + '" fill="#ffffff" fill-opacity="0.025"/>';
            if (dayW >= 14 || dow === 1) s += '<line x1="' + x + '" y1="' + hdrH + '" x2="' + x + '" y2="' + H + '" stroke="' + COL.line + '" stroke-opacity="' + (dow === 1 ? 0.9 : 0.35) + '"/>';
            if (i % step === 0 || dt.getDate() === 1) s += '<text x="' + (x + dayW / 2) + '" y="' + (hdrH - 7) + '" fill="' + COL.dim + '" font-size="10" text-anchor="middle">' + dt.getDate() + '</text>';
            if (i === 0 || dt.getDate() === 1) s += '<text x="' + (x + 3) + '" y="14" fill="' + COL.text + '" font-size="11" font-weight="600">' + x2(dt.toLocaleDateString('en-KE', { month: 'short', year: 'numeric' })) + '</text>';
        }
        // rows
        rows.forEach((r, idx) => {
            const y = hdrH + idx * rowH, mid = y + rowH / 2;
            if (r.kind === 'order') s += '<rect x="0" y="' + y + '" width="' + W + '" height="' + rowH + '" fill="#ffffff" fill-opacity="0.04"/>';
            s += '<line x1="0" y1="' + (y + rowH) + '" x2="' + W + '" y2="' + (y + rowH) + '" stroke="' + COL.line + '" stroke-opacity="0.6"/>';
            if (r.kind === 'order') {
                r.sp.segs.forEach(g => {
                    const p = clip(g.a, g.b);
                    if (!p) return;
                    const tip = '<title>' + x2(r.o.orderNo + ' ' + r.o.clientName + ': ' + g.k + ' ' + g.a + ' to ' + g.b) + '</title>';
                    if (g.k === 'plan') s += '<rect x="' + p.x + '" y="' + (mid - 8) + '" width="' + p.w + '" height="16" rx="4" fill="none" stroke="' + COL.run + '" stroke-dasharray="4 3" stroke-opacity="0.8">' + tip + '</rect>';
                    else if (g.k === 'tail') s += '<rect x="' + p.x + '" y="' + (mid - 8) + '" width="' + p.w + '" height="16" rx="4" fill="url(#hatch)" stroke="' + COL.paused + '" stroke-opacity="0.6">' + tip + '</rect>';
                    else s += '<rect x="' + p.x + '" y="' + (mid - 8) + '" width="' + p.w + '" height="16" rx="4" fill="' + (COL[g.k] || COL.run) + '"' + (g.k === 'paused' ? ' fill-opacity="0.75"' : '') + '>' + tip + '</rect>';
                });
                r.sp.marks.forEach(m => {
                    if (m.d < win.a || m.d > win.b) return;
                    const cx = X(m.d) + dayW / 2, tip = '<title>' + x2(m.tip + ': ' + m.d) + '</title>';
                    if (m.k === 'pay') s += '<path d="M' + cx + ' ' + (mid - 6) + ' l5 6 l-5 6 l-5 -6 z" fill="' + COL.gold + '" stroke="' + COL.bg + '">' + tip + '</path>';
                    else if (m.k === 'paid') s += '<circle cx="' + cx + '" cy="' + mid + '" r="5" fill="#fff" stroke="' + COL.done + '" stroke-width="2">' + tip + '</circle>';
                    else if (m.k === 'deliver') s += '<path d="M' + cx + ' ' + (mid - 7) + ' l6 12 h-12 z" fill="#fff" stroke="' + COL.done + '" stroke-width="2">' + tip + '</path>';
                    else if (m.k === 'due') s += '<line x1="' + (cx + dayW / 2 - 1) + '" y1="' + (mid - 12) + '" x2="' + (cx + dayW / 2 - 1) + '" y2="' + (mid + 12) + '" stroke="' + COL.late + '" stroke-width="2">' + tip + '</line>';
                    else if (m.k === 'closed') s += '<path d="M' + (cx - 4) + ' ' + (mid - 4) + ' l8 8 m0 -8 l-8 8" stroke="#fff" stroke-width="2.5">' + tip + '</path>';
                    else if (m.k === 'pause') s += '<g>' + tip + '<rect x="' + (cx - 4) + '" y="' + (mid - 5) + '" width="3" height="10" fill="#fff"/><rect x="' + (cx + 1) + '" y="' + (mid - 5) + '" width="3" height="10" fill="#fff"/></g>';
                });
            } else {
                const sp = r.sp;
                if (sp.planned) {
                    const p = clip(sp.planned.a, sp.planned.b);
                    if (p) s += '<rect x="' + p.x + '" y="' + (mid - 9) + '" width="' + p.w + '" height="18" rx="4" fill="none" stroke="' + COL.dim + '" stroke-dasharray="3 3"><title>' + x2('Planned ' + sp.planned.a + ' to ' + sp.planned.b) + '</title></rect>';
                }
                if (sp.a) {
                    const p = clip(sp.a, sp.b);
                    if (p) {
                        const fillW = sp.done ? p.w : Math.max(2, p.w * sp.pct / 100);
                        s += '<rect x="' + p.x + '" y="' + (mid - 6) + '" width="' + p.w + '" height="12" rx="3" fill="' + COL.line + '"><title>' + x2(r.i.name + ': ' + sp.pct + '% made, ' + sp.a + ' to ' + sp.b) + '</title></rect>' +
                            '<rect x="' + p.x + '" y="' + (mid - 6) + '" width="' + fillW + '" height="12" rx="3" fill="' + COL.done + '"/>';
                    }
                }
            }
        });
        // today line
        if (t >= win.a && t <= win.b) {
            const tx = X(t) + dayW / 2;
            s += '<line x1="' + tx + '" y1="' + (hdrH - 4) + '" x2="' + tx + '" y2="' + H + '" stroke="' + COL.today + '" stroke-width="1.5" stroke-dasharray="4 3"/>' +
                '<text x="' + tx + '" y="12" fill="' + COL.today + '" font-size="10" font-weight="700" text-anchor="middle">Today</text>';
        }
        s += '</g>';
        // labels column (export only; on screen they are HTML so they stay put while the chart scrolls)
        if (opt.labels) {
            s += '<g transform="translate(0,' + titleH + ')"><rect width="' + labW + '" height="' + H + '" fill="' + COL.panel + '"/>';
            rows.forEach((r, idx) => {
                const y = hdrH + idx * rowH, lb = rowLabel(r);
                s += '<text x="' + (r.kind === 'item' ? 18 : 10) + '" y="' + (y + 15) + '" fill="' + COL.text + '" font-size="12" font-weight="' + (r.kind === 'order' ? 700 : 400) + '">' + x2(trunc(lb.main, r.kind === 'item' ? 28 : 30)) + '</text>' +
                    '<text x="' + (r.kind === 'item' ? 18 : 10) + '" y="' + (y + 28) + '" fill="' + COL.dim + '" font-size="10">' + x2(trunc(lb.sub, 34)) + '</text>';
            });
            s += '</g>';
        }
        return { svg: s + '</svg>', W: W, hdrH: hdrH, rowH: rowH, todayX: X(t) + dayW / 2 };
    }

    function ganttHTML(list, t) {
        const u = U();
        if (!list.length) return '<div class="empty-state"><span class="empty-icon">📊</span><p>No orders to chart yet.</p></div>';
        const rows = ganttRows(list, t), win = ganttWindow(rows, t);
        const g = buildSVG(rows, win, t, { dayW: S.dayW, labels: false });
        let h = '<div class="g-bar">' +
            '<div class="o-chips">' + [['all', 'All'], ['60', '60 days'], ['30', '30 days']].map(r => '<button type="button" class="o-chip ' + (S.range === r[0] ? 'on' : '') + '" data-vact="range" data-r="' + r[0] + '">' + r[1] + '</button>').join('') + '</div>' +
            '<div class="g-tools"><button type="button" class="o-chip ' + (S.showItems ? 'on' : '') + '" data-vact="items-toggle">Items</button>' +
            '<button type="button" class="o-chip" data-vact="zoom" data-z="-1" aria-label="Zoom out">－</button><button type="button" class="o-chip" data-vact="zoom" data-z="1" aria-label="Zoom in">＋</button></div></div>';
        h += '<div class="o-gantt"><div class="g-labels" style="padding-top:' + g.hdrH + 'px">' +
            rows.map(r => {
                const lb = rowLabel(r);
                return '<div class="g-label ' + r.kind + '" style="height:' + g.rowH + 'px" ' + (r.kind === 'order' ? 'data-oact="open" data-id="' + r.o.id + '"' : 'data-oact="open-item" data-iid="' + r.i.id + '"') + '><b>' + u.esc(lb.main) + '</b><small>' + u.esc(lb.sub) + '</small></div>';
            }).join('') + '</div>' +
            '<div class="g-scroll" id="g-scroll" data-today="' + Math.round(g.todayX) + '">' + g.svg + '</div></div>';
        h += '<div class="g-legend"><span><i class="k run"></i>In progress</span><span><i class="k plan"></i>Planned to due date</span><span><i class="k late"></i>Overdue</span><span><i class="k done"></i>Done / made</span><span><i class="k tail"></i>Waiting for payment</span><span><i class="k pause"></i>Postponed</span><span>◆ first payment</span><span>▲ delivered</span></div>';
        h += '<div class="o-exports"><button type="button" class="o-btn" data-vact="g-png">🖼 Download PNG</button><button type="button" class="o-btn" data-vact="g-svg">Download SVG</button><button type="button" class="o-btn" data-vact="g-csv">Gantt data (CSV)</button></div>';
        return h;
    }

    // ---------- exports ----------
    function csvCell(v) {
        let s = v == null ? '' : String(v);
        if (/^[=+\-@]/.test(s) && isNaN(Number(s))) s = "'" + s;      // block spreadsheet formula injection
        return '"' + s.replace(/"/g, '""') + '"';
    }
    function toCSV(head, rows) { return [head].concat(rows).map(r => r.map(csvCell).join(',')).join('\n'); }
    function save(content, name, mime) {
        if (typeof downloadFile === 'function') downloadFile(content, name, mime);
    }
    function saveBlob(blob, name) {
        const url = URL.createObjectURL(blob), a = document.createElement('a');
        a.href = url; a.download = name; document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    function exportTable() {
        const t = U().localToday(), m = tableModel(S.table, visibleOrders(t), t);
        const rows = m.rows.map(r => r.raw);
        save(toCSV(m.head, rows), 'venture-flow-' + S.table + '.csv', 'text/csv');
        U().toast('Table exported');
    }
    function exportGanttCSV() {
        const t = U().localToday(), c = C(), rows = ganttRows(visibleOrders(t), t);
        const out = rows.map(r => r.kind === 'order'
            ? [r.o.orderNo, 'Order', r.o.clientName, r.sp.start, r.sp.end, c.percent(r.o), E().stateOf(r.o, t).label]
            : [r.o.orderNo, 'Item', r.i.qty + ' x ' + r.i.name, r.sp.a || (r.sp.planned ? r.sp.planned.a : ''), r.sp.b || (r.sp.planned ? r.sp.planned.b : ''), r.sp.pct, E().ITEM_STATUS[c.itemStatus(r.i)]]);
        save(toCSV(['Order', 'Level', 'Name', 'Start', 'End', 'Percent made', 'Status'], out), 'venture-flow-gantt.csv', 'text/csv');
        U().toast('Gantt data exported');
    }
    function exportSource() {
        const t = U().localToday(), rows = ganttRows(visibleOrders(t), t), win = ganttWindow(rows, t);
        const v = AppState.currentVenture;
        return buildSVG(rows, win, t, { dayW: Math.max(S.dayW, 18), labels: true, title: 'Venture Flow orders timeline' + (v ? ' — ' + v.name : '') + ' — ' + t }).svg;
    }
    function exportGanttSVG() {
        if (!visibleOrders(U().localToday()).length) return U().toast('No orders to chart', 'warning');
        saveBlob(new Blob([exportSource()], { type: 'image/svg+xml;charset=utf-8' }), 'venture-flow-gantt.svg');
        U().toast('Gantt exported as SVG');
    }
    function exportGanttPNG() {
        if (!visibleOrders(U().localToday()).length) return U().toast('No orders to chart', 'warning');
        const svg = exportSource();
        const w = Number(/width="(\d+)"/.exec(svg)[1]), h = Number(/height="(\d+)"/.exec(svg)[1]);
        const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
        const img = new Image();
        img.onload = () => {
            const k = Math.min(2, 8000 / Math.max(w, h)), cv = document.createElement('canvas');
            cv.width = Math.round(w * k); cv.height = Math.round(h * k);
            const cx = cv.getContext('2d');
            cx.fillStyle = COL.bg; cx.fillRect(0, 0, cv.width, cv.height);
            cx.drawImage(img, 0, 0, cv.width, cv.height);
            URL.revokeObjectURL(url);
            cv.toBlob(b => { if (b) { saveBlob(b, 'venture-flow-gantt.png'); U().toast('Gantt exported as PNG'); } else U().toast('Could not create the image', 'error'); }, 'image/png');
        };
        img.onerror = () => { URL.revokeObjectURL(url); U().toast('Could not create the image', 'error'); };
        img.src = url;
    }

    // ---------- ledger (order timeline table) ----------
    const L_TYPES = [['all', 'All events'], ['money', 'Money'], ['costs', 'Costs'], ['progress', 'Progress'], ['status', 'Status']];
    const L_GROUP = {
        money: ['open', 'item', 'payment', 'refund', 'close', 'complete'],
        costs: ['cost'],
        progress: ['progress', 'ready'],
        status: ['open', 'status', 'close', 'complete', 'ready']
    };
    function ledgerRows() {
        const q = S.lq.trim().toLowerCase();
        let rows = E().ledgerAll(E().orders()).filter(r => {
            if (S.lclient && r.client !== S.lclient) return false;
            if (S.lorder && String(r.orderId) !== String(S.lorder)) return false;
            if (S.ltype !== 'all' && !L_GROUP[S.ltype].includes(r.type)) return false;
            if (S.lfrom && r.date < S.lfrom) return false;
            if (S.lto && r.date > S.lto) return false;
            if (q && !hits(r.client + ' ' + r.orderNo + ' ' + r.itemName + ' ' + r.label + ' ' + r.details + ' ' + r.status, q)) return false;
            return true;
        });
        return S.lrev ? rows.slice().reverse() : rows;
    }
    function ledgerHTML(rows) {
        const u = U(), c = C();
        const orders = E().orders();
        const clients = [...new Set(orders.map(o => o.clientName).filter(Boolean))].sort();
        const inView = [...new Set(rows.map(r => r.orderId))].map(id => orders.find(o => o.id === id)).filter(Boolean);
        const sum = f => inView.reduce((a, o) => a + f(o), 0);
        const active = [S.lclient, S.lorder, S.lfrom, S.lto].filter(Boolean).length;
        let h = '<div class="l-controls"><input type="search" id="o-lsearch" class="o-search" placeholder="Search client, order, item or event" value="' + u.esc(S.lq) + '">' +
            '<div class="o-chips">' + L_TYPES.map(x => '<button type="button" class="o-chip ' + (S.ltype === x[0] ? 'on' : '') + '" data-vact="ltype" data-t="' + x[0] + '">' + x[1] + '</button>').join('') + '</div>' +
            '<div class="l-toolbar"><button type="button" class="o-chip ' + (S.lmore || active ? 'on' : '') + '" data-vact="lmore" aria-expanded="' + S.lmore + '">Filters' + (active ? ' <b>' + active + '</b>' : '') + ' ' + (S.lmore ? '▴' : '▾') + '</button>' +
            '<button type="button" class="o-chip ' + (S.lrev ? 'on' : '') + '" data-vact="lrev">Newest first</button>' +
            (active ? '<button type="button" class="o-chip" data-vact="lclear">Clear filters</button>' : '') + '</div>' +
            (S.lmore ? '<div class="l-more"><div class="form-row"><select data-vsel="lclient" aria-label="Client"><option value="">All clients</option>' + clients.map(x => '<option value="' + u.esc(x) + '"' + (S.lclient === x ? ' selected' : '') + '>' + u.esc(x) + '</option>').join('') + '</select>' +
                '<select data-vsel="lorder" aria-label="Order"><option value="">All orders</option>' + orders.filter(o => !S.lclient || o.clientName === S.lclient).map(o => '<option value="' + o.id + '"' + (String(S.lorder) === String(o.id) ? ' selected' : '') + '>' + u.esc(o.orderNo + ' · ' + o.clientName) + '</option>').join('') + '</select></div>' +
                '<div class="form-row l-dates"><label>From <input type="date" id="o-lfrom" value="' + u.esc(S.lfrom) + '"></label><label>To <input type="date" id="o-lto" value="' + u.esc(S.lto) + '"></label></div></div>' : '') +
            '</div>';
        h += '<div class="o-stats l-stats"><div><b class="support">' + u.money(sum(o => c.netPaid(o))) + '</b><span>Client accounts (paid)</span></div>' +
            '<div><b class="' + (sum(o => c.outstanding(o)) ? 'friction' : '') + '">' + u.money(sum(o => c.outstanding(o))) + '</b><span>Contractor accounts (owed)</span></div>' +
            '<div><b class="friction">' + u.money(sum(o => c.costs(o).total)) + '</b><span>Production cost</span></div>' +
            '<div><b>' + inView.filter(o => c.isClosed(o)).length + ' of ' + inView.length + '</b><span>Orders closed</span></div></div>';
        if (!rows.length) return h + '<div class="empty-state"><p>No events match these filters.</p></div>';
        h += '<p class="o-legend">The books, one row per event. Client account = paid so far. Contractor account = still owed to you, starting at the order value. Tap a row to open it.</p>';
        h += '<div class="o-tablewrap"><table class="o-table o-ledger"><thead><tr>' +
            ['Date', 'Order', 'Client', 'Event', 'Item', 'Qty', 'Each', 'Amount', 'Client account', 'Contractor account', 'Production cost', 'Order status'].map((x, i) => '<th class="' + ([5, 6, 7, 8, 9, 10].includes(i) ? 'n' : '') + '">' + x + '</th>').join('') + '</tr></thead><tbody>';
        rows.forEach(r => {
            const a = E().ledgerAmount(r);
            const attrs = r.itemId != null && ['open', 'item', 'progress', 'cost'].includes(r.type) && r.itemName !== 'Whole order' ? 'data-oact="open-item" data-iid="' + r.itemId + '"' : 'data-oact="open" data-id="' + r.orderId + '"';
            const closed = r.status.indexOf('Closed') === 0;
            h += '<tr class="t-' + r.type + (closed ? ' closed' : '') + '" ' + attrs + '>' +
                '<td>' + u.shortDate(r.date) + (r.late ? ' 📝' : '') + '</td><td>' + u.esc(r.orderNo) + '</td><td>' + u.esc(r.client) + '</td>' +
                '<td>' + u.esc(r.label) + (r.details ? '<small>' + u.esc(r.details) + '</small>' : '') + '</td>' +
                '<td>' + u.esc(r.itemName) + '</td><td class="n">' + (r.qty != null && r.qty !== '' ? r.qty : '') + '</td><td class="n">' + (r.each != null ? u.money(r.each) : '') + '</td>' +
                '<td class="n ' + a.c + '">' + a.t + '</td><td class="n">' + u.money(r.clientAcct) + '</td><td class="n' + (r.contractorAcct < 0 ? ' neg' : '') + '">' + u.money(r.contractorAcct) + '</td>' +
                '<td class="n">' + (r.costToDate ? u.money(r.costToDate) : '—') + '</td><td><span class="o-ist ' + (closed ? 'done' : r.status === 'Open' ? 'making' : 'waiting') + '">' + u.esc(r.status) + '</span></td></tr>';
        });
        h += '</tbody></table></div><div class="o-exports"><button type="button" class="o-btn" data-vact="l-csv">📊 Export order timeline (CSV)</button></div>';
        return h;
    }
    function exportLedgerCSV() {
        const rows = ledgerRows();
        const out = rows.map(r => [r.date, r.orderNo, r.client, r.label, r.details, r.itemName, r.qty == null ? '' : r.qty, r.each == null ? '' : r.each,
            r.amount == null ? '' : (r.kind === 'out' ? -r.amount : r.amount), r.clientAcct, r.contractorAcct, r.costToDate, r.status, r.late ? 'Yes' : 'No']);
        save(toCSV(['Date', 'Order', 'Client', 'Event', 'Details', 'Item', 'Qty', 'Each', 'Amount', 'Client account', 'Contractor account', 'Production cost to date', 'Order status', 'Late entry'], out), 'venture-flow-order-timeline.csv', 'text/csv');
        U().toast('Order timeline exported');
    }

    // ---------- page ----------
    function render() {
        const container = document.getElementById('orders-container');
        if (!container || !window.OrdersEngine) return;
        const u = U(), t = u.localToday(), all = E().orders();

        if (!AppState.currentVenture) {
            container.innerHTML = '<div class="empty-state"><span class="empty-icon">🏢</span><p>Create a venture first.</p></div>';
            return;
        }
        const s = E().getSummary(), shown = visibleOrders(t);
        const chips = FILTERS.map(f => '<button type="button" class="o-chip ' + (S.filter === f[0] ? 'on' : '') + '" data-vact="filter" data-f="' + f[0] + '">' + f[1] + ' <b>' + all.filter(o => matches(o, f[0], t)).length + '</b></button>').join('');

        let h = '<div class="o-addrow"><button type="button" class="add-btn" data-oact="new">＋ New Order</button>' +
            '<button type="button" class="add-btn secondary" data-oact="new-late">📝 Late Entry</button></div>' +
            '<div class="o-summary"><div><b>' + s.active + '</b><span>Active</span></div>' +
            '<div class="' + (s.overdue ? 'bad' : '') + '"><b>' + s.overdue + '</b><span>Overdue</span></div>' +
            '<div class="' + (s.toCollect ? 'bad' : '') + '"><b>' + u.money(s.toCollect) + '</b><span>To collect</span></div></div>';

        if (all.length) {
            h += '<div class="o-seg" role="tablist">' + [['cards', 'Cards'], ['tables', 'Tables'], ['gantt', 'Gantt'], ['ledger', 'Ledger']].map(v =>
                '<button type="button" role="tab" aria-selected="' + (S.view === v[0]) + '" class="' + (S.view === v[0] ? 'on' : '') + '" data-vact="view" data-v="' + v[0] + '">' + v[1] + '</button>').join('') + '</div>';
            if (S.view !== 'ledger') h += '<input type="search" id="o-search" class="o-search" placeholder="Search client, order no. or item" value="' + u.esc(S.query) + '">' +
                '<div class="o-chips">' + chips + '</div>';
        }

        if (!all.length) {
            h += '<div class="empty-state"><span class="empty-icon">🧾</span><p>No orders yet.</p><p style="font-size:12px;">Register your first client order to track it from deposit to delivery.</p></div>';
        } else if (S.view === 'cards') {
            h += shown.length ? shown.map(o => cardHTML(o, t)).join('') : '<div class="empty-state"><p>No orders match this filter.</p></div>';
        } else if (S.view === 'tables') {
            h += '<div class="o-chips o-subtabs">' + [['orders', 'Orders'], ['items', 'Order items'], ['payments', 'Payments']].map(x =>
                '<button type="button" class="o-chip ' + (S.table === x[0] ? 'on' : '') + '" data-vact="table" data-t="' + x[0] + '">' + x[1] + '</button>').join('') + '</div>';
            h += '<p class="o-legend">' + ({ orders: 'One row per agreement between you and a client.', items: 'One row per thing being made: its size, progress and aggregate production cost.', payments: 'Every payment and refund between you and your clients.' })[S.table] + ' Tap a row to open it.</p>';
            h += tableHTML(tableModel(S.table, shown, t));
            h += '<div class="o-exports"><button type="button" class="o-btn" data-vact="t-csv">📊 Export this table (CSV)</button></div>';
        } else if (S.view === 'ledger') {
            h += '<h3 class="l-title">Order timeline</h3>' + ledgerHTML(ledgerRows());
        } else {
            h += shown.length ? ganttHTML(shown, t) : '<div class="empty-state"><p>No orders match this filter.</p></div>';
        }

        const focusId = document.activeElement && ['o-search', 'o-lsearch'].includes(document.activeElement.id) ? document.activeElement.id : null;
        const prevScroll = document.getElementById('g-scroll');
        const left = prevScroll ? prevScroll.scrollLeft : null;
        container.innerHTML = h;
        if (focusId) { const el = document.getElementById(focusId); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }
        const sc = document.getElementById('g-scroll');
        if (sc) sc.scrollLeft = left != null ? left : Math.max(0, Number(sc.dataset.today) - sc.clientWidth / 2);
    }

    document.addEventListener('click', ev => {
        const el = ev.target.closest('[data-vact]');
        if (!el) return;
        const a = el.dataset.vact;
        if (a === 'view') { S.view = el.dataset.v; const keepLeft = null; render(); return; }
        if (a === 'filter') { S.filter = el.dataset.f; render(); return; }
        if (a === 'table') { S.table = el.dataset.t; render(); return; }
        if (a === 'range') { S.range = el.dataset.r; S.range && render(); const sc = document.getElementById('g-scroll'); if (sc) sc.scrollLeft = Math.max(0, Number(sc.dataset.today) - sc.clientWidth / 2); return; }
        if (a === 'items-toggle') { S.showItems = !S.showItems; render(); return; }
        if (a === 'zoom') { const i = DAY_W.indexOf(S.dayW), n = Math.max(0, Math.min(DAY_W.length - 1, i + Number(el.dataset.z))); S.dayW = DAY_W[n]; render(); return; }
        if (a === 'lmore') { S.lmore = !S.lmore; render(); return; }
        if (a === 'lclear') { S.lclient = ''; S.lorder = ''; S.lfrom = ''; S.lto = ''; render(); return; }
        if (a === 'ltype') { S.ltype = el.dataset.t; render(); return; }
        if (a === 'lrev') { S.lrev = !S.lrev; render(); return; }
        if (a === 'l-csv') { exportLedgerCSV(); return; }
        if (a === 't-csv') exportTable();
        else if (a === 'g-csv') exportGanttCSV();
        else if (a === 'g-svg') exportGanttSVG();
        else if (a === 'g-png') exportGanttPNG();
    });
    document.addEventListener('input', ev => {
        if (ev.target.id === 'o-search') { S.query = ev.target.value; render(); }
        else if (ev.target.id === 'o-lsearch') { S.lq = ev.target.value; render(); }
    });
    document.addEventListener('change', ev => {
        const t = ev.target;
        if (t.dataset && t.dataset.vsel === 'lclient') { S.lclient = t.value; S.lorder = ''; render(); }
        else if (t.dataset && t.dataset.vsel === 'lorder') { S.lorder = t.value; render(); }
        else if (t.id === 'o-lfrom') { S.lfrom = t.value; render(); }
        else if (t.id === 'o-lto') { S.lto = t.value; render(); }
    });

    window.OrdersViews = { render: render, state: S, tableModel: tableModel, ganttRows: ganttRows, buildSVG: buildSVG, ledgerRows: ledgerRows };
})();
