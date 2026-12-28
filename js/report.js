/* ============================================================================
   REPORT.JS
   General Report & Individual Performance Analytics — 100% Accuracy Engine.
   Isolated from app.js for safety, maintainability, and performance.
   ========================================================================== */

(function () {
    'use strict';

    // Private Chart.js instances cache
    const grCharts = {};
    let genChartSeq = 0;
    let indivChartSeq = 0;
    // Last computed Tab 1 snapshot (used for Excel export)
    let lastGeneralSnapshot = null;
    // Prevent duplicate event listeners
    let autocompleteInitialized = false;
    let listenersBound = false;

    const MONTH_NAMES = [
        'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
        'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
    ];
    const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

    // =========================================================================
    // SHARED DATE, SHIFT & DATA HELPERS (STRICT LOCAL TIMEZONE — NO UTC DRIFT)
    // =========================================================================

    function pad2(n) {
        return String(n).padStart(2, '0');
    }

    function formatDateISO(d) {
        const dt = d instanceof Date ? d : new Date(d);
        return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
    }

    function parseLocalStart(ymd) {
        const parts = String(ymd || '').split('-').map(Number);
        if (parts.length !== 3 || parts.some(isNaN)) return null;
        return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
    }

    function parseLocalEnd(ymd) {
        const parts = String(ymd || '').split('-').map(Number);
        if (parts.length !== 3 || parts.some(isNaN)) return null;
        return new Date(parts[0], parts[1] - 1, parts[2], 23, 59, 59, 999);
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

    function formatTimeHM(ts) {
        const d = new Date(ts);
        return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }

    function formatDurationHM(mins) {
        const total = Math.max(0, Math.floor(mins || 0));
        const h = Math.floor(total / 60);
        const m = total % 60;
        if (h === 0) return `${m}m`;
        if (m === 0) return `${h}j`;
        return `${h}j ${m}m`;
    }

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function normalizeGroup(val) {
        const raw = String(val || '').trim().toUpperCase();
        if (!raw) return '';
        if (raw === 'A' || raw === 'GROUP A' || raw === 'GRUP A') return 'A';
        if (raw === 'B' || raw === 'GROUP B' || raw === 'GRUP B') return 'B';
        if (raw === 'C' || raw === 'GROUP C' || raw === 'GRUP C') return 'C';
        if (raw === 'D' || raw === 'GROUP D' || raw === 'GRUP D') return 'D';
        if (raw.includes('DAYTIME') || raw === 'NON-SHIFT' || raw === 'NON SHIFT' || raw === 'REGULER' || raw === 'NORMAL') {
            return 'DAYTIME';
        }
        return raw;
    }

    function isDaytimeGroup(val) {
        return normalizeGroup(val) === 'DAYTIME';
    }

    function groupDisplayLabel(val) {
        const g = normalizeGroup(val);
        const map = {
            A: 'Grup A',
            B: 'Grup B',
            C: 'Grup C',
            D: 'Grup D',
            DAYTIME: 'Grup Daytime'
        };
        return map[g] || (val ? String(val) : '-');
    }

    function getShiftDetail(shiftCode) {
        const shifts = window.shifts || {};
        if (shiftCode && shifts[shiftCode]) return shifts[shiftCode];
        if (shiftCode === 'DAYTIME') return { start: '07:30', end: '16:00' };
        return null;
    }

    // Build exact shift end timestamp for a calendar day (handles 24:00, 00:00, overnight M 23:30-07:30)
    function computeShiftEndMs(year, monthIndex, day, shiftDetail) {
        if (!shiftDetail || !shiftDetail.end) return null;
        const [shRaw, smRaw] = String(shiftDetail.start || '07:30').split(':').map(Number);
        const [ehRaw, emRaw] = String(shiftDetail.end).split(':').map(Number);
        const sh = isNaN(shRaw) ? 7 : shRaw;
        const sm = isNaN(smRaw) ? 30 : smRaw;
        const eh = isNaN(ehRaw) ? 16 : ehRaw;
        const em = isNaN(emRaw) ? 0 : emRaw;

        const endDate = new Date(year, monthIndex, day, eh === 24 ? 0 : eh, em, 0, 0);
        // Overnight shift (e.g. S: 16:00-00:00, M: 23:30-07:30) ends on day + 1
        if (eh === 24 || (eh === 0 && em === 0) || (eh * 60 + em) <= (sh * 60 + sm)) {
            endDate.setDate(endDate.getDate() + 1);
        }
        return endDate.getTime();
    }

    function isOvernightShift(shiftDetail) {
        if (!shiftDetail || !shiftDetail.start || !shiftDetail.end) return false;
        const [sh, sm] = String(shiftDetail.start).split(':').map(Number);
        const [eh, em] = String(shiftDetail.end).split(':').map(Number);
        if (isNaN(sh) || isNaN(eh)) return false;
        return eh === 24 || (eh === 0 && (em || 0) === 0) || (eh * 60 + (em || 0)) <= (sh * 60 + (sm || 0));
    }

    // Consistent late evaluator matching Dashboard & Laporan 24 Jam
    function resolveShiftAndLate(emp, log) {
        const ts = parseTs(log.ts);
        if (emp && typeof window.effectiveShiftFor === 'function' && typeof window.calculateLateStatus === 'function' && !isNaN(ts)) {
            const dt = new Date(ts);
            let eff = window.effectiveShiftFor(emp, dt);
            // If early morning (00:00-06:59) and today's shift is OFF, check if yesterday was Night Shift (M)
            if (eff === 'OFF' && dt.getHours() < 7) {
                const prevDay = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - 1, 12, 0, 0);
                const prevEff = window.effectiveShiftFor(emp, prevDay);
                if (prevEff && isOvernightShift(getShiftDetail(prevEff))) {
                    eff = prevEff;
                }
            }
            if (eff && eff !== 'OFF') {
                return {
                    shiftCode: eff,
                    isLate: !!window.calculateLateStatus(emp, ts, eff)
                };
            }
            // Working on genuine OFF day is extra work, not "Terlambat"
            return { shiftCode: 'OFF', isLate: false };
        }
        return {
            shiftCode: log.shift || '-',
            isLate: !!log.late || log.status === 'late'
        };
    }

    // Fetch missing monthly shift schedules from Supabase for every month in [startYmd, endYmd]
    async function ensureScheduleMonths(startYmd, endYmd) {
        if (!window.sb || !startYmd || !endYmd) return;
        const [sy, sm] = startYmd.split('-').map(Number);
        const [ey, em] = endYmd.split('-').map(Number);
        if (!sy || !sm || !ey || !em) return;

        const missingMonths = [];
        let y = sy;
        let m = sm;
        let guard = 0;
        while ((y < ey || (y === ey && m <= em)) && guard < 24) {
            const key = `${y}-${pad2(m)}`;
            if (!window.sched || !window.sched[key]) {
                missingMonths.push(key);
            }
            m++;
            if (m > 12) { m = 1; y++; }
            guard++;
        }
        if (missingMonths.length === 0) return;

        try {
            const { data: rows, error } = await window.sb
                .from('shift_monthly')
                .select('month, data')
                .in('month', missingMonths);
            if (!error && Array.isArray(rows) && rows.length > 0) {
                const currentSched = Object.assign({}, window.sched || {});
                rows.forEach(r => {
                    if (r.month && r.data) currentSched[r.month] = r.data;
                });
                window.sched = currentSched;
            }
        } catch (err) {
            console.warn('Report: gagal mengambil shift_monthly:', err);
        }
    }

    // Fallback paginated range fetcher when window.ensureHistory is unavailable
    async function fetchPaginatedTable(table, startMs, endMs, nidFilter) {
        if (!window.sb) return [];
        const PAGE = 1000;
        const MAX_ROWS = 25000;
        let offset = 0;
        const all = [];
        while (offset < MAX_ROWS) {
            let query = window.sb
                .from(table)
                .select('*')
                .gte('ts', startMs)
                .lte('ts', endMs)
                .order('ts', { ascending: true })
                .range(offset, offset + PAGE - 1);
            if (nidFilter) query = query.eq('nid', nidFilter);
            const { data, error } = await query;
            if (error) {
                console.warn(`Report fetch ${table} error:`, error);
                break;
            }
            if (!data || data.length === 0) break;
            all.push(...data);
            if (data.length < PAGE) break;
            offset += PAGE;
        }
        return all;
    }

    function mergeAttendanceRows(rawRows) {
        if (!Array.isArray(rawRows) || rawRows.length === 0) return;
        const merged = new Map();
        const makeKey = (a) => `${a.ts}|${String(a.nid || '').trim()}|${a.status || ''}`;
        (window.attendance || []).forEach(a => {
            const ts = parseTs(a.ts);
            if (!isNaN(ts)) merged.set(makeKey({ ...a, ts }), { ...a, ts });
        });
        rawRows.forEach(x => {
            const ts = parseTs(x.ts);
            if (isNaN(ts)) return;
            const rec = {
                ts,
                status: x.status,
                nid: x.nid,
                name: x.name,
                title: x.title,
                company: x.company,
                shift: x.shift,
                note: x.note,
                late: x.late,
                okShift: x.ok_shift ?? x.okShift,
                device: x.device
            };
            merged.set(makeKey(rec), rec);
        });
        window.attendance = Array.from(merged.values()).sort((a, b) => a.ts - b.ts);
    }

    async function ensureReportHistory(startMs, endMs) {
        if (!window.sb) return;
        if (typeof window.ensureHistory === 'function') {
            await window.ensureHistory(startMs, endMs);
            return;
        }
        const rows = await fetchPaginatedTable('attendance', startMs, endMs, null);
        mergeAttendanceRows(rows);
    }

    async function ensureIndividualHistory(nid, startMs, endMs) {
        if (!window.sb || !nid) return;
        const rows = await fetchPaginatedTable('attendance', startMs, endMs, nid);
        mergeAttendanceRows(rows);
    }

    function populateCompanyDropdown(employees) {
        const fComp = document.getElementById('repCompanyFilter');
        if (!fComp) return;
        const prevVal = fComp.value;
        const comps = [...new Set(
            (employees || [])
                .map(e => String(e.company || '').trim())
                .filter(Boolean)
        )].sort((a, b) => a.localeCompare(b, 'id'));

        const frag = document.createDocumentFragment();
        const optAll = document.createElement('option');
        optAll.value = '';
        optAll.textContent = 'Semua Perusahaan';
        frag.appendChild(optAll);

        comps.forEach(c => {
            const opt = document.createElement('option');
            opt.value = c;
            opt.textContent = c;
            frag.appendChild(opt);
        });

        fComp.innerHTML = '';
        fComp.appendChild(frag);
        if (prevVal && comps.includes(prevVal)) {
            fComp.value = prevVal;
        }
    }

    function ensureYearOptions() {
        const ySelect = document.getElementById('indivYearSelect');
        if (!ySelect) return;
        const prevVal = ySelect.value;
        const curYear = new Date().getFullYear();
        const years = [];
        for (let y = curYear + 1; y >= Math.min(2024, curYear - 3); y--) {
            years.push(y);
        }
        ySelect.innerHTML = years
            .map(y => `<option value="${y}">${y}</option>`)
            .join('');
        ySelect.value = (prevVal && years.includes(Number(prevVal))) ? prevVal : String(curYear);
    }

    function setText(id, val) {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    }

    // =========================================================================
    // TAB 1: RINGKASAN UMUM (GENERAL REPORT) — 100% ACCURATE METRICS & CHARTS
    // =========================================================================

    async function renderGeneralReport() {
        bindReportListeners();

        const fStart = document.getElementById('repStartDate');
        const fEnd = document.getElementById('repEndDate');
        const fComp = document.getElementById('repCompanyFilter');
        const fShift = document.getElementById('repShiftFilter');
        const btnShow = document.getElementById('btnShowGeneralReport');

        // 1. Resolve Local Date Range FIRST (Default: 30 calendar days inclusive)
        const now = new Date();
        const todayYmd = formatDateISO(now);
        const defaultStartDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);
        const defaultStartYmd = formatDateISO(defaultStartDate);

        if (fStart && !fStart.value) fStart.value = defaultStartYmd;
        if (fEnd && !fEnd.value) fEnd.value = todayYmd;

        let startYmd = (fStart && fStart.value) ? fStart.value : defaultStartYmd;
        let endYmd = (fEnd && fEnd.value) ? fEnd.value : todayYmd;

        // Auto-swap if inverted
        if (startYmd > endYmd) {
            const tmp = startYmd;
            startYmd = endYmd;
            endYmd = tmp;
            if (fStart) fStart.value = startYmd;
            if (fEnd) fEnd.value = endYmd;
        }

        const startDateObj = parseLocalStart(startYmd) || defaultStartDate;
        const endDateObj = parseLocalEnd(endYmd) || now;
        const startMs = startDateObj.getTime();
        const endMs = endDateObj.getTime();

        // Loading indicator on button
        const origBtnHtml = btnShow ? btnShow.innerHTML : null;
        if (btnShow) {
            btnShow.disabled = true;
            btnShow.innerHTML = '⏳ Memuat...';
        }

        try {
            // 2. Fetch full paginated history & monthly shift schedules for exact selected range
            await Promise.all([
                ensureReportHistory(startMs, endMs),
                ensureScheduleMonths(startYmd, endYmd)
            ]);
        } catch (err) {
            console.warn('Report preload error:', err);
        } finally {
            if (btnShow && origBtnHtml !== null) {
                btnShow.disabled = false;
                btnShow.innerHTML = origBtnHtml;
            }
        }

        const employees = window.employees || [];
        const attendance = window.attendance || [];

        // Refresh company dropdown cleanly (preserving current selection)
        populateCompanyDropdown(employees);

        const targetComp = (fComp && fComp.value) ? fComp.value.trim() : '';
        const targetGroup = (fShift && fShift.value) ? normalizeGroup(fShift.value) : '';

        // O(1) employee map by NID
        const empMap = new Map();
        employees.forEach(e => {
            if (e.nid) empMap.set(String(e.nid).trim(), e);
        });

        // Active employees matching current filters
        const activeEmps = employees.filter(e => String(e.status || '').trim().toLowerCase() !== 'non-aktif');
        let filteredEmps = activeEmps;
        if (targetComp) {
            filteredEmps = filteredEmps.filter(e => String(e.company || '').trim() === targetComp);
        }
        if (targetGroup) {
            filteredEmps = filteredEmps.filter(e => normalizeGroup(e.shift) === targetGroup);
        }

        // 3. Deduplicate Arrivals: strictly 1 earliest arrival per (NID, shift-date local YYYY-MM-DD)
        // Guarantees KPIs & all 4 charts agree to the exact integer!
        const arrivalByEmpDay = new Map();

        attendance.forEach(a => {
            if (!a || a.isGhost) return;
            if (a.status !== 'datang' && a.status !== 'late') return;

            const ts = parseTs(a.ts);
            if (isNaN(ts) || ts < startMs || ts > endMs) return;

            const nidKey = String(a.nid || '').trim();
            const emp = nidKey ? empMap.get(nidKey) : null;
            const compName = String(emp?.company || a.company || 'Lainnya').trim() || 'Lainnya';
            const grpCode = normalizeGroup(emp?.shift || a.shift || '');

            if (targetComp && compName !== targetComp) return;
            if (targetGroup && grpCode !== targetGroup) return;

            const dt = new Date(ts);
            const { shiftCode, isLate } = resolveShiftAndLate(emp, { ...a, ts });
            // Align post-midnight arrival for Night Shift (e.g. 00:10 on Shift M 23:30-07:30) with its shift date
            let shiftDate = dt;
            const shDetail = shiftCode && shiftCode !== 'OFF' ? getShiftDetail(shiftCode) : null;
            if (shDetail && isOvernightShift(shDetail)) {
                const [ehRaw, emRaw] = String(shDetail.end || '07:30').split(':').map(Number);
                const endMins = (isNaN(ehRaw) ? 7 : ehRaw) * 60 + (isNaN(emRaw) ? 30 : emRaw);
                const curMins = dt.getHours() * 60 + dt.getMinutes();
                if (endMins > 0 && curMins < endMins) {
                    shiftDate = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - 1, 12, 0, 0);
                }
            }

            const localDateYmd = formatDateISO(shiftDate);
            if (localDateYmd < startYmd || localDateYmd > endYmd) return;

            const uniqueKey = `${nidKey || String(a.name || '').trim()}|${localDateYmd}`;

            const existing = arrivalByEmpDay.get(uniqueKey);
            if (!existing || ts < existing.ts) {
                arrivalByEmpDay.set(uniqueKey, {
                    ts,
                    ymd: localDateYmd,
                    nid: nidKey || String(a.name || '').trim(),
                    name: String(emp?.name || a.name || nidKey || 'Tanpa Nama').trim(),
                    company: compName,
                    group: grpCode,
                    shiftCode,
                    isLate
                });
            }
        });

        const dedupArrivals = Array.from(arrivalByEmpDay.values());
        const totalPresentCount = dedupArrivals.length;
        const totalLateCount = dedupArrivals.filter(r => r.isLate).length;
        const totalOnTimeCount = totalPresentCount - totalLateCount;

        // 4. Compute Exact Scheduled Person-Days (excluding OFF days and future dates!)
        const todayEndMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
        const effectiveEndDate = endMs > todayEndMs
            ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0)
            : new Date(endDateObj.getFullYear(), endDateObj.getMonth(), endDateObj.getDate(), 0, 0, 0, 0);

        const elapsedDates = [];
        const cursor = new Date(startDateObj.getFullYear(), startDateObj.getMonth(), startDateObj.getDate(), 12, 0, 0, 0);
        let guardDays = 0;
        while (cursor.getTime() <= effectiveEndDate.getTime() + (12 * 3600 * 1000) && guardDays < 370) {
            elapsedDates.push({
                date: new Date(cursor.getTime()),
                ymd: formatDateISO(cursor)
            });
            cursor.setDate(cursor.getDate() + 1);
            guardDays++;
        }

        let scheduledPersonDays = 0;
        let scheduledPresentDays = 0;

        filteredEmps.forEach(emp => {
            const nidKey = String(emp.nid || '').trim();
            elapsedDates.forEach(({ date, ymd }) => {
                const eff = typeof window.effectiveShiftFor === 'function'
                    ? window.effectiveShiftFor(emp, date)
                    : (emp.shift || 'DAYTIME');
                if (eff && eff !== 'OFF') {
                    scheduledPersonDays++;
                    if (nidKey && arrivalByEmpDay.has(`${nidKey}|${ymd}`)) {
                        scheduledPresentDays++;
                    }
                }
            });
        });

        const avgPresNum = scheduledPersonDays > 0
            ? Math.min(100, (scheduledPresentDays / scheduledPersonDays) * 100)
            : 0;
        const avgLateNum = totalPresentCount > 0
            ? (totalLateCount / totalPresentCount) * 100
            : 0;

        // 5. Division Performance (exact same aggregation used by KPI #4 & Chart #3)
        const compMap = {};
        dedupArrivals.forEach(r => {
            const c = r.company || 'Lainnya';
            if (!compMap[c]) compMap[c] = { name: c, tot: 0, on: 0, late: 0 };
            compMap[c].tot++;
            if (r.isLate) compMap[c].late++;
            else compMap[c].on++;
        });

        const sortedDivs = Object.values(compMap).sort((a, b) => {
            const rateA = a.tot ? a.on / a.tot : 0;
            const rateB = b.tot ? b.on / b.tot : 0;
            if (Math.abs(rateB - rateA) > 1e-6) return rateB - rateA;
            if (b.tot !== a.tot) return b.tot - a.tot;
            return a.name.localeCompare(b.name, 'id');
        });

        const topDivObj = sortedDivs.length > 0 ? sortedDivs[0] : null;
        const topDivRate = topDivObj && topDivObj.tot
            ? ((topDivObj.on / topDivObj.tot) * 100).toFixed(1)
            : '0.0';

        // 6. Daily Trend Buckets (strictly local YYYY-MM-DD, up to 366 days)
        const daysRange = [];
        const dailyStatsMap = {};
        const loopCur = new Date(startDateObj.getFullYear(), startDateObj.getMonth(), startDateObj.getDate(), 12, 0, 0, 0);
        const loopEndNoon = new Date(endDateObj.getFullYear(), endDateObj.getMonth(), endDateObj.getDate(), 12, 0, 0, 0);
        let safeCap = 0;
        while (loopCur.getTime() <= loopEndNoon.getTime() && safeCap < 366) {
            const ymd = formatDateISO(loopCur);
            daysRange.push(ymd);
            dailyStatsMap[ymd] = { onTime: 0, late: 0 };
            loopCur.setDate(loopCur.getDate() + 1);
            safeCap++;
        }

        dedupArrivals.forEach(r => {
            if (dailyStatsMap[r.ymd]) {
                if (r.isLate) dailyStatsMap[r.ymd].late++;
                else dailyStatsMap[r.ymd].onTime++;
            }
        });

        // 7. Top 10 Frequently Late Employees (exact deduplicated arrival records)
        const lateByEmp = {};
        dedupArrivals.forEach(r => {
            if (!r.isLate) return;
            const key = r.nid || r.name;
            if (!lateByEmp[key]) {
                lateByEmp[key] = { name: r.name, searchKey: r.nid || r.name, company: r.company, count: 0 };
            }
            lateByEmp[key].count++;
        });
        const topLateList = Object.values(lateByEmp)
            .sort((a, b) => (b.count - a.count) || a.name.localeCompare(b.name, 'id'))
            .slice(0, 10);

        // 8. Update Header Pills & KPI Cards
        const distinctCompCount = new Set(filteredEmps.map(e => String(e.company || '').trim()).filter(Boolean)).size;
        setText('repTotalEmp', String(filteredEmps.length));
        setText('repTotalEmpSub', `${distinctCompCount} perusahaan/divisi`);

        setText('repAvgPresent', `${avgPresNum.toFixed(1)}%`);
        setText('repAvgPresentSub', scheduledPersonDays > 0
            ? `${scheduledPresentDays.toLocaleString('id-ID')} / ${scheduledPersonDays.toLocaleString('id-ID')} hari kerja`
            : 'Belum ada jadwal kerja');

        setText('repAvgLate', `${avgLateNum.toFixed(1)}%`);
        setText('repAvgLateSub', totalPresentCount > 0
            ? `${totalLateCount.toLocaleString('id-ID')} dari ${totalPresentCount.toLocaleString('id-ID')} kehadiran`
            : 'Belum ada data kehadiran');

        setText('repTopDiv', topDivObj ? topDivObj.name : '-');
        setText('repTopDivSub', topDivObj
            ? `${topDivRate}% tepat waktu (${topDivObj.on}/${topDivObj.tot})`
            : 'Belum ada data kehadiran');

        // Header Banner Pills
        setText('grHdrTotalPresent', totalPresentCount.toLocaleString('id-ID'));
        setText('grHdrOnTimeRate', totalPresentCount > 0
            ? `${((totalOnTimeCount / totalPresentCount) * 100).toFixed(1)}%`
            : '0.0%');
        setText('grHdrDaysSpan', `${daysRange.length} Hari`);

        // Chart Card Sub-badges
        setText('grBadgeComp', `${totalPresentCount} Hadir`);
        setText('grBadgeTrend', `${daysRange.length} Hari`);
        setText('grBadgeDiv', `${sortedDivs.length} Divisi`);
        setText('grBadgeTopLate', `${totalLateCount} Terlambat`);

        // Save snapshot for Excel export
        lastGeneralSnapshot = {
            startYmd,
            endYmd,
            targetComp: targetComp || 'Semua Perusahaan',
            targetGroup: targetGroup ? groupDisplayLabel(targetGroup) : 'Semua Shift',
            totalActiveEmp: filteredEmps.length,
            scheduledPersonDays,
            scheduledPresentDays,
            avgPresNum,
            totalPresentCount,
            totalOnTimeCount,
            totalLateCount,
            avgLateNum,
            topDivName: topDivObj ? topDivObj.name : '-',
            topDivRate,
            sortedDivs,
            daysRange,
            dailyStatsMap,
            topLateList
        };

        // 9. Render Charts using the EXACT same precomputed data
        initGeneralChartsSafe(lastGeneralSnapshot);
    }

    function whenChartReady(callback, attemptsLeft = 40) {
        if (window.Chart) {
            callback();
            return;
        }
        if (attemptsLeft <= 0) {
            console.warn('Chart.js tidak tersedia setelah timeout.');
            return;
        }
        setTimeout(() => whenChartReady(callback, attemptsLeft - 1), 100);
    }

    function safeDestroyCanvasChart(id) {
        if (grCharts[id]) {
            try { grCharts[id].destroy(); } catch (e) { }
            delete grCharts[id];
        }
        const canvas = document.getElementById(id);
        if (canvas && window.Chart && typeof window.Chart.getChart === 'function') {
            const existing = window.Chart.getChart(canvas);
            if (existing) {
                try { existing.destroy(); } catch (e) { }
            }
        }
    }

    function initGeneralChartsSafe(snap) {
        const mySeq = ++genChartSeq;
        ['chartLateTrend', 'chartAttendanceRate', 'chartDivPerformance', 'chartTopLate'].forEach(safeDestroyCanvasChart);

        if (!snap) return;

        whenChartReady(() => {
            if (mySeq !== genChartSeq) return;
            setTimeout(() => {
                if (mySeq !== genChartSeq) return;
                try {
                    if (!window.Chart) return;

                const onTimeData = snap.daysRange.map(ymd => snap.dailyStatsMap[ymd]?.onTime || 0);
                const lateData = snap.daysRange.map(ymd => snap.dailyStatsMap[ymd]?.late || 0);

                const queue = [
                    // Chart 1: Komposisi Kehadiran (Doughnut)
                    () => {
                        safeDestroyCanvasChart('chartAttendanceRate');
                        const ctx = document.getElementById('chartAttendanceRate')?.getContext('2d');
                        if (!ctx) return;
                        const hasData = snap.totalPresentCount > 0;
                        grCharts['chartAttendanceRate'] = new Chart(ctx, {
                            type: 'doughnut',
                            data: {
                                labels: hasData ? ['Tepat Waktu', 'Terlambat'] : ['Belum Ada Data'],
                                datasets: [{
                                    data: hasData ? [snap.totalOnTimeCount, snap.totalLateCount] : [1],
                                    backgroundColor: hasData ? ['#10b981', '#ef4444'] : ['#e2e8f0'],
                                    borderColor: '#ffffff',
                                    borderWidth: 2
                                }]
                            },
                            options: {
                                responsive: true,
                                maintainAspectRatio: false,
                                animation: false,
                                cutout: '68%',
                                plugins: {
                                    legend: {
                                        position: 'bottom',
                                        labels: { boxWidth: 12, padding: 14, font: { size: 12, weight: '600' }, color: '#0f2942' }
                                    },
                                    tooltip: {
                                        enabled: hasData,
                                        callbacks: {
                                            label: (ctxItem) => {
                                                const v = ctxItem.parsed || 0;
                                                const pct = snap.totalPresentCount > 0 ? ((v / snap.totalPresentCount) * 100).toFixed(1) : '0.0';
                                                return ` ${ctxItem.label}: ${v.toLocaleString('id-ID')} (${pct}%)`;
                                            }
                                        }
                                    }
                                }
                            }
                        });
                    },

                    // Chart 2: Tren Kehadiran & Keterlambatan Harian (Stacked Bar)
                    () => {
                        safeDestroyCanvasChart('chartLateTrend');
                        const ctx = document.getElementById('chartLateTrend')?.getContext('2d');
                        if (!ctx) return;
                        const labels = snap.daysRange.map(ymd => {
                            const d = parseLocalStart(ymd);
                            return d ? d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' }) : ymd;
                        });
                        grCharts['chartLateTrend'] = new Chart(ctx, {
                            type: 'bar',
                            data: {
                                labels,
                                datasets: [
                                    {
                                        label: 'Tepat Waktu',
                                        data: onTimeData,
                                        backgroundColor: '#005b96',
                                        borderRadius: 3,
                                        stack: 'Stack 0'
                                    },
                                    {
                                        label: 'Terlambat',
                                        data: lateData,
                                        backgroundColor: '#ef4444',
                                        borderRadius: 3,
                                        stack: 'Stack 0'
                                    }
                                ]
                            },
                            options: {
                                responsive: true,
                                maintainAspectRatio: false,
                                animation: false,
                                plugins: {
                                    legend: {
                                        position: 'top',
                                        labels: { boxWidth: 12, font: { size: 11, weight: '600' }, color: '#0f2942' }
                                    },
                                    tooltip: {
                                        mode: 'index',
                                        intersect: false
                                    }
                                },
                                scales: {
                                    x: { stacked: true, grid: { display: false }, ticks: { color: '#5b728a', font: { size: 10 } } },
                                    y: { stacked: true, beginAtZero: true, suggestedMax: 5, grid: { color: '#eef4fa' }, ticks: { precision: 0, color: '#5b728a' } }
                                }
                            }
                        });
                    },

                    // Chart 3: Kinerja Kedisiplinan Per Perusahaan/Divisi
                    () => {
                        safeDestroyCanvasChart('chartDivPerformance');
                        const ctx = document.getElementById('chartDivPerformance')?.getContext('2d');
                        if (!ctx) return;
                        const divs = snap.sortedDivs;
                        const labels = divs.map(d => d.name);
                        const vals = divs.map(d => d.tot ? Number(((d.on / d.tot) * 100).toFixed(1)) : 0);
                        const barColors = vals.map(v => v >= 90 ? '#005b96' : (v >= 75 ? '#00aeef' : '#f59e0b'));

                        grCharts['chartDivPerformance'] = new Chart(ctx, {
                            type: 'bar',
                            data: {
                                labels: labels.length ? labels : ['Belum Ada Data'],
                                datasets: [{
                                    label: '% Tepat Waktu',
                                    data: vals.length ? vals : [0],
                                    backgroundColor: barColors.length ? barColors : ['#cbd5e1'],
                                    borderRadius: 5,
                                    maxBarThickness: 38
                                }]
                            },
                            options: {
                                responsive: true,
                                maintainAspectRatio: false,
                                animation: false,
                                plugins: {
                                    legend: { display: false },
                                    tooltip: {
                                        callbacks: {
                                            label: (ctxItem) => {
                                                const div = divs[ctxItem.dataIndex];
                                                if (!div) return ' Belum ada data';
                                                return ` ${ctxItem.parsed.y}% tepat waktu (${div.on}/${div.tot} hadir)`;
                                            }
                                        }
                                    }
                                },
                                scales: {
                                    x: { grid: { display: false }, ticks: { color: '#334155', font: { size: 10 } } },
                                    y: { beginAtZero: true, max: 100, grid: { color: '#eef4fa' }, ticks: { color: '#5b728a', callback: v => `${v}%` } }
                                }
                            }
                        });
                    },

                    // Chart 4: Top 10 Karyawan Sering Terlambat (Horizontal Bar)
                    () => {
                        safeDestroyCanvasChart('chartTopLate');
                        const ctx = document.getElementById('chartTopLate')?.getContext('2d');
                        if (!ctx) return;
                        const sorted = snap.topLateList;
                        const hasLate = sorted.length > 0;
                        const labels = hasLate ? sorted.map(x => x.name) : ['Tidak ada keterlambatan'];
                        const vals = hasLate ? sorted.map(x => x.count) : [0];
                        const searchKeys = sorted.map(x => x.searchKey);

                        grCharts['chartTopLate'] = new Chart(ctx, {
                            type: 'bar',
                            data: {
                                labels,
                                datasets: [{
                                    label: 'Total Terlambat (kali)',
                                    data: vals,
                                    backgroundColor: hasLate ? '#dc2626' : '#cbd5e1',
                                    borderRadius: 4,
                                    maxBarThickness: 24
                                }]
                            },
                            options: {
                                indexAxis: 'y',
                                responsive: true,
                                maintainAspectRatio: false,
                                animation: false,
                                plugins: {
                                    legend: { display: false },
                                    tooltip: {
                                        enabled: hasLate,
                                        callbacks: {
                                            label: (ctxItem) => {
                                                const row = sorted[ctxItem.dataIndex];
                                                return row ? ` ${row.count} kali terlambat (${row.company})` : '';
                                            }
                                        }
                                    }
                                },
                                scales: {
                                    x: { beginAtZero: true, suggestedMax: 5, grid: { color: '#fef2f2' }, ticks: { stepSize: 1, precision: 0, color: '#5b728a' } },
                                    y: { grid: { display: false }, ticks: { color: '#0f2942', font: { size: 11, weight: '600' } } }
                                },
                                onHover: (e, activeEls) => {
                                    if (e.native && e.native.target) {
                                        e.native.target.style.cursor = (hasLate && activeEls && activeEls.length > 0) ? 'pointer' : 'default';
                                    }
                                },
                                onClick: (e, activeEls) => {
                                    if (!hasLate || !activeEls || activeEls.length === 0) return;
                                    const idx = activeEls[0].index;
                                    const searchKey = searchKeys[idx];
                                    if (searchKey) {
                                        const navLink = document.querySelector('.navlink[data-route="employees"]');
                                        if (navLink) navLink.click();
                                        setTimeout(() => {
                                            const searchBox = document.getElementById('searchEmp');
                                            if (searchBox) {
                                                searchBox.value = searchKey;
                                                searchBox.dispatchEvent(new Event('input', { bubbles: true }));
                                            }
                                        }, 300);
                                    }
                                }
                            }
                        });
                    }
                ];

                let qIdx = 0;
                function step() {
                    if (mySeq !== genChartSeq) return;
                    if (qIdx < queue.length) {
                        queue[qIdx]();
                        qIdx++;
                        requestAnimationFrame(step);
                    }
                }
                step();
                } catch (err) {
                    console.error('Report Chart Error:', err);
                }
            }, 30);
        });
    }

    // Export Tab 1 Summary to Excel (lazy loads SheetJS)
    window.exportGeneralReportExcel = async function () {
        if (!lastGeneralSnapshot) {
            await renderGeneralReport();
        }
        const snap = lastGeneralSnapshot;
        if (!snap) return;

        if (!window.XLSX && typeof window.ensureXLSX === 'function') {
            try { await window.ensureXLSX(); } catch (e) { console.error(e); }
        }
        if (!window.XLSX) {
            alert('Library Excel (SheetJS) belum siap. Silakan coba lagi.');
            return;
        }

        const wb = window.XLSX.utils.book_new();

        // Sheet 1: Ringkasan Umum
        const summaryRows = [
            { Metrik: 'Periode', Nilai: `${snap.startYmd} s/d ${snap.endYmd}` },
            { Metrik: 'Filter Perusahaan', Nilai: snap.targetComp },
            { Metrik: 'Filter Shift', Nilai: snap.targetGroup },
            { Metrik: 'Total Karyawan Aktif', Nilai: snap.totalActiveEmp },
            { Metrik: 'Hari Kerja Terjadwal (Person-Days)', Nilai: snap.scheduledPersonDays },
            { Metrik: 'Kehadiran Sesuai Jadwal (Person-Days)', Nilai: snap.scheduledPresentDays },
            { Metrik: 'Tingkat Kehadiran (%)', Nilai: `${snap.avgPresNum.toFixed(1)}%` },
            { Metrik: 'Total Kehadiran Tercatat (Unik/Hari)', Nilai: snap.totalPresentCount },
            { Metrik: 'Total Tepat Waktu', Nilai: snap.totalOnTimeCount },
            { Metrik: 'Total Terlambat', Nilai: snap.totalLateCount },
            { Metrik: 'Tingkat Keterlambatan (%)', Nilai: `${snap.avgLateNum.toFixed(1)}%` },
            { Metrik: 'Divisi Paling Disiplin', Nilai: `${snap.topDivName} (${snap.topDivRate}%)` }
        ];
        window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(summaryRows), 'Ringkasan Umum');

        // Sheet 2: Rekap Per Divisi
        const divRows = snap.sortedDivs.map((d, i) => ({
            No: i + 1,
            Perusahaan: d.name,
            'Total Hadir': d.tot,
            'Tepat Waktu': d.on,
            Terlambat: d.late,
            '% Tepat Waktu': d.tot ? Number(((d.on / d.tot) * 100).toFixed(1)) : 0
        }));
        window.XLSX.utils.book_append_sheet(
            wb,
            window.XLSX.utils.json_to_sheet(divRows.length ? divRows : [{ Info: 'Belum ada data' }]),
            'Rekap Per Divisi'
        );

        // Sheet 3: Tren Harian
        const dailyRows = snap.daysRange.map(ymd => {
            const st = snap.dailyStatsMap[ymd] || { onTime: 0, late: 0 };
            return {
                Tanggal: ymd,
                'Tepat Waktu': st.onTime,
                Terlambat: st.late,
                'Total Hadir': st.onTime + st.late
            };
        });
        window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(dailyRows), 'Tren Harian');

        window.XLSX.writeFile(wb, `General_Report_${snap.startYmd}_${snap.endYmd}.xlsx`);
    };

    window.renderGeneralReport = renderGeneralReport;

    // =========================================================================
    // TAB SWITCHER & GLOBAL EVENT LISTENERS
    // =========================================================================

    function bindReportListeners() {
        if (listenersBound) return;
        listenersBound = true;

        window.addEventListener('data:synced', () => {
            const sec = document.getElementById('route-general-report');
            if (!sec || sec.classList.contains('hidden')) return;
            const genTab = document.getElementById('tab-general-report');
            if (genTab && !genTab.classList.contains('hidden')) {
                renderGeneralReport();
            }
        });

        // Auto-refresh on dropdown filter change
        ['repCompanyFilter', 'repShiftFilter'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.addEventListener('change', () => renderGeneralReport());
        });
    }

    window.switchReportTab = function (tabName) {
        const btns = document.querySelectorAll('#route-general-report .report-tab-btn');
        btns.forEach(btn => {
            const target = btn.dataset.tab || (btn.getAttribute('onclick') || '');
            const isActive = target.includes(tabName);
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        });

        const generalTab = document.getElementById('tab-general-report');
        const individualTab = document.getElementById('tab-individual-report');

        if (tabName === 'general') {
            if (generalTab) generalTab.classList.remove('hidden');
            if (individualTab) individualTab.classList.add('hidden');
            renderGeneralReport();
        } else if (tabName === 'individual') {
            if (generalTab) generalTab.classList.add('hidden');
            if (individualTab) individualTab.classList.remove('hidden');

            ensureYearOptions();
            const mSelect = document.getElementById('indivMonthSelect');
            const ySelect = document.getElementById('indivYearSelect');
            const now = new Date();
            if (mSelect && !mSelect.dataset.userPicked) {
                mSelect.value = String(now.getMonth() + 1);
            }
            if (ySelect && !ySelect.value) {
                ySelect.value = String(now.getFullYear());
            }

            initIndividualAutocomplete();
        }
    };

    // =========================================================================
    // TAB 2: PERFORMA INDIVIDU (SHARED ENGINE FOR UI & PDF — 100% IDENTICAL)
    // =========================================================================

    function initIndividualAutocomplete() {
        const input = document.getElementById('indivSearchInput');
        const dropdown = document.getElementById('indivAutocompleteList');
        if (!input || !dropdown || autocompleteInitialized) return;
        autocompleteInitialized = true;

        const mSelect = document.getElementById('indivMonthSelect');
        if (mSelect) {
            mSelect.addEventListener('change', () => { mSelect.dataset.userPicked = '1'; });
        }

        document.addEventListener('click', (e) => {
            if (!input.contains(e.target) && !dropdown.contains(e.target)) {
                dropdown.style.display = 'none';
            }
        });

        input.addEventListener('focus', () => {
            showAutocompleteResults(input.value);
        });

        input.addEventListener('input', () => {
            // Clear stale NID whenever the user manually edits the search text
            delete input.dataset.selectedNid;
            showAutocompleteResults(input.value);
        });
    }

    function showAutocompleteResults(query) {
        const dropdown = document.getElementById('indivAutocompleteList');
        const employees = window.employees || [];
        if (!dropdown) return;

        const q = String(query || '').trim().toLowerCase();

        const matched = employees.filter(emp => {
            const name = String(emp.name || '').toLowerCase();
            const nid = String(emp.nid || '').toLowerCase();
            const comp = String(emp.company || '').toLowerCase();
            return !q || name.includes(q) || nid.includes(q) || comp.includes(q);
        }).slice(0, 12);

        if (matched.length === 0) {
            dropdown.innerHTML = `<div class="autocomplete-empty">Karyawan tidak ditemukan</div>`;
            dropdown.style.display = 'block';
            return;
        }

        dropdown.innerHTML = matched.map(emp => {
            const isInactive = String(emp.status || '').toLowerCase() === 'non-aktif';
            const badge = isInactive ? `<span class="ac-badge-inactive">Non-Aktif</span>` : '';
            return `
                <div class="autocomplete-item" data-nid="${escapeHtml(emp.nid)}" data-name="${escapeHtml(emp.name)}">
                    <div class="ac-row-top">
                        <strong>${escapeHtml(emp.name)}</strong>
                        ${badge}
                    </div>
                    <div class="ac-row-sub">${escapeHtml(emp.nid)} • ${escapeHtml(emp.company || '-')} • ${escapeHtml(groupDisplayLabel(emp.shift))}</div>
                </div>
            `;
        }).join('');

        dropdown.style.display = 'block';

        dropdown.querySelectorAll('.autocomplete-item').forEach(item => {
            item.addEventListener('click', () => {
                const nid = item.dataset.nid;
                const name = item.dataset.name;
                const input = document.getElementById('indivSearchInput');
                if (input) {
                    input.value = `${name} (${nid})`;
                    input.dataset.selectedNid = nid;
                }
                dropdown.style.display = 'none';
                window.renderIndividualReport();
            });
        });
    }

    function resolveSelectedEmployee() {
        const input = document.getElementById('indivSearchInput');
        if (!input) return null;

        let selectedNid = (input.dataset.selectedNid || '').trim();
        const rawVal = input.value.trim();

        if (!selectedNid && rawVal) {
            const matchParen = rawVal.match(/\(([^)]+)\)\s*$/);
            selectedNid = matchParen ? matchParen[1].trim() : rawVal;
        }
        if (!selectedNid) return { error: 'Silakan pilih karyawan terlebih dahulu dari daftar pencarian.' };

        const employees = window.employees || [];
        let emp = employees.find(e => String(e.nid || '').trim() === selectedNid);
        if (!emp) {
            const lower = selectedNid.toLowerCase();
            emp = employees.find(e =>
                String(e.nid || '').trim().toLowerCase() === lower ||
                String(e.name || '').trim().toLowerCase() === lower
            );
        }
        if (!emp) return { error: `Karyawan "${selectedNid}" tidak ditemukan dalam database.` };

        input.dataset.selectedNid = emp.nid;
        return { employee: emp };
    }

    // SINGLE SOURCE OF TRUTH for Tab 2 UI AND PDF Export
    async function computeIndividualMonthlyData(employee, year, month) {
        const monthPadded = pad2(month);
        const startOfMonth = new Date(year, month - 1, 1, 0, 0, 0, 0);
        const numDays = new Date(year, month, 0).getDate();
        const endOfMonth = new Date(year, month - 1, numDays, 23, 59, 59, 999);
        const startMs = startOfMonth.getTime();
        const endMs = endOfMonth.getTime();
        // +14h window catches Night Shift (M: 23:30-07:30) or cross-midnight checkout on the 1st of next month
        const fetchEndMs = endMs + (14 * 3600 * 1000);

        const monthStartYmd = `${year}-${monthPadded}-01`;
        const monthEndYmd = `${year}-${monthPadded}-${pad2(numDays)}`;

        await Promise.all([
            ensureIndividualHistory(employee.nid, startMs, fetchEndMs),
            ensureScheduleMonths(monthStartYmd, monthEndYmd)
        ]);

        const nidKey = String(employee.nid || '').trim();
        const personalLogs = (window.attendance || [])
            .filter(a => {
                if (!a || a.isGhost) return false;
                if (String(a.nid || '').trim() !== nidKey) return false;
                const ts = parseTs(a.ts);
                return !isNaN(ts) && ts >= startMs && ts <= fetchEndMs && (a.status === 'datang' || a.status === 'late' || a.status === 'pulang');
            })
            .map(a => ({ ...a, ts: parseTs(a.ts) }))
            .sort((a, b) => a.ts - b.ts);

        // Group logs by local calendar date YYYY-MM-DD
        const logsByYmd = new Map();
        personalLogs.forEach(log => {
            const ymd = formatDateISO(new Date(log.ts));
            if (!logsByYmd.has(ymd)) logsByYmd.set(ymd, { datang: [], pulang: [] });
            if (log.status === 'pulang') logsByYmd.get(ymd).pulang.push(log);
            else logsByYmd.get(ymd).datang.push(log);
        });

        const consumedDatangTs = new Set();
        const consumedPulangTs = new Set();
        const isEmpDaytime = isDaytimeGroup(employee.shift);
        const nowMs = Date.now();
        const monthName = MONTH_NAMES[month - 1];

        let daysOnTime = 0;
        let daysLate = 0;
        let daysAbsent = 0;
        let daysOff = 0;
        let daysOffWorked = 0;
        let daysFuture = 0;
        let totalOtMins = 0;
        let otDaysCount = 0;

        const days = [];
        const arrivalPoints = []; // 1 earliest arrival per day for the arrival-time chart

        for (let day = 1; day <= numDays; day++) {
            const currentDate = new Date(year, month - 1, day, 12, 0, 0, 0);
            const dayEndMs = new Date(year, month - 1, day, 23, 59, 59, 999).getTime();
            const ymd = `${year}-${monthPadded}-${pad2(day)}`;
            const nextDate = new Date(year, month - 1, day + 1, 12, 0, 0, 0);
            const nextYmd = formatDateISO(nextDate);

            let shiftCode = 'OFF';
            if (typeof window.effectiveShiftFor === 'function') {
                shiftCode = window.effectiveShiftFor(employee, currentDate) || 'OFF';
            } else {
                shiftCode = employee.shift || 'OFF';
            }
            const shiftDetail = shiftCode !== 'OFF' ? getShiftDetail(shiftCode) : null;
            const overnight = isOvernightShift(shiftDetail);

            const bucket = logsByYmd.get(ymd) || { datang: [], pulang: [] };
            const availDatang = bucket.datang.filter(d => !consumedDatangTs.has(d.ts));
            const availPulang = bucket.pulang.filter(p => !consumedPulangTs.has(p.ts));

            let inLog = availDatang.length > 0 ? availDatang[0] : null;
            if (inLog) {
                consumedDatangTs.add(inLog.ts);
            } else if (overnight && shiftDetail) {
                // Handle late post-midnight arrival for Night Shift (e.g. 00:10 on Day+1 for Shift M 23:30-07:30)
                const [shStart] = String(shiftDetail.start || '23:30').split(':').map(Number);
                if (shStart >= 20) {
                    const nextBucket = logsByYmd.get(nextYmd);
                    if (nextBucket && nextBucket.datang.length > 0) {
                        const lateNightCutoff = new Date(year, month - 1, day + 1, 4, 0, 0, 0).getTime();
                        const postMidIn = nextBucket.datang.find(d => !consumedDatangTs.has(d.ts) && d.ts <= lateNightCutoff);
                        if (postMidIn) {
                            inLog = postMidIn;
                            consumedDatangTs.add(postMidIn.ts);
                        }
                    }
                }
            }
            let outLog = null;
            let isCrossDayOut = false;

            if (inLog) {
                // Prefer LATEST pulang on the same day strictly AFTER inLog
                const sameDayAfter = availPulang.filter(p => p.ts > inLog.ts);
                if (sameDayAfter.length > 0) {
                    outLog = sameDayAfter[sameDayAfter.length - 1];
                    consumedPulangTs.add(outLog.ts);
                } else {
                    // Check next day's early-morning pulang (handles Shift M 23:30-07:30, Shift S 16:00-00:00, and cross-midnight Daytime)
                    const nextBucket = logsByYmd.get(nextYmd);
                    if (nextBucket && nextBucket.pulang.length > 0) {
                        const nextAvailDatang = nextBucket.datang.filter(d => !consumedDatangTs.has(d.ts));
                        const nextFirstIn = nextAvailDatang.length > 0 ? nextAvailDatang[0].ts : Infinity;
                        let cutoffMs;
                        if (overnight && shiftDetail) {
                            const shiftEndMs = computeShiftEndMs(year, month - 1, day, shiftDetail);
                            cutoffMs = (shiftEndMs || (dayEndMs + 8 * 3600000)) + (6 * 3600000);
                        } else {
                            cutoffMs = new Date(year, month - 1, day + 1, 6, 0, 0, 0).getTime();
                        }
                        const candidates = nextBucket.pulang.filter(p =>
                            !consumedPulangTs.has(p.ts) &&
                            p.ts > inLog.ts &&
                            p.ts <= cutoffMs &&
                            p.ts < nextFirstIn
                        );
                        if (candidates.length > 0) {
                            outLog = candidates[candidates.length - 1];
                            consumedPulangTs.add(outLog.ts);
                            isCrossDayOut = true;
                        }
                    }
                }
            } else if (availPulang.length > 0) {
                // Single checkout scan (no inLog), ignore stray <06:00 checkout from yesterday
                const sixAm = new Date(year, month - 1, day, 6, 0, 0, 0).getTime();
                const dayOnlyPulang = availPulang.filter(p => p.ts >= sixAm);
                if (dayOnlyPulang.length > 0) {
                    outLog = dayOnlyPulang[dayOnlyPulang.length - 1];
                    consumedPulangTs.add(outLog.ts);
                }
            }

            // Compute Overtime minutes accurately
            let otMins = 0;
            const evalShiftForOT = (shiftCode !== 'OFF' && shiftDetail)
                ? shiftDetail
                : (isEmpDaytime ? getShiftDetail('DAYTIME') : null);
            const schedEndMs = evalShiftForOT ? computeShiftEndMs(year, month - 1, day, evalShiftForOT) : null;

            // Daytime 1x scan after shift end (lupa scan masuk, consistent with Overtime Report)
            let effectiveOutForOT = outLog;
            if (!effectiveOutForOT && isEmpDaytime && inLog && schedEndMs && inLog.ts > schedEndMs) {
                effectiveOutForOT = inLog;
            }

            if (effectiveOutForOT && schedEndMs && effectiveOutForOT.ts > schedEndMs) {
                const diffMins = Math.floor((effectiveOutForOT.ts - schedEndMs) / 60000);
                // Daytime matches Laporan Overtime (>= 1 min); Shift P/S/M uses 30-min handover buffer
                const minThreshold = isEmpDaytime ? 1 : 30;
                if (diffMins >= minThreshold && diffMins <= 720) {
                    otMins = diffMins;
                    totalOtMins += otMins;
                    otDaysCount++;
                }
            }

            // Determine Day Status
            let statusKey = 'Future';
            let statusText = 'Mendatang';
            let statusClass = 'future';
            let statusIcon = '';

            if (shiftCode === 'OFF') {
                if (inLog) {
                    daysOffWorked++;
                    statusKey = 'OffWorked';
                    statusText = 'Hadir (Hari Libur)';
                    statusClass = 'off-worked';
                    statusIcon = '⭐';
                } else {
                    daysOff++;
                    statusKey = 'OFF';
                    statusText = 'Libur (OFF)';
                    statusClass = 'info';
                    statusIcon = '💤';
                }
            } else {
                if (inLog) {
                    const { isLate } = resolveShiftAndLate(employee, inLog);
                    if (isLate) {
                        daysLate++;
                        statusKey = 'Terlambat';
                        statusText = 'Terlambat';
                        statusClass = 'warning';
                        statusIcon = '⚠️';
                    } else {
                        daysOnTime++;
                        statusKey = 'Tepat Waktu';
                        statusText = 'Tepat Waktu';
                        statusClass = 'success';
                        statusIcon = '✅';
                    }
                } else if (dayEndMs >= nowMs) {
                    daysFuture++;
                    statusKey = 'Future';
                    statusText = formatDateISO(new Date(nowMs)) === ymd ? 'Berjalan' : 'Mendatang';
                    statusClass = 'future';
                    statusIcon = '';
                } else {
                    daysAbsent++;
                    statusKey = 'Mangkir';
                    statusText = 'Mangkir / Alpha';
                    statusClass = 'danger';
                    statusIcon = '❌';
                }
            }

            // Record earliest arrival for Arrival Trend chart (1 point per day!)
            if (inLog) {
                const dIn = new Date(inLog.ts);
                arrivalPoints.push({
                    label: `${day}/${month}`,
                    hourFloat: Number((dIn.getHours() + dIn.getMinutes() / 60).toFixed(2)),
                    timeStr: formatTimeHM(inLog.ts),
                    isLate: statusKey === 'Terlambat'
                });
            }

            const inTimeStr = inLog ? formatTimeHM(inLog.ts) : '-';
            const outTimeStr = outLog ? (formatTimeHM(outLog.ts) + (isCrossDayOut ? ' (+1)' : '')) : '-';
            const shiftLabel = (shiftDetail && shiftDetail.start && shiftDetail.end)
                ? `${shiftCode} (${shiftDetail.start}-${shiftDetail.end})`
                : shiftCode;

            let tooltip = `Tanggal: ${DAY_NAMES[currentDate.getDay()]}, ${day} ${monthName} ${year}\nShift: ${shiftLabel}\n`;
            if (inLog || outLog) {
                tooltip += `Masuk: ${inTimeStr}\nPulang: ${outLog ? outTimeStr : '- (Belum/Lupa Tap)'}\n`;
            }
            tooltip += `Status: ${statusText}`;
            if (otMins > 0) {
                tooltip += `\nLembur: ${formatDurationHM(otMins)} (${(otMins / 60).toFixed(1)} Jam)`;
            }

            days.push({
                day,
                ymd,
                dayName: DAY_NAMES[currentDate.getDay()],
                dateStr: `${DAY_NAMES[currentDate.getDay()]}, ${day} ${monthName}`,
                shiftCode,
                shiftLabel,
                inLog,
                outLog,
                inTimeStr,
                outTimeStr,
                statusKey,
                statusText,
                statusClass,
                statusIcon,
                otMins,
                otStr: otMins > 0 ? `${(otMins / 60).toFixed(1)} Jam` : '-',
                tooltip
            });
        }

        const daysPresent = daysOnTime + daysLate;
        // Denominator = ONLY elapsed scheduled working days (excludes OFF days & future days!)
        const scheduledElapsed = daysPresent + daysAbsent;
        const presentRate = scheduledElapsed > 0 ? Math.round((daysPresent / scheduledElapsed) * 100) : 0;
        const totalOvertimeHours = Number((totalOtMins / 60).toFixed(1));

        return {
            employee,
            year,
            month,
            monthName,
            numDays,
            startOfMonth,
            days,
            arrivalPoints,
            summary: {
                daysOnTime,
                daysLate,
                daysPresent,
                daysAbsent,
                daysOff,
                daysOffWorked,
                daysFuture,
                scheduledElapsed,
                presentRate,
                totalOtMins,
                totalOvertimeHours,
                otDaysCount
            }
        };
    }

    window.renderIndividualReport = async function () {
        const res = resolveSelectedEmployee();
        if (!res) return;
        if (res.error) {
            alert(res.error);
            return;
        }
        const { employee } = res;

        ensureYearOptions();
        const month = parseInt(document.getElementById('indivMonthSelect')?.value, 10) || (new Date().getMonth() + 1);
        const year = parseInt(document.getElementById('indivYearSelect')?.value, 10) || new Date().getFullYear();

        const btnShow = document.getElementById('btnShowIndivReport');
        const origHtml = btnShow ? btnShow.innerHTML : null;
        if (btnShow) {
            btnShow.disabled = true;
            btnShow.innerHTML = '⏳ Memuat...';
        }

        let reportData;
        try {
            reportData = await computeIndividualMonthlyData(employee, year, month);
        } catch (err) {
            console.error('Individual report compute error:', err);
            alert('Terjadi kendala saat memuat data individu.');
            return;
        } finally {
            if (btnShow && origHtml !== null) {
                btnShow.disabled = false;
                btnShow.innerHTML = origHtml;
            }
        }

        const { days, summary, arrivalPoints, monthName, startOfMonth } = reportData;

        // Render Employee Profile Strip
        const strip = document.getElementById('indivProfileStrip');
        if (strip) {
            const initials = String(employee.name || '?')
                .split(/\s+/)
                .filter(Boolean)
                .slice(0, 2)
                .map(w => w[0].toUpperCase())
                .join('');
            strip.classList.remove('hidden');
            strip.innerHTML = `
                <div class="gr-prof-left">
                    <div class="gr-prof-avatar">${escapeHtml(initials)}</div>
                    <div class="gr-prof-info">
                        <div class="gr-prof-name">${escapeHtml(employee.name)} <span class="gr-prof-nid">${escapeHtml(employee.nid)}</span></div>
                        <div class="gr-prof-meta">
                            <span>${escapeHtml(employee.title || '-')}</span>
                            <span>•</span>
                            <span>${escapeHtml(employee.company || '-')}</span>
                            <span>•</span>
                            <span class="gr-prof-shift">${escapeHtml(groupDisplayLabel(employee.shift))}</span>
                        </div>
                    </div>
                </div>
                <div class="gr-prof-period">Periode: <strong>${escapeHtml(monthName)} ${year}</strong></div>
            `;
        }

        // Render Calendar Grid
        const calendarGrid = document.getElementById('indivCalendarGrid');
        if (!calendarGrid) return;
        calendarGrid.innerHTML = '';
        setText('indivCalendarTitle', `${monthName} ${year}`);

        let startDayOfWeek = startOfMonth.getDay();
        if (startDayOfWeek === 0) startDayOfWeek = 7;
        const paddingDays = startDayOfWeek - 1;

        for (let i = 0; i < paddingDays; i++) {
            const emptyCell = document.createElement('div');
            emptyCell.className = 'day-box empty';
            calendarGrid.appendChild(emptyCell);
        }

        days.forEach(d => {
            const dayBox = document.createElement('div');
            dayBox.className = `day-box ${d.statusClass}`;
            dayBox.setAttribute('data-tooltip', d.tooltip);

            const topRow = document.createElement('div');
            topRow.className = 'day-top-row';

            const dayNumEl = document.createElement('div');
            dayNumEl.className = 'day-num';
            dayNumEl.textContent = String(d.day);
            topRow.appendChild(dayNumEl);

            const shiftTag = document.createElement('span');
            shiftTag.className = 'day-shift-tag';
            shiftTag.textContent = d.shiftCode === 'DAYTIME' ? 'DT' : d.shiftCode;
            topRow.appendChild(shiftTag);

            dayBox.appendChild(topRow);

            const bottomRow = document.createElement('div');
            bottomRow.className = 'day-bottom-row';
            if (d.inLog) {
                const timeHint = document.createElement('span');
                timeHint.className = 'day-time-hint';
                timeHint.textContent = d.inTimeStr;
                bottomRow.appendChild(timeHint);
            }
            if (d.statusIcon || d.otMins > 0) {
                const statusEl = document.createElement('span');
                statusEl.className = 'day-status-icon';
                statusEl.textContent = d.otMins > 0 ? '⚡' : d.statusIcon;
                bottomRow.appendChild(statusEl);
            }
            dayBox.appendChild(bottomRow);

            calendarGrid.appendChild(dayBox);
        });

        // Update Individual KPI Cards + Exact Breakdown Subtitles
        setText('indivTotalPresent', `${summary.presentRate}%`);
        setText('indivTotalPresentSub', summary.scheduledElapsed > 0
            ? `${summary.daysPresent} / ${summary.scheduledElapsed} hari kerja berjalan`
            : 'Belum ada hari kerja berjalan');

        setText('indivTotalLate', `${summary.daysLate} Kali`);
        const indivLatePct = summary.daysPresent > 0 ? ((summary.daysLate / summary.daysPresent) * 100).toFixed(1) : '0.0';
        setText('indivTotalLateSub', summary.daysPresent > 0
            ? `${indivLatePct}% dari ${summary.daysPresent} kehadiran`
            : '0% keterlambatan');

        setText('indivTotalOT', `${summary.totalOvertimeHours} Jam`);
        setText('indivTotalOTSub', summary.otDaysCount > 0
            ? `${formatDurationHM(summary.totalOtMins)} • ${summary.otDaysCount} hari lembur`
            : 'Tidak ada catatan lembur');

        setText('indivTotalAbsent', `${summary.daysAbsent} Hari`);
        const offExtra = summary.daysOffWorked > 0 ? ` (+${summary.daysOffWorked} hadir libur)` : '';
        setText('indivTotalAbsentSub', `${summary.daysOff} hari libur (OFF)${offExtra}`);

        // Render Individual Charts
        initIndividualCharts(summary, arrivalPoints);
    };

    function initIndividualCharts(summary, arrivalPoints) {
        const mySeq = ++indivChartSeq;
        ['chartIndivComposition', 'chartIndivTimeTrend'].forEach(safeDestroyCanvasChart);

        whenChartReady(() => {
            if (mySeq !== indivChartSeq || !window.Chart) return;
            safeDestroyCanvasChart('chartIndivComposition');
            safeDestroyCanvasChart('chartIndivTimeTrend');

        // Chart 1: Komposisi Kehadiran Individu
        const ctxDonut = document.getElementById('chartIndivComposition')?.getContext('2d');
        if (ctxDonut) {
            const totalSlice = summary.daysOnTime + summary.daysLate + summary.daysAbsent + summary.daysOff + summary.daysOffWorked;
            const hasData = totalSlice > 0;
            const labels = ['Tepat Waktu', 'Terlambat', 'Mangkir', 'Libur (OFF)'];
            const values = [summary.daysOnTime, summary.daysLate, summary.daysAbsent, summary.daysOff];
            const colors = ['#10b981', '#f59e0b', '#ef4444', '#00aeef'];
            if (summary.daysOffWorked > 0) {
                labels.push('Hadir Libur');
                values.push(summary.daysOffWorked);
                colors.push('#6366f1');
            }

            grCharts['chartIndivComposition'] = new Chart(ctxDonut, {
                type: 'doughnut',
                data: {
                    labels: hasData ? labels : ['Belum Ada Data'],
                    datasets: [{
                        data: hasData ? values : [1],
                        backgroundColor: hasData ? colors : ['#e2e8f0'],
                        borderColor: '#ffffff',
                        borderWidth: 2
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    animation: false,
                    cutout: '64%',
                    plugins: {
                        legend: {
                            position: 'bottom',
                            labels: { boxWidth: 11, padding: 12, font: { size: 11, weight: '600' }, color: '#0f2942' }
                        },
                        tooltip: {
                            enabled: hasData,
                            callbacks: {
                                label: (ctxItem) => ` ${ctxItem.label}: ${ctxItem.parsed} hari`
                            }
                        }
                    }
                }
            });
        }

        // Chart 2: Tren Jam Kedatangan (1 earliest arrival per day)
        const ctxLine = document.getElementById('chartIndivTimeTrend')?.getContext('2d');
        if (ctxLine) {
            const hasPoints = arrivalPoints.length > 0;
            const labels = hasPoints ? arrivalPoints.map(p => p.label) : ['Belum Ada Data'];
            const dataVals = hasPoints ? arrivalPoints.map(p => p.hourFloat) : [];
            const pointColors = hasPoints ? arrivalPoints.map(p => p.isLate ? '#ef4444' : '#005b96') : [];

            let minHour = 6;
            let maxHour = 10;
            if (hasPoints) {
                const minVal = Math.min(...dataVals);
                const maxVal = Math.max(...dataVals);
                minHour = Math.max(0, Math.floor(minVal - 1));
                maxHour = Math.min(24, Math.ceil(maxVal + 1));
                if (maxHour - minHour < 2) {
                    minHour = Math.max(0, minHour - 1);
                    maxHour = Math.min(24, maxHour + 1);
                }
            }

            grCharts['chartIndivTimeTrend'] = new Chart(ctxLine, {
                type: 'line',
                data: {
                    labels,
                    datasets: [{
                        label: 'Jam Masuk',
                        data: dataVals,
                        borderColor: '#005b96',
                        backgroundColor: 'rgba(0, 174, 239, 0.12)',
                        borderWidth: 2,
                        tension: 0.25,
                        fill: true,
                        pointBackgroundColor: pointColors,
                        pointBorderColor: '#ffffff',
                        pointBorderWidth: 1.5,
                        pointRadius: 4.5
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    animation: false,
                    plugins: {
                        legend: { display: false },
                        tooltip: {
                            enabled: hasPoints,
                            callbacks: {
                                label: (ctxItem) => {
                                    const pt = arrivalPoints[ctxItem.dataIndex];
                                    if (!pt) return '';
                                    return ` Masuk: ${pt.timeStr} (${pt.isLate ? 'Terlambat' : 'Tepat Waktu'})`;
                                }
                            }
                        }
                    },
                    scales: {
                        x: { grid: { display: false }, ticks: { color: '#5b728a', font: { size: 10 } } },
                        y: {
                            min: minHour,
                            max: maxHour,
                            grid: { color: '#eef4fa' },
                            ticks: {
                                color: '#5b728a',
                                callback: (value) => {
                                    const h = Math.floor(value);
                                    const m = Math.round((value - h) * 60);
                                    return `${pad2(h)}:${pad2(m)}`;
                                }
                            }
                        }
                    }
                }
            });
        }
        });
    }

    // =========================================================================
    // PDF EXPORT FOR INDIVIDUAL REPORT (PLN NPS CORPORATE STYLE — 100% EXACT)
    // =========================================================================

    window.downloadIndividualReportPDF = async function () {
        const res = resolveSelectedEmployee();
        if (!res) return;
        if (res.error) {
            alert(res.error);
            return;
        }
        const { employee } = res;

        ensureYearOptions();
        const month = parseInt(document.getElementById('indivMonthSelect')?.value, 10) || (new Date().getMonth() + 1);
        const year = parseInt(document.getElementById('indivYearSelect')?.value, 10) || new Date().getFullYear();

        const btnPdf = document.getElementById('btnDownloadIndivPDF');
        const origHtml = btnPdf ? btnPdf.innerHTML : null;
        if (btnPdf) {
            btnPdf.disabled = true;
            btnPdf.innerHTML = '⏳ Menyiapkan PDF...';
        }

        try {
            if (!window.jspdf && typeof window.ensureJsPDF === 'function') {
                await window.ensureJsPDF();
            }
            const { jsPDF } = window.jspdf || {};
            if (!jsPDF) {
                alert('Library jsPDF belum dimuat.');
                return;
            }

            // Compute using the EXACT same shared function as UI!
            const reportData = await computeIndividualMonthlyData(employee, year, month);
            const { days, summary, monthName } = reportData;

            const doc = new jsPDF('p', 'mm', 'a4');

            // PLN NPS Corporate Navy Header Band + Gold Stripe
            doc.setFillColor(0, 58, 107); // #003a6b PLN Deep Navy
            doc.rect(0, 0, 210, 26, 'F');
            doc.setFillColor(255, 209, 0); // #ffd100 PLN Gold
            doc.rect(0, 26, 210, 2, 'F');

            doc.setFont('helvetica', 'bold');
            doc.setFontSize(14);
            doc.setTextColor(255, 255, 255);
            doc.text('LAPORAN PERFORMA KEHADIRAN INDIVIDU', 14, 12);

            doc.setFont('helvetica', 'normal');
            doc.setFontSize(9);
            doc.setTextColor(210, 235, 252);
            doc.text('PT PLN Nusantara Power Services — Sistem Absensi & Kedisiplinan', 14, 18);
            doc.text(`Periode: ${monthName} ${year}   |   Dicetak: ${new Date().toLocaleString('id-ID')}`, 14, 23);

            // Employee Profile Box
            doc.setFillColor(244, 249, 254);
            doc.setDrawColor(207, 227, 244);
            doc.roundedRect(14, 33, 182, 26, 2, 2, 'FD');

            doc.setFont('helvetica', 'bold');
            doc.setFontSize(9.5);
            doc.setTextColor(0, 58, 107);
            doc.text('PROFIL KARYAWAN', 18, 39);

            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8.8);
            doc.setTextColor(30, 41, 59);
            doc.text(`Nama       : ${employee.name || '-'}`, 18, 45);
            doc.text(`NID        : ${employee.nid || '-'}`, 18, 50.5);
            doc.text(`Jabatan    : ${employee.title || '-'}`, 18, 56);

            doc.text(`Perusahaan : ${employee.company || '-'}`, 110, 45);
            doc.text(`Grup/Shift : ${groupDisplayLabel(employee.shift)}`, 110, 50.5);
            doc.text(`Status     : ${employee.status || 'Aktif'}`, 110, 56);

            // 4 Summary Metric Boxes
            const cards = [
                { x: 14, label: 'Tingkat Kehadiran', val: `${summary.presentRate}%`, sub: `${summary.daysPresent}/${summary.scheduledElapsed} hari kerja`, rgb: [0, 91, 150] },
                { x: 60.5, label: 'Total Terlambat', val: `${summary.daysLate} Kali`, sub: `Tepat waktu: ${summary.daysOnTime} hr`, rgb: [217, 119, 6] },
                { x: 107, label: 'Total Jam Lembur', val: `${summary.totalOvertimeHours} Jam`, sub: `${formatDurationHM(summary.totalOtMins)} (${summary.otDaysCount} hr)`, rgb: [16, 185, 129] },
                { x: 153.5, label: 'Mangkir / Alpha', val: `${summary.daysAbsent} Hari`, sub: `Libur (OFF): ${summary.daysOff} hr`, rgb: [220, 38, 38] }
            ];

            cards.forEach(c => {
                doc.setFillColor(248, 250, 252);
                doc.setDrawColor(213, 229, 242);
                doc.roundedRect(c.x, 64, 42.5, 20, 2, 2, 'FD');

                doc.setFont('helvetica', 'bold');
                doc.setFontSize(7.5);
                doc.setTextColor(91, 114, 138);
                doc.text(c.label, c.x + 3, 69.5);

                doc.setFontSize(12);
                doc.setTextColor(c.rgb[0], c.rgb[1], c.rgb[2]);
                doc.text(c.val, c.x + 3, 76.5);

                doc.setFont('helvetica', 'normal');
                doc.setFontSize(7);
                doc.setTextColor(100, 116, 139);
                doc.text(c.sub, c.x + 3, 81.5);
            });

            // Daily Detail Table
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(10);
            doc.setTextColor(0, 58, 107);
            doc.text('DETAIL KEHADIRAN HARIAN', 14, 92);

            const tableBody = days.map(d => [
                d.day,
                d.dateStr,
                d.shiftLabel,
                d.inTimeStr,
                d.outTimeStr,
                d.statusText,
                d.otStr
            ]);

            doc.autoTable({
                head: [['No', 'Tanggal / Hari', 'Shift / Jam Kerja', 'Masuk', 'Pulang', 'Status', 'Lembur']],
                body: tableBody,
                startY: 95,
                theme: 'striped',
                headStyles: {
                    fillColor: [0, 58, 107],
                    textColor: [255, 255, 255],
                    fontSize: 8.5,
                    fontStyle: 'bold',
                    halign: 'center'
                },
                styles: {
                    fontSize: 8,
                    cellPadding: 1.9,
                    textColor: [15, 41, 66]
                },
                alternateRowStyles: { fillColor: [246, 250, 254] },
                columnStyles: {
                    0: { halign: 'center', cellWidth: 9 },
                    1: { cellWidth: 38 },
                    2: { cellWidth: 44 },
                    3: { halign: 'center', cellWidth: 18 },
                    4: { halign: 'center', cellWidth: 21 },
                    5: { halign: 'center', cellWidth: 32 },
                    6: { halign: 'center', cellWidth: 20 }
                },
                didParseCell: (data) => {
                    if (data.section !== 'body') return;
                    if (data.column.index === 5) {
                        const val = data.cell.raw;
                        if (val === 'Tepat Waktu' || val === 'Hadir (Hari Libur)') {
                            data.cell.styles.textColor = [22, 163, 74];
                            data.cell.styles.fontStyle = 'bold';
                        } else if (val === 'Terlambat') {
                            data.cell.styles.textColor = [217, 119, 6];
                            data.cell.styles.fontStyle = 'bold';
                        } else if (val === 'Mangkir / Alpha') {
                            data.cell.styles.textColor = [220, 38, 38];
                            data.cell.styles.fontStyle = 'bold';
                        } else {
                            data.cell.styles.textColor = [100, 116, 139];
                        }
                    }
                    if (data.column.index === 6 && data.cell.raw !== '-') {
                        data.cell.styles.textColor = [0, 91, 150];
                        data.cell.styles.fontStyle = 'bold';
                    }
                }
            });

            // Signatures
            let finalY = (doc.lastAutoTable ? doc.lastAutoTable.finalY : 200) + 14;
            if (finalY > 258) {
                doc.addPage();
                finalY = 22;
            }
            doc.setFontSize(9);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(30, 41, 59);
            doc.text('Karyawan Bersangkutan,', 22, finalY);
            doc.text('___________________________', 22, finalY + 20);
            doc.text(employee.name || '', 22, finalY + 25);

            doc.text('Mengetahui, Supervisor / HR,', 130, finalY);
            doc.text('___________________________', 130, finalY + 20);

            doc.save(`Laporan_Performa_Individu_${employee.nid}_${pad2(month)}_${year}.pdf`);
        } catch (err) {
            console.error('PDF export error:', err);
            alert('Gagal membuat PDF laporan individu.');
        } finally {
            if (btnPdf && origHtml !== null) {
                btnPdf.disabled = false;
                btnPdf.innerHTML = origHtml;
            }
        }
    };
})();
