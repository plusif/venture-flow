// ============================================
// ORDERS MODULE
// Client orders from registration to completion:
// registered -> deposit -> materials -> making (daily progress)
// -> ready -> delivered -> paid in full = complete
// Side exits: postponed, cancelled, terminated
//
// Every money movement is mirrored into the Timeline as a linked
// event (sourceKey "order:<id>:<key>") so Net Position, Dashboard and
// Advisor stay correct and nothing is counted twice.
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
    const FILTERS = [
        ['all', 'All'], ['active', 'Active'], ['overdue', 'Overdue'],
        ['owing', 'Owing'], ['postponed', 'Postponed'], ['closed', 'Closed']
    ];

    // ---------- small helpers ----------
    const esc = s => escapeHtml(s == null ? '' : String(s));
    const money = n => formatCurrency(n || 0);
    const genId = () => (typeof generateId === 'function' ? generateId() : Date.now() + '_' + Math.random().toString(36).slice(2, 8));
    const num = v => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };

    // Local (not UTC) calendar date - correct for Kenya after midnight
    function localToday() {
        const d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    function parseDay(s) { return new Date(s + 'T00:00:00'); }
    function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
    function shiftDay(s, n) { const d = parseDay(s); d.setDate(d.getDate() + n); return ymd(d); }
    function dateOf(iso) { try { return iso ? ymd(new Date(iso)) : ''; } catch (e) { return ''; } }
    // An entry is "late" when its date is earlier than the day it was recorded
    const isLate = e => !!(e && e.loggedOn && e.date < e.loggedOn);
    function daysBetween(a, b) { return Math.round((parseDay(b) - parseDay(a)) / 86400000); }
    function shortDate(s) {
        try { return parseDay(s).toLocaleDateString('en-KE', { day: 'numeric', month: 'short' }); }
        catch (e) { return s; }
    }
    function userId() {
        return (typeof Auth !== 'undefined' && Auth.isLoggedIn()) ? Auth.getUserFilter() : 'dev_user';
    }
    function originDate() {
        const v = AppState.currentVenture;
        return v ? v.originDate : '1970-01-01';
    }
    function orders() {
        if (!AppState.orders) AppState.orders = [];
        return AppState.orders;
    }
    function getOrder(id) { return orders().find(o => o.id === id); }
    function toast(msg, type) { if (typeof showToast === 'function') showToast(msg, type || 'success'); }

    // ============================================
    // CORE: pure calculations (no DOM)
    // ============================================
    const Core = {
        subtotal(o) { return (o.items || []).reduce((s, i) => s + num(i.qty) * num(i.unitPrice), 0); },
        total(o) { return Math.max(0, Core.subtotal(o) - num(o.discount)); },
        units(o) { return (o.items || []).reduce((s, i) => s + num(i.qty), 0); },
        paid(o) { return (o.payments || []).reduce((s, p) => s + num(p.amount), 0); },
        refunded(o) { return o.refund ? num(o.refund.amount) : 0; },
        netPaid(o) { return Core.paid(o) - Core.refunded(o); },
        // What the client still owes. Nothing is owed on cancelled/terminated orders.
        outstanding(o) {
            if (o.status === 'cancelled' || o.status === 'terminated') return 0;
            return Math.max(0, Core.total(o) - Core.netPaid(o));
        },
        produced(o) { return (o.progress || []).reduce((s, p) => s + num(p.units), 0); },
        percent(o) {
            const u = Core.units(o);
            return u > 0 ? Math.min(100, Math.round(Core.produced(o) / u * 100)) : 0;
        },
        costs(o) {
            const by = { material: 0, labour: 0, transport: 0, other: 0, total: 0 };
            (o.costs || []).forEach(c => {
                const k = (c.category in by && c.category !== 'total') ? c.category : 'other';
                by[k] += num(c.amount);
                by.total += num(c.amount);
            });
            return by;
        },
        stageIndex(k) { return STAGES.findIndex(s => s.key === k); },
        isComplete(o) { return o.status === 'delivered' && Core.outstanding(o) <= 0; },
        isOpen(o) { return o.status === 'active' || o.status === 'postponed'; },
        isOverdue(o, t) { return o.status === 'active' && !!o.dueDate && o.dueDate < t; },
        isClosed(o) { return o.status === 'cancelled' || o.status === 'terminated' || Core.isComplete(o); },
        lastProgressDate(o) {
            return (o.progress || []).reduce((m, p) => (p.date > m ? p.date : m), '');
        }
    };

    function stateOf(o, t) {
        if (Core.isComplete(o)) return { label: 'Complete', cls: 'complete' };
        if (o.status === 'delivered') return { label: 'Awaiting payment', cls: 'owing' };
        if (Core.isOverdue(o, t)) return { label: 'Overdue', cls: 'overdue' };
        return { label: STATUS_LABEL[o.status] || o.status, cls: o.status };
    }
    function itemsSummary(o) {
        const it = o.items || [];
        if (!it.length) return '—';
        const s = it[0].qty + ' × ' + it[0].name;
        return it.length > 1 ? s + ' +' + (it.length - 1) + ' more' : s;
    }

    // ============================================
    // PERSISTENCE
    // ============================================
    async function saveOrder(o) {
        try { await window.db.put('orders', o); }
        catch (e) { console.warn('DB put (orders) failed, memory only:', e); }
    }
    function nextOrderNo() {
        let max = 0;
        orders().forEach(o => {
            const m = /(\d+)$/.exec(o.orderNo || '');
            if (m) max = Math.max(max, parseInt(m[1], 10));
        });
        return 'ORD-' + String(max + 1).padStart(3, '0');
    }

    // ============================================
    // TIMELINE SYNC
    // Builds the linked events an order should have, then reconciles.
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
        (o.costs || []).forEach(c => {
            m['cost:' + c.id] = {
                date: c.date, type: 'friction', category: 'expense', amount: num(c.amount),
                description: '🪵 ' + no + ' ' + (COST_LABEL[c.category] || 'Cost').toLowerCase() + ': ' + c.item + (c.supplier ? ' (' + c.supplier + ')' : '')
            };
        });
        if (o.readyDate && Core.stageIndex(o.stage) >= Core.stageIndex('ready')) {
            m.ready = {
                date: o.readyDate, type: 'support', category: 'production_completion', amount: 0,
                description: '✅ ' + no + ' ready: ' + itemsSummary(o)
            };
        }
        if (o.delivered) {
            m.deliver = {
                date: o.delivered.date, type: 'support', category: 'sale', amount: 0,
                description: '🚚 ' + no + ' delivered to ' + cl + ' — order value ' + money(Core.total(o))
            };
        }
        if (o.closed) {
            m.close = {
                date: o.closed.date, type: 'friction', category: 'order_cancelled', amount: 0,
                description: '❌ ' + no + (o.status === 'terminated' ? ' terminated' : ' cancelled') + ' (' + cl + '): ' + o.closed.reason
            };
        }
        if (o.refund) {
            m.refund = {
                date: o.refund.date, type: 'friction', category: 'order_refund', amount: num(o.refund.amount),
                description: '↩️ ' + no + ' refund to ' + cl
            };
        }
        if (o.status === 'postponed' && o.postponed) {
            m.postpone = {
                date: o.postponed.date, type: 'friction', category: 'delay', amount: 0,
                description: '⏸ ' + no + ' postponed until ' + o.postponed.resumeDate + ': ' + o.postponed.reason
            };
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

        // 1. remove linked events that no longer apply
        for (const ev of AppState.events.filter(e => e.orderId === o.id)) {
            const key = ev.sourceKey ? ev.sourceKey.slice(prefix.length) : null;
            if (!key || !(key in specs)) await removeEvent(ev);
        }
        // 2. create / update the rest
        for (const key of Object.keys(specs)) {
            const s = specs[key];
            const rec = {
                date: s.date, type: s.type, category: s.category, amount: s.amount,
                description: s.description, ventureId: o.ventureId, userId: o.userId,
                lateEntry: s.date < today, orderId: o.id, sourceKey: prefix + key
            };
            const ev = AppState.events.find(e => e.sourceKey === rec.sourceKey);
            if (ev) {
                const changed = ['date', 'type', 'category', 'amount', 'description'].some(k => ev[k] !== rec[k]);
                if (changed) {
                    Object.assign(ev, rec);
                    try { await window.db.put('events', ev); } catch (e) { console.warn('DB put (event) failed:', e); }
                }
            } else {
                try { rec.id = await window.db.add('events', rec); }
                catch (e) { console.warn('DB add (event) failed, memory only:', e); rec.id = Date.now() * 1000 + Math.floor(Math.random() * 1000); }
                AppState.events.push(rec);
            }
        }
        AppState.events.sort((a, b) => new Date(a.date) - new Date(b.date));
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

    async function commit(o, opts) {
        opts = opts || {};
        const justDone = updateCompletion(o);
        await syncAll(o);
        await saveOrder(o);
        refresh();
        if (justDone) toast('🎉 ' + o.orderNo + ' complete: delivered and paid in full', 'success');
        else if (opts.msg) toast(opts.msg, 'success');
    }

    // ============================================
    // ENGINE (dashboard card + advisor rules)
    // ============================================
    const OrdersEngine = {
        Core: Core, STAGES: STAGES, eventSpecs: eventSpecs, syncAll: syncAll, localToday: localToday,
        total: Core.total,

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
            return '<div class="dashboard-section"><h3>🧾 Orders</h3>' +
                row('Active orders', s.active + ' (' + money(s.activeValue) + ')', 'support') +
                row('Being made', s.inProduction, '') +
                row('Ready for delivery', s.ready, '') +
                row('Overdue', s.overdue, s.overdue ? 'friction' : '') +
                row('Balances on open orders', money(s.openBalance), '') +
                row('Delivered, still to collect', money(s.toCollect), s.toCollect ? 'friction' : 'support') +
                row('Completed', s.complete, 'support') + '</div>';
            function row(l, v, c) {
                return '<div class="signal-row"><span class="signal-label">' + l + '</span><span class="signal-value ' + c + '">' + v + '</span></div>';
            }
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
    // UI STATE
    // ============================================
    const ui = { filter: 'all', query: '', detailId: null, formEditId: null, entry: null, action: null, ready: false };

    function isVisible(id) { const el = document.getElementById(id); return !!(el && el.classList.contains('visible')); }
    function openModal(id) { const el = document.getElementById(id); if (el) el.classList.add('visible'); }
    function closeModal(id) { const el = document.getElementById(id); if (el) el.classList.remove('visible'); }
    function body(id) { return document.querySelector('#' + id + ' .modal-content'); }
    function val(id) { const el = document.getElementById(id); return el ? el.value : ''; }

    function mount() {
        if (document.getElementById('o-modals')) return;
        const wrap = document.createElement('div');
        wrap.id = 'o-modals';
        wrap.innerHTML = ['order-form-modal', 'order-detail-modal', 'order-entry-modal', 'order-action-modal']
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
    }

    // ============================================
    // ORDERS LIST
    // ============================================
    function matchesFilter(o, t) {
        switch (ui.filter) {
            case 'active': return o.status === 'active';
            case 'overdue': return Core.isOverdue(o, t);
            case 'owing': return o.status === 'delivered' && Core.outstanding(o) > 0;
            case 'postponed': return o.status === 'postponed';
            case 'closed': return Core.isClosed(o);
            default: return true;
        }
    }

    function sortOrders(list) {
        return list.slice().sort((a, b) => {
            const ao = Core.isOpen(a) ? 0 : 1, bo = Core.isOpen(b) ? 0 : 1;
            if (ao !== bo) return ao - bo;
            if (ao === 0) return (a.dueDate || '9999') < (b.dueDate || '9999') ? -1 : 1;
            return (b.orderDate || '') < (a.orderDate || '') ? -1 : 1;
        });
    }

    function cardHTML(o, t) {
        const st = stateOf(o, t), si = Core.stageIndex(o.stage);
        const total = Core.total(o), net = Core.netPaid(o), out = Core.outstanding(o);
        const pct = total > 0 ? Math.max(0, Math.min(100, Math.round(net / total * 100))) : 0;
        const fin = o.stage === 'delivered';
        const steps = STAGES.map((s, i) => '<i class="' + (i < si || fin ? 'done' : i === si ? 'cur' : '') + '" title="' + s.label + '"></i>').join('');
        let due = '';
        if (o.dueDate && Core.isOpen(o)) {
            const left = daysBetween(t, o.dueDate);
            due = left < 0 ? '<span class="late">' + Math.abs(left) + 'd overdue</span>' : 'Due ' + shortDate(o.dueDate);
        }
        const moneyLine = (o.status === 'cancelled' || o.status === 'terminated')
            ? '<span>Value ' + money(total) + '</span><span>Kept ' + money(net) + '</span>'
            : '<span>Value ' + money(total) + '</span><span>Paid ' + money(net) + '</span><span class="' + (out > 0 ? 'owed' : 'ok') + '">' + (out > 0 ? 'Owes ' + money(out) : 'Paid in full') + '</span>';
        return '<div class="order-card st-' + st.cls + (o.lateEntry ? ' is-late' : '') + '" data-oact="open" data-id="' + o.id + '">' +
            '<div class="oc-top"><div><span class="oc-no">' + esc(o.orderNo) + '</span>' + (o.lateEntry ? ' <span class="o-late-tag">📝 Late entry</span>' : '') + '<div class="oc-client">' + esc(o.clientName) + '</div></div>' +
            '<span class="o-badge ' + st.cls + '">' + st.label + '</span></div>' +
            '<div class="oc-items">' + esc(itemsSummary(o)) + '</div>' +
            '<div class="o-steps">' + steps + '</div>' +
            '<div class="oc-money">' + moneyLine + '</div>' +
            '<div class="o-bar"><i style="width:' + pct + '%"></i></div>' +
            '<div class="oc-foot"><span>' + STAGES[si].icon + ' ' + STAGES[si].label + (o.stage === 'production' ? ' · ' + Core.percent(o) + '%' : '') + '</span><span>' + due + '</span></div>' +
            '</div>';
    }

    function renderOrders() {
        const container = document.getElementById('orders-container');
        if (!container) return;
        mount();
        installHandlers();

        if (!AppState.currentVenture) {
            container.innerHTML = '<div class="empty-state"><span class="empty-icon">🏢</span><p>Create a venture first.</p></div>';
            return;
        }
        const t = localToday(), list = orders(), s = OrdersEngine.getSummary();
        const q = ui.query.trim().toLowerCase();
        const shown = sortOrders(list.filter(o => matchesFilter(o, t) &&
            (!q || (o.clientName + ' ' + o.orderNo + ' ' + itemsSummary(o)).toLowerCase().includes(q))));

        const chips = FILTERS.map(f => {
            const n = list.filter(o => { const keep = ui.filter; ui.filter = f[0]; const r = matchesFilter(o, t); ui.filter = keep; return r; }).length;
            return '<button type="button" class="o-chip ' + (ui.filter === f[0] ? 'on' : '') + '" data-oact="filter" data-f="' + f[0] + '">' + f[1] + ' <b>' + n + '</b></button>';
        }).join('');

        let html = '<div class="o-addrow"><button type="button" class="add-btn" data-oact="new">＋ New Order</button>' +
            '<button type="button" class="add-btn secondary" data-oact="new-late">📝 Late Entry</button></div>' +
            '<div class="o-summary">' +
            '<div><b>' + s.active + '</b><span>Active</span></div>' +
            '<div class="' + (s.overdue ? 'bad' : '') + '"><b>' + s.overdue + '</b><span>Overdue</span></div>' +
            '<div class="' + (s.toCollect ? 'bad' : '') + '"><b>' + money(s.toCollect) + '</b><span>To collect</span></div></div>';

        if (list.length) {
            html += '<input type="search" id="o-search" class="o-search" placeholder="Search client, order no. or item" value="' + esc(ui.query) + '">' +
                '<div class="o-chips">' + chips + '</div>';
        }
        if (!shown.length) {
            html += list.length
                ? '<div class="empty-state"><p>No orders match this filter.</p></div>'
                : '<div class="empty-state"><span class="empty-icon">🧾</span><p>No orders yet.</p><p style="font-size:12px;">Register your first client order to track it from deposit to delivery.</p></div>';
        } else {
            html += shown.map(o => cardHTML(o, t)).join('');
        }
        if (list.length) html += '<button type="button" class="o-btn" data-oact="export" style="margin-top:8px;">📊 Export orders (CSV)</button>';

        const keepFocus = document.activeElement && document.activeElement.id === 'o-search';
        container.innerHTML = html;
        if (keepFocus) { const el = document.getElementById('o-search'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }
    }

    // ============================================
    // ORDER DETAIL
    // ============================================
    function secPipeline(o) {
        const si = Core.stageIndex(o.stage);
        const stamp = key => {
            const h = (o.stageHistory || []).filter(x => x.stage === key && !x.back).pop();
            return h ? shortDate(h.date) : '';
        };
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
            else if (k === 'deposit') main = b('cost', '＋ Log materials', 'primary');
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
        h += r('Costs so far', money(c.total), c.total ? 'friction' : '', c.total ? 'materials ' + money(c.material) + ' · labour ' + money(c.labour) : '');
        h += r(closedOut ? 'Result' : 'Expected profit', money(profit), profit >= 0 ? 'support' : 'friction',
            !closedOut && total > 0 ? Math.round(profit / total * 100) + '% margin' : '');
        return h + '</div>';
    }

    function secItems(o) {
        const rows = (o.items || []).map(i =>
            '<div class="o-row"><div class="o-row-main"><b>' + esc(i.qty) + ' × ' + esc(i.name) + '</b>' +
            (i.spec ? '<small>' + esc(i.spec) + '</small>' : '') + '</div>' +
            '<div class="o-row-amt">' + money(num(i.qty) * num(i.unitPrice)) + '<small>@ ' + money(i.unitPrice) + '</small></div></div>').join('');
        return '<div class="o-sec"><h4>Items <button type="button" class="o-link" data-oact="edit">Edit</button></h4>' + rows + '</div>';
    }

    function entryRow(kind, eid, main, sub, amt, late) {
        return '<div class="o-row"><div class="o-row-main"><b>' + main + '</b><small>' + (late ? '<span class="o-late-tag">📝 Late</span> ' : '') + sub + '</small></div>' +
            '<div class="o-row-amt">' + (amt || '') + '</div>' +
            '<div class="o-row-btns"><button type="button" class="edit-btn-sm" data-oact="e-edit" data-kind="' + kind + '" data-eid="' + eid + '" aria-label="Edit">✎</button>' +
            '<button type="button" class="delete-btn" data-oact="e-del" data-kind="' + kind + '" data-eid="' + eid + '" aria-label="Delete">✕</button></div></div>';
    }

    function secPayments(o) {
        const labels = payLabels(o);
        const list = (o.payments || []).slice().sort((a, b) => a.date < b.date ? -1 : 1);
        let h = '<div class="o-sec"><h4>Payments <button type="button" class="o-link" data-oact="pay">＋ Add</button></h4>';
        h += list.length ? list.map(p => entryRow('payment', p.id,
            labels[p.id] + ' · ' + shortDate(p.date),
            esc((METHOD_LABEL[p.method] || 'Cash') + (p.ref ? ' · ' + p.ref : '') + (p.note ? ' · ' + p.note : '')),
            '<span class="support">' + money(p.amount) + '</span>', isLate(p))).join('') : '<p class="o-none">No payment received yet.</p>';
        if (o.refund) {
            h += '<div class="o-row"><div class="o-row-main"><b>Refund · ' + shortDate(o.refund.date) + '</b></div><div class="o-row-amt"><span class="friction">− ' + money(o.refund.amount) + '</span></div></div>';
        }
        return h + '</div>';
    }

    function secCosts(o) {
        const list = (o.costs || []).slice().sort((a, b) => a.date < b.date ? -1 : 1);
        let h = '<div class="o-sec"><h4>Materials &amp; costs <button type="button" class="o-link" data-oact="cost">＋ Add</button></h4>';
        h += list.length ? list.map(c => entryRow('cost', c.id,
            esc(c.item), shortDate(c.date) + ' · ' + (COST_LABEL[c.category] || 'Other') + (c.supplier ? ' · ' + esc(c.supplier) : ''),
            '<span class="friction">' + money(c.amount) + '</span>', isLate(c))).join('') : '<p class="o-none">No costs logged yet.</p>';
        return h + '</div>';
    }

    function secProgress(o) {
        const t = localToday(), units = Core.units(o), made = Core.produced(o), pct = Core.percent(o);
        const log = (o.progress || []).slice().sort((a, b) => a.date < b.date ? 1 : -1);
        const byDay = {};
        (o.progress || []).forEach(p => { byDay[p.date] = (byDay[p.date] || 0) + num(p.units); });
        const first = (o.progress || []).reduce((m, p) => (!m || p.date < m ? p.date : m), '');
        let h = '<div class="o-sec"><h4>Making it <button type="button" class="o-link" data-oact="prog">＋ Log day</button></h4>';
        h += '<div class="o-prog-head"><b>' + pct + '%</b><span>' + made + ' of ' + units + ' made' + (first ? ' · day ' + (daysBetween(first, t) + 1) : '') + '</span></div>';
        h += '<div class="o-bar big"><i style="width:' + pct + '%"></i></div>';
        if (o.dueDate && made < units && Core.isOpen(o)) {
            const left = daysBetween(t, o.dueDate);
            h += '<p class="o-pace">' + (left > 0 ? 'To finish by ' + shortDate(o.dueDate) + ': about ' + (Math.ceil((units - made) / left * 10) / 10) + ' per day.' : '<span class="late">Past the due date with ' + (units - made) + ' left.</span>') + '</p>';
        }
        if (first) {
            const start = daysBetween(first, t) > 29 ? new Date(parseDay(t).getTime() - 29 * 86400000) : parseDay(first);
            const maxU = Math.max(1, ...Object.values(byDay));
            let cells = '';
            for (let d = new Date(start); d <= parseDay(t); d.setDate(d.getDate() + 1)) {
                const ds = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
                const u = byDay[ds] || 0;
                const lvl = u ? Math.min(3, Math.ceil(u / maxU * 3)) : 0;
                cells += '<i class="lv' + lvl + (ds === t ? ' today' : '') + '" title="' + shortDate(ds) + ': ' + (u ? u + ' made' : 'no work logged') + '"></i>';
            }
            h += '<div class="o-strip" aria-label="Work log, one square per day">' + cells + '</div><p class="o-legend">Each square is a day. Dashed = nothing logged.</p>';
        }
        h += log.length ? log.map(p => entryRow('progress', p.id,
            shortDate(p.date) + ' · ' + (num(p.units) ? '+' + p.units + ' made' : 'no units') + (num(p.hours) ? ' · ' + p.hours + 'h' : ''),
            esc(p.note || ''), '', isLate(p))).join('') : '<p class="o-none">Nothing logged yet. Log what you make each day.</p>';
        return h + '</div>';
    }

    function secInfo(o) {
        const r = (l, v) => v ? '<div class="signal-row"><span class="signal-label">' + l + '</span><span class="signal-value">' + v + '</span></div>' : '';
        return '<div class="o-sec"><h4>Details <button type="button" class="o-link" data-oact="edit">Edit</button></h4>' +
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

    function renderDetail() {
        const o = getOrder(ui.detailId);
        const el = body('order-detail-modal');
        if (!o || !el) return;
        const st = stateOf(o, localToday());
        el.innerHTML =
            '<div class="modal-header"><div><h2>' + esc(o.orderNo) + ' · ' + esc(o.clientName) + '</h2><span class="o-badge ' + st.cls + '">' + st.label + '</span>' + (o.lateEntry ? ' <span class="o-late-tag">📝 Late entry</span>' : '') + '</div>' +
            '<button class="modal-close" data-oclose aria-label="Close">&times;</button></div>' +
            secPipeline(o) + secActions(o) + secMoney(o) + secProgress(o) + secPayments(o) + secCosts(o) + secItems(o) + secInfo(o) + secHistory(o) +
            '<button type="button" class="o-btn danger o-delete" data-oact="delete">Delete this order</button>';
    }

    function openDetail(id) { ui.detailId = id; renderDetail(); openModal('order-detail-modal'); }

    // ============================================
    // ORDER FORM (create / edit)
    // ============================================
    function itemRow(i) {
        i = i || {};
        return '<div class="oi-row" data-iid="' + esc(i.id || '') + '">' +
            '<input class="oi-name" placeholder="Item, e.g. Shoe rack" value="' + esc(i.name || '') + '" required>' +
            '<input class="oi-qty" type="number" min="1" step="1" placeholder="Qty" value="' + esc(i.qty || '') + '" required aria-label="Quantity">' +
            '<input class="oi-price" type="number" min="0" step="1" placeholder="Price" value="' + esc(i.unitPrice != null ? i.unitPrice : '') + '" required aria-label="Unit price">' +
            '<button type="button" class="delete-btn" data-oact="rm-item" aria-label="Remove item">✕</button>' +
            '<input class="oi-spec" placeholder="Size, wood, colour, finish…" value="' + esc(i.spec || '') + '"></div>';
    }

    function openForm(id, late) {
        const o = id != null ? getOrder(id) : null;
        ui.formEditId = o ? o.id : null;
        const t = localToday();
        const asLate = !!late && !o;
        const yest = shiftDay(t, -1);
        const dateVal = o ? o.orderDate : (asLate ? yest : t);
        const clients = [...new Set(orders().map(x => x.clientName).filter(Boolean))];
        const items = o && o.items.length ? o.items.map(itemRow).join('') : itemRow({ qty: 1 });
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
            '<div class="form-group"><label>Items</label><div id="of-items">' + items + '</div>' +
            '<button type="button" class="o-btn" data-oact="add-item" style="margin-top:6px;">＋ Add another item</button></div>' +
            '<div class="form-row"><div class="form-group"><label for="of-discount">Discount (Ksh)</label><input id="of-discount" type="number" min="0" step="1" value="' + esc(o ? o.discount || '' : '') + '" placeholder="0"></div>' +
            '<div class="form-group"><label>Order value</label><div id="of-total" class="o-total">Ksh 0</div></div></div>' +
            (o ? '' : '<div class="o-dep"><label>Deposit received now (optional)</label><div class="form-row">' +
                '<div class="form-group"><input id="of-dep" type="number" min="0" step="1" placeholder="Amount"></div>' +
                '<div class="form-group"><select id="of-dep-method"><option value="mpesa">M-Pesa</option><option value="cash">Cash</option><option value="bank">Bank</option><option value="other">Other</option></select></div></div>' +
                '<div class="form-row"><div class="form-group"><label for="of-dep-date">Deposit date</label><input id="of-dep-date" type="date" min="' + dateVal + '" max="' + t + '" value="' + dateVal + '"></div>' +
                '<div class="form-group"><label for="of-dep-ref">Reference</label><input id="of-dep-ref" placeholder="M-Pesa code"></div></div></div>') +
            '<div class="form-group"><label for="of-notes">Notes</label><textarea id="of-notes" rows="2" placeholder="Anything agreed with the client">' + esc(o ? o.notes : '') + '</textarea></div>' +
            '<button type="submit" class="submit-btn">' + (o ? 'Save changes' : 'Register order') + '</button></form>';
        updateFormTotal();
        updateDateHint();
        openModal('order-form-modal');
    }

    function updateDateHint() {
        const el = document.getElementById('of-date-hint');
        if (!el) return;
        const d = val('of-date'), late = d && d < localToday();
        el.className = 'o-hint' + (late ? ' warn' : '');
        el.textContent = late ? '📝 Late entry: this order will be marked as recorded after ' + formatDate(d) + '.' : 'Dated today.';
    }
    // Keep the deposit date in step with the order date until the user sets it themselves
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
        document.querySelectorAll('#of-items .oi-row').forEach(r => {
            sub += num(r.querySelector('.oi-qty').value) * num(r.querySelector('.oi-price').value);
        });
        el.textContent = money(Math.max(0, sub - num(val('of-discount'))));
    }

    async function submitForm() {
        const t = localToday();
        const rows = [...document.querySelectorAll('#of-items .oi-row')];
        const items = rows.map(r => ({
            id: r.dataset.iid || genId(),
            name: r.querySelector('.oi-name').value.trim(),
            qty: num(r.querySelector('.oi-qty').value),
            unitPrice: num(r.querySelector('.oi-price').value),
            spec: r.querySelector('.oi-spec').value.trim()
        }));
        const client = val('of-client').trim();
        const orderDate = val('of-date'), dueDate = val('of-due');
        const discount = num(val('of-discount'));
        if (!client) return toast('Enter the client name', 'error');
        if (!items.length || items.some(i => !i.name || i.qty < 1)) return toast('Each item needs a name and a quantity of at least 1', 'error');
        if (orderDate > t) return toast('The order date cannot be in the future', 'error');
        if (orderDate < originDate()) return toast('The order date is before the venture started', 'error');
        if (dueDate && dueDate < orderDate) return toast('The due date is before the order date', 'error');
        const sub = items.reduce((s, i) => s + i.qty * i.unitPrice, 0);
        if (discount < 0 || discount > sub) return toast('The discount cannot be more than the items total', 'error');
        const dep = num(val('of-dep')), depDate = val('of-dep-date') || orderDate;
        if (dep > 0) {
            if (depDate < orderDate) return toast('The deposit date is before the order date', 'error');
            if (depDate > t) return toast('The deposit date cannot be in the future', 'error');
            if (dep > Math.max(0, sub - discount)) return toast('The deposit is more than the order value', 'error');
        }
        // Late = dated earlier than the day it is recorded (for edits, the day it was first recorded)
        const existing = ui.formEditId != null ? getOrder(ui.formEditId) : null;
        const recordedOn = existing ? (dateOf(existing.createdAt) || t) : t;

        const data = {
            clientName: client, clientPhone: val('of-phone').trim(), address: val('of-address').trim(),
            orderDate: orderDate, dueDate: dueDate || '', items: items, discount: discount, notes: val('of-notes').trim(),
            lateEntry: orderDate < recordedOn
        };

        if (ui.formEditId != null) {
            const o = getOrder(ui.formEditId);
            if (!o) return;
            Object.assign(o, data);
            closeModal('order-form-modal');
            await commit(o, { msg: 'Order updated' });
            openDetail(o.id);
            return;
        }

        const o = Object.assign({
            ventureId: AppState.currentVentureId, userId: userId(), orderNo: nextOrderNo(),
            status: 'active', stage: 'registered', stageHistory: [{ stage: 'registered', date: orderDate }],
            statusHistory: [], payments: [], costs: [], progress: [], createdAt: new Date().toISOString()
        }, data);
        try { o.id = await window.db.add('orders', o); }
        catch (e) { console.warn('DB add (orders) failed, memory only:', e); o.id = Date.now() * 1000 + Math.floor(Math.random() * 1000); }
        orders().push(o);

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
    // ENTRY MODAL: payment / cost / progress
    // ============================================
    function openEntry(kind, orderId, entryId) {
        const o = getOrder(orderId);
        if (!o) return;
        const list = kind === 'payment' ? o.payments : kind === 'cost' ? o.costs : o.progress;
        const e = entryId ? list.find(x => x.id === entryId) : null;
        ui.entry = { kind: kind, orderId: orderId, entryId: entryId || null };
        const t = localToday();
        const dateF = '<div class="form-group"><label for="oe-date">Date</label><input id="oe-date" type="date" required min="' + originDate() + '" max="' + t + '" value="' + (e ? e.date : t) + '"></div>';
        let title, fields;
        if (kind === 'payment') {
            title = 'Payment';
            const out = Core.outstanding(o);
            fields = '<p class="o-hint">Balance now: <b>' + money(out) + '</b></p>' +
                '<div class="form-group"><label for="oe-amount">Amount (Ksh)</label><input id="oe-amount" type="number" min="1" step="1" required value="' + (e ? e.amount : (o.payments.length && out ? out : '')) + '"></div>' +
                '<div class="form-row"><div class="form-group"><label for="oe-method">Method</label><select id="oe-method">' +
                Object.keys(METHOD_LABEL).map(k => '<option value="' + k + '"' + ((e ? e.method : 'mpesa') === k ? ' selected' : '') + '>' + METHOD_LABEL[k] + '</option>').join('') + '</select></div>' +
                '<div class="form-group"><label for="oe-ref">Reference</label><input id="oe-ref" value="' + esc(e ? e.ref : '') + '" placeholder="M-Pesa code"></div></div>' +
                '<div class="form-group"><label for="oe-note">Note</label><input id="oe-note" value="' + esc(e ? e.note : '') + '"></div>';
        } else if (kind === 'cost') {
            title = 'Cost';
            fields = '<div class="form-group"><label for="oe-cat">Type</label><select id="oe-cat">' +
                Object.keys(COST_LABEL).map(k => '<option value="' + k + '"' + ((e ? e.category : 'material') === k ? ' selected' : '') + '>' + COST_LABEL[k] + '</option>').join('') + '</select></div>' +
                '<div class="form-group"><label for="oe-item">What was it for?</label><input id="oe-item" required value="' + esc(e ? e.item : '') + '" placeholder="e.g. 12 boards, nails, varnish"></div>' +
                '<div class="form-row"><div class="form-group"><label for="oe-amount">Amount (Ksh)</label><input id="oe-amount" type="number" min="1" step="1" required value="' + (e ? e.amount : '') + '"></div>' +
                '<div class="form-group"><label for="oe-supplier">Bought from</label><input id="oe-supplier" value="' + esc(e ? e.supplier : '') + '" placeholder="Supplier"></div></div>';
        } else {
            title = 'Progress';
            const left = Math.max(0, Core.units(o) - Core.produced(o) + (e ? num(e.units) : 0));
            fields = '<p class="o-hint">Still to make: <b>' + left + '</b> of ' + Core.units(o) + '</p>' +
                '<div class="form-row"><div class="form-group"><label for="oe-units">Units made this day</label><input id="oe-units" type="number" min="0" step="1" value="' + (e ? e.units : '') + '" placeholder="0"></div>' +
                '<div class="form-group"><label for="oe-hours">Hours worked</label><input id="oe-hours" type="number" min="0" step="0.5" value="' + (e && e.hours ? e.hours : '') + '" placeholder="optional"></div></div>' +
                '<div class="form-group"><label for="oe-note">What was done</label><textarea id="oe-note" rows="2" placeholder="e.g. Cut and sanded 4 frames">' + esc(e ? e.note : '') + '</textarea></div>';
        }
        body('order-entry-modal').innerHTML =
            '<div class="modal-header"><h2>' + (e ? 'Edit ' : 'Add ') + title.toLowerCase() + ' · ' + esc(o.orderNo) + '</h2><button class="modal-close" data-oclose aria-label="Close">&times;</button></div>' +
            '<form id="o-entry-form">' + dateF + fields + '<button type="submit" class="submit-btn">' + (e ? 'Save changes' : 'Save') + '</button></form>';
        openModal('order-entry-modal');
    }

    async function submitEntry() {
        const en = ui.entry, o = en && getOrder(en.orderId);
        if (!o) return;
        const date = val('oe-date'), t = localToday();
        if (date > t) return toast('The date cannot be in the future', 'error');
        if (date < originDate()) return toast('The date is before the venture started', 'error');
        const upsert = (list, rec) => {
            const i = en.entryId ? list.findIndex(x => x.id === en.entryId) : -1;
            if (i > -1) { rec.loggedOn = list[i].loggedOn; list[i] = rec; }
            else { rec.loggedOn = t; list.push(rec); }
        };
        const id = en.entryId || genId();

        if (en.kind === 'payment') {
            const amount = num(val('oe-amount'));
            if (amount <= 0) return toast('Enter the amount received', 'error');
            const others = o.payments.filter(p => p.id !== en.entryId).reduce((s, p) => s + num(p.amount), 0);
            const over = others + amount - Core.total(o);
            if (over > 0 && !confirm('This is ' + money(over) + ' more than the order value. Record it anyway?')) return;
            upsert(o.payments, { id: id, date: date, amount: amount, method: val('oe-method'), ref: val('oe-ref').trim(), note: val('oe-note').trim() });
            advanceTo(o, 'deposit', date);
        } else if (en.kind === 'cost') {
            const amount = num(val('oe-amount')), item = val('oe-item').trim();
            if (amount <= 0 || !item) return toast('Enter what it was for and the amount', 'error');
            const cat = val('oe-cat');
            upsert(o.costs, { id: id, date: date, category: cat, item: item, amount: amount, supplier: val('oe-supplier').trim() });
            if (cat === 'material') advanceTo(o, 'materials', date);
        } else {
            const units = num(val('oe-units')), note = val('oe-note').trim();
            if (units <= 0 && !note) return toast('Enter units made or a note about the day', 'error');
            upsert(o.progress, { id: id, date: date, units: units, hours: num(val('oe-hours')), note: note });
            if (Core.produced(o) >= Core.units(o)) advanceTo(o, 'ready', date);
            else if (Core.produced(o) > 0) advanceTo(o, 'production', date);
        }
        closeModal('order-entry-modal');
        await commit(o, { msg: en.entryId ? 'Saved' : 'Added' });
    }

    async function deleteEntry(kind, eid) {
        const o = getOrder(ui.detailId);
        if (!o || !confirm('Delete this ' + (kind === 'cost' ? 'cost' : kind) + ' entry?')) return;
        const key = kind === 'payment' ? 'payments' : kind === 'cost' ? 'costs' : 'progress';
        o[key] = o[key].filter(x => x.id !== eid);
        await commit(o, { msg: 'Deleted' });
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
            o.status = 'postponed';
            o.postponed = { date: date, reason: reason, resumeDate: resume };
            o.dueDate = resume;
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
        if (!confirm('Delete ' + o.orderNo + ' (' + o.clientName + ') and all its payments, costs and timeline entries?\n\nThis cannot be undone. To keep a record, cancel it instead.')) return;
        for (const ev of AppState.events.filter(e => e.orderId === o.id)) await removeEvent(ev);
        try { await window.db.delete('orders', o.id); } catch (e) { console.warn('DB delete (orders) failed:', e); }
        AppState.orders = orders().filter(x => x.id !== o.id);
        closeModal('order-detail-modal');
        ui.detailId = null;
        refresh();
        toast('Order deleted');
    }

    // ============================================
    // EXPORT
    // ============================================
    function csvCell(v) {
        let s = v == null ? '' : String(v);
        if (/^[=+\-@]/.test(s)) s = "'" + s;        // block spreadsheet formula injection
        return '"' + s.replace(/"/g, '""') + '"';
    }
    function exportOrdersCSV() {
        const head = ['Order', 'Client', 'Phone', 'Ordered', 'Due', 'Items', 'Units', 'Value', 'Received', 'Refunded', 'Balance', 'Costs', 'Profit', 'Stage', 'Status', 'Delivered', 'Completed', 'Late entry'];
        const rows = orders().map(o => {
            const total = Core.total(o), c = Core.costs(o).total, closedOut = o.status === 'cancelled' || o.status === 'terminated';
            return [o.orderNo, o.clientName, o.clientPhone, o.orderDate, o.dueDate,
                (o.items || []).map(i => i.qty + ' x ' + i.name + ' @ ' + i.unitPrice).join('; '), Core.units(o), total,
                Core.paid(o), Core.refunded(o), Core.outstanding(o), c, (closedOut ? Core.netPaid(o) : total) - c,
                STAGES[Core.stageIndex(o.stage)].label, stateOf(o, localToday()).label,
                o.delivered ? o.delivered.date : '', o.completedDate || '', o.lateEntry ? 'Yes' : 'No'];
        });
        const csv = [head].concat(rows).map(r => r.map(csvCell).join(',')).join('\n');
        if (typeof downloadFile === 'function') downloadFile(csv, 'venture-flow-orders.csv', 'text/csv');
        toast('Orders exported');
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
            const id = el.dataset.id != null ? Number(el.dataset.id) : ui.detailId;
            const o = getOrder(act === 'open' ? id : ui.detailId);

            switch (act) {
                case 'new': openForm(null, false); break;
                case 'new-late': openForm(null, true); break;
                case 'open': openDetail(id); break;
                case 'filter': ui.filter = el.dataset.f; renderOrders(); break;
                case 'export': exportOrdersCSV(); break;
                case 'add-item': document.getElementById('of-items').insertAdjacentHTML('beforeend', itemRow({ qty: 1 })); break;
                case 'rm-item': {
                    const rows = document.querySelectorAll('#of-items .oi-row');
                    if (rows.length > 1) { el.closest('.oi-row').remove(); updateFormTotal(); }
                    else toast('An order needs at least one item', 'warning');
                    break;
                }
                default: break;
            }
            if (!o) return;
            switch (act) {
                case 'edit': closeModal('order-detail-modal'); openForm(o.id); break;
                case 'pay': openEntry('payment', o.id); break;
                case 'cost': openEntry('cost', o.id); break;
                case 'prog': openEntry('progress', o.id); break;
                case 'e-edit': openEntry(el.dataset.kind, o.id, el.dataset.eid); break;
                case 'e-del': deleteEntry(el.dataset.kind, el.dataset.eid); break;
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
            if (t.id === 'o-search') { ui.query = t.value; renderOrders(); }
            else if (t.id === 'of-date') { updateDateHint(); syncDepDate(); }
            else if (t.id === 'of-dep-date') { t.dataset.touched = '1'; }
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
