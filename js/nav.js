// ============================================
// PHONE NAVIGATION
// Bottom tab bar (4 pinned sections + More) and a grouped "More" sheet.
// Works alongside app.js: every control with data-view still carries the
// .nav-btn class, so app.js keeps switching views and rendering. This file
// only keeps the highlight in sync, opens/closes the sheet and mirrors the
// Advisor badge onto every Advisor button.
// ============================================
(function () {
    'use strict';

    var PINNED = ['timeline', 'orders', 'dashboard', 'advisor'];
    var NAMES = {
        timeline: ['📅', 'Timeline'], orders: ['🧾', 'Orders'], dashboard: ['📊', 'Dashboard'],
        advisor: ['🧠', 'Advisor'], inventory: ['📦', 'Inventory'], debts: ['💰', 'Debts'],
        reports: ['📋', 'Reports'], ventures: ['🏢', 'Ventures']
    };

    var current = 'timeline';
    var sheet, moreBtn;

    function all(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }

    function setSheet(open) {
        if (!sheet) return;
        sheet.classList.toggle('open', open);
        sheet.setAttribute('aria-hidden', open ? 'false' : 'true');
        if (moreBtn) moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) {
            var t = sheet.querySelector('.sheet-tile.active') || sheet.querySelector('.sheet-tile');
            if (t) t.focus();
        }
    }

    // Highlight the current view everywhere; show it on the More button when it is not pinned
    function syncActive(view) {
        current = view;
        all('.nav-btn[data-view]').forEach(function (b) {
            var on = b.dataset.view === view;
            b.classList.toggle('active', on);
            if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
        });
        if (!moreBtn) return;
        var hidden = PINNED.indexOf(view) === -1;
        var n = NAMES[view] || ['☰', 'More'];
        moreBtn.classList.toggle('active', hidden);
        moreBtn.querySelector('.nav-icon').textContent = hidden ? n[0] : '☰';
        moreBtn.querySelector('.nav-label').textContent = hidden ? n[1] : 'More';
    }

    // The Advisor badge is created by app.js on the first Advisor button only; copy it to the others
    function syncBadge() {
        var btns = all('.nav-btn[data-view="advisor"]');
        var src = null;
        btns.forEach(function (b) { var x = b.querySelector('.advisor-badge'); if (x && !src) src = x; });
        btns.forEach(function (b) {
            var x = b.querySelector('.advisor-badge');
            if (!src) { if (x) x.remove(); return; }
            if (x === src) return;
            if (x) x.textContent = src.textContent; else b.appendChild(src.cloneNode(true));
        });
    }

    function init() {
        sheet = document.getElementById('more-sheet');
        moreBtn = document.getElementById('more-btn');
        if (!sheet || !moreBtn) return;

        document.addEventListener('click', function (e) {
            var navBtn = e.target.closest('.nav-btn[data-view]');
            if (navBtn) { syncActive(navBtn.dataset.view); setSheet(false); return; }
            if (e.target.closest('#more-btn')) { setSheet(!sheet.classList.contains('open')); return; }
            if (e.target.closest('[data-nav-close]')) setSheet(false);
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && sheet.classList.contains('open')) { setSheet(false); moreBtn.focus(); }
        });

        // Keep the badge in step whenever app.js refreshes it
        var original = window.updateAdvisorBadge;
        if (typeof original === 'function') {
            window.updateAdvisorBadge = function () {
                var r = original.apply(this, arguments);
                syncBadge();
                return r;
            };
        }
        var active = document.querySelector('.nav-btn.active[data-view]');
        syncActive(active ? active.dataset.view : 'timeline');
        syncBadge();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
