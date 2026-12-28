// scan_logic.js — PLN NPS AMAN-S Digital Twin Scanner v3.2
// 100% Data Accuracy (matches Dashboard computeDashboardLiveStats), Paginated Supabase Sync,
// Dotted-NID support, Collision-Free Radar Nodes, Smooth 60fps Auto-Scroll & Auto-Focus Kiosk Stability.

(function () {
    'use strict';

    // === SHARED STATE ===
    let _overlayTimer = null;
    let _feedbackTimer = null;
    let _lastDayKey = null;
    let _isScrollPaused = false;
    let _isSyncing = false;
    let _lastStatsCache = null;
    const _scanningNids = new Set();
    const _lastScanMap = new Map();

    // === HELPERS ===
    function escHtml(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getLocalTimezoneAbbr(dt) {
        const offsetMin = -dt.getTimezoneOffset();
        if (offsetMin === 420) return 'WIB';
        if (offsetMin === 480) return 'WITA';
        if (offsetMin === 540) return 'WIT';
        return 'WITA';
    }

    function localDateKey(d) {
        const dt = d instanceof Date ? d : new Date(d);
        return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    }

    function monthKey(d) {
        const dt = d instanceof Date ? d : new Date(d);
        return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    }
    window.monthKey = monthKey;

    function parseSbTs(v) {
        if (typeof v === 'number') return v;
        if (typeof v === 'string') {
            if (/^\d+$/.test(v)) return parseInt(v, 10);
            if (v.includes('T') && !v.endsWith('Z') && !v.includes('+')) return new Date(v + 'Z').getTime();
            const p = new Date(v).getTime();
            return isNaN(p) ? Date.now() : p;
        }
        return Date.now();
    }

    function updateConnectionBadge(isOnline) {
        const badge = document.getElementById('liveStatusBadge');
        if (!badge) return;
        if (isOnline) {
            badge.textContent = 'Live Update';
            badge.classList.remove('is-offline');
        } else {
            badge.textContent = 'Mode Offline';
            badge.classList.add('is-offline');
        }
    }

    function setScanBoxState(state, message) {
        const card = document.getElementById('scanBoxCard');
        const line = document.getElementById('scanFeedbackLine');
        if (card) {
            card.classList.remove('state-success', 'state-warn', 'state-error');
            if (state) card.classList.add('state-' + state);
        }
        if (line && message) {
            line.textContent = message;
        }
        clearTimeout(_feedbackTimer);
        if (state) {
            _feedbackTimer = setTimeout(() => {
                if (card) card.classList.remove('state-success', 'state-warn', 'state-error');
                if (line) line.textContent = 'Siap terima scan barcode atau ketik NID';
            }, 3200);
        }
    }

    function safeFocusScanInput() {
        const scanInput = document.getElementById('scanInput');
        if (!scanInput) return;
        if (document.querySelector('.swal2-container')) return;
        const active = document.activeElement;
        if (active && (active.id === 'manualNid' || active.id === 'manualType' || active.id === 'manualShift')) return;
        scanInput.focus({ preventScroll: true });
    }

    // === SHIFT & LATENESS ENGINE (IDENTICAL TO DASHBOARD / REPORT) ===
    const NORMALIZE_GROUP = {
        'a': 'A', 'group a': 'A', 'grup a': 'A',
        'b': 'B', 'group b': 'B', 'grup b': 'B',
        'c': 'C', 'group c': 'C', 'grup c': 'C',
        'd': 'D', 'group d': 'D', 'grup d': 'D',
        'daytime': 'DAYTIME', 'day': 'DAYTIME', 'group daytime': 'DAYTIME', 'grup daytime': 'DAYTIME'
    };

    const NORMALIZE_SHIFT = {
        'p': 'P', 'pagi': 'P', 'shift pagi': 'P',
        's': 'S', 'sore': 'S', 'shift sore': 'S',
        'm': 'M', 'malam': 'M', 'shift malam': 'M',
        'day': 'DAYTIME', 'daytime': 'DAYTIME', 'siang': 'DAYTIME',
        'off': 'OFF', 'l': 'OFF', 'libur': 'OFF'
    };

    function effectiveShiftFor(emp, date) {
        if (!emp || !emp.shift) return null;
        if (typeof date === 'number' || typeof date === 'string') date = new Date(date);
        if (!(date instanceof Date) || isNaN(date.getTime())) date = new Date();

        let group = String(emp.shift).trim();
        const groupAlias = NORMALIZE_GROUP[group.toLowerCase()];
        if (groupAlias) group = groupAlias;

        const id = monthKey(date);
        const day = date.getDate();
        const dailyCode = (window.sched && window.sched[id]) ? window.sched[id][group]?.[day] : null;

        if (dailyCode) {
            const lc = String(dailyCode).trim().toLowerCase();
            if (lc === 'l' || lc === 'off' || lc === 'libur') return 'OFF';
            const normalized = NORMALIZE_SHIFT[lc];
            const shiftCode = normalized || String(dailyCode).trim().toUpperCase();
            if (window.shifts && window.shifts[shiftCode]) return shiftCode;
        }

        const DEFAULT_GROUP_SHIFT = { A: 'P', B: 'S', C: 'M', D: 'P', DAYTIME: 'DAYTIME' };
        const defaultShift = DEFAULT_GROUP_SHIFT[group];
        if (defaultShift && window.shifts && window.shifts[defaultShift]) return defaultShift;

        return 'OFF';
    }

    function shiftWindow(code) {
        const s = window.shifts ? window.shifts[code] : null;
        if (!s || !s.start || !s.end) return null;
        const [h1, m1] = s.start.split(':').map(Number);
        const [h2, m2] = s.end.split(':').map(Number);
        if (isNaN(h1) || isNaN(m1) || isNaN(h2) || isNaN(m2)) return null;
        return { start: h1 * 60 + m1, end: h2 * 60 + m2, code };
    }

    function minutesOf(dt) {
        return dt.getHours() * 60 + dt.getMinutes();
    }

    function isInWindow(m, win) {
        if (win.end > win.start) return m >= win.start && m < win.end;
        return m >= win.start || m < win.end;
    }

    function scheduleDateFor(code, dt) {
        const win = shiftWindow(code);
        if (!win) return dt;
        if (win.end > win.start) return dt;
        const m = minutesOf(dt);
        if (m < win.end) {
            const y = new Date(dt);
            y.setDate(dt.getDate() - 1);
            return y;
        }
        return dt;
    }

    function getShiftStartMs(shiftCode, ts) {
        if (!shiftCode || shiftCode === 'OFF') return null;
        const sDef = (window.shifts && window.shifts[shiftCode]) ? window.shifts[shiftCode] : null;
        if (!sDef || !sDef.start) return null;
        const baseDay = scheduleDateFor(shiftCode, new Date(ts));
        const [sh, sm] = sDef.start.split(':').map(Number);
        if (isNaN(sh) || isNaN(sm)) return null;
        const shiftStart = new Date(baseDay);
        shiftStart.setHours(sh, sm, 0, 0);
        return shiftStart.getTime();
    }

    function calculateLateStatus(emp, ts, shiftCode) {
        const startMs = getShiftStartMs(shiftCode, ts);
        if (startMs === null) return false;
        return ts >= (startMs + 5 * 60 * 1000);
    }
    window.calculateLateStatus = calculateLateStatus;

    function resolveLateDetails(emp, rec) {
        const ts = Number(rec.ts);
        if (emp) {
            let eff = effectiveShiftFor(emp, new Date(ts));
            if (eff === 'OFF' && new Date(ts).getHours() < 7) {
                const prevDay = new Date(ts - 24 * 3600 * 1000);
                if (effectiveShiftFor(emp, prevDay) === 'M') eff = 'M';
            }
            if (!eff || eff === 'OFF') return { isLate: false, lateMin: 0, effShift: eff || 'OFF' };
            const isLate = !!calculateLateStatus(emp, ts, eff);
            const startMs = getShiftStartMs(eff, ts);
            const lateMin = (isLate && startMs !== null) ? Math.max(1, Math.floor((ts - startMs) / 60000)) : 0;
            return { isLate, lateMin, effShift: eff };
        }
        return { isLate: !!rec.late || rec.status === 'late', lateMin: 0, effShift: rec.shift || '-' };
    }

    function isEmpInactive(emp) {
        const s = String(emp?.status || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
        return s === 'nonaktif' || s === 'inactive';
    }

    // === UNIFIED 100% ACCURATE LIVE STATS ENGINE (MATCHES DASHBOARD & EMERGENCY MUSTER) ===
    function computeScanLiveStats() {
        const nowDate = new Date();
        const nowMs = nowDate.getTime();
        const maxValidTs = nowMs + (5 * 60 * 1000);
        const rollingStart = nowMs - (24 * 60 * 60 * 1000);
        const sod = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 0, 0, 0, 0).getTime();

        const allEmps = Array.isArray(window.employees) ? window.employees : [];
        const activeEmps = allEmps.filter(e => e && !isEmpInactive(e));

        const empByNid = new Map();
        const empByClean = new Map();
        allEmps.forEach(e => {
            if (!e || !e.nid) return;
            const exact = String(e.nid).trim().toLowerCase();
            empByNid.set(exact, e);
            empByClean.set(exact.replace(/[^a-z0-9]/g, ''), e);
        });

        const lookupEmp = (nid) => {
            const k = String(nid || '').trim().toLowerCase();
            return empByNid.get(k) || empByClean.get(k.replace(/[^a-z0-9]/g, '')) || null;
        };

        const rawAtt = Array.isArray(window.attendance) ? window.attendance : [];
        const last24 = [];
        const todayValid = [];

        rawAtt.forEach(a => {
            if (!a || a.isGhost) return;
            const ts = Number(a.ts);
            if (isNaN(ts) || ts > maxValidTs) return;
            const nid = String(a.nid || '').trim();
            const norm = { ...a, ts, nid };
            if (ts >= rollingStart) last24.push(norm);
            if (ts >= sod) todayValid.push(norm);
        });

        // 1. Active On-Site (Rolling 24h chronological state machine)
        last24.sort((a, b) => a.ts - b.ts);
        const stateByNid = new Map();
        last24.forEach(r => {
            if (!r.nid) return;
            if (!['datang', 'late', 'pulang', 'break_out', 'break_in'].includes(r.status)) return;
            let st = stateByNid.get(r.nid);
            if (!st) {
                st = { status: null, rec: null, sessionStartTs: null };
                stateByNid.set(r.nid, st);
            }
            st.status = r.status;
            st.rec = r;
            if (r.status === 'pulang') {
                st.sessionStartTs = null;
            } else if (r.status === 'datang' || r.status === 'late') {
                if (!st.sessionStartTs) st.sessionStartTs = r.ts;
            }
        });

        const activeSiteList = [];
        const onBreakList = [];
        const pulangList = [];

        stateByNid.forEach((st, nid) => {
            const emp = lookupEmp(nid);
            const rec = {
                ...st.rec,
                name: emp?.name || st.rec.name || nid,
                title: emp?.title || st.rec.title || '-',
                company: String(emp?.company || st.rec.company || 'Lainnya').trim() || 'Lainnya',
                sessionStartTs: st.sessionStartTs || st.rec.ts
            };
            if (st.status === 'datang' || st.status === 'late' || st.status === 'break_in') {
                activeSiteList.push(rec);
            } else if (st.status === 'break_out') {
                onBreakList.push(rec);
            } else if (st.status === 'pulang') {
                pulangList.push(rec);
            }
        });
        activeSiteList.sort((a, b) => b.ts - a.ts);

        // 2. Today's Arrivals (Deduplicated strictly to 1 EARLIEST datang/late per NID!)
        const earliestTodayByNid = new Map();
        todayValid.forEach(a => {
            if (!a.nid) return;
            if (a.status !== 'datang' && a.status !== 'late') return;
            const prev = earliestTodayByNid.get(a.nid);
            if (!prev || a.ts < prev.ts) earliestTodayByNid.set(a.nid, a);
        });

        const ontimeList = [];
        const lateList = [];
        earliestTodayByNid.forEach((rec, nid) => {
            const emp = lookupEmp(nid);
            const { isLate, lateMin, effShift } = resolveLateDetails(emp, rec);
            const enriched = {
                ...rec,
                name: emp?.name || rec.name || nid,
                title: emp?.title || rec.title || '-',
                company: String(emp?.company || rec.company || 'Lainnya').trim() || 'Lainnya',
                late: isLate,
                lateMin,
                effShift
            };
            if (isLate) lateList.push(enriched);
            else ontimeList.push(enriched);
        });

        ontimeList.sort((a, b) => b.ts - a.ts);
        lateList.sort((a, b) => b.ts - a.ts);

        // 3. Company headcount map for Digital Twin Radar
        const companyGroups = new Map();
        activeSiteList.forEach(rec => {
            const comp = rec.company || 'Lainnya';
            if (!companyGroups.has(comp)) companyGroups.set(comp, []);
            companyGroups.get(comp).push(rec);
        });

        return {
            nowMs,
            sod,
            activeEmps,
            lookupEmp,
            last24,
            todayValid,
            activeSiteList,
            onBreakList,
            pulangList,
            ontimeList,
            lateList,
            companyGroups
        };
    }
    window.computeScanLiveStats = computeScanLiveStats;

    // === PAGINATED SUPABASE SYNC (BYPASSES 1,000-ROW LIMIT FOR 100% ACCURACY) ===
    async function fetchAllRows(client, table, buildQuery) {
        const PAGE = 1000;
        let all = [];
        let from = 0;
        while (true) {
            const q = buildQuery(client.from(table).select('*')).range(from, from + PAGE - 1);
            const { data, error } = await q;
            if (error) throw error;
            if (!data || data.length === 0) break;
            all = all.concat(data);
            if (data.length < PAGE) break;
            from += PAGE;
            if (from > 20000) break; // safety cap
        }
        return all;
    }

    async function syncScanDatabase(silent = false) {
        const client = window.sb;
        if (!client || _isSyncing) return false;
        _isSyncing = true;
        try {
            const since = Date.now() - (48 * 3600 * 1000); // 48h window guarantees full rolling 24h + night shift checkout
            const now = new Date();
            const curMonth = monthKey(now);
            const prevDay = new Date(now.getTime() - 24 * 3600 * 1000);
            const prevMonth = monthKey(prevDay);
            const monthsNeeded = prevMonth !== curMonth ? [curMonth, prevMonth] : [curMonth];

            const [emps, atts, brks, newsRes, eduRes, invs, shRes, scRes] = await Promise.all([
                fetchAllRows(client, 'employees', q => q.order('nid', { ascending: true })),
                fetchAllRows(client, 'attendance', q => q.gte('ts', since).order('ts', { ascending: true })),
                fetchAllRows(client, 'breaks', q => q.gte('ts', since).order('ts', { ascending: true })),
                client.from('news').select('*').order('ts', { ascending: false }).limit(30),
                client.from('education').select('*').order('ts', { ascending: false }).limit(20),
                fetchAllRows(client, 'inventory', q => q.order('time_in', { ascending: false })),
                client.from('shifts').select('*'),
                client.from('shift_monthly').select('*').in('month', monthsNeeded)
            ]);

            if (Array.isArray(emps) && emps.length > 0) {
                window.employees = emps.map(x => ({
                    nid: x.nid, name: x.name, title: x.title, company: x.company,
                    shift: x.shift, photo: x.photo || '', status: x.status || 'Aktif'
                }));
                localStorage.setItem('SA_EMPLOYEES', JSON.stringify(window.employees));
            }

            const newAtts = (atts || []).map(x => ({
                ts: parseSbTs(x.ts), status: x.status, nid: x.nid, name: x.name,
                title: x.title, company: x.company, shift: x.shift,
                note: x.note, late: x.late, okShift: x.ok_shift
            }));

            const newBreaks = (brks || []).map(x => ({
                ts: parseSbTs(x.ts), status: x.status, nid: x.nid, name: x.name,
                title: '', company: x.company, shift: '',
                note: (x.status === 'break_out' ? 'Izin Keluar / Istirahat' : 'Kembali Masuk'),
                late: false, okShift: true
            }));

            const oldLocal = (window.attendance || []).filter(a => Number(a.ts) < since);
            const serverTsSet = new Set([...newAtts, ...newBreaks].map(r => `${r.nid}_${r.ts}`));
            const filteredOld = oldLocal.filter(r => !serverTsSet.has(`${r.nid}_${r.ts}`));
            window.attendance = [...filteredOld, ...newAtts, ...newBreaks].sort((a, b) => a.ts - b.ts);
            localStorage.setItem('SA_ATTENDANCE', JSON.stringify(window.attendance));

            if (newsRes?.data) {
                window.news = newsRes.data.map(x => ({ ts: parseSbTs(x.ts), title: x.title, body: x.body, link: x.link }))
                    .sort((a, b) => b.ts - a.ts);
                localStorage.setItem('SA_NEWS', JSON.stringify(window.news));
            }

            if (eduRes?.data) {
                window.eduData = eduRes.data.map(x => ({ id: x.id, ts: parseSbTs(x.ts), title: x.title, body: x.body, img: x.img }))
                    .sort((a, b) => b.ts - a.ts);
                localStorage.setItem('SA_EDUCATION', JSON.stringify(window.eduData));
            }

            if (Array.isArray(invs)) {
                window.inventoryData = invs.map(x => ({
                    id: x.id, carrier: x.carrier, company: x.company, item: x.item,
                    dest: x.dest, officer: x.officer, type: x.type,
                    timeIn: x.time_in, timeOut: x.time_out, photos: x.photos || []
                })).sort((a, b) => new Date(b.timeIn || 0) - new Date(a.timeIn || 0));
                localStorage.setItem('SA_INVENTORY', JSON.stringify(window.inventoryData));
            }

            if (shRes?.data && shRes.data.length > 0) {
                const localSh = window.shifts || {
                    P: { start: '07:30', end: '15:30' },
                    S: { start: '15:30', end: '23:30' },
                    M: { start: '23:30', end: '07:30' },
                    DAYTIME: { start: '07:30', end: '16:00' }
                };
                const newShifts = { ...localSh };
                const DB_KEY_MIGRATE = { A: 'P', B: 'S', C: 'M', D: 'P' };
                shRes.data.forEach(row => {
                    const key = DB_KEY_MIGRATE[row.code] || row.code;
                    newShifts[key] = { start: row.start_time, end: row.end_time };
                });
                ['A', 'B', 'C', 'D'].forEach(k => delete newShifts[k]);
                window.shifts = newShifts;
                localStorage.setItem('SA_SHIFTS', JSON.stringify(window.shifts));
            }

            if (scRes?.data && scRes.data.length > 0) {
                window.sched = window.sched || {};
                scRes.data.forEach(row => {
                    if (row.month && row.data) window.sched[row.month] = row.data;
                });
                localStorage.setItem('SA_SHIFT_MONTHLY', JSON.stringify(window.sched));
            }

            updateConnectionBadge(true);
            refreshDashboard();
            return true;
        } catch (err) {
            console.error('syncScanDatabase error:', err);
            if (!silent && typeof window.pullAll === 'function') {
                try {
                    await window.pullAll();
                    refreshDashboard();
                    return true;
                } catch (e2) {
                    console.error('Fallback pullAll failed:', e2);
                }
            }
            return false;
        } finally {
            _isSyncing = false;
        }
    }

    // === SCAN PARSING & PROCESSING ===
    function extractNidFromRaw(rawData) {
        let nid = String(rawData || '').trim();
        if (!nid) return '';

        // 1. Format pipe: NID|Nama|Jabatan|Perusahaan
        if (nid.includes('|')) {
            nid = nid.split('|')[0].trim();
        }
        // 2. Format JSON
        else if (nid.startsWith('{') && nid.endsWith('}')) {
            try {
                const obj = JSON.parse(nid);
                nid = String(obj.nid || obj.NID || obj.id || nid).trim();
            } catch (e) {}
        }
        // 3. Format teks bebas (mendukung titik/dash seperti 005050CV.TF)
        else {
            const match = nid.match(/NID\s*["':\-=]*\s*([a-zA-Z0-9._\-\/]+)/i);
            if (match && match[1]) {
                nid = match[1];
            } else {
                const words = nid.split(/[\s\n,;|]+/).filter(Boolean);
                if (words.length > 1) {
                    const possibleNid = words.find(w => /[0-9]/.test(w) && w.length >= 4);
                    if (possibleNid) nid = possibleNid;
                }
            }
        }

        // Pertahankan karakter legal NID (alfanumerik + . _ - /)
        return nid.replace(/[^a-zA-Z0-9._\-\/]/g, '').replace(/^[._\-\/]+|[._\-\/]+$/g, '');
    }

    function findEmployeeByNid(nidInput) {
        const emps = window.employees || [];
        const needle = String(nidInput || '').trim().toLowerCase();
        if (!needle) return null;

        // 1. Exact case-insensitive match
        let found = emps.find(e => e && e.nid && String(e.nid).trim().toLowerCase() === needle);
        if (found) return found;

        // 2. Alphanumeric-only fallback (misal scanner tidak membaca titik/dash)
        const cleanNeedle = needle.replace(/[^a-z0-9]/g, '');
        if (!cleanNeedle) return null;
        return emps.find(e => e && e.nid && String(e.nid).trim().toLowerCase().replace(/[^a-z0-9]/g, '') === cleanNeedle) || null;
    }

    function nextStatusFor(nid) {
        const now = new Date();
        const sodTs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
        const todays = (window.attendance || []).filter(a =>
            a && !a.isGhost && a.nid === nid && Number(a.ts) >= sodTs &&
            (a.status === 'datang' || a.status === 'late' || a.status === 'pulang')
        );
        if (todays.length === 0) return 'datang';
        todays.sort((a, b) => Number(b.ts) - Number(a.ts));
        const last = todays[0];
        return (last.status === 'datang' || last.status === 'late') ? 'pulang' : 'datang';
    }

    function nextBreakStatusFor(nid) {
        const now = new Date();
        const sodTs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
        const todays = (window.attendance || []).filter(a =>
            a && !a.isGhost && a.nid === nid && Number(a.ts) >= sodTs &&
            (a.status === 'break_out' || a.status === 'break_in')
        );
        if (todays.length === 0) return 'break_out';
        todays.sort((a, b) => Number(b.ts) - Number(a.ts));
        return todays[0].status === 'break_out' ? 'break_in' : 'break_out';
    }

    async function extractAndProcessScan(rawData) {
        const nid = extractNidFromRaw(rawData);
        if (!nid) return false;
        return processScan(nid, rawData, false);
    }

    async function processScan(nid, rawData = '', isManual = false) {
        if (!window.employees || !window.attendance) return false;

        const emp = findEmployeeByNid(nid);
        if (!emp) {
            setScanBoxState('error', `NID "${nid}" tidak ditemukan di database`);
            if (window.Swal) {
                Swal.fire({
                    icon: 'error',
                    title: 'NID Tidak Ditemukan',
                    html: `NID: <b>${escHtml(nid)}</b> tidak terdaftar di database karyawan.<br><br>` +
                          (rawData ? `<div style="font-size:0.78rem;color:#475569;text-align:left;background:#f1f5f9;padding:8px 10px;border-radius:8px;"><b>Data QR Asli:</b><br>${escHtml(rawData.substring(0, 120))}</div>` : ''),
                    timer: 4000,
                    showConfirmButton: true,
                    confirmButtonText: 'Tutup'
                }).then(safeFocusScanInput);
            }
            return false;
        }

        if (isEmpInactive(emp)) {
            setScanBoxState('error', `AKSES DITOLAK • ${emp.name} berstatus NON-AKTIF`);
            showOverlay(emp, {
                ts: Date.now(),
                status: 'rejected_inactive',
                nid: emp.nid,
                name: emp.name,
                title: emp.title || '-',
                company: emp.company || '-',
                shift: emp.shift || '-',
                rejectedInactive: true
            });
            return false;
        }

        const empKey = String(emp.nid).trim();
        if (_scanningNids.has(empKey)) return false;

        const ts = new Date();
        const tsMs = ts.getTime();

        // Double-Scan Prevention (7 seconds cooldown)
        const lastTime = _lastScanMap.get(empKey) || 0;
        if (tsMs - lastTime < 7000) {
            const remain = Math.ceil((7000 - (tsMs - lastTime)) / 1000);
            setScanBoxState('warn', `Tunggu ${remain} detik sebelum scan ${emp.name} lagi`);
            if (window.Swal) {
                Swal.fire({
                    toast: true, position: 'top-end', icon: 'warning',
                    title: `Tunggu ${remain} detik sebelum scan ${emp.name} lagi.`,
                    showConfirmButton: false, timer: 2500
                });
            }
            return false;
        }

        _scanningNids.add(empKey);
        _lastScanMap.set(empKey, tsMs);

        try {
            let effShift = effectiveShiftFor(emp, ts);
            let noteOverride = '';
            if (effShift === 'OFF') {
                // Cek Shift Malam lanjutan lewat tengah malam
                if (ts.getHours() < 7) {
                    const prevDay = new Date(tsMs - 24 * 3600 * 1000);
                    if (effectiveShiftFor(emp, prevDay) === 'M') effShift = 'M';
                }
                if (effShift === 'OFF') noteOverride = 'Libur';
            }

            let status = 'datang';
            let isIjin = false;

            if (isManual) {
                const typeEl = document.getElementById('manualType');
                if (typeEl && typeEl.value === 'ijin') isIjin = true;
            }

            if (isIjin) {
                status = nextBreakStatusFor(emp.nid);
                noteOverride = status === 'break_out' ? 'Izin Keluar / Istirahat' : 'Kembali Masuk';
            } else {
                status = nextStatusFor(emp.nid);

                // Night Shift Cross-Midnight Checkout Detection (ambil record absensi terbaru secara pasti)
                const empAtt = (window.attendance || [])
                    .filter(a => a && !a.isGhost && a.nid === emp.nid && (a.status === 'datang' || a.status === 'late' || a.status === 'pulang'))
                    .sort((a, b) => Number(b.ts) - Number(a.ts));
                const lastRec = empAtt[0];

                if (lastRec && (lastRec.status === 'datang' || lastRec.status === 'late')) {
                    const hoursSinceLast = (tsMs - Number(lastRec.ts)) / (1000 * 60 * 60);
                    const isSameDay = localDateKey(lastRec.ts) === localDateKey(ts);
                    const lastEff = effectiveShiftFor(emp, new Date(lastRec.ts));
                    const wasNightShift = lastRec.shift === 'M' || lastEff === 'M' || new Date(lastRec.ts).getHours() >= 18;

                    if (ts.getHours() < 14 && hoursSinceLast > 0 && hoursSinceLast < 20 && !isSameDay && wasNightShift) {
                        status = 'pulang';
                        effShift = 'M';
                        noteOverride = 'Pulang Shift Malam (Auto-Detected)';
                    } else if (!isSameDay && !wasNightShift) {
                        status = 'datang';
                    }
                }
            }

            const sWin = effShift === 'OFF' ? null : shiftWindow(effShift);
            const inWin = isIjin ? true : (sWin ? isInWindow(minutesOf(ts), sWin) : false);

            let late = false;
            if (!isIjin && effShift !== 'OFF' && status === 'datang' && sWin) {
                late = calculateLateStatus(emp, tsMs, effShift);
            }

            let finalShift = emp.shift || effShift || '-';
            const manualShiftEl = document.getElementById('manualShift');
            if (isManual && manualShiftEl && manualShiftEl.value) {
                finalShift = manualShiftEl.value;
            }

            const record = {
                ts: tsMs,
                status,
                nid: emp.nid,
                name: emp.name,
                title: emp.title || '-',
                company: emp.company || '-',
                shift: finalShift,
                okShift: inWin,
                note: noteOverride || (status === 'datang' ? (late ? 'Terlambat' : 'On-time') : '—') + (inWin ? '' : ' • Di luar jam shift'),
                late: !!late
            };

            // Optimistic UI update
            showOverlay(emp, record);
            setScanBoxState(late ? 'warn' : 'success', `${emp.name} — ${formatRecordStatusLabel(record)}`);

            window.attendance.push(record);
            window.attendance.sort((a, b) => a.ts - b.ts);
            localStorage.setItem('SA_ATTENDANCE', JSON.stringify(window.attendance));
            refreshDashboard();

            // Push ke Database Supabase (rollback lokal jika gagal agar data tetap 100% akurat)
            if (typeof window.pushAttendance === 'function' && window.sb) {
                try {
                    await window.pushAttendance(record);
                } catch (err) {
                    console.error('Gagal push absensi, rollback lokal:', err);
                    const idx = window.attendance.findIndex(a => a.ts === record.ts && a.nid === record.nid);
                    if (idx !== -1) window.attendance.splice(idx, 1);
                    localStorage.setItem('SA_ATTENDANCE', JSON.stringify(window.attendance));
                    _lastScanMap.delete(empKey);
                    refreshDashboard();
                    setScanBoxState('error', `Gagal simpan ke server: ${err.message || 'Cek koneksi'}`);
                    return false;
                }
            }
            return true;
        } finally {
            _scanningNids.delete(empKey);
            if (!isManual) safeFocusScanInput();
        }
    }

    function formatRecordStatusLabel(record) {
        if (record.status === 'break_out') return 'Izin Keluar';
        if (record.status === 'break_in') return 'Kembali Masuk';
        if (record.status === 'pulang') return 'Pulang';
        return record.late ? 'Datang (Terlambat)' : 'Datang (Tepat Waktu)';
    }

    function hideOverlay() {
        const overlay = document.getElementById('employeePhotoOverlay');
        const backdrop = document.getElementById('scanOverlayBackdrop');
        if (overlay) overlay.style.display = 'none';
        if (backdrop) backdrop.style.display = 'none';
        clearTimeout(_overlayTimer);
        safeFocusScanInput();
    }

    function showOverlay(emp, record) {
        const overlay = document.getElementById('employeePhotoOverlay');
        const backdrop = document.getElementById('scanOverlayBackdrop');
        const img = document.getElementById('overlayPhoto');
        const frame = document.getElementById('overlayPhotoFrame');
        const accent = document.getElementById('overlayAccentBar');
        const progress = document.getElementById('overlayProgressBar');
        const nameEl = document.getElementById('overlayName');
        const titleEl = document.getElementById('overlayTitle');
        const nidEl = document.getElementById('overlayNid');
        const compEl = document.getElementById('overlayCompany');
        const shiftEl = document.getElementById('overlayShift');
        const timeEl = document.getElementById('overlayTime');
        const statusEl = document.getElementById('overlayStatus');
        const subAlertEl = document.getElementById('overlaySubAlert');
        const brandTagEl = overlay.querySelector('.overlay-brand-tag');
        if (!overlay || !img || !nameEl || !statusEl) return;

        // Foto dengan fallback aman jika kosong/gagal muat
        const rawPhoto = String(emp.photo || emp.foto || '').trim();
        img.onerror = () => {
            img.onerror = null;
            img.src = 'assets/no-photo.svg';
        };
        img.src = rawPhoto || 'assets/no-photo.svg';

        // Nama & Jabatan jelas & tegas
        const fullName = String(emp.name || emp.nama || record.name || emp.nid || '-').trim();
        const jobTitle = String(emp.title || emp.jabatan || record.title || '').trim() || 'Karyawan';
        const companyName = String(emp.company || emp.perusahaan || record.company || '-').trim() || '-';
        const shiftLabel = String(record.shift || emp.shift || '-').trim() || '-';
        const scanDt = new Date(record.ts || Date.now());
        const scanTimeStr = scanDt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/\./g, ':') + ' ' + getLocalTimezoneAbbr(scanDt);

        nameEl.textContent = fullName.toUpperCase();
        if (titleEl) titleEl.textContent = jobTitle.toUpperCase();
        if (nidEl) nidEl.textContent = emp.nid || record.nid || '-';
        if (compEl) { compEl.textContent = companyName; compEl.title = companyName; }
        if (shiftEl) shiftEl.textContent = shiftLabel;
        if (timeEl) timeEl.textContent = scanTimeStr;

        const isRejected = !!record.rejectedInactive || record.status === 'rejected_inactive';
        overlay.classList.toggle('is-rejected', isRejected);
        if (brandTagEl) brandTagEl.textContent = isRejected ? 'AKSES DITOLAK • NON-AKTIF' : 'AMAN-S • PLN NPS';

        let statusText = '';
        let color = '#15803d';
        let bg = '#f0fdf4';
        let border = '#86efac';

        if (isRejected) {
            statusText = '⛔ KARYAWAN TIDAK AKTIF — AKSES DITOLAK';
            color = '#dc2626'; bg = '#fef2f2'; border = '#f87171';
            if (subAlertEl) {
                subAlertEl.textContent = 'Status karyawan NON-AKTIF di database. Absensi tidak dicatat — hubungi Admin untuk mengaktifkan kembali.';
                subAlertEl.style.display = 'block';
            }
        } else {
            if (subAlertEl) {
                subAlertEl.textContent = '';
                subAlertEl.style.display = 'none';
            }
            if (record.status === 'break_out') {
                statusText = 'IZIN KELUAR / ISTIRAHAT';
                color = '#b45309'; bg = '#fffbeb'; border = '#fcd34d';
            } else if (record.status === 'break_in') {
                statusText = 'KEMBALI MASUK KERJA';
                color = '#0f766e'; bg = '#f0fdfa'; border = '#5eead4';
            } else if (record.status === 'pulang') {
                statusText = 'BERHASIL PULANG';
                color = '#b45309'; bg = '#fffbeb'; border = '#fcd34d';
            } else if (record.late) {
                const { lateMin } = resolveLateDetails(emp, record);
                const lateSuffix = lateMin > 0 ? ` (+${lateMin} MENIT)` : '';
                statusText = `BERHASIL DATANG • TERLAMBAT${lateSuffix}`;
                color = '#b91c1c'; bg = '#fef2f2'; border = '#fca5a5';
            } else {
                statusText = 'BERHASIL DATANG • TEPAT WAKTU';
                color = '#15803d'; bg = '#f0fdf4'; border = '#86efac';
            }
        }

        statusEl.textContent = statusText;
        statusEl.style.color = color;
        statusEl.style.background = bg;
        statusEl.style.borderColor = border;
        overlay.style.borderColor = color;
        if (frame) {
            frame.style.borderColor = color;
            frame.style.background = bg;
        }
        if (accent) accent.style.background = color;

        const DURATION_MS = isRejected ? 4500 : 3500;
        if (progress) {
            progress.style.background = color;
            progress.style.animation = 'none';
            void progress.offsetWidth; // restart countdown smoothly
            progress.style.animation = `overlayCountdown ${DURATION_MS}ms linear forwards`;
        }

        if (backdrop) backdrop.style.display = 'block';
        overlay.style.display = 'block';
        clearTimeout(_overlayTimer);
        _overlayTimer = setTimeout(hideOverlay, DURATION_MS);
    }

    // === UI RENDERERS ===
    function refreshDashboard() {
        if (!window.employees || !window.attendance) return;
        const stats = computeScanLiveStats();
        _lastStatsCache = stats;

        const totalEmp = stats.activeEmps.length;
        const activeCount = stats.activeSiteList.length;
        const breakCount = stats.onBreakList.length;
        const pulangCount = stats.pulangList.length;
        const ontimeCount = stats.ontimeList.length;
        const lateCount = stats.lateList.length;
        const uniqueArrivals = ontimeCount + lateCount;

        const ontimePct = uniqueArrivals > 0 ? Math.round((ontimeCount / uniqueArrivals) * 100) : 0;
        const latePct = uniqueArrivals > 0 ? Math.round((lateCount / uniqueArrivals) * 100) : 0;

        const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
        setTxt('statTotalEmp', totalEmp);
        setTxt('statTotalSub', `${stats.companyGroups.size} perusahaan di site`);
        setTxt('statActiveSite', activeCount);
        setTxt('statActiveSub', `Izin: ${breakCount} • Pulang: ${pulangCount}`);
        setTxt('statOntime', ontimeCount);
        setTxt('statOntimeSub', `${ontimePct}% dari ${uniqueArrivals} hadir hari ini`);
        setTxt('statLate', lateCount);
        setTxt('statLateSub', `${latePct}% tingkat keterlambatan`);

        renderRadar(stats);
        renderNotifPanel(stats);
        renderTables(stats);
    }
    window.refreshDashboard = refreshDashboard;

    // Collision-Free Slotted Digital Twin Perimeter Layout
    // Guaranteed exclusion zone around center scan-box on every desktop screen (1280x720 to 4K)
    const RADAR_SLOTS = [
        { x: 14.5, y: 16 }, { x: 85.5, y: 16 },
        { x: 13.5, y: 39 }, { x: 86.5, y: 39 },
        { x: 13.5, y: 62 }, { x: 86.5, y: 62 },
        { x: 14.5, y: 85 }, { x: 85.5, y: 85 },
        { x: 50, y: 10 }, { x: 50, y: 90 }
    ];

    function renderRadar(stats) {
        const container = document.getElementById('radarNodesLayer') || document.getElementById('radarContainer');
        if (!container) return;

        container.querySelectorAll('.company-node').forEach(n => n.remove());

        const sortedCompanies = Array.from(stats.companyGroups.entries())
            .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));

        const compBadge = document.getElementById('radarActiveCompBadge');
        if (compBadge) compBadge.textContent = `${sortedCompanies.length} Perusahaan`;

        if (sortedCompanies.length === 0) return;

        const hasOverflow = sortedCompanies.length > RADAR_SLOTS.length;
        const displayLimit = hasOverflow ? RADAR_SLOTS.length - 1 : sortedCompanies.length;
        const visible = sortedCompanies.slice(0, displayLimit);
        const hidden = sortedCompanies.slice(displayLimit);

        visible.forEach(([comp, members], idx) => {
            const slot = RADAR_SLOTS[idx];
            const node = document.createElement('button');
            node.type = 'button';
            node.className = 'company-node';
            node.style.left = `${slot.x}%`;
            node.style.top = `${slot.y}%`;
            node.title = `${comp} (${members.length} personel aktif di site — klik untuk detail)`;
            node.innerHTML = `<span class="node-name">${escHtml(comp)}</span><span class="node-count">${members.length}</span>`;
            node.addEventListener('click', (e) => {
                e.stopPropagation();
                showPersonnelModal(`${comp} — Aktif di Site`, members);
            });
            container.appendChild(node);
        });

        if (hidden.length > 0) {
            const lastSlot = RADAR_SLOTS[RADAR_SLOTS.length - 1];
            const totalHiddenPeople = hidden.reduce((sum, [, list]) => sum + list.length, 0);
            const moreNode = document.createElement('button');
            moreNode.type = 'button';
            moreNode.className = 'company-node node-more';
            moreNode.style.left = `${lastSlot.x}%`;
            moreNode.style.top = `${lastSlot.y}%`;
            moreNode.title = `Lihat ${hidden.length} perusahaan lainnya (${totalHiddenPeople} personel)`;
            moreNode.innerHTML = `<span class="node-name">+${hidden.length} Perusahaan Lain</span><span class="node-count">${totalHiddenPeople}</span>`;
            moreNode.addEventListener('click', (e) => {
                e.stopPropagation();
                showAllCompaniesModal(sortedCompanies);
            });
            container.appendChild(moreNode);
        }
    }

    function showPersonnelModal(title, list) {
        if (!window.Swal) return;
        const rows = list.length > 0
            ? list.map((r, i) => {
                const t = new Date(r.ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }).replace(/\./g, ':');
                return `<tr>
                    <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;color:#64748b;">${i + 1}</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-weight:700;color:#003a6b;">${escHtml(r.name)}</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-size:0.8rem;color:#475569;">${escHtml(r.nid)}</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-size:0.8rem;">${escHtml(r.company || '-')}</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-weight:700;text-align:right;">${t}</td>
                </tr>`;
            }).join('')
            : `<tr><td colspan="5" style="padding:18px;text-align:center;color:#64748b;">Tidak ada data.</td></tr>`;

        Swal.fire({
            title: escHtml(title),
            width: 680,
            html: `<div style="max-height:55vh;overflow-y:auto;text-align:left;border:1px solid #e2e8f0;border-radius:10px;">
                <table style="width:100%;border-collapse:collapse;font-size:0.84rem;">
                    <thead>
                        <tr style="background:#f1f7fc;color:#003a6b;">
                            <th style="padding:8px;text-align:left;">#</th>
                            <th style="padding:8px;text-align:left;">Nama</th>
                            <th style="padding:8px;text-align:left;">NID</th>
                            <th style="padding:8px;text-align:left;">Perusahaan</th>
                            <th style="padding:8px;text-align:right;">Waktu</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>`,
            confirmButtonText: 'Tutup',
            confirmButtonColor: '#003a6b'
        }).then(safeFocusScanInput);
    }

    function showAllCompaniesModal(sortedCompanies) {
        if (!window.Swal) return;
        const rows = sortedCompanies.map(([comp, members], i) => `
            <tr>
                <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;color:#64748b;">${i + 1}</td>
                <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-weight:700;color:#003a6b;">${escHtml(comp)}</td>
                <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:800;color:#0284c7;">${members.length} orang</td>
            </tr>`).join('');
        Swal.fire({
            title: `Semua Perusahaan Aktif di Site (${sortedCompanies.length})`,
            width: 540,
            html: `<div style="max-height:55vh;overflow-y:auto;text-align:left;border:1px solid #e2e8f0;border-radius:10px;">
                <table style="width:100%;border-collapse:collapse;font-size:0.86rem;">
                    <thead><tr style="background:#f1f7fc;color:#003a6b;"><th style="padding:8px;">#</th><th style="padding:8px;text-align:left;">Perusahaan</th><th style="padding:8px;text-align:right;">Aktif</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>`,
            confirmButtonText: 'Tutup',
            confirmButtonColor: '#003a6b'
        }).then(safeFocusScanInput);
    }

    function renderNotifPanel(stats) {
        const area = document.getElementById('notifArea');
        const badge = document.getElementById('notifCountBadge');
        if (!area) return;

        const alerts = [];

        // 1. Peringatan personel izin keluar aktif
        if (stats.onBreakList.length > 0) {
            const names = stats.onBreakList.slice(0, 3).map(r => escHtml(r.name)).join(', ');
            const extra = stats.onBreakList.length > 3 ? ` (+${stats.onBreakList.length - 3} lainnya)` : '';
            alerts.push(`<div class="notif-item notif-amber"><b>IZIN KELUAR (${stats.onBreakList.length}):</b> ${names}${extra} belum tap kembali masuk.</div>`);
        }

        // 2. Peringatan keterlambatan terbaru hari ini
        if (stats.lateList.length > 0) {
            const latestLate = stats.lateList[0];
            const minTxt = latestLate.lateMin > 0 ? ` (+${latestLate.lateMin}m)` : '';
            alerts.push(`<div class="notif-item notif-warn"><b>TERLAMBAT (${stats.lateList.length}):</b> Terbaru ${escHtml(latestLate.name)}${minTxt}.</div>`);
        }

        // 3. Pengingat standar K3L
        alerts.push(`<div class="notif-item notif-warn"><b>INFO K3L:</b> Jangan lupa tap pulang saat selesai shift &amp; patuhi APD di area PLTU Ampana.</div>`);

        area.innerHTML = alerts.join('');
        if (badge) badge.textContent = alerts.length > 1 ? `${alerts.length - 1} Alert` : 'K3L Info';
    }

    function applySeamlessCloneIfOverflow(wrap, container, htmlContent) {
        if (!wrap || !container) return;
        const oldScroll = wrap.scrollTop;
        container.innerHTML = htmlContent;
        // Remove previous clones
        wrap.querySelectorAll('.scan-scroll-clone').forEach(el => el.remove());

        if (htmlContent && wrap.scrollHeight > wrap.clientHeight + 4) {
            if (container.tagName === 'TBODY') {
                const cloneBody = document.createElement('tbody');
                cloneBody.className = 'scan-scroll-clone';
                cloneBody.setAttribute('aria-hidden', 'true');
                cloneBody.innerHTML = htmlContent;
                container.parentNode.appendChild(cloneBody);
            } else {
                const cloneDiv = document.createElement('div');
                cloneDiv.className = 'scan-scroll-clone live-updates-list';
                cloneDiv.setAttribute('aria-hidden', 'true');
                cloneDiv.style.marginTop = '8px';
                cloneDiv.innerHTML = htmlContent;
                wrap.appendChild(cloneDiv);
            }
            wrap.scrollTop = oldScroll % Math.max(1, container.scrollHeight);
        } else {
            wrap.scrollTop = 0;
        }
    }

    function renderTables(stats) {
        const recent = [...stats.todayValid].sort((a, b) => b.ts - a.ts).slice(0, 25);

        const attCountEl = document.getElementById('logAttCount');
        const actCountEl = document.getElementById('logActCount');
        if (attCountEl) attCountEl.textContent = stats.todayValid.length;
        if (actCountEl) actCountEl.textContent = stats.todayValid.length;

        // 1. Attendance & Shift Log (Kiri)
        const tbLog = document.getElementById('tableAttendance')?.querySelector('tbody');
        const wrapLog = document.getElementById('wrapAttendance');
        if (tbLog && wrapLog) {
            if (recent.length === 0) {
                applySeamlessCloneIfOverflow(wrapLog, tbLog, `<tr><td colspan="4" class="empty-state-box">Belum ada transaksi scan hari ini.</td></tr>`);
            } else {
                const rowsHtml = recent.map(r => {
                    const emp = stats.lookupEmp(r.nid);
                    const name = emp?.name || r.name || r.nid;
                    const comp = emp?.company || r.company || '-';
                    const time = new Date(r.ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }).replace(/\./g, ':');
                    let badge = 'info';
                    let txt = String(r.status || '').toUpperCase();
                    if (r.status === 'datang' || r.status === 'late') { badge = 'masuk'; txt = 'DATANG'; }
                    else if (r.status === 'break_in') { badge = 'masuk'; txt = 'KEMBALI'; }
                    else if (r.status === 'pulang') { badge = 'keluar'; txt = 'PULANG'; }
                    else if (r.status === 'break_out') { badge = 'keluar'; txt = 'IZIN'; }
                    return `<tr>
                        <td class="col-time">${time}</td>
                        <td><span class="badge ${badge}">${txt}</span></td>
                        <td title="${escHtml(name)}"><b>${escHtml(name)}</b></td>
                        <td title="${escHtml(comp)}">${escHtml(comp)}</td>
                    </tr>`;
                }).join('');
                applySeamlessCloneIfOverflow(wrapLog, tbLog, rowsHtml);
            }
        }

        // 2. Log Aktivitas & Ketepatan (Kanan — 100% sinkron dengan engine shift)
        const tbAct = document.getElementById('tableActivity')?.querySelector('tbody');
        const wrapAct = document.getElementById('wrapActivity');
        if (tbAct && wrapAct) {
            if (recent.length === 0) {
                applySeamlessCloneIfOverflow(wrapAct, tbAct, `<tr><td colspan="4" class="empty-state-box">Belum ada aktivitas hari ini.</td></tr>`);
            } else {
                const rowsHtmlAct = recent.map(r => {
                    const emp = stats.lookupEmp(r.nid);
                    const name = emp?.name || r.name || r.nid;
                    const time = new Date(r.ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }).replace(/\./g, ':');
                    let ketHtml = '<span class="badge info">Tercatat</span>';

                    if (r.status === 'datang' || r.status === 'late') {
                        const { isLate, lateMin } = resolveLateDetails(emp, r);
                        if (isLate) {
                            const suffix = lateMin > 0 ? ` +${lateMin}m` : '';
                            ketHtml = `<span class="badge telat">Telat${suffix}</span>`;
                        } else {
                            ketHtml = `<span class="badge masuk">Tepat Waktu</span>`;
                        }
                    } else if (r.status === 'break_out') {
                        ketHtml = '<span class="badge keluar">Izin Keluar</span>';
                    } else if (r.status === 'break_in') {
                        ketHtml = '<span class="badge masuk">Kembali</span>';
                    } else if (r.status === 'pulang') {
                        ketHtml = '<span class="badge keluar">Pulang</span>';
                    }

                    return `<tr>
                        <td class="col-time">${time}</td>
                        <td class="col-nid" title="${escHtml(r.nid)}">${escHtml(r.nid)}</td>
                        <td title="${escHtml(name)}">${escHtml(name)}</td>
                        <td>${ketHtml}</td>
                    </tr>`;
                }).join('');
                applySeamlessCloneIfOverflow(wrapAct, tbAct, rowsHtmlAct);
            }
        }

        // 3. Live Updates (News + fallback Education K3L)
        const feed = document.getElementById('liveUpdatesArea');
        const newsCountEl = document.getElementById('liveNewsCount');
        if (feed) {
            let items = [];
            try {
                const newsList = Array.isArray(window.news) && window.news.length > 0
                    ? window.news
                    : JSON.parse(localStorage.getItem('SA_NEWS') || '[]');
                if (Array.isArray(newsList)) {
                    items = newsList.slice(0, 12).map(n => ({ ...n, _kind: 'news' }));
                }
                if (items.length === 0) {
                    const eduList = Array.isArray(window.eduData) && window.eduData.length > 0
                        ? window.eduData
                        : JSON.parse(localStorage.getItem('SA_EDUCATION') || '[]');
                    if (Array.isArray(eduList)) {
                        items = eduList.slice(0, 8).map(e => ({ ...e, _kind: 'edu' }));
                    }
                }
            } catch (e) {
                items = [];
            }

            if (newsCountEl) newsCountEl.textContent = items.length;

            if (items.length > 0) {
                const feedHtml = items.map(n => {
                    const dtStr = n.ts ? new Date(n.ts).toLocaleDateString('id-ID', { day: '2-digit', month: 'short' }) : '';
                    const icon = n._kind === 'edu' ? '🎓' : '📢';
                    return `<div class="news-card-item ${n._kind === 'edu' ? 'is-edu' : ''}">
                        <div class="news-card-head">
                            <span class="news-card-title" title="${escHtml(n.title || 'Informasi')}">${icon} ${escHtml(n.title || 'Informasi')}</span>
                            <span class="news-card-date">${dtStr}</span>
                        </div>
                        <div class="news-card-body">${escHtml(n.body || '')}</div>
                    </div>`;
                }).join('');
                feed.innerHTML = `<div class="live-updates-primary live-updates-list">${feedHtml}</div>`;
                const primary = feed.querySelector('.live-updates-primary');
                applySeamlessCloneIfOverflow(feed, primary, feedHtml);
            } else {
                feed.innerHTML = '<div class="empty-state-box">Belum ada informasi terbaru.</div>';
            }
        }
    }

    // === SMOOTH 60FPS DELTA-TIME AUTO-SCROLL (ZERO JITTER, PAUSES ON HOVER/HIDDEN) ===
    function startSmoothScroll() {
        const speedPxPerSec = 18;
        const targets = [
            { wrapId: 'wrapAttendance', primarySel: 'tbody:not(.scan-scroll-clone)', acc: 0 },
            { wrapId: 'wrapActivity', primarySel: 'tbody:not(.scan-scroll-clone)', acc: 0 },
            { wrapId: 'liveUpdatesArea', primarySel: '.live-updates-primary', acc: 0 }
        ];
        let prevTime = performance.now();

        function tick(now) {
            const dt = Math.min(0.1, (now - prevTime) / 1000);
            prevTime = now;

            if (!document.hidden && !_isScrollPaused) {
                for (let i = 0; i < targets.length; i++) {
                    const t = targets[i];
                    const wrap = document.getElementById(t.wrapId);
                    if (!wrap || wrap.matches(':hover')) continue;
                    const hasClone = !!wrap.querySelector('.scan-scroll-clone');
                    if (!hasClone) continue;
                    const primary = wrap.querySelector(t.primarySel);
                    if (!primary) continue;

                    const loopHeight = primary.offsetHeight;
                    if (loopHeight <= 0 || wrap.scrollHeight <= wrap.clientHeight + 2) continue;

                    t.acc += speedPxPerSec * dt;
                    if (t.acc >= 1) {
                        const step = Math.floor(t.acc);
                        t.acc -= step;
                        wrap.scrollTop += step;
                        if (wrap.scrollTop >= loopHeight) {
                            wrap.scrollTop -= loopHeight;
                        }
                    }
                }
            }
            requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
    }

    // === DOM INITIALIZATION ===
    document.addEventListener('DOMContentLoaded', async () => {
        // 1. Live Clock + Midnight Rollover Watcher
        function updateClock() {
            if (document.hidden) return;
            const now = new Date();
            const tz = getLocalTimezoneAbbr(now);
            const timeStr = now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/\./g, ':');
            const dateStr = now.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

            const clockEl = document.getElementById('liveClock');
            const dateEl = document.getElementById('currentDateStr');
            if (clockEl) clockEl.textContent = `${timeStr} ${tz}`;
            if (dateEl) dateEl.textContent = dateStr;

            // Reset statistik otomatis saat pergantian hari (00:00)
            const dk = localDateKey(now);
            if (_lastDayKey && _lastDayKey !== dk) {
                _lastDayKey = dk;
                refreshDashboard();
                syncScanDatabase(true);
            } else if (!_lastDayKey) {
                _lastDayKey = dk;
            }
        }
        setInterval(updateClock, 1000);
        updateClock();

        // 2. Pre-load LocalStorage Cache (Instant First Paint)
        try {
            const empData = localStorage.getItem('SA_EMPLOYEES');
            if (empData) window.employees = JSON.parse(empData);
            const attData = localStorage.getItem('SA_ATTENDANCE');
            if (attData) window.attendance = JSON.parse(attData);
            const shiftData = localStorage.getItem('SA_SHIFTS');
            if (shiftData) window.shifts = JSON.parse(shiftData);
            const schedData = localStorage.getItem('SA_SHIFT_MONTHLY');
            if (schedData) window.sched = JSON.parse(schedData);
            const newsData = localStorage.getItem('SA_NEWS');
            if (newsData) window.news = JSON.parse(newsData);
            const eduData = localStorage.getItem('SA_EDUCATION');
            if (eduData) window.eduData = JSON.parse(eduData);
        } catch (e) {
            console.warn('Gagal muat cache lokal:', e);
        }

        if (!Array.isArray(window.employees)) window.employees = [];
        if (!Array.isArray(window.attendance)) window.attendance = [];
        if (!window.shifts) {
            window.shifts = {
                P: { start: '07:30', end: '15:30' },
                S: { start: '15:30', end: '23:30' },
                M: { start: '23:30', end: '07:30' },
                DAYTIME: { start: '07:30', end: '16:00' }
            };
        }
        if (!window.sched) window.sched = {};
        refreshDashboard();

        // 3. KPI Card Click Modals + Overlay Dismiss Shortcuts
        document.getElementById('scanOverlayBackdrop')?.addEventListener('click', hideOverlay);
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                const ov = document.getElementById('employeePhotoOverlay');
                if (ov && ov.style.display === 'block') hideOverlay();
            }
        });
        document.getElementById('cardStatActive')?.addEventListener('click', () => {
            if (_lastStatsCache) showPersonnelModal(`Aktif di Site — Rolling 24 Jam (${_lastStatsCache.activeSiteList.length})`, _lastStatsCache.activeSiteList);
        });
        document.getElementById('cardStatOntime')?.addEventListener('click', () => {
            if (_lastStatsCache) showPersonnelModal(`Hadir Tepat Waktu Hari Ini (${_lastStatsCache.ontimeList.length})`, _lastStatsCache.ontimeList);
        });
        document.getElementById('cardStatLate')?.addEventListener('click', () => {
            if (_lastStatsCache) showPersonnelModal(`Terlambat Hari Ini (${_lastStatsCache.lateList.length})`, _lastStatsCache.lateList);
        });

        // 4. Auto-scroll Play/Pause Button
        const scrollBtn = document.getElementById('btnToggleScanScroll');
        if (scrollBtn) {
            scrollBtn.addEventListener('click', () => {
                _isScrollPaused = !_isScrollPaused;
                scrollBtn.textContent = _isScrollPaused ? '▶' : '⏸';
                scrollBtn.classList.toggle('is-paused', _isScrollPaused);
                scrollBtn.title = _isScrollPaused ? 'Jalankan Animasi Gulir' : 'Jeda Animasi Gulir';
            });
        }
        startSmoothScroll();

        // 5. Network Status Listeners
        window.addEventListener('network:online', () => {
            updateConnectionBadge(true);
            syncScanDatabase(true);
        });
        window.addEventListener('network:offline', () => updateConnectionBadge(false));
        window.addEventListener('data:synced', () => refreshDashboard());
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
                updateClock();
                safeFocusScanInput();
            }
        });

        // 6. Barcode Scanner Input Binding (Cepat + Stabil untuk Hardware Scanner & Manual Ketik)
        const scanInput = document.getElementById('scanInput');
        if (scanInput) {
            let scanTimeout = null;
            const triggerScanFlush = async () => {
                const raw = scanInput.value.trim();
                if (!raw) return;
                scanInput.value = '';
                await extractAndProcessScan(raw);
            };

            scanInput.addEventListener('input', () => {
                clearTimeout(scanTimeout);
                scanTimeout = setTimeout(triggerScanFlush, 550);
            });

            scanInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    clearTimeout(scanTimeout);
                    // Jeda singkat 180ms agar scanner multi-line QR selesai mengirim seluruh payload
                    scanInput.value += ' ';
                    scanTimeout = setTimeout(triggerScanFlush, 180);
                }
            });

            document.addEventListener('click', (e) => {
                if (e.target.closest('input, button, select, textarea, .swal2-container, .company-node, .is-clickable')) return;
                safeFocusScanInput();
            });
        }

        // 7. Manual Form Bindings
        const btnManualSubmit = document.getElementById('btnManualSubmit');
        const manualNid = document.getElementById('manualNid');
        const manualName = document.getElementById('manualName');
        const manualShift = document.getElementById('manualShift');
        const manualType = document.getElementById('manualType');
        const infoSlot = document.getElementById('manualTypeInfoSlot');

        const clearManualInfo = () => {
            if (infoSlot) infoSlot.innerHTML = '';
        };

        const handleManualSubmit = async () => {
            const nid = manualNid ? manualNid.value.trim() : '';
            if (!nid) {
                if (manualNid) manualNid.focus();
                return;
            }
            const success = await processScan(nid, '', true);
            if (success) {
                if (manualNid) manualNid.value = '';
                if (manualName) manualName.value = '';
                if (manualShift) manualShift.value = '';
                if (manualType) manualType.value = 'absen';
                clearManualInfo();
                safeFocusScanInput();
            }
        };

        btnManualSubmit?.addEventListener('click', handleManualSubmit);
        [manualNid, manualShift, manualName].forEach(el => {
            el?.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    handleManualSubmit();
                }
            });
        });

        if (manualNid && manualName) {
            manualNid.addEventListener('input', () => {
                const nid = manualNid.value.trim();
                clearManualInfo();
                const emp = findEmployeeByNid(nid);
                if (emp) {
                    manualName.value = emp.name || '';
                    if (manualShift && emp.shift) {
                        const exists = Array.from(manualShift.options).some(opt => opt.value === emp.shift);
                        if (!exists) manualShift.add(new Option(emp.shift, emp.shift));
                        manualShift.value = emp.shift;
                    }

                    if (isEmpInactive(emp)) {
                        if (infoSlot) {
                            infoSlot.innerHTML = `<div id="manualTypeInfo" style="color:#b91c1c;background:#fef2f2;border-color:#fca5a5;">⛔ Karyawan ini berstatus <b>NON-AKTIF</b> — akses absensi ditolak.</div>`;
                        }
                        return;
                    }

                    // Deteksi otomatis status izin keluar hari ini
                    const now = new Date();
                    const sodTs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
                    const todays = (window.attendance || [])
                        .filter(a => a && !a.isGhost && a.nid === emp.nid && Number(a.ts) >= sodTs)
                        .sort((a, b) => Number(b.ts) - Number(a.ts));

                    if (manualType) {
                        if (todays.length > 0 && todays[0].status === 'break_out') {
                            manualType.value = 'ijin';
                            if (infoSlot) {
                                infoSlot.innerHTML = `<div id="manualTypeInfo">⚠️ Karyawan sedang Izin Keluar. Transaksi berikutnya otomatis: <b>Kembali Masuk</b>.</div>`;
                            }
                        } else {
                            manualType.value = 'absen';
                        }
                    }
                } else {
                    manualName.value = '';
                    if (manualShift) manualShift.value = '';
                    if (manualType) manualType.value = 'absen';
                }
            });
        }

        // 8. Connect Supabase + Paginated Full Sync + Realtime + 60s Heartbeat
        if (typeof window.checkConn === 'function') {
            try {
                const connected = await window.checkConn();
                if (connected) {
                    const ok = await syncScanDatabase(false);
                    if (typeof window.subscribeToRealtime === 'function') {
                        window.subscribeToRealtime();
                    }
                    if (ok && window.Swal) {
                        Swal.fire({
                            toast: true, position: 'top-end', icon: 'success',
                            title: 'Terkoneksi ke Database & Sinkron 100%',
                            showConfirmButton: false, timer: 2500
                        });
                    }
                } else {
                    updateConnectionBadge(false);
                    if (window.Swal) {
                        Swal.fire({
                            toast: true, position: 'top-end', icon: 'warning',
                            title: 'Mode Offline — Menampilkan Cache Lokal',
                            showConfirmButton: false, timer: 4000
                        });
                    }
                }
            } catch (err) {
                updateConnectionBadge(false);
                console.error('Init connection error:', err);
            }
        }

        // Silent 60-second heartbeat resync agar data tetap akurat 24/7 jika websocket idle
        setInterval(() => {
            if (!document.hidden && navigator.onLine && window.sb) {
                syncScanDatabase(true);
            }
        }, 60000);
    });

    // === LOGOUT ===
    window.logoutScan = async function () {
        if (!window.Swal) {
            if (confirm('Anda akan keluar dari mode Scanner?')) {
                if (window.sb) await window.sb.auth.signOut();
                window.location.replace('login.html?redirect=scan.html');
            }
            return;
        }
        Swal.fire({
            title: 'Keluar dari Scanner?',
            text: 'Anda akan diarahkan ke halaman login.',
            icon: 'warning',
            showCancelButton: true,
            confirmButtonColor: '#dc2626',
            cancelButtonColor: '#64748b',
            confirmButtonText: 'Ya, Keluar',
            cancelButtonText: 'Batal'
        }).then(async (result) => {
            if (result.isConfirmed) {
                if (window.sb) await window.sb.auth.signOut();
                window.location.replace('login.html?redirect=scan.html');
            } else {
                safeFocusScanInput();
            }
        });
    };

    // === LAZY SHEETJS LOADER ===
    function loadXLSXOnDemand() {
        if (typeof window.XLSX !== 'undefined') return Promise.resolve(window.XLSX);
        if (window._xlsxLoadPromise) return window._xlsxLoadPromise;
        window._xlsxLoadPromise = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
            s.async = true;
            s.onload = () => resolve(window.XLSX);
            s.onerror = () => { window._xlsxLoadPromise = null; reject(new Error('Gagal memuat library Excel.')); };
            document.head.appendChild(s);
        });
        return window._xlsxLoadPromise;
    }

    // === DOWNLOAD LAPORAN HARI INI (EXCEL 2 SHEET — AKURAT 100%) ===
    window.downloadTodayScanReport = async function () {
        if (typeof window.XLSX === 'undefined') {
            try {
                await loadXLSXOnDemand();
            } catch (e) {
                Swal?.fire({ title: 'Error', text: 'Library Excel gagal dimuat. Periksa koneksi internet.', icon: 'error' });
                return;
            }
        }
        if (typeof window.XLSX === 'undefined') return;

        const stats = computeScanLiveStats();
        const today = new Date();
        const startOfToday = stats.sod;
        const endOfToday = startOfToday + (24 * 3600 * 1000) - 1;

        const todayLogs = stats.todayValid;

        let allInv = window.inventoryData;
        if (!Array.isArray(allInv) || allInv.length === 0) {
            try { allInv = JSON.parse(localStorage.getItem('SA_INVENTORY') || '[]'); } catch (e) { allInv = []; }
        }
        const todayInv = (allInv || []).filter(x => {
            const timeMs = x.timeIn ? new Date(x.timeIn).getTime() : 0;
            return timeMs >= startOfToday && timeMs <= endOfToday;
        });

        if (todayLogs.length === 0 && todayInv.length === 0) {
            Swal?.fire({ title: 'Info', text: 'Belum ada data absensi maupun keluar masuk barang untuk hari ini.', icon: 'info' });
            return;
        }

        const sortedLogs = [...todayLogs].sort((a, b) => a.ts - b.ts);
        const attRows = sortedLogs.map(a => {
            const emp = stats.lookupEmp(a.nid);
            const dt = new Date(a.ts);
            const timeStr = dt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/\./g, ':');
            const dateStr = dt.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });

            let statusText = a.status;
            if (a.status === 'datang' || a.status === 'late') {
                const { isLate, lateMin } = resolveLateDetails(emp, a);
                statusText = isLate
                    ? `Masuk (Terlambat${lateMin > 0 ? ' +' + lateMin + 'm' : ''})`
                    : 'Masuk (Tepat Waktu)';
            } else if (a.status === 'pulang') {
                statusText = 'Pulang';
            } else if (a.status === 'break_out') {
                statusText = 'Izin Keluar / Istirahat';
            } else if (a.status === 'break_in') {
                statusText = 'Kembali Masuk';
            }

            return {
                'Tanggal': dateStr,
                'Jam': timeStr,
                'NID': a.nid || '-',
                'Nama': emp?.name || a.name || '-',
                'Jabatan': emp?.title || a.title || '-',
                'Perusahaan': emp?.company || a.company || '-',
                'Shift': emp?.shift || a.shift || '-',
                'Status': statusText,
                'Keterangan': a.note || '-'
            };
        });

        const sortedInv = [...todayInv].sort((a, b) => new Date(a.timeIn || 0) - new Date(b.timeIn || 0));
        const invRows = sortedInv.map(x => {
            const timeInStr = x.timeIn ? new Date(x.timeIn).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/\./g, ':') : '-';
            const timeOutStr = x.timeOut ? new Date(x.timeOut).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/\./g, ':') : '-';
            const dateStr = x.timeIn ? new Date(x.timeIn).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }) : '-';
            return {
                'Tanggal': dateStr,
                'Tipe': x.type || '-',
                'Waktu Masuk': timeInStr,
                'Waktu Keluar': timeOutStr,
                'Nama Pembawa': x.carrier || '-',
                'Perusahaan / Ekspedisi': x.company || '-',
                'Jenis & Jumlah Barang': x.item || '-',
                'Tujuan / Penerima': x.dest || '-',
                'Petugas Sekuriti': x.officer || '-'
            };
        });

        const wb = window.XLSX.utils.book_new();
        const ws1 = window.XLSX.utils.json_to_sheet(attRows);
        ws1['!cols'] = [
            { wch: 18 }, { wch: 12 }, { wch: 14 }, { wch: 26 }, { wch: 20 }, { wch: 26 }, { wch: 12 }, { wch: 24 }, { wch: 30 }
        ];
        window.XLSX.utils.book_append_sheet(wb, ws1, 'Absensi Hari Ini');

        const ws2 = window.XLSX.utils.json_to_sheet(invRows);
        ws2['!cols'] = [
            { wch: 18 }, { wch: 10 }, { wch: 14 }, { wch: 14 }, { wch: 24 }, { wch: 24 }, { wch: 30 }, { wch: 24 }, { wch: 20 }
        ];
        window.XLSX.utils.book_append_sheet(wb, ws2, 'Keluar Masuk Barang');

        const fileDate = localDateKey(today);
        window.XLSX.writeFile(wb, `Laporan_Absensi_Security_${fileDate}.xlsx`);

        Swal?.fire({
            title: 'Sukses',
            text: 'Laporan absensi dan logistik hari ini berhasil diunduh!',
            icon: 'success',
            timer: 2000,
            showConfirmButton: false
        }).then(safeFocusScanInput);
    };
})();
