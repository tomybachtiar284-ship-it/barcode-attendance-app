/**
 * mobile-stats.js — PLN NPS Executive Mobile Dashboard Renderer
 * Unified 100% accuracy with Desktop computeDashboardLiveStats(), instant sync-driven updates,
 * smooth native-feel bottom sheets with search, live activity feed, and zero jank.
 */
(function () {
    'use strict';

    var POLL_INTERVAL = 1500;
    var MAX_POLLS = 20;
    var pollCount = 0;
    var chartInstance = null;

    var _lastUnified = null;
    var _lastActiveList = [];
    var _lastLateList = [];
    var _lastOntimeList = [];
    var _lastOvertimeList = [];
    var _sheetItemsCache = [];
    var _sheetTagClass = 'blue';

    function escHtml(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getAttendance() {
        if (window.attendance && Array.isArray(window.attendance) && window.attendance.length > 0) {
            return window.attendance;
        }
        try {
            var raw = localStorage.getItem('SA_ATTENDANCE');
            if (raw) {
                var parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) return parsed;
            }
        } catch (e) {}
        return [];
    }

    function getEmployees() {
        if (window.employees && Array.isArray(window.employees) && window.employees.length > 0) {
            return window.employees;
        }
        try {
            var raw = localStorage.getItem('SA_EMPLOYEES');
            if (raw) {
                var parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) return parsed;
            }
        } catch (e) {}
        return [];
    }

    function formatTime(ts) {
        var d = new Date(Number(ts));
        if (isNaN(d.getTime())) return '-';
        return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }).replace(/\./g, ':');
    }

    function initialsOf(name) {
        var parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
        if (parts.length === 0) return '?';
        if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
        return (parts[0][0] + parts[1][0]).toUpperCase();
    }

    // ============================================
    //  SMOOTH EXECUTIVE BOTTOM SHEET MODAL
    // ============================================
    var modalEl = null;

    function ensureModal() {
        if (modalEl) return modalEl;

        var style = document.createElement('style');
        style.textContent = [
            '.mob-detail-overlay{position:fixed;inset:0;background:rgba(0,24,52,0.52);z-index:10050;opacity:0;pointer-events:none;transition:opacity .22s ease}',
            '.mob-detail-overlay.show{opacity:1;pointer-events:auto}',
            '.mob-detail-sheet{position:fixed;bottom:0;left:0;right:0;background:#fff;z-index:10051;border-radius:22px 22px 0 0;max-height:82vh;display:flex;flex-direction:column;transform:translateY(100%);transition:transform .28s cubic-bezier(.22,1,.36,1);box-shadow:0 -12px 36px rgba(0,28,58,0.22);overflow:hidden}',
            '.mob-detail-sheet.show{transform:translateY(0)}',
            '.mob-detail-stripe{height:3px;background:linear-gradient(90deg,#003a6b,#00aeef,#ffd100);flex-shrink:0}',
            '.mob-detail-handle{width:38px;height:4px;background:#cbd5e1;border-radius:99px;margin:9px auto 4px;flex-shrink:0}',
            '.mob-detail-header{display:flex;align-items:center;justify-content:space-between;padding:8px 18px 12px;border-bottom:1px solid #e6eff7;gap:10px}',
            '.mob-detail-header h3{margin:0;font-size:0.98rem;font-weight:800;color:#00284d}',
            '.mob-detail-header .badge{display:inline-block;margin-top:3px;font-size:0.7rem;background:#e0f2fe;color:#005288;padding:2px 9px;border-radius:99px;font-weight:700}',
            '.mob-detail-close{width:32px;height:32px;border-radius:10px;background:#f1f5f9;border:none;font-size:1.25rem;color:#475569;cursor:pointer;display:grid;place-items:center;flex-shrink:0}',
            '.mob-detail-search-wrap{padding:10px 16px 8px;border-bottom:1px solid #eef4f9;background:#f8fbfe}',
            '.mob-detail-search{width:100%;height:36px;padding:0 12px;border-radius:10px;border:1.5px solid #d4e3f0;background:#fff;font-size:0.84rem;color:#0f253c;outline:none}',
            '.mob-detail-search:focus{border-color:#00aeef}',
            '.mob-detail-list{overflow-y:auto;flex:1;padding:6px 0 calc(16px + env(safe-area-inset-bottom,0px))}',
            '.mob-detail-item{display:flex;align-items:center;gap:11px;padding:10px 16px;border-bottom:1px solid #f1f6fb}',
            '.mob-detail-avatar{width:36px;height:36px;border-radius:11px;background:#e0f2fe;color:#003a6b;font-weight:800;font-size:0.76rem;display:grid;place-items:center;flex-shrink:0}',
            '.mob-detail-info{flex:1;min-width:0}',
            '.mob-detail-name{font-weight:700;color:#0f253c;font-size:0.86rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
            '.mob-detail-sub{font-size:0.72rem;color:#64748b;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
            '.mob-detail-time{text-align:right;flex-shrink:0}',
            '.mob-detail-time .t{font-weight:800;color:#003a6b;font-size:0.8rem;font-variant-numeric:tabular-nums}',
            '.mob-detail-time .tag{font-size:0.65rem;padding:2px 7px;border-radius:6px;display:inline-block;margin-top:3px;font-weight:700}',
            '.mob-detail-time .tag.green{background:#dcfce7;color:#15803d}',
            '.mob-detail-time .tag.red{background:#fee2e2;color:#b91c1c}',
            '.mob-detail-time .tag.blue{background:#e0f2fe;color:#0369a1}',
            '.mob-detail-time .tag.amber{background:#fef3c7;color:#b45309}',
            '.mob-detail-empty{text-align:center;padding:36px 20px;color:#94a3b8;font-size:0.86rem}'
        ].join('\n');
        document.head.appendChild(style);

        var overlay = document.createElement('div');
        overlay.className = 'mob-detail-overlay';
        overlay.addEventListener('click', closeMobileDetail);
        document.body.appendChild(overlay);

        var sheet = document.createElement('div');
        sheet.className = 'mob-detail-sheet';
        sheet.innerHTML =
            '<div class="mob-detail-stripe"></div>' +
            '<div class="mob-detail-handle"></div>' +
            '<div class="mob-detail-header">' +
            '<div><h3 id="mobDetailTitle">Detail</h3><span class="badge" id="mobDetailBadge">0</span></div>' +
            '<button type="button" class="mob-detail-close" onclick="window._closeMobileDetail()" aria-label="Tutup">&times;</button>' +
            '</div>' +
            '<div class="mob-detail-search-wrap" id="mobDetailSearchWrap" style="display:none">' +
            '<input type="search" id="mobDetailSearch" class="mob-detail-search" placeholder="Cari nama, jabatan, atau perusahaan...">' +
            '</div>' +
            '<div class="mob-detail-list" id="mobDetailList"></div>';
        document.body.appendChild(sheet);

        var searchInput = sheet.querySelector('#mobDetailSearch');
        searchInput.addEventListener('input', function () {
            renderSheetItems(searchInput.value);
        });

        modalEl = { overlay: overlay, sheet: sheet, searchWrap: sheet.querySelector('#mobDetailSearchWrap'), searchInput: searchInput };
        return modalEl;
    }

    function renderSheetItems(query) {
        var list = document.getElementById('mobDetailList');
        if (!list) return;
        var q = String(query || '').trim().toLowerCase();
        var filtered = q
            ? _sheetItemsCache.filter(function (it) {
                return (it.name + ' ' + it.job + ' ' + it.company).toLowerCase().indexOf(q) >= 0;
            })
            : _sheetItemsCache;

        if (filtered.length === 0) {
            list.innerHTML = '<div class="mob-detail-empty">' + (q ? 'Tidak ada hasil pencarian' : 'Tidak ada data saat ini') + '</div>';
            return;
        }

        list.innerHTML = filtered.map(function (item) {
            return '<div class="mob-detail-item">' +
                '<div class="mob-detail-avatar">' + escHtml(initialsOf(item.name)) + '</div>' +
                '<div class="mob-detail-info">' +
                '<div class="mob-detail-name">' + escHtml(item.name) + '</div>' +
                '<div class="mob-detail-sub">' + escHtml(item.job) + ' • ' + escHtml(item.company) + '</div>' +
                '</div>' +
                '<div class="mob-detail-time">' +
                '<div class="t">' + escHtml(item.time) + '</div>' +
                '<div class="tag ' + escHtml(item.tagClass || _sheetTagClass) + '">' + escHtml(item.tag) + '</div>' +
                '</div>' +
                '</div>';
        }).join('');
    }

    function openMobileDetail(title, items, tagClass) {
        var m = ensureModal();
        _sheetItemsCache = items || [];
        _sheetTagClass = tagClass || 'blue';
        document.getElementById('mobDetailTitle').textContent = title;
        document.getElementById('mobDetailBadge').textContent = _sheetItemsCache.length + ' data';

        m.searchInput.value = '';
        m.searchWrap.style.display = _sheetItemsCache.length > 6 ? 'block' : 'none';
        renderSheetItems('');

        requestAnimationFrame(function () {
            m.overlay.classList.add('show');
            m.sheet.classList.add('show');
        });
    }

    function closeMobileDetail() {
        if (!modalEl) return;
        modalEl.overlay.classList.remove('show');
        modalEl.sheet.classList.remove('show');
    }
    window._closeMobileDetail = closeMobileDetail;

    // ============================================
    //  CLICK HANDLERS (100% UNIFIED DATA)
    // ============================================
    function showActiveDetail() {
        var sod = new Date(); sod.setHours(0, 0, 0, 0);
        var sodMs = sod.getTime();
        var items = _lastActiveList.map(function (rec) {
            var isYesterday = Number(rec.ts) < sodMs;
            return {
                name: rec.name || rec.nid,
                job: rec.title || '-',
                company: rec.company || 'Lainnya',
                time: formatTime(rec.ts),
                tag: isYesterday ? 'Shift Kemarin' : 'Aktif',
                tagClass: isYesterday ? 'amber' : 'blue'
            };
        }).sort(function (a, b) { return a.name.localeCompare(b.name); });
        openMobileDetail('Personil Aktif di Lokasi', items, 'blue');
    }

    function showLateDetail() {
        var items = _lastLateList.map(function (rec) {
            return {
                name: rec.name || rec.nid,
                job: rec.title || '-',
                company: rec.company || 'Lainnya',
                time: formatTime(rec.ts),
                tag: 'Terlambat',
                tagClass: 'red'
            };
        }).sort(function (a, b) { return a.name.localeCompare(b.name); });
        openMobileDetail('Karyawan Terlambat Hari Ini', items, 'red');
    }

    function showOntimeDetail() {
        var items = _lastOntimeList.map(function (rec) {
            return {
                name: rec.name || rec.nid,
                job: rec.title || '-',
                company: rec.company || 'Lainnya',
                time: formatTime(rec.ts),
                tag: 'Tepat Waktu',
                tagClass: 'green'
            };
        }).sort(function (a, b) { return a.name.localeCompare(b.name); });
        openMobileDetail('Hadir Tepat Waktu Hari Ini', items, 'green');
    }

    window._showActiveDetail = showActiveDetail;
    window._showLateDetail = showLateDetail;
    window._showOntimeDetail = showOntimeDetail;

    window.showMobileCompanyDetail = function (compName) {
        var items = _lastActiveList.filter(function (rec) {
            return (rec.company || 'Lainnya') === compName;
        }).map(function (rec) {
            return {
                name: rec.name || rec.nid,
                job: rec.title || '-',
                company: rec.company || 'Lainnya',
                time: formatTime(rec.ts),
                tag: 'On-Site',
                tagClass: 'blue'
            };
        }).sort(function (a, b) { return a.name.localeCompare(b.name); });
        openMobileDetail('Aktif: ' + compName, items, 'blue');
    };

    // ============================================
    //  MAIN STATS & MOBILE DASHBOARD RENDERER
    // ============================================
    function computeFallbackStats(att, emps) {
        var now = Date.now();
        var rollingStart = now - (24 * 60 * 60 * 1000);
        var sod = new Date(); sod.setHours(0, 0, 0, 0);
        var sodMs = sod.getTime();

        var empMap = {};
        var activeEmps = [];
        emps.forEach(function (e) {
            if (!e) return;
            if (e.nid) empMap[String(e.nid).trim()] = e;
            if (String(e.status || '').trim().toLowerCase() !== 'non-aktif') activeEmps.push(e);
        });

        var last24 = [];
        var todayValid = [];
        att.forEach(function (a) {
            if (!a || a.isGhost) return;
            var ts = Number(a.ts);
            if (isNaN(ts) || ts > now + 300000) return;
            var norm = Object.assign({}, a, { ts: ts, nid: String(a.nid || '').trim() });
            if (ts >= rollingStart) last24.push(norm);
            if (ts >= sodMs) todayValid.push(norm);
        });

        last24.sort(function (a, b) { return a.ts - b.ts; });
        var stateByNid = {};
        last24.forEach(function (r) {
            if (!r.nid) return;
            if (['datang', 'late', 'pulang', 'break_out', 'break_in'].indexOf(r.status) === -1) return;
            stateByNid[r.nid] = r;
        });

        var activeSiteList = [];
        var onBreakList = [];
        var out24h = 0;
        Object.keys(stateByNid).forEach(function (nid) {
            var r = stateByNid[nid];
            var emp = empMap[nid];
            var enriched = Object.assign({}, r, {
                name: (emp && emp.name) || r.name || nid,
                title: (emp && (emp.title || emp.job)) || r.title || '-',
                company: String((emp && emp.company) || r.company || 'Lainnya').trim() || 'Lainnya'
            });
            if (r.status === 'datang' || r.status === 'late' || r.status === 'break_in') activeSiteList.push(enriched);
            else if (r.status === 'break_out') onBreakList.push(enriched);
        });
        last24.forEach(function (r) { if (r.status === 'pulang') out24h++; });

        var earliest = {};
        todayValid.forEach(function (a) {
            if (!a.nid || (a.status !== 'datang' && a.status !== 'late')) return;
            if (!earliest[a.nid] || a.ts < earliest[a.nid].ts) earliest[a.nid] = a;
        });

        var ontimeList = [];
        var lateList = [];
        Object.keys(earliest).forEach(function (nid) {
            var rec = earliest[nid];
            var emp = empMap[nid];
            var isLate = false;
            if (emp && window.effectiveShiftFor && window.calculateLateStatus) {
                var eff = window.effectiveShiftFor(emp, new Date(rec.ts));
                isLate = (eff && eff !== 'OFF') ? !!window.calculateLateStatus(emp, rec.ts, eff) : false;
            } else {
                isLate = !!rec.late || rec.status === 'late';
            }
            var enriched = Object.assign({}, rec, {
                name: (emp && emp.name) || rec.name || nid,
                title: (emp && (emp.title || emp.job)) || rec.title || '-',
                company: String((emp && emp.company) || rec.company || 'Lainnya').trim() || 'Lainnya',
                late: isLate
            });
            if (isLate) lateList.push(enriched);
            else ontimeList.push(enriched);
        });

        return {
            activeEmps: activeEmps,
            todayValid: todayValid,
            activeSiteList: activeSiteList,
            onBreakList: onBreakList,
            ontimeList: ontimeList,
            lateList: lateList,
            out24h: out24h
        };
    }

    function renderStats() {
        if (document.hidden || window.innerWidth > 768) {
            if (!window._mobileStatsInterval) {
                window._mobileStatsInterval = setInterval(renderStats, 30000);
            }
            return;
        }

        var att = getAttendance();
        var emps = getEmployees();
        pollCount++;

        if (att.length === 0 && emps.length === 0 && pollCount < MAX_POLLS) {
            setTimeout(renderStats, POLL_INTERVAL);
        }

        var stats = (typeof window.computeDashboardLiveStats === 'function')
            ? window.computeDashboardLiveStats()
            : computeFallbackStats(att, emps);

        _lastUnified = stats;
        _lastActiveList = stats.activeSiteList || [];
        _lastLateList = stats.lateList || [];
        _lastOntimeList = stats.ontimeList || [];

        var activeCount = _lastActiveList.length;
        var cntOntime = _lastOntimeList.length;
        var cntLate = _lastLateList.length;
        var totalArrivals = cntOntime + cntLate;
        var rate = totalArrivals > 0 ? Math.round((cntOntime / totalArrivals) * 100) : 0;

        var setTxt = function (id, val) { var el = document.getElementById(id); if (el) el.textContent = val; };
        setTxt('heroActiveCount_v2', activeCount);
        setTxt('mobHeroTotalEmp', (stats.activeEmps || []).length);
        setTxt('mobHeroOnBreak', (stats.onBreakList || []).length);
        setTxt('mobHeroPulang', stats.out24h || 0);

        setTxt('mobStatLate_v2', cntLate);
        setTxt('mobStatOntime_v2', cntOntime);
        setTxt('mobChartPercent_v2', rate + '%');
        setTxt('mobChartTotal_v2', totalArrivals);
        setTxt('mobDailyRateTag', rate + '% On-Time');

        // 1. Crisp Pure-CSS Conic Donut Ring (Zero lag, instant Retina rendering, works offline)
        var ringEl = document.getElementById('mobDailyRing');
        if (ringEl) {
            if (totalArrivals > 0) {
                ringEl.style.background = 'conic-gradient(#10b981 0% ' + rate + '%, #ef4444 ' + rate + '% 100%)';
            } else {
                ringEl.style.background = 'conic-gradient(#dbe7f3 0% 100%)';
            }
        }

        // 2. Company Presence Grid (Sorted by highest headcount, zero overflow)
        var grid = document.getElementById('companyPresenceGridMobile');
        if (grid) {
            var companyCounts = {};
            var companyTotals = {};
            (stats.activeEmps || []).forEach(function (e) {
                var c = String(e.company || 'Lainnya').trim() || 'Lainnya';
                companyTotals[c] = (companyTotals[c] || 0) + 1;
            });
            _lastActiveList.forEach(function (rec) {
                var c = String(rec.company || 'Lainnya').trim() || 'Lainnya';
                companyCounts[c] = (companyCounts[c] || 0) + 1;
            });

            var companies = Object.keys(companyCounts).sort(function (a, b) {
                return companyCounts[b] - companyCounts[a] || a.localeCompare(b);
            });
            setTxt('mobCompCountBadge', companies.length + ' PT');

            if (companies.length === 0) {
                grid.innerHTML = '<div class="mob-empty-txt" style="grid-column:1/-1;">Belum ada personil aktif di lokasi.</div>';
            } else {
                grid.innerHTML = companies.map(function (comp) {
                    var cnt = companyCounts[comp];
                    var tot = Math.max(cnt, companyTotals[comp] || cnt);
                    var pct = Math.min(100, Math.round((cnt / tot) * 100));
                    var safeJs = comp.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                    return '<div class="mob-comp-card" onclick="window.showMobileCompanyDetail(\'' + safeJs + '\')">' +
                        '<div class="mob-comp-top">' +
                        '<div class="mob-comp-name" title="' + escHtml(comp) + '">' + escHtml(comp) + '</div>' +
                        '<span class="mob-comp-badge">' + cnt + '</span>' +
                        '</div>' +
                        '<div class="mob-comp-bar"><span style="width:' + pct + '%"></span></div>' +
                        '<div class="mob-comp-sub">' + cnt + ' / ' + tot + ' aktif (' + pct + '%)</div>' +
                        '</div>';
                }).join('');
            }
        }

        // 3. Recent Activity Feed (6 latest scans today)
        var actList = document.getElementById('mobRecentActivityList');
        if (actList) {
            var recent = (stats.todayValid || []).slice().sort(function (a, b) { return b.ts - a.ts; }).slice(0, 6);
            if (recent.length === 0) {
                actList.innerHTML = '<div class="mob-empty-txt">Belum ada transaksi scan hari ini.</div>';
            } else {
                var empByNid = stats.empByNid || null;
                actList.innerHTML = recent.map(function (r) {
                    var emp = empByNid ? empByNid.get(r.nid) : null;
                    var name = (emp && emp.name) || r.name || r.nid;
                    var comp = (emp && emp.company) || r.company || '-';
                    var stLabel = 'Masuk';
                    var stCls = 'st-in';
                    if (r.status === 'pulang') { stLabel = 'Pulang'; stCls = 'st-out'; }
                    else if (r.status === 'break_out') { stLabel = 'Izin'; stCls = 'st-warn'; }
                    else if (r.status === 'break_in') { stLabel = 'Kembali'; stCls = 'st-in'; }
                    else if (r.late || r.status === 'late') { stLabel = 'Telat'; stCls = 'st-late'; }

                    return '<div class="mob-act-row">' +
                        '<div class="mob-act-avatar">' + escHtml(initialsOf(name)) + '</div>' +
                        '<div class="mob-act-info">' +
                        '<div class="mob-act-name">' + escHtml(name) + '</div>' +
                        '<div class="mob-act-sub">' + escHtml(comp) + '</div>' +
                        '</div>' +
                        '<div class="mob-act-right">' +
                        '<span class="mob-act-badge ' + stCls + '">' + stLabel + '</span>' +
                        '<span class="mob-act-time">' + formatTime(r.ts) + '</span>' +
                        '</div>' +
                        '</div>';
                }).join('');
            }
        }

        // 4. Overtime & Shift Badge
        renderOvertime(att, emps);
        renderShiftInfo();

        if (!window._mobileStatsInterval) {
            window._mobileStatsInterval = setInterval(renderStats, 30000);
        }
    }

    // ============================================
    //  REALTIME TOAST & UPDATE TRIGGER
    // ============================================
    window.triggerMobileUpdate = function (newRecord) {
        renderStats();
        if (newRecord && newRecord.status) {
            var actionText = newRecord.status === 'datang' ? 'hadir' :
                (newRecord.status === 'pulang' ? 'pulang' :
                    (newRecord.status === 'break_out' ? 'izin keluar' : 'kembali masuk'));
            var colorClass = newRecord.status === 'datang' ? (newRecord.late ? 'red' : 'green') : 'blue';
            showMobileToast('<b>' + escHtml(newRecord.name || newRecord.nid) + '</b> baru saja ' + actionText, colorClass);
        }
    };

    function showMobileToast(msg, colorClass) {
        var container = document.getElementById('mobToastContainer');
        if (!container) return;

        var toast = document.createElement('div');
        toast.className = 'mob-toast ' + (colorClass || 'blue');
        toast.innerHTML = '<div class="toast-dot"></div><div class="toast-msg">' + msg + '</div>';
        container.appendChild(toast);

        void toast.offsetWidth;
        toast.classList.add('show');

        setTimeout(function () {
            toast.classList.remove('show');
            setTimeout(function () {
                if (toast.parentNode) toast.parentNode.removeChild(toast);
            }, 260);
        }, 3800);
    }

    // ============================================
    //  OVERTIME LOGIC
    // ============================================
    function getShifts() {
        if (window.shifts) return window.shifts;
        try {
            var raw = localStorage.getItem('SA_SHIFTS');
            if (raw) return JSON.parse(raw);
        } catch (e) {}
        return null;
    }

    function parseTodayHM(hm) {
        var parts = hm.split(':');
        var d = new Date();
        d.setHours(parseInt(parts[0], 10), parseInt(parts[1], 10), 0, 0);
        return d;
    }

    function renderOvertime(att, emps) {
        var panel = document.getElementById('mobOvertimePanel');
        var countEl = document.getElementById('mobOvertimeCount');
        if (!panel) return;

        var shifts = getShifts();
        if (!shifts || !shifts.DAYTIME || !emps || !att) {
            panel.style.display = 'none';
            return;
        }

        var results = [];
        if (typeof window.getOvertimeData === 'function') {
            results = window.getOvertimeData().map(function (r) {
                return {
                    nid: r.nid,
                    name: r.name,
                    job: r.title || '-',
                    company: r.company || '-',
                    isLive: r.isLive,
                    duration: r.desc,
                    durationMs: r.durationMs,
                    time: r.timeInStr || '-',
                    outTime: r.actualOut || '-'
                };
            });
        } else {
            var now = new Date();
            var sod = new Date(); sod.setHours(0, 0, 0, 0);
            var sodMs = sod.getTime();
            var shiftEnd = parseTodayHM(shifts.DAYTIME.end);
            var shiftStart = parseTodayHM(shifts.DAYTIME.start);
            if (shiftEnd < shiftStart) shiftEnd.setDate(shiftEnd.getDate() + 1);

            var todayAtt = att.filter(function (a) { return a && !a.isGhost && Number(a.ts) >= sodMs; })
                .sort(function (a, b) { return a.ts - b.ts; });

            emps.forEach(function (emp) {
                if (String(emp.status || '').toLowerCase() === 'non-aktif') return;
                var isDaytime = (emp.shift === 'DAYTIME') || (emp.shift && emp.shift.toLowerCase().indexOf('day') >= 0);
                if (!isDaytime) return;

                var came = null, left = null;
                for (var i = 0; i < todayAtt.length; i++) {
                    if (todayAtt[i].nid !== emp.nid) continue;
                    if (!came && (todayAtt[i].status === 'datang' || todayAtt[i].status === 'late')) came = todayAtt[i];
                    else if (came && todayAtt[i].status === 'pulang' && todayAtt[i].ts > came.ts) left = todayAtt[i];
                }
                if (!came) return;

                var otMs = 0;
                var isLive = !left;
                if (isLive) { if (now.getTime() > shiftEnd.getTime()) otMs = now.getTime() - shiftEnd.getTime(); }
                else if (left.ts > shiftEnd.getTime()) { otMs = left.ts - shiftEnd.getTime(); }

                var otMins = Math.floor(otMs / 60000);
                if (otMins >= 1 && otMins <= 720) {
                    var h = Math.floor(otMins / 60), m = otMins % 60;
                    results.push({
                        nid: emp.nid,
                        name: emp.name,
                        job: emp.title || emp.job || '-',
                        company: emp.company || '-',
                        isLive: isLive,
                        duration: h > 0 ? (m > 0 ? h + 'j ' + m + 'm' : h + 'j') : m + 'm',
                        durationMs: otMs,
                        time: formatTime(came.ts),
                        outTime: left ? formatTime(left.ts) : '-'
                    });
                }
            });
            results.sort(function (a, b) { return b.durationMs - a.durationMs; });
        }
        _lastOvertimeList = results;

        if (results.length > 0) {
            panel.style.display = 'flex';
            if (countEl) countEl.textContent = results.length;
        } else {
            panel.style.display = 'none';
        }
    }

    function showOvertimeDetail() {
        if (_lastOvertimeList.length === 0) return;
        var items = _lastOvertimeList.map(function (ot) {
            return {
                name: ot.name,
                job: ot.job,
                company: ot.company,
                time: ot.isLive ? 'Masuk: ' + ot.time : 'Pulang: ' + ot.outTime,
                tag: (ot.isLive ? 'Live • ' : 'Selesai • ') + ot.duration,
                tagClass: ot.isLive ? 'red' : 'green'
            };
        });
        openMobileDetail('Karyawan Lembur (Daytime)', items, 'amber');
    }
    window._showOvertimeDetail = showOvertimeDetail;

    // ============================================
    //  ACTIVE SHIFT INFO
    // ============================================
    var SHIFT_LABELS = { P: 'Pagi', S: 'Sore', M: 'Malam', DAYTIME: 'Daytime' };
    var GROUP_KEYS = ['A', 'B', 'C', 'D', 'DAYTIME'];

    function getSchedule() {
        if (window.sched) return window.sched;
        try {
            var raw = localStorage.getItem('SA_SHIFT_MONTHLY');
            if (raw) return JSON.parse(raw);
        } catch (e) {}
        return null;
    }

    function minutesNow() {
        var d = new Date();
        return d.getHours() * 60 + d.getMinutes();
    }

    function isInTimeWindow(currentMin, startMin, endMin) {
        return startMin <= endMin
            ? (currentMin >= startMin && currentMin < endMin)
            : (currentMin >= startMin || currentMin < endMin);
    }

    function getActiveShifts() {
        var shifts = getShifts();
        if (!shifts) return [];
        var m = minutesNow();
        var active = [];

        ['P', 'S', 'M', 'DAYTIME'].forEach(function (code) {
            var s = shifts[code];
            if (!s || !s.start || !s.end) return;
            var p1 = s.start.split(':').map(Number);
            var p2 = s.end.split(':').map(Number);
            if (!isInTimeWindow(m, p1[0] * 60 + p1[1], p2[0] * 60 + p2[1])) return;

            var groups = [];
            if (window.effectiveShiftFor) {
                GROUP_KEYS.forEach(function (g) {
                    if (g === 'DAYTIME') return;
                    if (window.effectiveShiftFor({ shift: g }, new Date()) === code) groups.push(g);
                });
                if (code === 'DAYTIME') groups.push('DAY');
            } else {
                var sched = getSchedule();
                var today = new Date();
                var mk = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0');
                var dayNum = String(today.getDate());
                if (sched && sched[mk]) {
                    ['A', 'B', 'C', 'D'].forEach(function (g) {
                        if (sched[mk][g] && sched[mk][g][dayNum] === code) groups.push(g);
                    });
                }
                if (code === 'DAYTIME') groups.push('DAY');
            }

            active.push({
                code: code,
                label: SHIFT_LABELS[code] || code,
                time: s.start + '–' + s.end,
                groups: groups
            });
        });
        return active;
    }

    function renderShiftInfo() {
        var codeEl = document.getElementById('mobShiftCode');
        var groupEl = document.getElementById('mobShiftGroup');
        if (!codeEl || !groupEl) return;

        var active = getActiveShifts();
        if (active.length === 0) {
            codeEl.textContent = 'OFF';
            groupEl.textContent = 'Tidak ada shift';
            return;
        }
        var main = active[0];
        codeEl.textContent = 'Shift ' + main.label;
        var groupStr = main.groups.length > 0 ? 'Grup ' + main.groups.join(', ') : main.time;
        if (active.length > 1) groupStr += ' +' + (active.length - 1);
        groupEl.textContent = groupStr;
    }

    function showShiftDetail() {
        var active = getActiveShifts();
        var items = [];
        active.forEach(function (s) {
            items.push({
                name: 'Shift ' + s.label + ' (' + s.code + ')',
                job: s.groups.length > 0 ? 'Grup ' + s.groups.join(', ') : 'Tanpa grup terjadwal',
                company: 'Jam Kerja: ' + s.time,
                time: s.code,
                tag: 'Aktif',
                tagClass: 'green'
            });
        });

        var shifts = getShifts();
        if (shifts) {
            ['P', 'S', 'M', 'DAYTIME'].forEach(function (code) {
                var s = shifts[code];
                if (!s) return;
                if (!active.some(function (a) { return a.code === code; })) {
                    items.push({
                        name: 'Shift ' + (SHIFT_LABELS[code] || code),
                        job: 'Jam Kerja: ' + s.start + '–' + s.end,
                        company: 'Jadwal Standar PLTU Ampana',
                        time: code,
                        tag: 'Off-Duty',
                        tagClass: 'blue'
                    });
                }
            });
        }
        openMobileDetail('Jadwal Shift Hari Ini', items, 'green');
    }
    window._showShiftDetail = showShiftDetail;

    // ============================================
    //  INIT (INSTANT RENDER + REACTIVE SYNC)
    // ============================================
    function init() {
        // Render segera dari cache lokal tanpa jeda 1.5 detik
        renderStats();
        setTimeout(renderStats, 600);

        // Langsung refresh saat Supabase sync / realtime masuk
        window.addEventListener('data:synced', function () {
            if (window.innerWidth <= 768) renderStats();
        });

        document.addEventListener('visibilitychange', function () {
            if (!document.hidden && window.innerWidth <= 768) renderStats();
        });

        var resizeTimer = null;
        window.addEventListener('resize', function () {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(function () {
                if (window.innerWidth <= 768) renderStats();
            }, 220);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
