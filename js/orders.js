// ============================================
// ORDERS MODULE (v2)
//
// Two linked objects:
//   ORDER      the agreement between the workshop and the client:
//              client, dates, payments, delivery, status, shared costs.
//   ORDER ITEM what is being made (stored in its own table "orderItems"):
//              description, measurements, materials & other costs,
//              daily progress, aggregate production cost.
//
// Money movements are mirrored into the Timeline as linked events
// (sourceKey "order:<id>:<key>") so Net Position, Dashboard and Advisor
// stay correct and nothing is counted twice.
//
// The list screens (cards, tables, Gantt chart) live in orders-views.js.
// ============================================
(function () {
    'use strict';

    // ---------- constants ----------
    const STAGES = [
        { key: 'registered', label: 'Registered', icon: '📝' },
        { key: 'deposit',    label: 'Deposit',    icon: '💵' },
        { key: 'materials',  label: 'Materials',  icon: '🪵' },
        { key: 'production', label: 'Making',     icon: '🔨' },
        { key: 'ready',      label: 'Ready',      icon: '✅' },
        { key: 'delivered',  label: 'Delivered',  icon: '🚚' }
    ];
    const STATUS_LABEL = { active: 'Active', postponed: 'Postponed', cancelled: 'Cancelled', terminated: 'Terminated', delivered: 'Delivered' };
    const COST_LABEL = { material: 'Materials', labour: 'Labour', transport: 'Transport', other: 'Other' };
    const METHOD_LABEL = { cash: 'Cash', mpesa: 'M-Pesa', bank: 'Bank', other: 'Other' };
    const ITEM_STATUS = { waiting: 'Not started', making: 'Making', done: 'Done' };
    const MEAS_UNITS = ['cm', 'm', 'in', 'ft'];
    const MAT_UNITS = ['pc', 'm', 'ft', 'kg', 'litre', 'sheet', 'bag', 'set'];

    // ---------- small helpers ----------
    const esc = s => escapeHtml(s == null ? '' : String(s));
    const money = n => formatCurrency(n || 0);
    const genId = () => (typeof generateId === 'function' ? generateId() : Date.now() + '_' + Math.random().toString(36).slice(2, 8));
    const num = v => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };
    const fallbackId = () => Date.now() * 1000 + Math.floor(Math.random() * 1000);

    // Local (not UTC) calendar date - correct for Kenya after midnight
    function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
    function localToday() { return ymd(new Date()); }
    function parseDay(s) { return new Date(s + 'T00:00:00'); }
    function shiftDay(s, n) { const d = parseDay(s); d.setDate(d.getDate() + n); return ymd(d); }
    function daysBetween(a, b) { return Math.round((parseDay(b) - parseDay(a)) / 86400000); }
    function dateOf(iso) { try { return iso ? ymd(new Date(iso)) : ''; } catch (e) { return ''; } }
    function shortDate(s) {
        try { return parseDay(s).toLocaleDateString('en-KE', { day: 'numeric', month: 'short' }); }
        catch (e) { return s; }
    }
    // An entry is "late" when its date is earlier than the day it was recorded
    const isLate = e => !!(e && e.loggedOn && e.date < e.loggedOn);

    function userId() { return (typeof Auth !== 'undefined' && Auth.isLoggedIn()) ? Auth.getUserFilter() : 'dev_user'; }
    function originDate() { const v = AppState.currentVenture; return v ? v.originDate : '1970-01-01'; }
    function orders() { if (!AppState.orders) AppState.orders = []; return AppState.orders; }
    function allItems() { if (!AppState.orderItems) AppState.orderItems = []; return AppState.orderItems; }
    function getOrder(id) { return orders().find(o => o.id === id); }
    function getItem(id) { return allItems().find(i => i.id === id); }
    function itemsOf(o) {
        return allItems().filter(i => i.orderId === o.id)
            .sort((a, b) => (a.pos || 0) - (b.pos || 0) || (a.id < b.id ? -1 : 1));
    }
    function toast(msg, type) { if (typeof showToast === 'function') showToast(msg, type || 'success'); }

    // ============================================
    // CORE: pure calculations (no DOM)
    // ============================================
    const Core = {
        // ----- item level -----
        line(i) { return num(i.qty) * num(i.unitPrice); },
        itemProduced(i) { return (i.progress || []).reduce((s, p) => s + num(p.units), 0); },
        itemPercent(i) { const q = num(i.qty); return q > 0 ? Math.min(100, Math.round(Core.itemProduced(i) / q * 100)) : 0; },
        itemStatus(i) {
            const made = Core.itemProduced(i), q = num(i.qty);
            if (q > 0 && made >= q) return 'done';
            return made > 0 ? 'making' : 'waiting';
        },
        // Aggregate production cost of one item, split by type
        itemCosts(i) {
            const by = { material: 0, labour: 0, transport: 0, other: 0, total: 0 };
            (i.costs || []).forEach(c => {
                const k = (c.category in by && c.category !== 'total') ? c.category : 'other';
                by[k] += num(c.amount); by.total += num(c.amount);
            });
            return by;
        },
        unitCost(i) { const q = num(i.qty); return q > 0 ? Core.itemCosts(i).total / q : 0; },
        firstProgressDate(i) { return (i.progress || []).reduce((m, p) => (!m || p.date < m ? p.date : m), ''); },
        lastItemProgressDate(i) { return (i.progress || []).reduce((m, p) => (p.date > m ? p.date : m), ''); },

        // ----- order level -----
        items(o) { return itemsOf(o); },
        subtotal(o) { return itemsOf(o).reduce((s, i) => s + Core.line(i), 0); },
        total(o) { return Math.max(0, Core.subtotal(o) - num(o.discount)); },
        units(o) { return itemsOf(o).reduce((s, i) => s + num(i.qty), 0); },
        produced(o) { return itemsOf(o).reduce((s, i) => s + Math.min(Core.itemProduced(i), num(i.qty)), 0); },
        percent(o) { const u = Core.units(o); return u > 0 ? Math.min(100, Math.round(Core.produced(o) / u * 100)) : 0; },
        allDone(o) { const it = itemsOf(o); return it.length > 0 && it.every(i => Core.itemStatus(i) === 'done'); },
        paid(o) { return (o.payments || []).reduce((s, p) => s + num(p.amount), 0); },
        refunded(o) { return o.refund ? num(o.refund.amount) : 0; },
        netPaid(o) { return Core.paid(o) - Core.refunded(o); },
        // What the client still owes. Nothing is owed on cancelled/terminated orders.
        outstanding(o) {
            if (o.status === 'cancelled' || o.status === 'terminated') return 0;
            return Math.max(0, Core.total(o) - Core.netPaid(o));
        },
        // Order cost = every item's production cost + costs shared by the whole order
        costs(o) {
            const by = { material: 0, labour: 0, transport: 0, other: 0, total: 0, shared: 0, items: 0 };
            (o.costs || []).forEach(c => {
                const k = (c.category in by && !['total', 'shared', 'items'].includes(c.category)) ? c.category : 'other';
                by[k] += num(c.amount); by.total += num(c.amount); by.shared += num(c.amount);
            });
            itemsOf(o).forEach(i => {
                const ic = Core.itemCosts(i);
                ['material', 'labour', 'transport', 'other'].forEach(k => { by[k] += ic[k]; });
                by.total += ic.total; by.items += ic.total;
            });
            return by;
        },
        stageIndex(k) { return STAGES.findIndex(s => s.key === k); },
        isComplete(o) { return o.status === 'delivered' && Core.outstanding(o) <= 0; },
        isOpen(o) { return o.status === 'active' || o.status === 'postponed'; },
        isOverdue(o, t) { return o.status === 'active' && !!o.dueDate && o.dueDate < t; },
        isClosed(o) { return o.status === 'cancelled' || o.status === 'terminated' || Core.isComplete(o); },
        lastProgressDate(o) { return itemsOf(o).reduce((m, i) => { const d = Core.lastItemProgressDate(i); return d > m ? d : m; }, ''); }
    };

    function stateOf(o, t) {
        if (Core.isComplete(o)) return { label: 'Complete', cls: 'complete' };
        if (o.status === 'delivered') return { label: 'Awaiting payment', cls: 'owing' };
        if (Core.isOverdue(o, t)) return { label: 'Overdue', cls: 'overdue' };
        return { label: STATUS_LABEL[o.status] || o.status, cls: o.status };
    }
    function itemsSummary(o) {
        const it = itemsOf(o);
        if (!it.length) return '—';
        const s = it[0].qty + ' × ' + it[0].name;
        return it.length > 1 ? s + ' +' + (it.length - 1) + ' more' : s;
    }
    function measurementsText(i) {
        const m = i.measurements || {};
        const dims = [m.l, m.w, m.h].filter(v => num(v) > 0).map(num);
        const s = dims.length ? dims.join(' × ') + ' ' + (m.unit || 'cm') : '';
        return [s, m.note].filter(Boolean).join(' · ');
    }

    // ============================================
    // PERSISTENCE
    // ============================================
    async function saveOrder(o) {
        try { await window.db.put('orders', o); }
        catch (e) { console.warn('DB put (orders) failed, memory only:', e); }
    }
    async function saveItem(it) {
        try { await window.db.put('orderItems', it); }
        catch (e) { console.warn('DB put (orderItems) failed, memory only:', e); }
    }
    async function addItemRec(it) {
        try { it.id = await window.db.add('orderItems', it); }
        catch (e) { console.warn('DB add (orderItems) failed, memory only:', e); it.id = fallbackId(); }
        allItems().push(it);
        return it;
    }
    async function removeItemRec(it) {
        try { await window.db.delete('orderItems', it.id); } catch (e) { console.warn('DB delete (orderItems) failed:', e); }
        AppState.orderItems = allItems().filter(x => x.id !== it.id);
    }
    function nextOrderNo() {
        let max = 0;
        orders().forEach(o => { const m = /(\d+)$/.exec(o.orderNo || ''); if (m) max = Math.max(max, parseInt(m[1], 10)); });
        return 'ORD-' + String(max + 1).padStart(3, '0');
    }
    function makeItem(o, d, pos) {
        return {
            orderId: o.id, ventureId: o.ventureId, userId: o.userId, pos: pos, addedDate: d.addedDate || o.orderDate,
            name: d.name, description: d.description || '', qty: d.qty, unitPrice: d.unitPrice,
            measurements: d.measurements || {}, plannedStart: d.plannedStart || '', plannedEnd: d.plannedEnd || '',
            costs: [], progress: [], createdAt: new Date().toISOString()
        };
    }

    // ============================================
    // MIGRATION: v1 orders kept items inside the order
    // ============================================
    let migrating = false;
    async function migrateLegacy() {
        if (migrating) return false;
        const legacy = orders().filter(o => Array.isArray(o.items));
        if (!legacy.length) return false;
        migrating = true;
        try {
            for (const o of legacy) {
                const lines = o.items;
                const created = [];
                for (const li of lines) {
                    created.push(await addItemRec(makeItem(o, {
                        name: li.name, description: li.spec || '', qty: num(li.qty), unitPrice: num(li.unitPrice)
                    }, created.length)));
                }
                const first = created[0];
                const toCost = c => ({ id: c.id, date: c.date, category: c.category || 'other', name: c.name || c.item || '', qty: 1, unit: 'pc', unitCost: num(c.amount), amount: num(c.amount), supplier: c.supplier || '', loggedOn: c.loggedOn });
                if (first) {
                    first.progress = (o.progress || []).map(p => Object.assign({}, p));   // multi-item orders: logs go to the first item
                    if (created.length === 1) { first.costs = (o.costs || []).map(toCost); o.costs = []; }   // single item: costs belong to it
                    await saveItem(first);
                }
                o.costs = (o.costs || []).map(toCost);   // shared costs on multi-item orders
                delete o.items; delete o.progress;
                await saveOrder(o);
            }
            return true;
        } finally { migrating = false; }
    }

    // ============================================
    // TIMELINE SYNC
    // ============================================
    function payLabels(o) {
        const total = Core.total(o);
        const sorted = (o.payments || []).map((p, i) => ({ p, i }))
            .sort((a, b) => a.p.date === b.p.date ? a.i - b.i : (a.p.date < b.p.date ? -1 : 1));
        let cum = 0;
        const m = {};
        sorted.forEach((x, idx) => {
            cum += num(x.p.amount);
            const full = total > 0 && cum >= total;
            m[x.p.id] = full ? (idx === 0 ? 'Full payment' : 'Final payment') : (idx === 0 ? 'Deposit' : 'Payment');
        });
        return m;
    }

    function eventSpecs(o) {
        const m = {};
        const no = o.orderNo, cl = o.clientName;
        m.reg = {
            date: o.orderDate, type: 'support', category: 'market_validation', amount: 0,
            description: '📋 ' + no + ' registered: ' + cl + ' — ' + itemsSummary(o) + ' (' + money(Core.total(o)) + ')'
        };
        const labels = payLabels(o);
        (o.payments || []).forEach(p => {
            m['pay:' + p.id] = {
                date: p.date, type: 'support', category: 'order_payment', amount: num(p.amount),
                description: '💵 ' + no + ' ' + labels[p.id].toLowerCase() + ' from ' + cl +
                    ' (' + (METHOD_LABEL[p.method] || 'Cash') + (p.ref ? ' ' + p.ref : '') + ')'
            };
        });
        const costRows = [];
        (o.costs || []).forEach(c => costRows.push({ c: c, item: null }));
        itemsOf(o).forEach(i => (i.costs || []).forEach(c => costRows.push({ c: c, item: i })));
        costRows.forEach(x => {
            m['cost:' + x.c.id] = {
                date: x.c.date, type: 'friction', category: 'expense', amount: num(x.c.amount),
                description: '🪵 ' + no + ' ' + (COST_LABEL[x.c.category] || 'Cost').toLowerCase() + (x.item ? ' (' + x.item.name + ')' : '') +
                    ': ' + (x.c.name || x.c.item || '') + (x.c.supplier ? ' — ' + x.c.supplier : '')
            };
        });
        if (o.readyDate && Core.stageIndex(o.stage) >= Core.stageIndex('ready')) {
            m.ready = { date: o.readyDate, type: 'support', category: 'production_completion', amount: 0, description: '✅ ' + no + ' ready: ' + itemsSummary(o) };
        }
        if (o.delivered) {
            m.deliver = { date: o.delivered.date, type: 'support', category: 'sale', amount: 0, description: '🚚 ' + no + ' delivered to ' + cl + ' — order value ' + money(Core.total(o)) };
        }
        if (o.closed) {
            m.close = { date: o.closed.date, type: 'friction', category: 'order_cancelled', amount: 0, description: '❌ ' + no + (o.status === 'terminated' ? ' terminated' : ' cancelled') + ' (' + cl + '): ' + o.closed.reason };
        }
        if (o.refund) {
            m.refund = { date: o.refund.date, type: 'friction', category: 'order_refund', amount: num(o.refund.amount), description: '↩️ ' + no + ' refund to ' + cl };
        }
        if (o.status === 'postponed' && o.postponed) {
            m.postpone = { date: o.postponed.date, type: 'friction', category: 'delay', amount: 0, description: '⏸ ' + no + ' postponed until ' + o.postponed.resumeDate + ': ' + o.postponed.reason };
        }
        return m;
    }

    async function removeEvent(ev) {
        try { await window.db.delete('events', ev.id); } catch (e) { console.warn('DB delete (event) failed:', e); }
        const i = AppState.events.indexOf(ev);
        if (i > -1) AppState.events.splice(i, 1);
    }

    async function syncAll(o) {
        const specs = eventSpecs(o);
        const prefix = 'order:' + o.id + ':';
        const today = localToday();
        for (const ev of AppState.events.filter(e => e.orderId === o.id)) {
            const key = ev.sourceKey ? ev.sourceKey.slice(prefix.length) : null;
            if (!key || !(key in specs)) await removeEvent(ev);
        }
        for (const key of Object.keys(specs)) {
            const s = specs[key];
            const rec = {
                date: s.date, type: s.type, category: s.category, amount: s.amount,
                description: s.description, ventureId: o.ventureId, userId: o.userId,
                lateEntry: s.date < today, orderId: o.id, sourceKey: prefix + key
            };
            const ev = AppState.events.find(e => e.sourceKey === rec.sourceKey);
            if (ev) {
                if (['date', 'type', 'category', 'amount', 'description'].some(k => ev[k] !== rec[k])) {
                    Object.assign(ev, rec);
                    try { await window.db.put('events', ev); } catch (e) { console.warn('DB put (event) failed:', e); }
                }
            } else {
                try { rec.id = await window.db.add('events', rec); }
                catch (e) { console.warn('DB add (event) failed, memory only:', e); rec.id = fallbackId(); }
                AppState.events.push(rec);
            }
        }
        AppState.events.sort((a, b) => new Date(a.date) - new Date(b.date));
    }

    // ============================================
    // ORDER TIMELINE (the books)
    // One row per event. Each order starts OPEN and ends CLOSED
    // (completed, cancelled or terminated).
    //   Client account     = what the client has paid so far (rises to the full order value)
    //   Contractor account = what the client still owes the workshop
    //                        (starts at the order value, falls with every payment)
    //   Production cost    = running total of what the workshop has spent on the order
    // ============================================
    const round2 = n => Math.round(n * 100) / 100;

    function ledger(o) {
        const items = itemsOf(o), labels = payLabels(o), rows = [];
        const names = items.map(i => i.name);
        const namesTxt = names.length ? names[0] + (names.length > 1 ? ' +' + (names.length - 1) + ' more' : '') : '—';
        const add = r => rows.push(Object.assign({
            orderId: o.id, orderNo: o.orderNo, client: o.clientName, amount: null, kind: 'info', details: '',
            itemName: namesTxt, itemId: null, qty: Core.units(o), each: null, late: false, seq: 0
        }, r));
        const sd = d => (d < o.orderDate ? o.orderDate : d);
        const opening = items.filter(i => (i.addedDate || o.orderDate) <= o.orderDate);
        const openTotal = Math.max(0, opening.reduce((s, i) => s + Core.line(i), 0) - num(o.discount));

        opening.forEach((i, k) => add({
            date: o.orderDate, w: 0, seq: k, type: 'open', label: 'Order opened', itemName: i.name, itemId: i.id,
            qty: num(i.qty), each: num(i.unitPrice), amount: Core.line(i), kind: 'value',
            details: (k === 0 && num(o.discount) > 0 ? 'Discount −' + money(o.discount) + ' applied. ' : '') + (i.description || '')
        }));
        if (!opening.length) add({ date: o.orderDate, w: 0, seq: 0, type: 'open', label: 'Order opened', kind: 'value', amount: 0 });
        items.filter(i => (i.addedDate || o.orderDate) > o.orderDate).forEach((i, k) => add({
            date: i.addedDate, w: 1, seq: k, type: 'item', label: 'Item added', itemName: i.name, itemId: i.id,
            qty: num(i.qty), each: num(i.unitPrice), amount: Core.line(i), kind: 'value', details: i.description || ''
        }));
        (o.payments || []).forEach((p, k) => add({
            date: p.date, w: 2, seq: k, type: 'payment', label: labels[p.id] + ' received', kind: 'in', amount: num(p.amount),
            details: [METHOD_LABEL[p.method] || 'Cash', p.ref, p.note].filter(Boolean).join(' · '), late: isLate(p)
        }));
        const costRow = (c, item, k) => add({
            date: c.date, w: 3, seq: k, type: 'cost', kind: 'out', amount: num(c.amount), late: isLate(c),
            label: ({ material: 'Material bought', labour: 'Labour', transport: 'Transport' })[c.category] || 'Other cost',
            itemName: item ? item.name : 'Whole order', itemId: item ? item.id : null,
            qty: item ? num(item.qty) : null, each: item ? num(item.unitPrice) : null,
            details: [c.name || c.item, (c.category === 'material' && c.qty != null ? c.qty + ' ' + (c.unit || '') + ' @ ' + money(c.unitCost) : ''), c.supplier].filter(Boolean).join(' · ')
        });
        (o.costs || []).forEach((c, k) => costRow(c, null, k));
        items.forEach((i, ii) => (i.costs || []).forEach((c, k) => costRow(c, i, 1000 + ii * 1000 + k)));
        items.forEach((i, ii) => (i.progress || []).forEach((p, k) => add({
            date: p.date, w: 4, seq: ii * 1000 + k, type: 'progress', label: 'Progress', itemName: i.name, itemId: i.id,
            qty: num(i.qty), each: num(i.unitPrice), late: isLate(p), _p: p, _qty: num(i.qty)
        })));
        if (o.readyDate && Core.stageIndex(o.stage) >= Core.stageIndex('ready')) add({ date: o.readyDate, w: 5, type: 'ready', label: 'Ready for delivery', details: itemsSummary(o) });
        (o.statusHistory || []).forEach((h, idx) => {
            const w = 6 + idx * 0.01;
            if (h.status === 'cancelled' || h.status === 'terminated') {
                add({ date: h.date, w: w, type: 'close', label: (h.status === 'terminated' ? 'Terminated' : 'Cancelled') + ': balance written off', details: h.text, _close: h.status });
                if (o.refund && o.closed && o.status === h.status && h.date === o.closed.date) {
                    add({ date: o.refund.date, w: w + 0.005, type: 'refund', label: 'Refund to client', kind: 'out', amount: num(o.refund.amount) });
                }
            } else {
                add({ date: h.date, w: w, type: 'status', details: h.text, _st: h.status, _text: h.text,
                    label: h.status === 'delivered' ? 'Delivered' : h.status === 'postponed' ? 'Postponed' : String(h.text || 'Update').split(':')[0] });
            }
        });
        if (Core.isComplete(o) && o.completedDate) add({ date: o.completedDate, w: 10, type: 'complete', label: 'Order completed: accounts balanced' });

        rows.forEach(r => { r.sortDate = sd(r.date); });
        rows.sort((a, b) => a.sortDate < b.sortDate ? -1 : a.sortDate > b.sortDate ? 1 : (a.w - b.w) || (a.seq - b.seq));

        let value = 0, paid = 0, cost = 0, closedOut = false, openSet = false, status = 'Open';
        const made = {};
        rows.forEach(r => {
            if (r.type === 'open') { if (!openSet) { value = openTotal; openSet = true; } }
            else if (r.type === 'item') value += r.amount;
            else if (r.type === 'payment') paid += r.amount;
            else if (r.type === 'cost') cost += r.amount;
            else if (r.type === 'refund') paid -= r.amount;
            else if (r.type === 'progress') {
                const u = num(r._p.units);
                made[r.itemId] = (made[r.itemId] || 0) + u;
                r.details = (u ? '+' + u + ' made' : 'No units') + (u ? ' · ' + made[r.itemId] + ' of ' + r._qty + ' (' + Math.min(100, Math.round(made[r.itemId] / (r._qty || 1) * 100)) + '%)' : '') +
                    (num(r._p.hours) ? ' · ' + r._p.hours + 'h' : '') + (r._p.note ? ' · ' + r._p.note : '');
            }
            else if (r.type === 'close') {
                r.amount = Math.max(0, round2(value - paid)); r.kind = 'value'; closedOut = true;
                status = 'Closed · ' + (r._close === 'terminated' ? 'Terminated' : 'Cancelled');
            }
            else if (r.type === 'status') {
                if (r._st === 'delivered') status = 'Delivered';
                else if (r._st === 'postponed') status = 'Postponed';
                else { status = 'Open'; if (r._text === 'Reopened') closedOut = false; }
            }
            else if (r.type === 'complete') { status = 'Closed · Completed'; r.details = 'Client paid ' + money(paid) + ' of ' + money(value) + '. Nothing is owed.'; }
            r.clientAcct = round2(paid);
            r.contractorAcct = closedOut ? 0 : round2(value - paid);
            r.costToDate = round2(cost);
            r.status = status;
        });
        return rows;
    }

    // All orders' events in one book, oldest first
    function ledgerAll(list) {
        let all = [];
        (list || orders()).forEach(o => { all = all.concat(ledger(o)); });
        return all.sort((a, b) => a.sortDate < b.sortDate ? -1 : a.sortDate > b.sortDate ? 1 :
            (a.orderNo < b.orderNo ? -1 : a.orderNo > b.orderNo ? 1 : (a.w - b.w) || (a.seq - b.seq)));
    }
    function ledgerAmount(r) {
        if (r.amount == null) return { t: '—', c: '' };
        if (r.kind === 'in') return { t: '+ ' + money(r.amount), c: 'support' };
        if (r.kind === 'out') return { t: '− ' + money(r.amount), c: 'friction' };
        return { t: money(r.amount), c: '' };
    }

    // ============================================
    // WORKFLOW RULES
    // ============================================
    // Move forward automatically when real work is recorded. Never moves back.
    function advanceTo(o, key, date) {
        if (!Core.isOpen(o)) return;
        if (Core.stageIndex(key) <= Core.stageIndex(o.stage)) return;
        o.stage = key;
        (o.stageHistory = o.stageHistory || []).push({ stage: key, date: date, auto: true });
        if (key === 'ready') o.readyDate = date;
    }
    function advanceFromProgress(o, date) {
        if (Core.allDone(o)) advanceTo(o, 'ready', date);
        else if (Core.produced(o) > 0) advanceTo(o, 'production', date);
    }

    // Complete = delivered AND paid in full. Returns true if it just became complete.
    function updateCompletion(o) {
        const was = !!o.completedDate;
        if (Core.isComplete(o)) {
            const lastPay = (o.payments || []).reduce((m, p) => (p.date > m ? p.date : m), '');
            const dd = o.delivered ? o.delivered.date : '';
            o.completedDate = lastPay > dd ? lastPay : dd;
            return !was;
        }
        o.completedDate = null;
        return false;
    }
    function stampStatus(o, date, text, status) {
        (o.statusHistory = o.statusHistory || []).push({ date: date, status: status || o.status, text: text });
    }

    // Save everything that changed, sync the timeline, refresh the screens
    async function commit(o, opts) {
        opts = opts || {};
        for (const it of (opts.items || [])) await saveItem(it);
        const justDone = updateCompletion(o);
        await syncAll(o);
        await saveOrder(o);
        refresh();
        if (justDone) toast('🎉 ' + o.orderNo + ' complete: delivered and paid in full', 'success');
        else if (opts.msg) toast(opts.msg, 'success');
    }

    // ============================================
    // ENGINE (dashboard card, advisor rules, shared API)
    // ============================================
    const OrdersEngine = {
        Core: Core, STAGES: STAGES, STATUS_LABEL: STATUS_LABEL, ITEM_STATUS: ITEM_STATUS,
        eventSpecs: eventSpecs, syncAll: syncAll, localToday: localToday, payLabels: payLabels,
        orders: orders, itemsOf: itemsOf, stateOf: stateOf, itemsSummary: itemsSummary, measurementsText: measurementsText,
        total: Core.total,
        util: { esc: esc, money: money, num: num, ymd: ymd, shiftDay: shiftDay, daysBetween: daysBetween, shortDate: shortDate, parseDay: parseDay, localToday: localToday, toast: toast },
        migrateLegacy: migrateLegacy, ledger: ledger, ledgerAll: ledgerAll, ledgerAmount: ledgerAmount,

        getSummary() {
            const t = localToday(), list = orders();
            const active = list.filter(o => o.status === 'active');
            const delivered = list.filter(o => o.status === 'delivered');
            return {
                active: active.length,
                activeValue: active.reduce((s, o) => s + Core.total(o), 0),
                overdue: active.filter(o => Core.isOverdue(o, t)).length,
                inProduction: active.filter(o => o.stage === 'production').length,
                ready: active.filter(o => o.stage === 'ready').length,
                postponed: list.filter(o => o.status === 'postponed').length,
                toCollect: delivered.reduce((s, o) => s + Core.outstanding(o), 0),
                openBalance: list.filter(Core.isOpen).reduce((s, o) => s + Core.outstanding(o), 0),
                complete: list.filter(Core.isComplete).length
            };
        },

        renderDashboardCard() {
            const s = this.getSummary();
            const row = (l, v, c) => '<div class="signal-row"><span class="signal-label">' + l + '</span><span class="signal-value ' + c + '">' + v + '</span></div>';
            return '<div class="dashboard-section"><h3>🧾 Orders</h3>' +
                row('Active orders', s.active + ' (' + money(s.activeValue) + ')', 'support') +
                row('Being made', s.inProduction, '') +
                row('Ready for delivery', s.ready, '') +
                row('Overdue', s.overdue, s.overdue ? 'friction' : '') +
                row('Balances on open orders', money(s.openBalance), '') +
                row('Delivered, still to collect', money(s.toCollect), s.toCollect ? 'friction' : 'support') +
                row('Completed', s.complete, 'support') + '</div>';
        },

        // Advice in the same shape Advisor.getRecommendations() uses
        getAdvice() {
            const t = localToday(), out = [];
            orders().forEach(o => {
                const who = o.orderNo + ' (' + o.clientName + ')';
                const stageLbl = (STAGES[Core.stageIndex(o.stage)] || {}).label || o.stage;
                if (o.status === 'active') {
                    if (Core.isOverdue(o, t)) {
                        const d = daysBetween(o.dueDate, t);
                        out.push({ priority: '🔥 Urgent', severity: 'high', source: 'orders',
                            title: '⏰ ' + o.orderNo + ' overdue by ' + d + ' day' + (d === 1 ? '' : 's'),
                            action: 'Tell ' + o.clientName + ' the new delivery date, or finish and deliver.',
                            detail: who + ' was due ' + formatDate(o.dueDate) + '. Stage: ' + stageLbl + ', ' + Core.percent(o) + '% made.' });
                    } else if (o.dueDate && Core.percent(o) < 100) {
                        const left = daysBetween(t, o.dueDate);
                        if (left <= 2) {
                            out.push({ priority: '⚡ Important', severity: 'medium', source: 'orders',
                                title: '📅 ' + o.orderNo + ' due ' + (left <= 0 ? 'today' : 'in ' + left + ' day' + (left === 1 ? '' : 's')),
                                action: 'Only ' + Core.percent(o) + '% made. Focus on this order or agree a new date.',
                                detail: who + ': ' + Core.produced(o) + ' of ' + Core.units(o) + ' units done.' });
                        }
                    }
                    if (o.stage === 'production') {
                        const last = Core.lastProgressDate(o) || o.orderDate;
                        const idle = daysBetween(last, t);
                        if (idle >= 3) {
                            out.push({ priority: '⚡ Important', severity: 'medium', source: 'orders',
                                title: '🔨 ' + o.orderNo + ': no progress logged for ' + idle + ' days',
                                action: 'Log what was made, or note the delay.', detail: who + ' is in production.' });
                        }
                    }
                    if (o.stage === 'registered' && !(o.payments || []).length && daysBetween(o.orderDate, t) >= 3) {
                        out.push({ priority: '⚡ Important', severity: 'medium', source: 'orders',
                            title: '💵 ' + o.orderNo + ': no deposit yet',
                            action: 'Follow up with ' + o.clientName + ' before buying materials.',
                            detail: 'Registered ' + formatDate(o.orderDate) + '. Order value ' + money(Core.total(o)) + '.' });
                    }
                    const total = Core.total(o), cost = Core.costs(o).total;
                    if (total > 0 && cost > total * 0.8) {
                        out.push({ priority: '⚡ Important', severity: 'medium', source: 'orders',
                            title: '📉 ' + o.orderNo + ': thin margin',
                            action: 'Costs are ' + Math.round(cost / total * 100) + '% of the order value. Watch further spending.',
                            detail: who + ': costs ' + money(cost) + ' against ' + money(total) + '.' });
                    }
                }
                if (o.status === 'postponed' && o.postponed && o.postponed.resumeDate <= t) {
                    out.push({ priority: '⚡ Important', severity: 'medium', source: 'orders',
                        title: '▶ ' + o.orderNo + ' is due to resume',
                        action: 'Contact ' + o.clientName + ' and resume the order.', detail: 'Postponed until ' + formatDate(o.postponed.resumeDate) + '.' });
                }
                if (o.status === 'delivered' && Core.outstanding(o) > 0) {
                    const d = o.delivered ? daysBetween(o.delivered.date, t) : 0;
                    out.push({ priority: d >= 7 ? '🔥 Urgent' : '⚡ Important', severity: d >= 7 ? 'high' : 'medium', source: 'orders',
                        title: '💰 Collect ' + money(Core.outstanding(o)) + ' from ' + o.clientName,
                        action: o.orderNo + ' was delivered ' + d + ' day' + (d === 1 ? '' : 's') + ' ago and is not paid in full.',
                        detail: 'Order value ' + money(Core.total(o)) + ', received ' + money(Core.netPaid(o)) + '.' });
                }
            });
            return out;
        }
    };

    // ============================================
    // UI STATE + MODAL PLUMBING
    // ============================================
    const ui = { detailId: null, itemId: null, formEditId: null, entry: null, action: null, ready: false, migrated: false };

    function isVisible(id) { const el = document.getElementById(id); return !!(el && el.classList.contains('visible')); }
    function openModal(id) { const el = document.getElementById(id); if (el) el.classList.add('visible'); }
    function closeModal(id) { const el = document.getElementById(id); if (el) el.classList.remove('visible'); }
    function body(id) { return document.querySelector('#' + id + ' .modal-content'); }
    function val(id) { const el = document.getElementById(id); return el ? el.value : ''; }

    function mount() {
        if (document.getElementById('o-modals')) return;
        const wrap = document.createElement('div');
        wrap.id = 'o-modals';
        wrap.innerHTML = ['order-detail-modal', 'order-form-modal', 'order-item-modal', 'order-entry-modal', 'order-action-modal']
            .map(id => '<div id="' + id + '" class="modal o-modal"><div class="modal-overlay" data-oclose></div><div class="modal-content"></div></div>').join('');
        document.body.appendChild(wrap);
    }

    function refresh() {
        renderOrders();
        if (typeof renderDashboard === 'function') renderDashboard();
        if (typeof renderReports === 'function') renderReports();
        if (typeof updateStatusBar === 'function') updateStatusBar();
        if (typeof updateAdvisorBadge === 'function') updateAdvisorBadge();
        const tl = document.getElementById('view-timeline');
        if (tl && tl.classList.contains('active') && typeof renderTimeline === 'function') renderTimeline();
        if (ui.detailId != null && isVisible('order-detail-modal')) renderDetail();
        if (ui.itemId != null && isVisible('order-item-modal')) renderItemModal();
    }

    function renderOrders() {
        const container = document.getElementById('orders-container');
        if (!container) return;
        mount();
        installHandlers();
        if (!ui.migrated) {
            ui.migrated = true;
            migrateLegacy().then(changed => { if (changed) refresh(); }).catch(e => console.warn('Order migration failed:', e));
        }
        if (window.OrdersViews) window.OrdersViews.render();
    }

    // ============================================
    // ORDER DETAIL
    // ============================================
    function secPipeline(o) {
        const si = Core.stageIndex(o.stage);
        const stamp = key => { const h = (o.stageHistory || []).filter(x => x.stage === key && !x.back).pop(); return h ? shortDate(h.date) : ''; };
        return '<div class="o-pipe">' + STAGES.map((s, i) => {
            const can = o.status === 'active' && s.key !== 'delivered';
            return '<button type="button" class="o-pipe-step ' + (i < si || o.stage === 'delivered' ? 'done' : i === si ? 'cur' : '') + '" ' +
                (can ? 'data-oact="setstage" data-stage="' + s.key + '"' : 'disabled') + '>' +
                '<span class="o-pipe-dot">' + s.icon + '</span><span class="o-pipe-lbl">' + s.label + '</span>' +
                '<span class="o-pipe-date">' + stamp(s.key) + '</span></button>';
        }).join('') + '</div>';
    }

    function secActions(o) {
        const b = (act, label, cls) => '<button type="button" class="o-btn ' + (cls || '') + '" data-oact="' + act + '">' + label + '</button>';
        let main = '', more = '';
        if (o.status === 'active') {
            const k = o.stage;
            if (k === 'registered') main = b('pay', '＋ Record deposit', 'primary');
            else if (k === 'deposit') main = b('mat', '＋ Log materials', 'primary');
            else if (k === 'materials') main = b('prog', '＋ Log progress', 'primary');
            else if (k === 'production') main = b('prog', '＋ Log progress', 'primary') + b('ready', 'Mark ready');
            else if (k === 'ready') main = b('deliver', '🚚 Deliver', 'primary');
            more = (k !== 'ready' ? b('deliver', 'Deliver now') : '') + b('postpone', '⏸ Postpone') + b('cancel', 'Cancel', 'warn') + b('terminate', 'Terminate', 'danger');
        } else if (o.status === 'postponed') {
            main = b('resume', '▶ Resume order', 'primary');
            more = b('cancel', 'Cancel', 'warn') + b('terminate', 'Terminate', 'danger');
        } else if (o.status === 'cancelled' || o.status === 'terminated') {
            main = b('reopen', '↩ Reopen order', 'primary');
        } else if (o.status === 'delivered') {
            main = Core.outstanding(o) > 0 ? b('pay', '＋ Record payment', 'primary') : '';
            more = b('undo', 'Undo delivery');
        }
        return '<div class="o-actions">' + main + '</div>' + (more ? '<div class="o-actions sub">' + more + '</div>' : '');
    }

    function secMoney(o) {
        const total = Core.total(o), out = Core.outstanding(o), c = Core.costs(o);
        const closedOut = o.status === 'cancelled' || o.status === 'terminated';
        const net = Core.netPaid(o);
        const profit = closedOut ? net - c.total : total - c.total;
        const r = (l, v, cls, sub) => '<div class="signal-row"><span class="signal-label">' + l + (sub ? '<small>' + sub + '</small>' : '') + '</span><span class="signal-value ' + (cls || '') + '">' + v + '</span></div>';
        let h = '<div class="o-sec"><h4>Money</h4>';
        h += r('Order value', money(total), '', num(o.discount) > 0 ? 'after ' + money(o.discount) + ' discount' : '');
        h += r('Received', money(Core.paid(o)), 'support');
        if (Core.refunded(o) > 0) h += r('Refunded', '− ' + money(Core.refunded(o)), 'friction');
        h += closedOut ? r('Kept by you', money(net), net > 0 ? 'support' : '') : r('Balance', out > 0 ? money(out) : 'Paid in full', out > 0 ? 'friction' : 'support');
        h += r('Production cost', money(c.total), c.total ? 'friction' : '',
            c.total ? 'items ' + money(c.items) + (c.shared ? ' · shared ' + money(c.shared) : '') : '');
        h += r(closedOut ? 'Result' : 'Expected profit', money(profit), profit >= 0 ? 'support' : 'friction',
            !closedOut && total > 0 ? Math.round(profit / total * 100) + '% margin' : '');
        return h + '</div>';
    }

    function itemCardHTML(i) {
        const st = Core.itemStatus(i), c = Core.itemCosts(i), pct = Core.itemPercent(i);
        const meas = measurementsText(i);
        return '<div class="o-item" data-oact="open-item" data-iid="' + i.id + '">' +
            '<div class="oi-head"><b>' + esc(i.qty) + ' × ' + esc(i.name) + '</b><span class="o-ist ' + st + '">' + ITEM_STATUS[st] + (st === 'making' ? ' ' + pct + '%' : '') + '</span></div>' +
            '<div class="oi-sub">' + (meas ? esc(meas) + ' · ' : '') + '@ ' + money(i.unitPrice) + ' = ' + money(Core.line(i)) + '</div>' +
            '<div class="o-bar"><i style="width:' + pct + '%"></i></div>' +
            '<div class="oi-sub">Production cost ' + money(c.total) + (c.total ? ' (' + money(Core.unitCost(i)) + ' per unit)' : '') + '</div></div>';
    }

    function secItems(o) {
        const its = itemsOf(o), pct = Core.percent(o);
        let h = '<div class="o-sec"><h4>Order items' + (Core.isOpen(o) ? '<button type="button" class="o-link" data-oact="add-item">＋ Add item</button>' : '') + '</h4>';
        h += '<div class="o-prog-head"><b>' + pct + '%</b><span>' + Core.produced(o) + ' of ' + Core.units(o) + ' units made · ' + its.length + ' item' + (its.length === 1 ? '' : 's') + '</span></div>';
        h += '<div class="o-bar big"><i style="width:' + pct + '%"></i></div>';
        h += its.map(itemCardHTML).join('');
        return h + '<p class="o-legend">Tap an item for its materials, measurements, daily progress and cost.</p></div>';
    }

    function entryRow(kind, eid, main, sub, amt, late, iid) {
        return '<div class="o-row"><div class="o-row-main"><b>' + main + '</b><small>' + (late ? '<span class="o-late-tag">📝 Late</span> ' : '') + sub + '</small></div>' +
            '<div class="o-row-amt">' + (amt || '') + '</div>' +
            '<div class="o-row-btns"><button type="button" class="edit-btn-sm" data-oact="e-edit" data-kind="' + kind + '" data-eid="' + eid + '"' + (iid != null ? ' data-iid="' + iid + '"' : '') + ' aria-label="Edit">✎</button>' +
            '<button type="button" class="delete-btn" data-oact="e-del" data-kind="' + kind + '" data-eid="' + eid + '"' + (iid != null ? ' data-iid="' + iid + '"' : '') + ' aria-label="Delete">✕</button></div></div>';
    }

    function secPayments(o) {
        const labels = payLabels(o);
        const list = (o.payments || []).slice().sort((a, b) => a.date < b.date ? -1 : 1);
        let h = '<div class="o-sec"><h4>Payments from client <button type="button" class="o-link" data-oact="pay">＋ Add</button></h4>';
        h += list.length ? list.map(p => entryRow('payment', p.id,
            labels[p.id] + ' · ' + shortDate(p.date),
            esc((METHOD_LABEL[p.method] || 'Cash') + (p.ref ? ' · ' + p.ref : '') + (p.note ? ' · ' + p.note : '')),
            '<span class="support">' + money(p.amount) + '</span>', isLate(p))).join('') : '<p class="o-none">No payment received yet.</p>';
        if (o.refund) h += '<div class="o-row"><div class="o-row-main"><b>Refund · ' + shortDate(o.refund.date) + '</b></div><div class="o-row-amt"><span class="friction">− ' + money(o.refund.amount) + '</span></div></div>';
        return h + '</div>';
    }

    function secShared(o) {
        const list = (o.costs || []).slice().sort((a, b) => a.date < b.date ? -1 : 1);
        let h = '<div class="o-sec"><h4>Shared costs <button type="button" class="o-link" data-oact="cost">＋ Add</button></h4>';
        h += list.length ? list.map(c => entryRow('cost', c.id,
            esc(c.name || c.item), shortDate(c.date) + ' · ' + (COST_LABEL[c.category] || 'Other') + (c.supplier ? ' · ' + esc(c.supplier) : ''),
            '<span class="friction">' + money(c.amount) + '</span>', isLate(c))).join('')
            : '<p class="o-none">Costs for the whole order, such as delivery. Each item keeps its own materials and costs.</p>';
        return h + '</div>';
    }

    function secInfo(o) {
        const r = (l, v) => v ? '<div class="signal-row"><span class="signal-label">' + l + '</span><span class="signal-value">' + v + '</span></div>' : '';
        return '<div class="o-sec"><h4>Client and agreement <button type="button" class="o-link" data-oact="edit">Edit</button></h4>' +
            r('Client', esc(o.clientName)) +
            r('Phone', o.clientPhone ? '<a class="o-tel" href="tel:' + esc(o.clientPhone.replace(/[^\d+]/g, '')) + '">' + esc(o.clientPhone) + '</a>' : '') +
            r('Deliver to', esc(o.address)) +
            r('Ordered', formatDate(o.orderDate)) +
            (o.lateEntry && o.createdAt ? r('Recorded on', formatDate(dateOf(o.createdAt))) : '') +
            r('Due', o.dueDate ? formatDate(o.dueDate) : '') +
            (o.delivered ? r('Delivered', formatDate(o.delivered.date) + (o.delivered.receivedBy ? ' · ' + esc(o.delivered.receivedBy) : '') + (isLate(o.delivered) ? ' · 📝 late entry' : '')) : '') +
            (o.completedDate ? r('Completed', formatDate(o.completedDate)) : '') +
            (o.notes ? '<p class="o-notes">' + esc(o.notes) + '</p>' : '') + '</div>';
    }

    function secHistory(o) {
        const rows = [];
        (o.stageHistory || []).forEach(h => {
            const s = STAGES.find(x => x.key === h.stage);
            rows.push({ date: h.date, text: (h.back ? 'Moved back to ' : 'Stage: ') + (s ? s.label : h.stage) + (h.auto ? ' (automatic)' : '') });
        });
        (o.statusHistory || []).forEach(h => rows.push({ date: h.date, text: h.text }));
        rows.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
        return '<div class="o-sec"><h4>History</h4>' + rows.map(r => '<div class="o-hist"><span>' + shortDate(r.date) + '</span>' + esc(r.text) + '</div>').join('') + '</div>';
    }

    // Production cost of the whole order: every item plus costs shared across the order
    function secCostBreakdown(o) {
        const its = itemsOf(o), c = Core.costs(o), total = Core.total(o);
        const shared = { material: 0, labour: 0, other: 0 };
        (o.costs || []).forEach(x => { const k = x.category === 'material' ? 'material' : x.category === 'labour' ? 'labour' : 'other'; shared[k] += num(x.amount); });
        const row = (name, m, l, ot, tot, attrs) => '<tr ' + (attrs || '') + '><td>' + name + '</td><td>' + money(m) + '</td><td>' + money(l) + '</td><td>' + money(ot) + '</td><td><b>' + money(tot) + '</b></td></tr>';
        let h = '<div class="o-sec"><h4>Production cost <span class="o-hbtns"><button type="button" class="o-link" data-oact="mat">＋ Materials</button><button type="button" class="o-link" data-oact="cost">＋ Labour / cost</button></span></h4>';
        h += '<div class="o-tablewrap small"><table class="o-mini"><thead><tr><th>Item</th><th>Materials</th><th>Labour</th><th>Other</th><th>Total</th></tr></thead><tbody>';
        its.forEach(i => { const ic = Core.itemCosts(i); h += row(esc(i.name), ic.material, ic.labour, ic.transport + ic.other, ic.total, 'class="tap" data-oact="open-item" data-iid="' + i.id + '"'); });
        if (c.shared) h += row('Whole order', shared.material, shared.labour, shared.other, c.shared);
        h += '</tbody><tfoot><tr><td>Total</td><td>' + money(c.material) + '</td><td>' + money(c.labour) + '</td><td>' + money(c.transport + c.other) + '</td><td class="friction">' + money(c.total) + '</td></tr></tfoot></table></div>';
        h += '<p class="o-legend">' + (total > 0 ? 'Costs are ' + Math.round(c.total / total * 100) + '% of the order value of ' + money(total) + '. ' : '') + 'Every cost also appears in the order timeline and on the main Timeline.</p></div>';
        return h;
    }

    // This order's books: events with the running client and contractor accounts
    function secLedger(o) {
        const rows = ledger(o);
        let h = '<div class="o-sec"><h4>Order timeline <span class="o-ist ' + (Core.isClosed(o) ? 'done' : 'making') + '">' + (rows.length ? rows[rows.length - 1].status : 'Open') + '</span></h4>';
        h += '<div class="o-tablewrap small"><table class="o-mini o-led"><thead><tr><th>Date</th><th>Event</th><th>Amount</th><th title="What the client has paid so far">Client acct</th><th title="What the client still owes you">Contractor acct</th></tr></thead><tbody>';
        rows.forEach(r => {
            const a = ledgerAmount(r);
            h += '<tr class="t-' + r.type + '"><td>' + shortDate(r.date) + (r.late ? ' 📝' : '') + '</td><td>' + esc(r.label) + '<small>' + esc((r.itemName && r.type !== 'payment' ? r.itemName + (r.qty && r.each != null ? ' · ' + r.qty + ' × ' + money(r.each) : '') : '') + (r.details ? (r.itemName && r.type !== 'payment' ? ' · ' : '') + r.details : '')) + '</small></td>' +
                '<td class="n ' + a.c + '">' + a.t + '</td><td class="n">' + money(r.clientAcct) + '</td><td class="n">' + money(r.contractorAcct) + '</td></tr>';
        });
        return h + '</tbody></table></div><p class="o-legend">Client account = paid so far. Contractor account = still owed to you. When the order is completed both settle and the books balance.</p></div>';
    }

    function renderDetail() {
        const o = getOrder(ui.detailId);
        const el = body('order-detail-modal');
        if (!o || !el) return;
        const st = stateOf(o, localToday());
        el.innerHTML =
            '<div class="modal-header"><div><h2>' + esc(o.orderNo) + ' · ' + esc(o.clientName) + '</h2><span class="o-badge ' + st.cls + '">' + st.label + '</span>' + (o.lateEntry ? ' <span class="o-late-tag">📝 Late entry</span>' : '') + '</div>' +
            '<button class="modal-close" data-oclose aria-label="Close">&times;</button></div>' +
            secPipeline(o) + secActions(o) + secMoney(o) + secItems(o) + secCostBreakdown(o) + secPayments(o) + secShared(o) + secLedger(o) + secInfo(o) + secHistory(o) +
            '<button type="button" class="o-btn danger o-delete" data-oact="delete">Delete this order</button>';
    }
    function openDetail(id) { ui.detailId = id; renderDetail(); openModal('order-detail-modal'); }

    // ============================================
    // ORDER ITEM SCREEN
    // ============================================
    function itemProgressSection(i, o) {
        const t = localToday(), units = num(i.qty), made = Core.itemProduced(i), pct = Core.itemPercent(i);
        const log = (i.progress || []).slice().sort((a, b) => a.date < b.date ? 1 : -1);
        const byDay = {};
        (i.progress || []).forEach(p => { byDay[p.date] = (byDay[p.date] || 0) + num(p.units); });
        const first = Core.firstProgressDate(i);
        let h = '<div class="o-sec"><h4>Making it <button type="button" class="o-link" data-oact="i-prog">＋ Log day</button></h4>';
        h += '<div class="o-prog-head"><b>' + pct + '%</b><span>' + made + ' of ' + units + ' made' + (first ? ' · day ' + (daysBetween(first, t) + 1) : '') + '</span></div>';
        h += '<div class="o-bar big"><i style="width:' + pct + '%"></i></div>';
        const due = i.plannedEnd || o.dueDate;
        if (due && made < units && Core.isOpen(o)) {
            const left = daysBetween(t, due);
            h += '<p class="o-pace">' + (left > 0 ? 'To finish by ' + shortDate(due) + ': about ' + (Math.ceil((units - made) / left * 10) / 10) + ' per day.' : '<span class="late">Past the finish date with ' + (units - made) + ' left.</span>') + '</p>';
        }
        if (first) {
            const start = daysBetween(first, t) > 29 ? shiftDay(t, -29) : first;
            const maxU = Math.max(1, ...Object.values(byDay));
            let cells = '';
            for (let d = start; d <= t; d = shiftDay(d, 1)) {
                const u = byDay[d] || 0, lvl = u ? Math.min(3, Math.ceil(u / maxU * 3)) : 0;
                cells += '<i class="lv' + lvl + (d === t ? ' today' : '') + '" title="' + shortDate(d) + ': ' + (u ? u + ' made' : 'no work logged') + '"></i>';
            }
            h += '<div class="o-strip" aria-label="Work log, one square per day">' + cells + '</div><p class="o-legend">Each square is a day. Dashed = nothing logged.</p>';
        }
        h += log.length ? log.map(p => entryRow('progress', p.id,
            shortDate(p.date) + ' · ' + (num(p.units) ? '+' + p.units + ' made' : 'no units') + (num(p.hours) ? ' · ' + p.hours + 'h' : ''),
            esc(p.note || ''), '', isLate(p), i.id)).join('') : '<p class="o-none">Nothing logged yet. Log what you make each day.</p>';
        return h + '</div>';
    }

    function renderItemModal() {
        const it = getItem(ui.itemId), el = body('order-item-modal');
        if (!it || !el) return;
        const o = getOrder(it.orderId);
        if (!o) return;
        const c = Core.itemCosts(it), line = Core.line(it), profit = line - c.total, st = Core.itemStatus(it);
        const mats = (it.costs || []).filter(x => x.category === 'material').sort((a, b) => a.date < b.date ? -1 : 1);
        const others = (it.costs || []).filter(x => x.category !== 'material').sort((a, b) => a.date < b.date ? -1 : 1);
        const stat = (l, v, cls) => '<div><b class="' + (cls || '') + '">' + v + '</b><span>' + l + '</span></div>';
        const meas = measurementsText(it);

        let h = '<div class="modal-header"><div><h2>' + esc(it.name) + '</h2><span class="o-ist ' + st + '">' + ITEM_STATUS[st] + '</span> <span class="oi-order">' + esc(o.orderNo) + ' · ' + esc(o.clientName) + '</span></div>' +
            '<button class="modal-close" data-oclose aria-label="Close">&times;</button></div>';
        h += '<div class="o-stats">' + stat('Order value', money(line)) + stat('Production cost', money(c.total), c.total ? 'friction' : '') +
            stat('Cost per unit', money(Core.unitCost(it))) + stat(Math.round(line ? profit / line * 100 : 0) + '% margin', money(profit), profit >= 0 ? 'support' : 'friction') + '</div>';

        h += '<div class="o-sec"><h4>Item details <button type="button" class="o-link" data-oact="i-edit">Edit</button></h4>' +
            '<div class="signal-row"><span class="signal-label">Quantity</span><span class="signal-value">' + esc(it.qty) + ' @ ' + money(it.unitPrice) + '</span></div>' +
            (meas ? '<div class="signal-row"><span class="signal-label">Measurements</span><span class="signal-value">' + esc(meas) + '</span></div>' : '') +
            (it.plannedStart || it.plannedEnd ? '<div class="signal-row"><span class="signal-label">Planned</span><span class="signal-value">' + (it.plannedStart ? shortDate(it.plannedStart) : '…') + ' to ' + (it.plannedEnd ? shortDate(it.plannedEnd) : '…') + '</span></div>' : '') +
            (it.description ? '<p class="o-notes">' + esc(it.description) + '</p>' : '<p class="o-none">No description yet. Add size, wood, colour and finish under Edit.</p>') + '</div>';

        h += itemProgressSection(it, o);

        h += '<div class="o-sec"><h4>Materials <button type="button" class="o-link" data-oact="i-mat">＋ Add material</button></h4>';
        if (mats.length) {
            h += '<div class="o-tablewrap small"><table class="o-mini"><thead><tr><th>Material</th><th>Qty</th><th>Unit cost</th><th>Amount</th><th></th></tr></thead><tbody>' +
                mats.map(m => '<tr><td>' + esc(m.name || m.item) + '<small>' + (isLate(m) ? '📝 ' : '') + shortDate(m.date) + (m.supplier ? ' · ' + esc(m.supplier) : '') + '</small></td>' +
                    '<td>' + esc(m.qty != null ? m.qty : 1) + ' ' + esc(m.unit || '') + '</td><td>' + money(m.unitCost != null ? m.unitCost : m.amount) + '</td><td class="friction">' + money(m.amount) + '</td>' +
                    '<td class="o-row-btns"><button type="button" class="edit-btn-sm" data-oact="e-edit" data-kind="material" data-eid="' + m.id + '" data-iid="' + it.id + '" aria-label="Edit">✎</button>' +
                    '<button type="button" class="delete-btn" data-oact="e-del" data-kind="material" data-eid="' + m.id + '" data-iid="' + it.id + '" aria-label="Delete">✕</button></td></tr>').join('') +
                '</tbody><tfoot><tr><td colspan="3">Materials total</td><td class="friction">' + money(c.material) + '</td><td></td></tr></tfoot></table></div>';
        } else h += '<p class="o-none">No materials logged yet.</p>';
        h += '</div>';

        h += '<div class="o-sec"><h4>Labour and other costs <button type="button" class="o-link" data-oact="i-cost">＋ Add cost</button></h4>';
        h += others.length ? others.map(x => entryRow('icost', x.id, esc(x.name || x.item), shortDate(x.date) + ' · ' + (COST_LABEL[x.category] || 'Other'), '<span class="friction">' + money(x.amount) + '</span>', isLate(x), it.id)).join('')
            : '<p class="o-none">None yet.</p>';
        h += '</div>';

        h += '<div class="o-sec"><h4>Aggregate production cost</h4>' +
            '<div class="signal-row"><span class="signal-label">Materials</span><span class="signal-value">' + money(c.material) + '</span></div>' +
            '<div class="signal-row"><span class="signal-label">Labour</span><span class="signal-value">' + money(c.labour) + '</span></div>' +
            '<div class="signal-row"><span class="signal-label">Transport and other</span><span class="signal-value">' + money(c.transport + c.other) + '</span></div>' +
            '<div class="signal-row"><span class="signal-label"><b>Total</b></span><span class="signal-value friction"><b>' + money(c.total) + '</b></span></div></div>';

        if (Core.isOpen(o)) h += '<button type="button" class="o-btn danger o-delete" data-oact="i-del">Remove this item</button>';
        el.innerHTML = h;
    }
    function openItem(id) {
        const it = getItem(id);
        if (!it) return;
        ui.itemId = id; ui.detailId = it.orderId;
        renderItemModal(); openModal('order-item-modal');
    }

    // ============================================
    // ORDER FORM (create / edit the agreement)
    // ============================================
    function itemRow() {
        return '<div class="oi-row">' +
            '<input class="oi-name" placeholder="Item, e.g. Shoe rack" required>' +
            '<input class="oi-qty" type="number" min="1" step="1" placeholder="Qty" value="1" required aria-label="Quantity">' +
            '<input class="oi-price" type="number" min="0" step="1" placeholder="Price" required aria-label="Unit price">' +
            '<button type="button" class="delete-btn" data-oact="rm-item" aria-label="Remove item">✕</button>' +
            '<input class="oi-spec" placeholder="Describe it: wood, colour, finish…">' +
            '<details class="oi-more"><summary>Add measurements</summary><div class="form-row o-meas">' +
            '<input class="oi-l" type="number" min="0" step="any" placeholder="Length" aria-label="Length"><input class="oi-w" type="number" min="0" step="any" placeholder="Width" aria-label="Width">' +
            '<input class="oi-h" type="number" min="0" step="any" placeholder="Height" aria-label="Height">' +
            '<select class="oi-u" aria-label="Unit">' + MEAS_UNITS.map(u => '<option value="' + u + '">' + u + '</option>').join('') + '</select></div>' +
            '<input class="oi-mnote" placeholder="Other measurements, e.g. 5 shelves"></details></div>';
    }

    function openForm(id, late) {
        const o = id != null ? getOrder(id) : null;
        ui.formEditId = o ? o.id : null;
        const t = localToday();
        const asLate = !!late && !o;
        const yest = shiftDay(t, -1);
        const dateVal = o ? o.orderDate : (asLate ? yest : t);
        const clients = [...new Set(orders().map(x => x.clientName).filter(Boolean))];
        body('order-form-modal').innerHTML =
            '<div class="modal-header"><h2>' + (o ? 'Edit ' + esc(o.orderNo) : (asLate ? 'Late entry order' : 'New order')) + '</h2><button class="modal-close" data-oclose aria-label="Close">&times;</button></div>' +
            '<form id="o-form" autocomplete="off">' +
            (asLate ? '<p class="o-late-note">📝 Record an order that was taken earlier. Pick the day it was registered and add the deposit if one was paid. Then log materials, progress and delivery with their own past dates.</p>' : '') +
            '<div class="form-group"><label for="of-client">Client name</label><input id="of-client" list="of-clients" required value="' + esc(o ? o.clientName : '') + '" placeholder="e.g. Alan">' +
            '<datalist id="of-clients">' + clients.map(c => '<option value="' + esc(c) + '">').join('') + '</datalist></div>' +
            '<div class="form-row"><div class="form-group"><label for="of-phone">Phone</label><input id="of-phone" type="tel" value="' + esc(o ? o.clientPhone : '') + '" placeholder="07…"></div>' +
            '<div class="form-group"><label for="of-address">Deliver to</label><input id="of-address" value="' + esc(o ? o.address : '') + '" placeholder="Area / address"></div></div>' +
            '<div class="form-row"><div class="form-group"><label for="of-date">Order date</label><input id="of-date" type="date" required min="' + originDate() + '" max="' + (asLate ? yest : t) + '" value="' + dateVal + '"></div>' +
            '<div class="form-group"><label for="of-due">Due date</label><input id="of-due" type="date" value="' + esc(o ? o.dueDate : '') + '"></div></div>' +
            '<p id="of-date-hint" class="o-hint"></p>' +
            (o ? '<p class="o-hint">Items, measurements, materials and costs are edited from the order screen (tap an item).</p>'
                : '<div class="form-group"><label>Items ordered</label><div id="of-items">' + itemRow() + '</div>' +
                '<button type="button" class="o-btn" data-oact="add-item-row" style="margin-top:6px;">＋ Add another item</button>' +
                '<p class="o-hint" style="margin-top:6px;">You can add measurements and materials to each item after registering.</p></div>') +
            '<div class="form-row"><div class="form-group"><label for="of-discount">Discount (Ksh)</label><input id="of-discount" type="number" min="0" step="1" value="' + esc(o ? o.discount || '' : '') + '" placeholder="0"></div>' +
            '<div class="form-group"><label>Order value</label><div id="of-total" class="o-total">Ksh 0</div></div></div>' +
            (o ? '' : '<div class="o-dep"><label>Deposit received now (optional)</label><div class="form-row">' +
                '<div class="form-group"><input id="of-dep" type="number" min="0" step="1" placeholder="Amount"></div>' +
                '<div class="form-group"><select id="of-dep-method"><option value="mpesa">M-Pesa</option><option value="cash">Cash</option><option value="bank">Bank</option><option value="other">Other</option></select></div></div>' +
                '<div class="form-row"><div class="form-group"><label for="of-dep-date">Deposit date</label><input id="of-dep-date" type="date" min="' + dateVal + '" max="' + t + '" value="' + dateVal + '"></div>' +
                '<div class="form-group"><label for="of-dep-ref">Reference</label><input id="of-dep-ref" placeholder="M-Pesa code"></div></div></div>') +
            '<div class="form-group"><label for="of-notes">Agreement notes</label><textarea id="of-notes" rows="2" placeholder="Terms agreed with the client">' + esc(o ? o.notes : '') + '</textarea></div>' +
            '<button type="submit" class="submit-btn">' + (o ? 'Save changes' : 'Register order') + '</button></form>';
        updateFormTotal(); updateDateHint();
        openModal('order-form-modal');
    }

    function updateDateHint() {
        const el = document.getElementById('of-date-hint');
        if (!el) return;
        const d = val('of-date'), late = d && d < localToday();
        el.className = 'o-hint' + (late ? ' warn' : '');
        el.textContent = late ? '📝 Late entry: this order will be marked as recorded after ' + formatDate(d) + '.' : 'Dated today.';
    }
    function syncDepDate() {
        const el = document.getElementById('of-dep-date');
        if (!el) return;
        const d = val('of-date');
        if (d) el.min = d;
        if (!el.dataset.touched && d) el.value = d;
    }
    function updateFormTotal() {
        const el = document.getElementById('of-total');
        if (!el) return;
        let sub = 0;
        const rows = document.querySelectorAll('#of-items .oi-row');
        if (rows.length) rows.forEach(r => { sub += num(r.querySelector('.oi-qty').value) * num(r.querySelector('.oi-price').value); });
        else { const o = getOrder(ui.formEditId); sub = o ? Core.subtotal(o) : 0; }
        el.textContent = money(Math.max(0, sub - num(val('of-discount'))));
    }

    async function submitForm() {
        const t = localToday();
        const existing = ui.formEditId != null ? getOrder(ui.formEditId) : null;
        const client = val('of-client').trim();
        const orderDate = val('of-date'), dueDate = val('of-due');
        const discount = num(val('of-discount'));
        if (!client) return toast('Enter the client name', 'error');
        if (orderDate > t) return toast('The order date cannot be in the future', 'error');
        if (orderDate < originDate()) return toast('The order date is before the venture started', 'error');
        if (dueDate && dueDate < orderDate) return toast('The due date is before the order date', 'error');

        let rows = [], sub;
        if (existing) sub = Core.subtotal(existing);
        else {
            rows = [...document.querySelectorAll('#of-items .oi-row')].map(r => ({
                name: r.querySelector('.oi-name').value.trim(), qty: num(r.querySelector('.oi-qty').value),
                unitPrice: num(r.querySelector('.oi-price').value), description: r.querySelector('.oi-spec').value.trim(),
                measurements: { l: num(r.querySelector('.oi-l').value) || '', w: num(r.querySelector('.oi-w').value) || '', h: num(r.querySelector('.oi-h').value) || '', unit: r.querySelector('.oi-u').value, note: r.querySelector('.oi-mnote').value.trim() }
            }));
            if (!rows.length || rows.some(i => !i.name || i.qty < 1)) return toast('Each item needs a name and a quantity of at least 1', 'error');
            sub = rows.reduce((s, i) => s + i.qty * i.unitPrice, 0);
        }
        if (discount < 0 || discount > sub) return toast('The discount cannot be more than the items total', 'error');
        const dep = num(val('of-dep')), depDate = val('of-dep-date') || orderDate;
        if (dep > 0) {
            if (depDate < orderDate) return toast('The deposit date is before the order date', 'error');
            if (depDate > t) return toast('The deposit date cannot be in the future', 'error');
            if (dep > Math.max(0, sub - discount)) return toast('The deposit is more than the order value', 'error');
        }
        // Late = dated earlier than the day it is recorded (for edits, the day it was first recorded)
        const recordedOn = existing ? (dateOf(existing.createdAt) || t) : t;
        const data = {
            clientName: client, clientPhone: val('of-phone').trim(), address: val('of-address').trim(),
            orderDate: orderDate, dueDate: dueDate || '', discount: discount, notes: val('of-notes').trim(),
            lateEntry: orderDate < recordedOn
        };

        if (existing) {
            Object.assign(existing, data);
            closeModal('order-form-modal');
            await commit(existing, { msg: 'Order updated' });
            openDetail(existing.id);
            return;
        }

        const o = Object.assign({
            ventureId: AppState.currentVentureId, userId: userId(), orderNo: nextOrderNo(),
            status: 'active', stage: 'registered', stageHistory: [{ stage: 'registered', date: orderDate }],
            statusHistory: [], payments: [], costs: [], createdAt: new Date().toISOString()
        }, data);
        try { o.id = await window.db.add('orders', o); }
        catch (e) { console.warn('DB add (orders) failed, memory only:', e); o.id = fallbackId(); }
        orders().push(o);
        for (let k = 0; k < rows.length; k++) await addItemRec(makeItem(o, rows[k], k));
        if (dep > 0) {
            o.payments.push({ id: genId(), date: depDate, amount: dep, method: val('of-dep-method') || 'cash', ref: val('of-dep-ref').trim(), note: '', loggedOn: t });
            advanceTo(o, 'deposit', depDate);
        }
        closeModal('order-form-modal');
        ui.detailId = o.id;
        await commit(o, { msg: '📋 ' + o.orderNo + ' registered' });
        openDetail(o.id);
    }

    // ============================================
    // ENTRY MODAL: payment, shared cost, item, material, item cost, progress
    // ============================================
    function entryList(o, kind, item) {
        if (kind === 'payment') return o.payments;
        if (kind === 'cost') return o.costs;
        if (!item) return [];
        return kind === 'progress' ? item.progress : item.costs;
    }

    function openEntry(kind, orderId, entryId, itemId) {
        const o = getOrder(orderId);
        if (!o) return;
        const its = itemsOf(o);
        let item = itemId != null ? getItem(itemId) : null;
        const needsItem = kind === 'material' || kind === 'icost' || kind === 'progress';
        if (needsItem && !item && its.length === 1) item = its[0];
        const e = entryId ? (kind === 'item' ? getItem(entryId) : entryList(o, kind, item).find(x => x.id === entryId)) : null;
        ui.entry = { kind: kind, orderId: orderId, entryId: entryId || null, itemId: item ? item.id : null };
        const t = localToday();
        const dateF = '<div class="form-group"><label for="oe-date">Date</label><input id="oe-date" type="date" required min="' + o.orderDate + '" max="' + t + '" value="' + (e ? e.date : t) + '"></div>';
        const itemSel = (needsItem && !item)
            ? '<div class="form-group"><label for="oe-itemsel">Which item?</label><select id="oe-itemsel">' + its.map(i => '<option value="' + i.id + '">' + esc(i.qty + ' × ' + i.name) + '</option>').join('') + '</select></div>' : '';
        let title, fields, useDate = true;

        if (kind === 'payment') {
            title = 'Payment';
            const out = Core.outstanding(o);
            fields = '<p class="o-hint">Balance now: <b>' + money(out) + '</b></p>' +
                '<div class="form-group"><label for="oe-amount">Amount (Ksh)</label><input id="oe-amount" type="number" min="1" step="1" required value="' + (e ? e.amount : (o.payments.length && out ? out : '')) + '"></div>' +
                '<div class="form-row"><div class="form-group"><label for="oe-method">Method</label><select id="oe-method">' +
                Object.keys(METHOD_LABEL).map(k => '<option value="' + k + '"' + ((e ? e.method : 'mpesa') === k ? ' selected' : '') + '>' + METHOD_LABEL[k] + '</option>').join('') + '</select></div>' +
                '<div class="form-group"><label for="oe-ref">Reference</label><input id="oe-ref" value="' + esc(e ? e.ref : '') + '" placeholder="M-Pesa code"></div></div>' +
                '<div class="form-group"><label for="oe-note">Note</label><input id="oe-note" value="' + esc(e ? e.note : '') + '"></div>';
        } else if (kind === 'cost' || kind === 'icost') {
            title = kind === 'cost' ? 'Shared cost' : 'Cost';
            const cats = kind === 'cost' ? ['labour', 'transport', 'material', 'other'] : ['labour', 'transport', 'other'];
            const appliesTo = (kind === 'cost' && !e)
                ? '<div class="form-group"><label for="oe-applies">This cost is for</label><select id="oe-applies"><option value="">The whole order (shared)</option>' + its.map(i => '<option value="' + i.id + '">' + esc(i.qty + ' × ' + i.name) + '</option>').join('') + '</select></div>' : '';
            fields = (kind === 'cost' && e ? '<p class="o-hint">Shared by the whole order.</p>' : '') + appliesTo + itemSel +
                '<div class="form-group"><label for="oe-cat">Type</label><select id="oe-cat">' +
                cats.map(k => '<option value="' + k + '"' + ((e ? e.category : cats[0]) === k ? ' selected' : '') + '>' + COST_LABEL[k] + '</option>').join('') + '</select></div>' +
                '<div class="form-group"><label for="oe-name">What was it for?</label><input id="oe-name" required value="' + esc(e ? (e.name || e.item) : '') + '" placeholder="e.g. Carpenter wages, delivery to Nakuru"></div>' +
                '<div class="form-row"><div class="form-group"><label for="oe-amount">Amount (Ksh)</label><input id="oe-amount" type="number" min="1" step="1" required value="' + (e ? e.amount : '') + '"></div>' +
                '<div class="form-group"><label for="oe-supplier">Paid to</label><input id="oe-supplier" value="' + esc(e ? e.supplier : '') + '"></div></div>';
        } else if (kind === 'material') {
            title = 'Material';
            fields = itemSel +
                '<div class="form-group"><label for="oe-name">Material</label><input id="oe-name" required value="' + esc(e ? (e.name || e.item) : '') + '" placeholder="e.g. Cypress boards 2x4"></div>' +
                '<div class="form-row"><div class="form-group"><label for="oe-qty">Quantity</label><input id="oe-qty" type="number" min="0.01" step="any" required value="' + (e && e.qty != null ? e.qty : 1) + '"></div>' +
                '<div class="form-group"><label for="oe-unit">Unit</label><input id="oe-unit" list="oe-units" value="' + esc(e ? e.unit : 'pc') + '"><datalist id="oe-units">' + MAT_UNITS.map(u => '<option value="' + u + '">').join('') + '</datalist></div>' +
                '<div class="form-group"><label for="oe-ucost">Unit cost</label><input id="oe-ucost" type="number" min="0.01" step="any" required value="' + (e ? (e.unitCost != null ? e.unitCost : e.amount) : '') + '"></div></div>' +
                '<div class="form-row"><div class="form-group"><label>Amount</label><div id="oe-total" class="o-total">' + money(e ? e.amount : 0) + '</div></div>' +
                '<div class="form-group"><label for="oe-supplier">Bought from</label><input id="oe-supplier" value="' + esc(e ? e.supplier : '') + '" placeholder="Supplier"></div></div>';
        } else if (kind === 'progress') {
            title = 'Progress';
            const base = item || its[0];
            const left = base ? Math.max(0, num(base.qty) - Core.itemProduced(base) + (e ? num(e.units) : 0)) : 0;
            fields = itemSel + (item ? '<p class="o-hint">' + esc(item.name) + ' · still to make: <b>' + left + '</b> of ' + esc(item.qty) + '</p>' : '') +
                '<div class="form-row"><div class="form-group"><label for="oe-units">Units made this day</label><input id="oe-units" type="number" min="0" step="1" value="' + (e ? e.units : '') + '" placeholder="0"></div>' +
                '<div class="form-group"><label for="oe-hours">Hours worked</label><input id="oe-hours" type="number" min="0" step="0.5" value="' + (e && e.hours ? e.hours : '') + '" placeholder="optional"></div></div>' +
                '<div class="form-group"><label for="oe-note">What was done</label><textarea id="oe-note" rows="2" placeholder="e.g. Cut and sanded 4 frames">' + esc(e ? e.note : '') + '</textarea></div>';
        } else {   // item
            title = 'Item'; useDate = false;
            const m = (e && e.measurements) || {};
            fields = (!e ? '<div class="form-group"><label for="oi-date">Date added to the order</label><input id="oi-date" type="date" required min="' + o.orderDate + '" max="' + t + '" value="' + t + '"></div>' : '') +
                '<div class="form-group"><label for="oi-name">Item name</label><input id="oi-name" required value="' + esc(e ? e.name : '') + '" placeholder="e.g. Shoe rack"></div>' +
                '<div class="form-group"><label for="oi-desc">Description</label><textarea id="oi-desc" rows="2" placeholder="Wood, colour, finish, number of shelves…">' + esc(e ? e.description : '') + '</textarea></div>' +
                '<div class="form-row"><div class="form-group"><label for="oi-qty">Quantity</label><input id="oi-qty" type="number" min="1" step="1" required value="' + (e ? e.qty : 1) + '"></div>' +
                '<div class="form-group"><label for="oi-price">Price each (Ksh)</label><input id="oi-price" type="number" min="0" step="1" required value="' + (e ? e.unitPrice : '') + '"></div></div>' +
                '<label class="o-fl">Measurements</label><div class="form-row o-meas">' +
                '<input id="oi-l" type="number" min="0" step="any" placeholder="Length" value="' + esc(m.l || '') + '" aria-label="Length">' +
                '<input id="oi-w" type="number" min="0" step="any" placeholder="Width" value="' + esc(m.w || '') + '" aria-label="Width">' +
                '<input id="oi-h" type="number" min="0" step="any" placeholder="Height" value="' + esc(m.h || '') + '" aria-label="Height">' +
                '<select id="oi-unit" aria-label="Unit">' + MEAS_UNITS.map(u => '<option value="' + u + '"' + ((m.unit || 'cm') === u ? ' selected' : '') + '>' + u + '</option>').join('') + '</select></div>' +
                '<div class="form-group"><input id="oi-mnote" placeholder="Other measurements, e.g. 5 shelves, 30 cm apart" value="' + esc(m.note || '') + '"></div>' +
                '<div class="form-row"><div class="form-group"><label for="oi-ps">Plan to start</label><input id="oi-ps" type="date" value="' + esc(e ? e.plannedStart : '') + '"></div>' +
                '<div class="form-group"><label for="oi-pe">Plan to finish</label><input id="oi-pe" type="date" value="' + esc(e ? e.plannedEnd : '') + '"></div></div>';
        }
        body('order-entry-modal').innerHTML =
            '<div class="modal-header"><h2>' + (e ? 'Edit ' : 'Add ') + title.toLowerCase() + ' · ' + esc(o.orderNo) + '</h2><button class="modal-close" data-oclose aria-label="Close">&times;</button></div>' +
            '<form id="o-entry-form">' + (useDate ? dateF : '') + fields + '<button type="submit" class="submit-btn">' + (e ? 'Save changes' : 'Save') + '</button></form>';
        openModal('order-entry-modal');
    }

    function updateMatTotal() {
        const el = document.getElementById('oe-total');
        if (el) el.textContent = money(num(val('oe-qty')) * num(val('oe-ucost')));
    }

    async function submitEntry() {
        const en = ui.entry, o = en && getOrder(en.orderId);
        if (!o) return;
        const t = localToday();
        let item = en.itemId != null ? getItem(en.itemId) : null;
        if (!item && val('oe-itemsel')) item = getItem(Number(val('oe-itemsel')));

        // ----- item details (no date) -----
        if (en.kind === 'item') {
            const name = val('oi-name').trim(), qty = num(val('oi-qty')), price = num(val('oi-price'));
            const ps = val('oi-ps'), pe = val('oi-pe');
            if (!name || qty < 1) return toast('Enter the item name and a quantity of at least 1', 'error');
            if (ps && pe && pe < ps) return toast('The finish date is before the start date', 'error');
            const d = {
                name: name, description: val('oi-desc').trim(), qty: qty, unitPrice: price, plannedStart: ps, plannedEnd: pe,
                measurements: { l: num(val('oi-l')) || '', w: num(val('oi-w')) || '', h: num(val('oi-h')) || '', unit: val('oi-unit') || 'cm', note: val('oi-mnote').trim() }
            };
            if (en.entryId) {
                const it = getItem(en.entryId);
                if (!it) return;
                if (qty < Core.itemProduced(it) && !confirm('You have logged ' + Core.itemProduced(it) + ' units made, which is more than the new quantity. Continue?')) return;
                Object.assign(it, d);
                closeModal('order-entry-modal');
                return commit(o, { items: [it], msg: 'Item updated' });
            }
            const added = val('oi-date') || t;
            if (added < o.orderDate || added > t) return toast('Choose a date between the order date and today', 'error');
            d.addedDate = added;
            const rec = await addItemRec(makeItem(o, d, itemsOf(o).length));
            closeModal('order-entry-modal');
            ui.itemId = rec.id;
            return commit(o, { msg: 'Item added' });
        }

        const date = val('oe-date');
        if (date > t) return toast('The date cannot be in the future', 'error');
        if (date < o.orderDate) return toast('The date is before the order was opened (' + formatDate(o.orderDate) + ')', 'error');
        const upsert = (list, rec) => {
            const i = en.entryId ? list.findIndex(x => x.id === en.entryId) : -1;
            if (i > -1) { rec.loggedOn = list[i].loggedOn; list[i] = rec; }
            else { rec.loggedOn = t; list.push(rec); }
        };
        const id = en.entryId || genId();
        const touched = [];

        if (en.kind === 'payment') {
            const amount = num(val('oe-amount'));
            if (amount <= 0) return toast('Enter the amount received', 'error');
            const others = o.payments.filter(p => p.id !== en.entryId).reduce((s, p) => s + num(p.amount), 0);
            const over = others + amount - Core.total(o);
            if (over > 0 && !confirm('This is ' + money(over) + ' more than the order value. Record it anyway?')) return;
            upsert(o.payments, { id: id, date: date, amount: amount, method: val('oe-method'), ref: val('oe-ref').trim(), note: val('oe-note').trim() });
            advanceTo(o, 'deposit', date);
        } else if (en.kind === 'cost') {
            const amount = num(val('oe-amount')), name = val('oe-name').trim();
            if (amount <= 0 || !name) return toast('Enter what it was for and the amount', 'error');
            const cat = val('oe-cat');
            const rec = { id: id, date: date, category: cat, name: name, qty: 1, unit: 'pc', unitCost: amount, amount: amount, supplier: val('oe-supplier').trim() };
            const target = val('oe-applies') ? getItem(Number(val('oe-applies'))) : null;
            if (target) { upsert(target.costs, rec); touched.push(target); } else upsert(o.costs, rec);
            if (cat === 'material') advanceTo(o, 'materials', date);
        } else {
            if (!item) return toast('Choose an item', 'error');
            touched.push(item);
            if (en.kind === 'material') {
                const qty = num(val('oe-qty')), uc = num(val('oe-ucost')), name = val('oe-name').trim();
                if (!name || qty <= 0 || uc <= 0) return toast('Enter the material, quantity and unit cost', 'error');
                upsert(item.costs, { id: id, date: date, category: 'material', name: name, qty: qty, unit: val('oe-unit').trim() || 'pc', unitCost: uc, amount: Math.round(qty * uc * 100) / 100, supplier: val('oe-supplier').trim() });
                advanceTo(o, 'materials', date);
            } else if (en.kind === 'icost') {
                const amount = num(val('oe-amount')), name = val('oe-name').trim();
                if (amount <= 0 || !name) return toast('Enter what it was for and the amount', 'error');
                upsert(item.costs, { id: id, date: date, category: val('oe-cat'), name: name, qty: 1, unit: 'pc', unitCost: amount, amount: amount, supplier: val('oe-supplier').trim() });
            } else {
                const units = num(val('oe-units')), note = val('oe-note').trim();
                if (units <= 0 && !note) return toast('Enter units made or a note about the day', 'error');
                upsert(item.progress, { id: id, date: date, units: units, hours: num(val('oe-hours')), note: note });
                advanceFromProgress(o, date);
            }
        }
        closeModal('order-entry-modal');
        await commit(o, { items: touched, msg: en.entryId ? 'Saved' : 'Added' });
    }

    async function deleteEntry(kind, eid, item) {
        const o = item ? getOrder(item.orderId) : getOrder(ui.detailId);
        if (!o || !confirm('Delete this entry?')) return;
        if (kind === 'payment') o.payments = o.payments.filter(x => x.id !== eid);
        else if (kind === 'cost') o.costs = o.costs.filter(x => x.id !== eid);
        else if (item && kind === 'progress') item.progress = item.progress.filter(x => x.id !== eid);
        else if (item) item.costs = item.costs.filter(x => x.id !== eid);
        await commit(o, { items: item ? [item] : [], msg: 'Deleted' });
    }

    async function deleteItem(item) {
        const o = getOrder(item.orderId);
        if (!o) return;
        if (itemsOf(o).length <= 1) return toast('An order needs at least one item. Delete the order instead.', 'warning');
        if (!confirm('Remove "' + item.name + '" from ' + o.orderNo + '? Its materials, costs and progress are removed too.')) return;
        await removeItemRec(item);
        closeModal('order-item-modal');
        ui.itemId = null;
        await commit(o, { msg: 'Item removed' });
    }

    // ============================================
    // ACTION MODAL: deliver / postpone / cancel / terminate
    // ============================================
    function openAction(kind, orderId) {
        const o = getOrder(orderId);
        if (!o) return;
        ui.action = { kind: kind, orderId: orderId };
        const t = localToday(), min = o.orderDate;
        const dateF = lbl => '<div class="form-group"><label for="oa-date">' + lbl + '</label><input id="oa-date" type="date" required min="' + min + '" max="' + t + '" value="' + t + '"></div>';
        let title, fields, btn, cls = '';
        if (kind === 'deliver') {
            title = 'Deliver'; btn = '🚚 Mark delivered';
            const out = Core.outstanding(o), pct = Core.percent(o);
            fields = dateF('Delivery date') +
                (pct < 100 && Core.units(o) > 0 ? '<p class="o-hint warn">Only ' + Core.produced(o) + ' of ' + Core.units(o) + ' units are logged as made.</p>' : '') +
                '<div class="form-group"><label for="oa-by">Received by</label><input id="oa-by" placeholder="Name of person who received it"></div>' +
                '<p class="o-hint">Balance due: <b>' + money(out) + '</b>' + (out > 0 ? '. The order stays open until it is paid in full.' : '') + '</p>' +
                (out > 0 ? '<div class="form-row"><div class="form-group"><label for="oa-pay">Paid on delivery</label><input id="oa-pay" type="number" min="0" max="' + out + '" step="1" placeholder="0"></div>' +
                    '<div class="form-group"><label for="oa-method">Method</label><select id="oa-method"><option value="cash">Cash</option><option value="mpesa">M-Pesa</option><option value="bank">Bank</option><option value="other">Other</option></select></div></div>' : '') +
                '<div class="form-group"><label for="oa-note">Note</label><input id="oa-note"></div>';
        } else if (kind === 'postpone') {
            title = 'Postpone'; btn = '⏸ Postpone order';
            fields = dateF('Date postponed') +
                '<div class="form-group"><label for="oa-reason">Reason</label><input id="oa-reason" required placeholder="e.g. Client asked to wait until payday"></div>' +
                '<div class="form-group"><label for="oa-resume">Resume on</label><input id="oa-resume" type="date" required min="' + t + '"></div>';
        } else {
            const term = kind === 'terminate';
            title = term ? 'Terminate' : 'Cancel'; btn = term ? 'Terminate order' : 'Cancel order'; cls = 'danger';
            const paid = Core.paid(o);
            fields = '<p class="o-hint">' + (term ? 'Terminate when you end the order, for example the client stopped responding or did not pay.' : 'Cancel when the client withdraws the order.') + '</p>' +
                dateF(term ? 'Date terminated' : 'Date cancelled') +
                '<div class="form-group"><label for="oa-reason">Reason</label><input id="oa-reason" required placeholder="What happened?"></div>' +
                '<p class="o-hint">Received so far: <b>' + money(paid) + '</b> · costs already spent: <b>' + money(Core.costs(o).total) + '</b></p>' +
                (paid > 0 ? '<div class="form-group"><label for="oa-refund">Refund to client (Ksh)</label><input id="oa-refund" type="number" min="0" max="' + paid + '" step="1" placeholder="0 = keep everything"></div>' : '');
        }
        body('order-action-modal').innerHTML =
            '<div class="modal-header"><h2>' + title + ' · ' + esc(o.orderNo) + '</h2><button class="modal-close" data-oclose aria-label="Close">&times;</button></div>' +
            '<form id="o-action-form">' + fields + '<button type="submit" class="submit-btn ' + cls + '">' + btn + '</button></form>';
        openModal('order-action-modal');
    }

    async function submitAction() {
        const a = ui.action, o = a && getOrder(a.orderId);
        if (!o) return;
        const date = val('oa-date'), t = localToday();
        if (date > t) return toast('The date cannot be in the future', 'error');
        if (date < o.orderDate) return toast('The date is before the order date', 'error');
        let msg = '';
        if (a.kind === 'deliver') {
            const by = val('oa-by').trim(), pay = num(val('oa-pay'));
            if (pay > Core.outstanding(o)) return toast('Payment is more than the balance', 'error');
            if (pay > 0) o.payments.push({ id: genId(), date: date, amount: pay, method: val('oa-method') || 'cash', ref: '', note: 'Paid on delivery', loggedOn: t });
            o.status = 'delivered'; o.stage = 'delivered';
            o.delivered = { date: date, receivedBy: by, note: val('oa-note').trim(), loggedOn: t };
            o.stageHistory.push({ stage: 'delivered', date: date });
            stampStatus(o, date, 'Delivered' + (by ? ' to ' + by : ''), 'delivered');
            msg = '🚚 ' + o.orderNo + ' delivered';
        } else if (a.kind === 'postpone') {
            const reason = val('oa-reason').trim(), resume = val('oa-resume');
            if (!reason || !resume) return toast('Enter a reason and a resume date', 'error');
            o.status = 'postponed'; o.postponed = { date: date, reason: reason, resumeDate: resume }; o.dueDate = resume;
            stampStatus(o, date, 'Postponed until ' + shortDate(resume) + ': ' + reason, 'postponed');
            msg = '⏸ ' + o.orderNo + ' postponed';
        } else {
            const reason = val('oa-reason').trim(), refund = num(val('oa-refund'));
            if (!reason) return toast('Enter a reason', 'error');
            if (refund > Core.paid(o)) return toast('The refund is more than the amount received', 'error');
            o.status = a.kind === 'terminate' ? 'terminated' : 'cancelled';
            o.closed = { date: date, reason: reason };
            o.refund = refund > 0 ? { date: date, amount: refund } : null;
            stampStatus(o, date, (a.kind === 'terminate' ? 'Terminated: ' : 'Cancelled: ') + reason + (refund > 0 ? ' (refunded ' + money(refund) + ')' : ''), o.status);
            msg = o.orderNo + (a.kind === 'terminate' ? ' terminated' : ' cancelled');
        }
        closeModal('order-action-modal');
        await commit(o, { msg: msg });
    }

    // ---------- one-click state changes ----------
    async function setStage(o, key) {
        if (key === o.stage || o.status !== 'active') return;
        const back = Core.stageIndex(key) < Core.stageIndex(o.stage);
        if (back && !confirm('Move ' + o.orderNo + ' back to "' + STAGES[Core.stageIndex(key)].label + '"?')) return;
        const t = localToday();
        o.stage = key;
        o.stageHistory.push({ stage: key, date: t, back: back || undefined });
        if (key === 'ready') o.readyDate = o.readyDate || t;
        else if (Core.stageIndex(key) < Core.stageIndex('ready')) o.readyDate = null;
        await commit(o);
    }
    async function markReady(o) {
        if (Core.percent(o) < 100 && Core.units(o) > 0 && !confirm('Only ' + Core.produced(o) + ' of ' + Core.units(o) + ' units are logged as made. Mark ready anyway?')) return;
        await setStage(o, 'ready');
    }
    async function resume(o) {
        o.status = 'active'; o.postponed = null;
        stampStatus(o, localToday(), 'Resumed', 'active');
        await commit(o, { msg: '▶ ' + o.orderNo + ' resumed' });
    }
    async function reopen(o) {
        if (!confirm('Reopen ' + o.orderNo + '? The cancellation' + (o.refund ? ' and refund' : '') + ' will be removed from the timeline.')) return;
        o.status = 'active'; o.closed = null; o.refund = null;
        stampStatus(o, localToday(), 'Reopened', 'active');
        await commit(o, { msg: '↩ ' + o.orderNo + ' reopened' });
    }
    async function undoDelivery(o) {
        if (!confirm('Undo the delivery of ' + o.orderNo + '? The sale will be removed from the timeline.')) return;
        const t = localToday();
        o.status = 'active'; o.delivered = null; o.completedDate = null; o.stage = 'ready';
        o.readyDate = o.readyDate || t;
        o.stageHistory.push({ stage: 'ready', date: t, back: true });
        stampStatus(o, t, 'Delivery undone', 'active');
        await commit(o, { msg: 'Delivery undone' });
    }
    async function deleteOrder(o) {
        if (!confirm('Delete ' + o.orderNo + ' (' + o.clientName + ') with all its items, payments, costs and timeline entries?\n\nThis cannot be undone. To keep a record, cancel it instead.')) return;
        for (const ev of AppState.events.filter(e => e.orderId === o.id)) await removeEvent(ev);
        for (const it of itemsOf(o)) await removeItemRec(it);
        try { await window.db.delete('orders', o.id); } catch (e) { console.warn('DB delete (orders) failed:', e); }
        AppState.orders = orders().filter(x => x.id !== o.id);
        closeModal('order-item-modal'); closeModal('order-detail-modal');
        ui.detailId = null; ui.itemId = null;
        refresh();
        toast('Order deleted');
    }

    // ============================================
    // EVENT HANDLERS (installed once)
    // ============================================
    function installHandlers() {
        if (ui.ready) return;
        ui.ready = true;

        document.addEventListener('click', ev => {
            const close = ev.target.closest('[data-oclose]');
            if (close) { const m = close.closest('.modal'); if (m) m.classList.remove('visible'); return; }
            const el = ev.target.closest('[data-oact]');
            if (!el) return;
            const act = el.dataset.oact;
            const item = el.dataset.iid != null ? getItem(Number(el.dataset.iid)) : (act.startsWith('i-') ? getItem(ui.itemId) : null);
            const o = act === 'open' ? getOrder(Number(el.dataset.id)) : (item ? getOrder(item.orderId) : getOrder(ui.detailId));

            switch (act) {
                case 'new': openForm(null, false); return;
                case 'new-late': openForm(null, true); return;
                case 'open': if (o) openDetail(o.id); return;
                case 'open-item': if (item) openItem(item.id); return;
                case 'add-item-row': document.getElementById('of-items').insertAdjacentHTML('beforeend', itemRow()); return;
                case 'rm-item': {
                    if (document.querySelectorAll('#of-items .oi-row').length > 1) { el.closest('.oi-row').remove(); updateFormTotal(); }
                    else toast('An order needs at least one item', 'warning');
                    return;
                }
                default: break;
            }
            if (!o) return;
            switch (act) {
                case 'edit': closeModal('order-detail-modal'); openForm(o.id); break;
                case 'pay': openEntry('payment', o.id); break;
                case 'cost': openEntry('cost', o.id); break;
                case 'mat': openEntry('material', o.id); break;
                case 'prog': openEntry('progress', o.id); break;
                case 'add-item': openEntry('item', o.id); break;
                case 'i-edit': openEntry('item', o.id, item.id); break;
                case 'i-mat': openEntry('material', o.id, null, item.id); break;
                case 'i-cost': openEntry('icost', o.id, null, item.id); break;
                case 'i-prog': openEntry('progress', o.id, null, item.id); break;
                case 'i-del': deleteItem(item); break;
                case 'e-edit': openEntry(el.dataset.kind, o.id, el.dataset.eid, item ? item.id : null); break;
                case 'e-del': deleteEntry(el.dataset.kind, el.dataset.eid, item); break;
                case 'setstage': setStage(o, el.dataset.stage); break;
                case 'ready': markReady(o); break;
                case 'deliver': case 'postpone': case 'cancel': case 'terminate': openAction(act, o.id); break;
                case 'resume': resume(o); break;
                case 'reopen': reopen(o); break;
                case 'undo': undoDelivery(o); break;
                case 'delete': deleteOrder(o); break;
                default: break;
            }
        });

        document.addEventListener('submit', ev => {
            const id = ev.target.id;
            if (id === 'o-form') { ev.preventDefault(); submitForm(); }
            else if (id === 'o-entry-form') { ev.preventDefault(); submitEntry(); }
            else if (id === 'o-action-form') { ev.preventDefault(); submitAction(); }
        });

        document.addEventListener('input', ev => {
            const t = ev.target;
            if (t.id === 'of-date') { updateDateHint(); syncDepDate(); }
            else if (t.id === 'of-dep-date') t.dataset.touched = '1';
            else if (t.id === 'oe-qty' || t.id === 'oe-ucost') updateMatTotal();
            else if (t.closest && t.closest('#o-form') && (t.classList.contains('oi-qty') || t.classList.contains('oi-price') || t.id === 'of-discount')) updateFormTotal();
        });

        // Re-use phone / address of a returning client
        document.addEventListener('change', ev => {
            if (ev.target.id !== 'of-client') return;
            const prev = orders().slice().reverse().find(x => x.clientName.toLowerCase() === ev.target.value.trim().toLowerCase());
            if (!prev) return;
            if (!val('of-phone')) document.getElementById('of-phone').value = prev.clientPhone || '';
            if (!val('of-address')) document.getElementById('of-address').value = prev.address || '';
        });
    }

    // ---------- public API ----------
    window.OrdersEngine = OrdersEngine;
    window.renderOrders = renderOrders;
})();
