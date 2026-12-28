/**
 * js/safety.js
 * Safety Features & Emergency Muster List — 100% Live Accuracy Engine.
 */

(function () {
    'use strict';

    let lastMusterActive = [];
    let checkedNids = new Set();
    let listenersBound = false;

    function pad2(n) {
        return String(n).padStart(2, '0');
    }

    function parseTs(v) {
        if (typeof v === 'number' && !isNaN(v)) return v;
        if (typeof v === 'string' && v.trim() !== '') {
            const num = Number(v);
            if (!isNaN(num)) return num;
            const parsed = new Date(v).getTime();
            if (!isNaN(parsed)) return parsed;
        }
        return NaN;
    }

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function groupDisplay(val) {
        const raw = String(val || '').trim().toUpperCase();
        if (!raw) return '-';
        const map = {
            A: 'Grup A', B: 'Grup B', C: 'Grup C', D: 'Grup D',
            P: 'Shift Pagi', S: 'Shift Sore', M: 'Shift Malam',
            DAYTIME: 'Daytime', OFF: 'OFF'
        };
        return map[raw] || raw;
    }

    function formatEntryTime(ts) {
        if (!ts || isNaN(ts)) return '-';
        const d = new Date(ts);
        const dateStr = d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short' });
        const timeStr = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
        return `<span class="emg-time-date">${dateStr}</span><span class="emg-time-hm">${timeStr}</span>`;
    }

    function computeMusterSnapshot() {
        const now = new Date();
        const nowMs = now.getTime();
        // Rolling 24-hour window so Night Shift (M: 23:30-07:30) workers from yesterday remain accurately counted
        const windowStart = nowMs - (24 * 60 * 60 * 1000);
        const maxValidTs = nowMs + (5 * 60 * 1000); // guard against corrupt future timestamps

        const rawAtt = Array.isArray(window.attendance) ? window.attendance : [];
        const rawEmp = Array.isArray(window.employees) ? window.employees : [];

        const empMap = new Map();
        rawEmp.forEach(e => {
            if (e && e.nid) empMap.set(String(e.nid).trim(), e);
        });

        const validEvents = [];
        rawAtt.forEach(a => {
            if (!a || a.isGhost) return;
            const nid = String(a.nid || '').trim();
            if (!nid) return;
            const ts = parseTs(a.ts);
            if (isNaN(ts) || ts < windowStart || ts > maxValidTs) return;
            if (!['datang', 'late', 'pulang', 'break_out', 'break_in'].includes(a.status)) return;
            validEvents.push({ ...a, nid, ts });
        });

        // Sort strictly chronologically so state machine transitions are exact
        validEvents.sort((a, b) => a.ts - b.ts);

        const stateByNid = new Map();
        validEvents.forEach(ev => {
            let st = stateByNid.get(ev.nid);
            if (!st) {
                st = { status: null, latestRec: null, sessionStartTs: null };
                stateByNid.set(ev.nid, st);
            }
            st.status = ev.status;
            st.latestRec = ev;

            if (ev.status === 'pulang') {
                // Completed shift — reset current session start so next entry won't inherit yesterday's timestamp!
                st.sessionStartTs = null;
            } else if (ev.status === 'datang' || ev.status === 'late') {
                // Capture FIRST arrival of the CURRENT active session
                if (!st.sessionStartTs) st.sessionStartTs = ev.ts;
            }
        });

        const activeList = [];
        const onBreakList = [];

        stateByNid.forEach((st, nid) => {
            const emp = empMap.get(nid);
            const rec = st.latestRec;
            const entryTs = st.sessionStartTs || rec.ts;
            const company = String(emp?.company || rec.company || 'Lainnya').trim() || 'Lainnya';
            const name = String(emp?.name || rec.name || nid).trim();
            const title = String(emp?.title || rec.title || '').trim();

            let effShift = rec.shift || emp?.shift || '-';
            if (emp && typeof window.effectiveShiftFor === 'function') {
                const resolved = window.effectiveShiftFor(emp, new Date(entryTs));
                if (resolved) effShift = resolved;
            }

            const person = {
                nid,
                name,
                title,
                company,
                shift: effShift,
                groupLabel: emp?.shift ? groupDisplay(emp.shift) : '',
                status: st.status,
                originalTimeIn: entryTs,
                lastEventTs: rec.ts,
                note: rec.note || ''
            };

            if (st.status === 'datang' || st.status === 'late' || st.status === 'break_in') {
                activeList.push(person);
            } else if (st.status === 'break_out') {
                onBreakList.push(person);
            }
        });

        // Sort alphabetically by Company -> Name for fastest Muster Point roll-call
        activeList.sort((a, b) => {
            const c = a.company.localeCompare(b.company, 'id');
            if (c !== 0) return c;
            return a.name.localeCompare(b.name, 'id');
        });

        return { now, activeList, onBreakList };
    }

    function bindMusterListeners() {
        if (listenersBound) return;
        listenersBound = true;

        const fComp = document.getElementById('musterCompanyFilter');
        const fSearch = document.getElementById('musterSearch');
        if (fComp) fComp.addEventListener('change', () => renderMusterTableOnly());
        if (fSearch) fSearch.addEventListener('input', () => renderMusterTableOnly());

        const tbody = document.getElementById('musterListBody');
        if (tbody) {
            tbody.addEventListener('change', (e) => {
                const cb = e.target.closest('.emg-roll-cb');
                if (!cb) return;
                const nid = cb.dataset.nid;
                if (!nid) return;
                if (cb.checked) checkedNids.add(nid);
                else checkedNids.delete(nid);
                cb.closest('tr')?.classList.toggle('emg-row-verified', cb.checked);
                updateVerifiedCounter();
            });
        }
    }

    function updateVerifiedCounter() {
        const activeNids = new Set(lastMusterActive.map(p => p.nid));
        let verified = 0;
        checkedNids.forEach(nid => {
            if (activeNids.has(nid)) verified++;
        });
        const elVer = document.getElementById('musterVerifiedCount');
        if (elVer) elVer.textContent = `${verified} / ${lastMusterActive.length}`;
    }

    function populateCompanyControls(activeList) {
        const countsByComp = new Map();
        activeList.forEach(p => {
            countsByComp.set(p.company, (countsByComp.get(p.company) || 0) + 1);
        });
        const sortedComps = Array.from(countsByComp.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'id'));

        const fComp = document.getElementById('musterCompanyFilter');
        const prevComp = fComp ? fComp.value : '';
        if (fComp) {
            fComp.innerHTML = '<option value="">Semua Perusahaan</option>' +
                sortedComps.map(([c, cnt]) => `<option value="${escapeHtml(c)}">${escapeHtml(c)} (${cnt})</option>`).join('');
            if (prevComp && countsByComp.has(prevComp)) fComp.value = prevComp;
        }

        const chipsWrap = document.getElementById('musterCompanyChips');
        if (chipsWrap) {
            if (sortedComps.length === 0) {
                chipsWrap.innerHTML = '';
                chipsWrap.classList.add('hidden');
            } else {
                chipsWrap.classList.remove('hidden');
                const activeComp = fComp ? fComp.value : '';
                chipsWrap.innerHTML = `
                    <button type="button" class="emg-comp-chip ${!activeComp ? 'active' : ''}" data-comp="">
                        <span>Semua</span><b>${activeList.length}</b>
                    </button>
                ` + sortedComps.map(([c, cnt]) => `
                    <button type="button" class="emg-comp-chip ${activeComp === c ? 'active' : ''}" data-comp="${escapeHtml(c)}">
                        <span>${escapeHtml(c)}</span><b>${cnt}</b>
                    </button>
                `).join('');

                chipsWrap.querySelectorAll('.emg-comp-chip').forEach(btn => {
                    btn.addEventListener('click', () => {
                        if (fComp) fComp.value = btn.dataset.comp || '';
                        renderMusterTableOnly();
                    });
                });
            }
        }

        const elCompCount = document.getElementById('musterCompanyCount');
        if (elCompCount) elCompCount.textContent = String(sortedComps.length);
    }

    function renderMusterTableOnly() {
        const musterContainer = document.getElementById('musterListBody');
        if (!musterContainer) return;

        const fComp = document.getElementById('musterCompanyFilter')?.value || '';
        const q = (document.getElementById('musterSearch')?.value || '').trim().toLowerCase();

        // Sync active state on company chips
        document.querySelectorAll('#musterCompanyChips .emg-comp-chip').forEach(btn => {
            btn.classList.toggle('active', (btn.dataset.comp || '') === fComp);
        });

        let filtered = lastMusterActive;
        if (fComp) filtered = filtered.filter(p => p.company === fComp);
        if (q) {
            filtered = filtered.filter(p =>
                p.name.toLowerCase().includes(q) ||
                p.nid.toLowerCase().includes(q) ||
                p.company.toLowerCase().includes(q) ||
                p.shift.toLowerCase().includes(q)
            );
        }

        const elShown = document.getElementById('musterShownPill');
        if (elShown) {
            elShown.textContent = (fComp || q)
                ? `${filtered.length} / ${lastMusterActive.length} Personil`
                : `${lastMusterActive.length} Personil Aktif`;
        }

        musterContainer.innerHTML = '';

        if (filtered.length === 0) {
            musterContainer.innerHTML = `
                <tr>
                    <td colspan="6" class="emg-empty-cell">
                        <div class="emg-empty-title">${lastMusterActive.length === 0 ? 'TIDAK ADA PERSONIL AKTIF DI LOKASI' : 'Tidak ada personil yang cocok dengan filter'}</div>
                        <div class="emg-empty-sub">${lastMusterActive.length === 0 ? 'Belum ada catatan masuk aktif dalam 24 jam terakhir.' : 'Ubah filter perusahaan atau kata kunci pencarian.'}</div>
                    </td>
                </tr>
            `;
            updateVerifiedCounter();
            return;
        }

        const frag = document.createDocumentFragment();
        filtered.forEach(p => {
            const isChecked = checkedNids.has(p.nid);
            const isBreakReturn = p.status === 'break_in';
            const statusBadge = isBreakReturn
                ? '<span class="emg-badge emg-badge-return">Kembali Izin</span>'
                : '<span class="emg-badge emg-badge-onsite">Di Lokasi</span>';

            const shiftDisplay = groupDisplay(p.shift);
            const row = document.createElement('tr');
            if (isChecked) row.classList.add('emg-row-verified');

            row.innerHTML = `
                <td class="emg-td-check">
                    <label class="emg-check-box" title="Tandai hadir di Titik Kumpul">
                        <input type="checkbox" class="emg-roll-cb" data-nid="${escapeHtml(p.nid)}" ${isChecked ? 'checked' : ''}>
                        <span class="emg-print-box" aria-hidden="true">☐</span>
                    </label>
                </td>
                <td class="emg-td-time">${formatEntryTime(p.originalTimeIn)}</td>
                <td>
                    <div class="emg-name-strong">${escapeHtml(p.name)} ${statusBadge}</div>
                    <div class="emg-nid-sub">${escapeHtml(p.nid)}${p.title ? ' &bull; ' + escapeHtml(p.title) : ''}</div>
                </td>
                <td><span class="emg-comp-text">${escapeHtml(p.company)}</span></td>
                <td><span class="emg-shift-pill">${escapeHtml(shiftDisplay)}</span></td>
                <td>
                    <div class="emg-loc-main">Area Pembangkit / Gate</div>
                    <div class="emg-loc-ref">Scan terakhir: ${formatEntryTime(p.lastEventTs)}</div>
                </td>
            `;
            frag.appendChild(row);
        });

        musterContainer.appendChild(frag);
        updateVerifiedCounter();
    }

    async function renderMusterList() {
        bindMusterListeners();

        const musterContainer = document.getElementById('musterListBody');
        const musterCount = document.getElementById('musterTotalCount');
        const musterDate = document.getElementById('musterDate');
        if (!musterContainer || !musterCount) return;

        // Ensure 24-hour rolling window (including yesterday's Night Shift entries!) is fetched from Supabase
        const nowMs = Date.now();
        const rollingStart = nowMs - (24 * 60 * 60 * 1000);
        if (window.sb && typeof window.ensureHistory === 'function') {
            try {
                await window.ensureHistory(rollingStart, nowMs);
            } catch (e) {
                console.warn('Muster 24h history fetch failed:', e);
            }
        }

        const { now, activeList, onBreakList } = computeMusterSnapshot();
        lastMusterActive = activeList;

        if (musterDate) {
            const dateText = now.toLocaleDateString('id-ID', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
            const clockText = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())} WITA`;
            musterDate.textContent = `${dateText} • Update ${clockText}`;
        }

        musterCount.textContent = String(activeList.length);
        const elOnBreak = document.getElementById('musterBreakCount');
        if (elOnBreak) elOnBreak.textContent = String(onBreakList.length);

        populateCompanyControls(activeList);
        renderMusterTableOnly();
    }

    async function refreshMusterList() {
        const btn = document.getElementById('btnRefreshMuster');
        const origHtml = btn ? btn.innerHTML : null;
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '⏳ Memperbarui...';
        }
        try {
            if (typeof window.toast === 'function') window.toast('Memperbarui data titik kumpul...');
            if (typeof window.pullAll === 'function') {
                await window.pullAll();
            }
            await renderMusterList();
        } finally {
            if (btn && origHtml !== null) {
                btn.disabled = false;
                btn.innerHTML = origHtml;
            }
        }
    }

    function printMusterList() {
        window.print();
    }

    // Expose globals
    window.renderMusterList = renderMusterList;
    window.refreshMusterList = refreshMusterList;
    window.printMusterList = printMusterList;
})();
