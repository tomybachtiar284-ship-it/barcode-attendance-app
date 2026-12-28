// SmartAttend app.js — FINAL v1.4 (polished)
// - Sinkron dengan HTML terbaru (scan stats pakai script inline -> kita panggil via window.refreshScanStats jika ada)
// - Perbaikan “late” untuk shift lintas tengah malam menggunakan tanggal basis shift
// - Hapus duplikasi mini calendar & scan stats internal yang tak terpakai
// - Event refresh terpadu: scan:saved, attendance:update, attendance:changed
// - Sync ke window.* agar script lain bisa membaca data langsung
// - Hapus satu baris attendance saja (bukan semua)
//
window.addEventListener('DOMContentLoaded', () => {
  // ===== RBAC Configuration =====
  const ROLE_PERMISSIONS = {
    admin: ['dashboard', 'scan', 'employees', 'shifts', 'attendance', 'overtime-report', 'general-report', 'latest', 'education', 'inventory', 'analysis', 'emergency'],
    security: ['shifts', 'inventory', 'scan'],
    gudang: ['inventory'],
    staf_gudang: ['inventory']
  };

  window.getUserRole = function() {
    return sessionStorage.getItem('SA_USER_ROLE') || 'admin';
  };

  window.isRouteAllowed = function(route) {
    const role = window.getUserRole();
    const allowed = ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS['admin'];
    return allowed.includes(route);
  };

  window.initRBAC = function() {
    const role = window.getUserRole();
    const allowed = ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS['admin'];
    
    // Lock sidebar navlinks visually
    document.querySelectorAll('.navlink').forEach(btn => {
      const route = btn.dataset.route;
      if (route && !allowed.includes(route)) {
        btn.classList.add('locked');
        btn.style.opacity = '0.5';
        // Add lock icon if not already added
        if (!btn.querySelector('.lock-icon')) {
          const lockSpan = document.createElement('span');
          lockSpan.className = 'lock-icon';
          lockSpan.textContent = ' 🔒';
          btn.appendChild(lockSpan);
        }
      } else {
        // Unlock (clean up if role changed)
        btn.classList.remove('locked');
        btn.style.opacity = '';
        const lockSpan = btn.querySelector('.lock-icon');
        if (lockSpan) lockSpan.remove();
      }
    });

    // Lock bottom mobile nav items visually
    document.querySelectorAll('.mb-item').forEach(btn => {
      const route = btn.dataset.route;
      if (route && !allowed.includes(route)) {
        btn.classList.add('locked');
        btn.style.opacity = '0.5';
        // Add lock icon if not already added
        if (!btn.querySelector('.lock-icon')) {
          const lockSpan = document.createElement('span');
          lockSpan.className = 'lock-icon';
          lockSpan.style.fontSize = '0.7rem';
          lockSpan.textContent = ' 🔒';
          btn.appendChild(lockSpan);
        }
      } else {
        // Unlock (clean up if role changed)
        btn.classList.remove('locked');
        btn.style.opacity = '';
        const lockSpan = btn.querySelector('.lock-icon');
        if (lockSpan) lockSpan.remove();
      }
    });
  };

  // Intercept locked menu clicks (including inline onclicks by using capturing phase)
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.navlink.locked, .mb-item.locked');
    if (btn) {
      e.preventDefault();
      e.stopPropagation();
      
      const role = window.getUserRole();
      const roleText = role === 'security' ? 'Security' : (role === 'gudang' || role === 'staf_gudang' ? 'Staf Gudang' : role);
      
      if (window.toast) {
        window.toast(`Akses Terkunci: Role ${roleText} tidak diizinkan mengakses menu ini.`, true);
      } else if (window.Swal) {
        window.Swal.fire({
          icon: 'warning',
          title: 'Akses Terkunci',
          text: `Role ${roleText} tidak memiliki izin untuk membuka menu ini.`,
          timer: 3000,
          showConfirmButton: false
        });
      } else {
        alert(`Akses Terkunci: Akun Anda (${roleText}) tidak memiliki izin untuk membuka menu ini.`);
      }
    }
  }, true); // capturing phase to intercept onclick redirects

  // DOM & LocalStorage Safe Helpers
  const $ = window.$ || ((s, r = document) => r.querySelector(s));
  const $$ = window.$$ || ((s, r = document) => [...r.querySelectorAll(s)]);
  window.$ = $;
  window.$$ = $$;

  const load = (key, fallback = null) => {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) {
      return fallback;
    }
  };
  const save = (key, val) => {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {}
  };
  window.load = load;
  window.save = save;

  const LS_EMP = 'SA_EMPLOYEES', LS_ATT = 'SA_ATTENDANCE', LS_SHIFTS = 'SA_SHIFTS',
    LS_NEWS = 'SA_NEWS', LS_SCHED = 'SA_SHIFT_MONTHLY', LS_EDU = 'SA_EDUCATION';

  const BLINK_ALL_COMPANY_CARDS = true;

  let employees = window.employees || load(LS_EMP, []),
    attendance = window.attendance || load(LS_ATT, []),
    shifts = window.shifts || load(LS_SHIFTS, {
      P: { start: '07:30', end: '15:30' },
      S: { start: '15:30', end: '23:30' },
      M: { start: '23:30', end: '07:30' },
      DAYTIME: { start: '07:30', end: '16:00' }
    }),
    news = window.news || load(LS_NEWS, []),
    sched = window.sched || load(LS_SCHED, {});

  // === MIGRATION: Convert old Group-based shift keys (A/B/C/D) to Shift keys (P/S/M) ===
  (function migrateOldShiftKeys() {
    const OLD_TO_NEW = { A: 'P', B: 'S', C: 'M', D: 'P' }; // D was same as Pagi
    let migrated = false;
    for (const [oldKey, newKey] of Object.entries(OLD_TO_NEW)) {
      if (shifts[oldKey] && !shifts[newKey]) {
        shifts[newKey] = shifts[oldKey];
        delete shifts[oldKey];
        migrated = true;
      } else if (shifts[oldKey]) {
        delete shifts[oldKey]; // Remove old key if new key already exists
        migrated = true;
      }
    }
    if (migrated) {
      save(LS_SHIFTS, shifts);
      console.log('✅ Migrated old shift keys (A/B/C/D) to new keys (P/S/M)');
    }
  })();

  // FIX: Declare isSyncing here to avoid ReferenceError in pullAll (TDZ)
  let isSyncing = false;

  // expose ke window menggunakan getters/setters agar script lain dapat membaca dan menulis secara realtime
  function syncGlobals() {
    try {
      Object.defineProperty(window, 'employees', {
        get() { return employees; },
        set(val) { employees = val; },
        configurable: true
      });
      Object.defineProperty(window, 'attendance', {
        get() { return attendance; },
        set(val) { attendance = val; },
        configurable: true
      });
      Object.defineProperty(window, 'shifts', {
        get() { return shifts; },
        set(val) { shifts = val; },
        configurable: true
      });
      Object.defineProperty(window, 'sched', {
        get() { return sched; },
        set(val) { sched = val; },
        configurable: true
      });
    } catch (e) {
      console.warn("Failed to define property on window:", e);
      window.employees = employees;
      window.attendance = attendance;
      window.shifts = shifts;
      window.sched = sched;
    }
  }
  syncGlobals();

  // ===== MOBILE NAV LOGIC =====
  const btnMob = $('.mobile-nav-toggle');
  const sidebar = $('.sidebar');
  const overlay = $('.sidebar-overlay'); // Pastikan elemen ini ada di HTML

  if (btnMob && sidebar) {
    function toggleMenu() {
      sidebar.classList.toggle('active');
      if (overlay) overlay.classList.toggle('active');
    }
    function closeMenu() {
      sidebar.classList.remove('active');
      if (overlay) overlay.classList.remove('active');
    }

    btnMob.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
    if (overlay) overlay.addEventListener('click', closeMenu);

    // Auto-close saat klik menu item (khusus mobile)
    $$('.navlink').forEach(btn => {
      btn.addEventListener('click', () => {
        if (window.innerWidth <= 1024) closeMenu();
      });
    });
  }

  // ===== SUPABASE SYNC =====
  let sb = null;

  function initSupabase() {
    window.initSupabase = initSupabase; // Expose global
    if (sb) return sb; // Already initialized

    // Check prerequisites
    if (!window.supabase) {
      alert('CRITICAL: Library Supabase Gagal Dimuat. Cek koneksi internet Anda atau CDN blocked.');
      console.warn('Supabase JS library not loaded');
      return null;
    }
    if (!window.SA_SUPABASE_URL || window.SA_SUPABASE_URL.includes('ISI_SUPABASE')) {
      alert('CRITICAL: URL Supabase belum disetting di config.local.js');
      console.warn('Supabase URL invalid');
      return null;
    }
    if (!window.SA_SUPABASE_ANON || window.SA_SUPABASE_ANON.includes('ISI_SUPABASE')) {
      alert('CRITICAL: Key Supabase belum disetting di config.local.js');
      console.warn('Supabase Key invalid');
      return null;
    }

    try {
      sb = window.sb || window.supabase.createClient(window.SA_SUPABASE_URL, window.SA_SUPABASE_ANON, { auth: { storage: window.sessionStorage } });
      window.sb = sb; // Expose global
      console.log('✅ Supabase Client Initialized!', sb);
      if (window.subscribeToRealtime) window.subscribeToRealtime();

      // Listener Agnostic untuk Refresh UI (hanya render route yang sedang aktif)
      window.addEventListener('data:synced', () => {
        console.log('🔄 UI Refresh triggered by Sync/Realtime');
        
        // Reload local variables from window scope (updated by db.js)
        if (window.employees) employees = window.employees;
        if (window.attendance) attendance = window.attendance;
        if (window.shifts) shifts = window.shifts;
        if (window.news) news = window.news;
        if (window.sched) sched = window.sched;
        if (window.inventoryData) inventoryData = window.inventoryData;

        const isVisible = (id) => {
          const el = document.getElementById(id);
          return el && !el.classList.contains('hidden');
        };

        if (typeof renderDashboard === 'function' && isVisible('route-dashboard')) {
          renderDashboard();
          if (typeof renderHighlights === 'function') renderHighlights();
        }
        if (typeof renderEmployees === 'function' && isVisible('route-employees')) renderEmployees();
        if (typeof renderAttendance === 'function' && isVisible('route-attendance')) renderAttendance();
        if (typeof renderOvertimeReport === 'function' && isVisible('route-overtime-report')) renderOvertimeReport();
        if (typeof renderLatest === 'function' && isVisible('route-latest')) renderLatest();
        if (typeof renderEduTable === 'function' && isVisible('route-education')) renderEduTable();
        if (isVisible('route-shifts')) {
          if (typeof renderShiftForm === 'function') renderShiftForm();
          if (typeof initMonthlyScheduler === 'function') initMonthlyScheduler();
        }
        if (typeof renderAnalysis === 'function' && isVisible('route-analysis')) renderAnalysis();
        if (typeof renderMusterList === 'function' && isVisible('route-emergency')) renderMusterList();
        if (typeof renderInventory === 'function' && isVisible('route-inventory')) renderInventory();
      });

      return sb;
    } catch (err) {
      alert('Supabase init Exception: ' + err.message);
      console.error('Supabase init failed:', err);
      return null;
    }
  }

  // Attempt init immediately
  if (initSupabase()) {
    console.log('🚀 Auto-Starting Data Sync...');
    // pullAll is called at the bottom of this file after it is fully defined.
  }

  // ...

  async function pushEmployee(e) {
    if (!sb) { alert('Gagal simpan ke Cloud: Supabase belum terkoneksi.'); return false; }
    const { error } = await sb.from('employees').upsert({
      nid: e.nid, name: e.name, title: e.title, company: e.company,
      shift: e.shift, photo: e.photo, status: e.status || 'Aktif', updated_at: new Date().toISOString()
    }, { onConflict: 'nid' });
    if (error) {
      console.error('Push emp error:', error);
      alert('Gagal Push Employee: ' + error.message);
      return false;
    }
    return true;
  }

  async function delEmployee(nid) {
    if (!sb) { alert('Gagal hapus di Cloud: Supabase belum terkoneksi.'); return false; }
    const { error } = await sb.from('employees').delete().eq('nid', nid);
    if (error) {
      console.error('Del employee error:', error);
      alert('Gagal Hapus Karyawan di Cloud: ' + error.message);
      return false;
    }
    return true;
  }

  async function pushAttendance(r) {
    if (!sb) throw new Error('Supabase belum terkoneksi.');
    if (r.status === 'break_out' || r.status === 'break_in') {
      const { error } = await sb.from('breaks').insert({
        ts: r.ts, status: r.status, nid: r.nid, name: r.name,
        company: r.company, created_at: new Date(r.ts).toISOString()
      });
      if (error) {
        console.error('Push break error:', error);
        alert('Gagal simpan Izin ke Cloud: ' + error.message);
        throw error;
      }
    } else {
      const { error } = await sb.from('attendance').insert({
        ts: r.ts, status: r.status, nid: r.nid, name: r.name,
        title: r.title, company: r.company, shift: r.shift,
        note: r.note, late: r.late, ok_shift: r.okShift,
        created_at: new Date(r.ts).toISOString()
      });
      if (error) {
        console.error('Push att error:', error);
        alert('Gagal simpan Absensi ke Cloud: ' + error.message);
        throw error;
      }
    }
  }


  async function pushNews(n) {
    if (!sb) { alert('Gagal simpan News: Cloud belum terkoneksi'); return; }
    const { error } = await sb.from('news').upsert({
      ts: n.ts, title: n.title, body: n.body, link: n.link
    }, { onConflict: 'ts' });
    if (error) {
      console.error('Push news error:', error);
      alert('Gagal Push News: ' + error.message);
    }
  }

  let newsEditingId = null; // Fix: Declare global variable

  async function delNews(ts) {
    if (!sb) return;
    try {
      // Use select to confirm deletion count
      const { error, count } = await sb.from('news').delete({ count: 'exact' }).eq('ts', ts);
      if (error) {
        alert('Gagal Hapus News di Cloud: ' + error.message);
        console.error('Del news error:', error);
      } else if (count === 0) {
        alert('Peringatan: Item berhasil dihapus dari lokal, tapi tidak ditemukan di server (atau akses ditolak). Jika item muncul kembali, periksa "RLS Policy" di Supabase Anda.');
        console.warn('Del news count=0 for ts:', ts);
      } else {
        console.log('✅ News deleted from Cloud:', ts);
      }
    } catch (err) {
      alert('Exception saat hapus news: ' + err.message);
    }
  }

  // The push and del functions (Edu, Inventory, Shifts, Sched) 
  // have been removed from here because they are properly 
  // implemented with offline support in js/db.js.

  // === FITUR BARU: MANUAL BULK SYNC ===
  window.manualSyncAttendance = async function () {
    if (!sb) {
      alert("Koneksi Supabase belum aktif. Pastikan config.local.js benar.");
      return;
    }

    const btn = document.getElementById('btnSyncManual');
    const originalText = btn ? btn.innerHTML : 'Sync Cloud';
    if (btn) {
      btn.innerHTML = '⏳ Mengirim...';
      btn.disabled = true;
    }
    toast("Memulai sinkronisasi manual ke Cloud...");

    try {
      // 1. Sync Employees
      if (employees.length > 0) {
        // Map ke format DB
        const empRows = employees.map(e => ({
          nid: e.nid, name: e.name, title: e.title, company: e.company,
          shift: e.shift, photo: e.photo, status: e.status || 'Aktif', updated_at: new Date().toISOString()
        }));

        const { error: errEmp } = await sb.from('employees').upsert(empRows, { onConflict: 'nid' });
        if (errEmp) throw new Error("Gagal sync Karyawan: " + errEmp.message);
      }

      // 2. Sync Attendance (Prioritaskan yg baru)
      // Kita kirim 500 data terakhir saja agar tidak timeout jika data ribuan
      const attData = attendance.slice().sort((a, b) => b.ts - a.ts).slice(0, 500);

      if (attData.length > 0) {
        const attRows = [];
        const breakRows = [];

        attData.forEach(r => {
          // Pastikan field mandatory ada
          if (!r.ts || !r.nid) return;

          const createdAt = new Date(r.ts).toISOString();

          if (r.status === 'break_out' || r.status === 'break_in') {
            breakRows.push({
              ts: r.ts, status: r.status, nid: r.nid, name: r.name,
              company: r.company, created_at: createdAt
            });
          } else {
            attRows.push({
              ts: r.ts, status: r.status, nid: r.nid, name: r.name,
              title: r.title, company: r.company, shift: r.shift,
              note: r.note, late: !!r.late, ok_shift: !!r.okShift,
              created_at: createdAt
            });
          }
        });

        if (attRows.length > 0) {
          const { error: errAtt } = await sb.from('attendance').upsert(attRows, { onConflict: 'ts' });
          if (errAtt) throw new Error("Gagal sync Absensi: " + errAtt.message);
        }
        if (breakRows.length > 0) {
          const { error: errBreak } = await sb.from('breaks').upsert(breakRows, { onConflict: 'ts' });
          if (errBreak) throw new Error("Gagal sync Breaks: " + errBreak.message);
        }
      }

      toast("✅ Sync Selesai! Data berhasil dikirim ke Cloud.");
      alert("Sukses! Semua data lokal (Karyawan & 500 Absensi terakhir) telah disinkronkan ke Cloud. Silakan cek di HP.");

    } catch (e) {
      console.error(e);
      alert("Terjadi kesalahan saat Sync: " + e.message);
    } finally {
      if (btn) {
        btn.innerHTML = originalText;
        btn.disabled = false;
      }
    }
  };



  async function repairAttendanceStats() {
    let changed = false;
    for (let i = 0; i < attendance.length; i++) {
      const r = attendance[i];
      if (r.status === 'datang') {
        const emp = employees.find(e => e.nid === r.nid);
        const eff = emp ? (effectiveShiftFor(emp, new Date(r.ts)) || emp.shift) : r.shift;
        const calculatedLate = !!calculateLateStatus(emp, r.ts, eff);
        const sWin = eff === 'OFF' ? null : shiftWindow(eff);
        const calculatedOkShift = sWin ? isInWindow(minutesOf(new Date(r.ts)), sWin) : false;

        if (r.late !== calculatedLate || r.okShift !== calculatedOkShift) {
          console.log(`Auto-Repair: Found mismatched status for ${r.name} at ${new Date(r.ts).toLocaleString()}. Fixing: late ${r.late} -> ${calculatedLate}, okShift ${r.okShift} -> ${calculatedOkShift}`);
          r.late = calculatedLate;
          r.okShift = calculatedOkShift;
          if (r.note === 'On-time' && calculatedLate) {
            r.note = 'Terlambat';
          } else if (r.note === 'Terlambat' && !calculatedLate) {
            r.note = 'On-time';
          }
          changed = true;

          // Push asynchronously if online
          if (sb) {
            sb.from('attendance').update({
              late: r.late,
              ok_shift: r.okShift,
              note: r.note
            }).eq('ts', r.ts).then(({ error }) => {
              if (error) console.error('Error repairing record in Supabase:', error);
              else console.log('Successfully repaired record in Supabase:', r.name, r.ts);
            }).catch(err => {
              console.error('Catch repairing record in Supabase:', err);
            });
          }
        }
      }
    }
    if (changed) {
      save(LS_ATT, attendance);
      syncGlobals();
    }
  }
  window.repairAttendanceStats = repairAttendanceStats;


  window.pullAll = async function pullAll() {
    if (isSyncing) { console.warn('⚠️ pullAll ignored: Sync already in progress.'); return; }
    isSyncing = true;

    console.log('CHECKPOINT 4: pullAll Started (Single Instance Locked)');

    if (!sb) {
      console.error('pullAll aborted: No Supabase Client');
      isSyncing = false;
      return;
    }

    // Safety Timeout Wrapper
    const safeBrowse = async (promise, name, ms = 5000) => {
      const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error(`Timeout ${name}`)), ms));
      return Promise.race([promise, timeout]);
    };

    try {
      // Attendance window (3 hari terakhir untuk menangkap shift malam)
      const now = new Date();
      const sodNow = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
      const since = sodNow.getTime() - (3 * 24 * 3600 * 1000);
      const m = monthKey(now);
      const prevDay = new Date(now.getTime() - 24 * 3600 * 1000);
      const prevM = monthKey(prevDay);
      const monthsNeeded = prevM !== m ? [m, prevM] : [m];

      // Paginated helper (atasi batas 1.000 baris Supabase)
      const fetchPaged = async (table, cols, buildFn) => {
        if (typeof window.fetchAllTablePages === 'function') {
          return window.fetchAllTablePages(sb, table, cols, buildFn);
        }
        const PAGE = 1000;
        let out = [], from = 0;
        while (true) {
          let q = sb.from(table).select(cols || '*');
          if (buildFn) q = buildFn(q);
          const { data, error } = await q.range(from, from + PAGE - 1);
          if (error) throw error;
          if (!data || data.length === 0) break;
          out = out.concat(data);
          if (data.length < PAGE || from >= 24000) break;
          from += PAGE;
        }
        return out;
      };

      // Tarik seluruh tabel secara PARALEL + PAGINASI PENUH
      console.log('>> pullAll: Fetching all tables in parallel (paginated)...');
      const [
        empRes, attRes, brkRes, newsRes, eduRes, invRes, shRes, scRes
      ] = await Promise.allSettled([
        safeBrowse(fetchPaged('employees', 'nid, name, title, company, shift, photo, status', q => q.order('nid', { ascending: true })), 'Employees', 15000),
        fetchPaged('attendance', '*', q => q.gte('ts', since).order('ts', { ascending: true })),
        fetchPaged('breaks', '*', q => q.gte('ts', since).order('ts', { ascending: true })),
        sb.from('news').select('*').order('ts', { ascending: false }),
        sb.from('education').select('*').order('ts', { ascending: false }),
        fetchPaged('inventory', '*', q => q.order('time_in', { ascending: false })),
        sb.from('shifts').select('*'),
        sb.from('shift_monthly').select('*').in('month', monthsNeeded)
      ]);

      // Employees
      const emps = empRes.status === 'fulfilled' ? empRes.value : null;
      if (empRes.status === 'rejected') console.error('Error Employees:', empRes.reason);
      console.log('>> pullAll: Employees Done. Count:', emps?.length);

      if (Array.isArray(emps) && emps.length > 0) {
        employees = emps.map(x => ({
          nid: x.nid, name: x.name, title: x.title, company: x.company,
          shift: x.shift,
          photo: x.photo || '',
          status: x.status || 'Aktif'
        }));
        save(LS_EMP, employees);
      }

      // Attendance & Breaks
      const atts = attRes.status === 'fulfilled' ? attRes.value : null;
      if (attRes.status === 'rejected') console.error('Error Attendance:', attRes.reason);

      const brks = brkRes.status === 'fulfilled' ? brkRes.value : null;
      if (brkRes.status === 'rejected') console.error('Error Breaks:', brkRes.reason);

      console.log('>> pullAll: Attendance/Breaks Done. Att:', atts?.length, 'Brk:', brks?.length);

      // Helper: Ensure we parse timestamp as UTC
      const parseSbTs = (v) => {
        if (typeof v === 'number') return v;
        if (typeof v === 'string') {
          if (/^\d+$/.test(v)) return parseInt(v, 10);
          if (v.includes('T') && !v.endsWith('Z') && !v.includes('+')) return new Date(v + 'Z').getTime();
          return new Date(v).getTime();
        }
        return Date.now();
      };

      // --- ATTENDANCE MERGE STRATEGY ---
      if (atts || brks) {
        const old = attendance.filter(a => Number(a.ts) < since);

        let newAtts = [];
        if (atts) {
          newAtts = atts.map(x => ({
            ts: parseSbTs(x.ts),
            status: x.status, nid: x.nid, name: x.name,
            title: x.title, company: x.company, shift: x.shift,
            note: x.note, late: x.late, okShift: x.ok_shift
          }));
        }

        let newBreaks = [];
        if (brks) {
          newBreaks = brks.map(x => ({
            ts: parseSbTs(x.ts),
            status: x.status, nid: x.nid, name: x.name,
            title: '', company: x.company, shift: '',
            note: (x.status === 'break_out' ? 'Izin Keluar / Istirahat' : 'Kembali Masuk'),
            late: false, okShift: true
          }));
        }

        const serverKeySet = new Set([...newAtts, ...newBreaks].map(r => `${r.nid}_${r.ts}`));
        const filteredOld = old.filter(r => !serverKeySet.has(`${r.nid}_${r.ts}`));

        attendance = [...filteredOld, ...newAtts, ...newBreaks].sort((a, b) => a.ts - b.ts);
        save(LS_ATT, attendance);
      }

      // News (Server sebagai sumber kebenaran; hanya push item lokal yg berflag pending_sync)
      const nws = newsRes.status === 'fulfilled' ? newsRes.value?.data : null;
      if (nws) {
        const serverMap = new Map(nws.map(x => [Number(x.ts), x]));
        const localMap = new Map((news || []).map(x => [Number(x.ts), x]));

        nws.forEach(x => {
          localMap.set(Number(x.ts), { ts: Number(x.ts), title: x.title, body: x.body, link: x.link });
        });

        for (const [ts, val] of localMap.entries()) {
          if (!serverMap.has(Number(ts))) {
            if (val.pending_sync) {
              await pushNews(val);
            } else {
              localMap.delete(ts);
            }
          }
        }

        news = Array.from(localMap.values()).sort((a, b) => b.ts - a.ts);
        save(LS_NEWS, news);
      }

      // Education
      const edus = eduRes.status === 'fulfilled' ? eduRes.value?.data : null;
      if (edus) {
        const eduList = edus.map(x => ({ id: x.id, ts: x.ts, title: x.title, body: x.body, img: x.img }));
        saveEdu(eduList);
      }

      // Inventory (Server sebagai sumber kebenaran — cegah re-upload data yg sudah dihapus)
      const invs = invRes.status === 'fulfilled' ? invRes.value : null;
      if (Array.isArray(invs)) {
        const serverMap = new Map(invs.map(x => [x.id, x]));
        const localMap = new Map();

        invs.forEach(x => {
          localMap.set(x.id, {
            id: x.id, carrier: x.carrier, company: x.company, item: x.item,
            dest: x.dest, officer: x.officer, type: x.type,
            timeIn: x.time_in, timeOut: x.time_out,
            photos: x.photos || []
          });
        });

        // Hanya kirim item lokal jika benar-benar pending_sync
        for (const val of (inventoryData || [])) {
          if (val && val.id && !serverMap.has(val.id) && val.pending_sync) {
            await pushInventory(val);
            localMap.set(val.id, val);
          }
        }

        inventoryData = Array.from(localMap.values()).sort((a, b) => new Date(b.timeIn || 0) - new Date(a.timeIn || 0));
        saveInventory();
      }

      // Shifts
      const shRows = shRes.status === 'fulfilled' ? shRes.value?.data : null;
      const shErr = shRes.status === 'fulfilled' ? shRes.value?.error : shRes.reason;
      if (shErr) {
        console.error('Error fetching shifts:', shErr);
      } else if (shRows && shRows.length > 0) {
        const newShifts = { ...shifts };
        const DB_KEY_MIGRATE = { A: 'P', B: 'S', C: 'M', D: 'P' };
        shRows.forEach(row => {
          const migratedKey = DB_KEY_MIGRATE[row.code] || row.code;
          newShifts[migratedKey] = { start: row.start_time, end: row.end_time };
        });
        ['A', 'B', 'C', 'D'].forEach(k => delete newShifts[k]);
        shifts = newShifts;
        save(LS_SHIFTS, shifts);
        console.log('✅ Shifts loaded from DB:', Object.keys(shifts));
      } else {
        console.warn('No shifts found in DB, using defaults.');
      }

      // Schedule (bulan berjalan + bulan sebelumnya saat tanggal 1)
      const scRows = scRes.status === 'fulfilled' ? scRes.value?.data : null;
      if (Array.isArray(scRows) && scRows.length > 0) {
        scRows.forEach(sc => {
          if (sc && sc.month && sc.data) sched[sc.month] = sc.data;
        });
        save(LS_SCHED, sched);
      }

      syncGlobals();
      // UI refresh dilakukan satu kali lewat event 'data:synced' di blok finally (anti double-render)

    } catch (err) {
      console.error('CRITICAL SYNC ERROR:', err.message);
      // alert('Gagal mengambil data dari Server: ' + err.message + '. Aplikasi berjalan offline.');
    } finally {
      isSyncing = false;
      console.log('Sync Lock Released.');
      window.dispatchEvent(new Event('data:synced'));

      // Explicitly remove loader if exists
      const loader = document.getElementById('loadingOverlay') || document.getElementById('loader');
      if (loader) loader.style.display = 'none';
    }
  }

  function setTextAndBump(sel, val) {
    const el = $(sel); if (!el) return;
    const newStr = String(val);
    if (el.textContent !== newStr) {
      el.textContent = newStr;
      const target = el.classList.contains('stat-value') ? el : (el.closest('.card')?.querySelector('.stat-value') || el);
      target.classList.add('changed');
      setTimeout(() => target.classList.remove('changed'), 700);
    } else el.textContent = newStr;
  }

  // Router
  window.appRoute = function (route) {
    // Enforce role permission check
    if (!window.isRouteAllowed(route)) {
      const role = window.getUserRole();
      const allowed = ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS['admin'];
      const fallback = allowed.find(r => r !== 'scan') || 'dashboard';
      console.warn(`Denied route "${route}" for role "${role}". Redirecting to fallback: "${fallback}"`);
      window.appRoute(fallback);
      return;
    }

    // Satu-satunya tampilan Scan Barcode: arahkan langsung ke scan.html (tanpa menyimpan 'scan' di SA_CURRENT_ROUTE)
    if (route === 'scan') {
      window.location.href = 'scan.html';
      return;
    }

    // 1. Update Sidebar Active
    $$('.navlink').forEach(b => b.classList.toggle('active', b.dataset.route === route));

    // 2. Update Mobile Bottom Nav Active
    const mobItems = $$('.mb-item');
    if (mobItems.length) {
      mobItems.forEach(b => b.classList.remove('active'));
      const target = [...mobItems].find(b => b.dataset.route === route);
      if (target) target.classList.add('active');
    }

    // 3. Persist
    localStorage.setItem('SA_CURRENT_ROUTE', route);

    // 4. Show/Hide Sections (Instant visual transition)
    $$('.route').forEach(s => {
      s.classList.add('hidden');
      s.classList.remove('fade-in-active');
    });
    const section = $('#route-' + route);
    if (section) {
      section.classList.remove('hidden');
      // Trigger reflow to ensure CSS animation plays smoothly
      void section.offsetWidth;
      section.classList.add('fade-in-active');
    }

    // 5. Trigger Initializers (Deferred to eliminate jank/lag)
    requestAnimationFrame(() => {
      setTimeout(() => {
        // Safety check: abort if the user has navigated away from this route during the delay
        if (localStorage.getItem('SA_CURRENT_ROUTE') !== route) return;

        if (route === 'dashboard') { renderDashboard(); window.scrollTo(0, 0); }
        if (route === 'employees') renderEmployees();
        if (route === 'attendance') renderAttendance();
        if (route === 'overtime-report') {
          if (window.renderOvertimeReport) window.renderOvertimeReport();
        }
        if (route === 'scan') { renderScanPage(); $('#scanInput')?.focus(); }
        if (route === 'latest') renderLatest();
        if (route === 'education') renderEduTable();
        if (route === 'shifts') { renderShiftForm(); initMonthlyScheduler(); }
        if (route === 'inventory') renderInventory();
        if (route === 'analysis') renderAnalysisPage();
        if (route === 'general-report') {
          if (window.renderGeneralReport) window.renderGeneralReport();
        }
        if (route === 'emergency') {
          if (window.renderMusterList) window.renderMusterList();
        }
      }, 0);
    });
  };

  // Bind existing sidebar links
  $$('.navlink').forEach(btn => btn.addEventListener('click', () => {
    if (btn.dataset.route) {
      window.appRoute(btn.dataset.route);
    }
  }));

  // NEW: Restore Last Route (Page Persistence) & Enforce RBAC
  setTimeout(() => {
    // Check if query param route is present
    const urlParams = new URLSearchParams(window.location.search);
    const urlRoute = urlParams.get('route');
    if (urlRoute) {
      localStorage.setItem('SA_CURRENT_ROUTE', urlRoute);
      // Clean query parameter from URL bar without reloading
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    const lastRoute = localStorage.getItem('SA_CURRENT_ROUTE');
    const role = window.getUserRole();
    const allowed = ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS['admin'];
    
    // Enforce initial RBAC rendering
    window.initRBAC();

    let targetRoute = lastRoute;
    // Pastikan sisa cache lama 'scan' tidak mengarahkan balik ke scan.html saat kembali ke menu utama
    if (!targetRoute || targetRoute === 'scan' || !allowed.includes(targetRoute)) {
      targetRoute = allowed.find(r => r !== 'scan') || 'dashboard';
    }

    // Force Dashboard on Mobile (User Request) if allowed, otherwise first allowed non-scan route
    if (window.innerWidth <= 768) {
      if (allowed.includes('dashboard')) {
        window.appRoute('dashboard');
      } else {
        window.appRoute(allowed.find(r => r !== 'scan') || 'dashboard');
      }
    }
    // Otherwise restore last session
    else {
      window.appRoute(targetRoute);
    }
  }, 50); // Small delay to ensure DOM fully ready

  // Clock
  function tick() {
    if (document.hidden) return;
    const d = new Date();
    const t = fmtTs(d.getTime()).split(' ')[1];
    $('#liveClock') && ($('#liveClock').textContent = t);
    $('#clockDisplay') && ($('#clockDisplay').textContent = t);
    $('#liveClockScan') && ($('#liveClockScan').textContent = t);

    const dashDateEl = document.getElementById('dashDateDisplay');
    if (dashDateEl) {
      dashDateEl.textContent = d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
    }

    // Mobile clock update
    const timeStr = d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/\./g, ':');
    const dateStr = d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const elClock = document.getElementById('mobClock');
    const elDate = document.getElementById('mobDate');
    if (elClock) elClock.textContent = timeStr;
    if (elDate) elDate.textContent = dateStr;
  }
  setInterval(tick, 1000); tick();

  // === Shift & Group helpers ===
  // SHIFT_KEYS = kode shift (jam kerja)
  const SHIFT_KEYS = ['P', 'S', 'M', 'DAYTIME'];
  // GROUP_KEYS = kode grup (rotasi karyawan)
  const GROUP_KEYS = ['A', 'B', 'C', 'D', 'DAYTIME'];
  // Label untuk tampilan UI
  const SHIFT_LABEL = { P: 'Pagi', S: 'Sore', M: 'Malam', DAYTIME: 'Daytime', OFF: 'Libur', L: 'Libur' };
  const GROUP_LABEL = { A: 'Grup A', B: 'Grup B', C: 'Grup C', D: 'Grup D', DAYTIME: 'Grup Daytime' };
  // Backward compat: CODE_TO_LABEL maps group→shift label (for old data/display)
  const CODE_TO_LABEL = { A: 'Grup A', B: 'Grup B', C: 'Grup C', D: 'Grup D', DAYTIME: 'Grup Daytime', OFF: 'Libur' };
  // Normalize scheduler cell values to shift codes
  const NORMALIZE_SHIFT = {
    'p': 'P', 'pagi': 'P', 'shift pagi': 'P',
    's': 'S', 'sore': 'S', 'shift sore': 'S',
    'm': 'M', 'malam': 'M', 'shift malam': 'M',
    'day': 'DAYTIME', 'daytime': 'DAYTIME', 'siang': 'DAYTIME',
    'off': 'OFF', 'l': 'OFF', 'libur': 'OFF'
  };
  // Normalize group input values
  const NORMALIZE_GROUP = {
    'a': 'A', 'group a': 'A', 'grup a': 'A',
    'b': 'B', 'group b': 'B', 'grup b': 'B',
    'c': 'C', 'group c': 'C', 'grup c': 'C',
    'd': 'D', 'group d': 'D', 'grup d': 'D',
    'daytime': 'DAYTIME', 'day': 'DAYTIME', 'group daytime': 'DAYTIME', 'grup daytime': 'DAYTIME'
  };
  // BACKCOMPAT: keep LABEL_TO_CODE for old references but redirect to NORMALIZE_SHIFT
  const LABEL_TO_CODE = NORMALIZE_SHIFT;
  function normalizeTime(s) {
    s = String(s || '').trim(); if (!s) return '';
    s = s.replace(/[.,\-h ]/g, ':');
    if (/^\d{3,4}$/.test(s)) { const t = s.length === 3 ? `0${s}` : s; return `${t.slice(0, 2)}:${t.slice(2)}`; }
    const m = s.match(/^(\d{1,2})(?::(\d{1,2}))?$/); if (!m) return s;
    const H = Math.min(24, parseInt(m[1] || '0', 10)), M = Math.min(59, parseInt(m[2] || '0', 10));
    return `${pad(H)}:${pad(M)}`;
  }
  // Fix: Use local time for month key
  const monthKey = d => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
  };

  function effectiveShiftFor(emp, date) {
    if (!emp || !emp.shift) return null;
    if (typeof date === 'number' || typeof date === 'string') {
      date = new Date(date);
    }
    if (!(date instanceof Date) || isNaN(date.getTime())) {
      date = new Date();
    }

    // 1. Normalize Group Name (emp.shift stores the GROUP code)
    let group = emp.shift;
    const groupAlias = NORMALIZE_GROUP[group.toLowerCase()];
    if (groupAlias) group = groupAlias;

    // 2. Check Monthly Schedule (Jadwal Bulanan)
    // Schedule: sched[monthKey][groupCode][day] = Shift Code (P/S/M/DAYTIME/L)
    const id = monthKey(date), day = date.getDate();
    const dailyCode = sched[id]?.[group]?.[day];

    if (dailyCode) {
      if (dailyCode === 'L' || dailyCode === 'OFF' || dailyCode.toLowerCase() === 'libur') return 'OFF';
      // Normalize cell value to standard shift code (P/S/M/DAYTIME)
      const normalized = NORMALIZE_SHIFT[dailyCode.toLowerCase()];
      const shiftCode = normalized || dailyCode.toUpperCase();
      // Verify it's a valid shift code
      if (shifts[shiftCode]) return shiftCode;
      // If it's an invalid code (e.g. 'A' in Excel), fall through to the default group shift
    }

    // 3. Fallback: No schedule entry → default mapping by Group
    const DEFAULT_GROUP_SHIFT = { A: 'P', B: 'S', C: 'M', D: 'P', DAYTIME: 'DAYTIME' };
    const defaultShift = DEFAULT_GROUP_SHIFT[group];
    if (defaultShift && shifts[defaultShift]) return defaultShift;

    return 'OFF';
  }
  window.effectiveShiftFor = effectiveShiftFor;


  // Helper utils
  function scheduleDateFor(code, dt) {
    const win = shiftWindow(code); if (!win) return dt;
    if (win.end > win.start) return dt;
    const m = minutesOf(dt);
    if (m < win.end) { const y = new Date(dt); y.setDate(dt.getDate() - 1); return y; }
    return dt;
  }

  function toDateFromHM(baseDate, hm) {
    const [h, m] = hm.split(':').map(Number);
    const d = new Date(baseDate); d.setHours(h, m, 0, 0);
    return d;
  }

  function minutesOf(dt) { return dt.getHours() * 60 + dt.getMinutes(); }
  function shiftWindow(code) {
    const s = shifts[code]; if (!s) return null;
    const [h1, m1] = s.start.split(':').map(Number);
    const [h2, m2] = s.end.split(':').map(Number);
    return { start: h1 * 60 + m1, end: h2 * 60 + m2, code };
  }
  function isInWindow(m, win) {
    if (win.end > win.start) return m >= win.start && m < win.end;
    return m >= win.start || m < win.end;
  }

  function groupsScheduled(shiftCode, dateFor) {
    const out = [];
    // Standardize: Use effectiveShiftFor to determine if a Group is assigned to this ShiftCode
    // We create a "Mock Employee" representing the Group
    GROUP_KEYS.forEach(g => {
      // Mock employee with just the shift(group) property
      const mockEmp = { shift: g };
      // Get effective shift for this group on the specific date
      const eff = effectiveShiftFor(mockEmp, dateFor);

      // If result matches the requested shiftCode, add group to list
      if (eff === shiftCode) out.push(g);
    });
    return out;
  }

  function activeShiftsNow() {
    const n = new Date(); const m = minutesOf(n); const arr = [];
    // Iterate over SHIFT codes (P, S, M, DAYTIME), not Group codes
    SHIFT_KEYS.forEach(code => {
      const win = shiftWindow(code); if (!win) return;
      if (isInWindow(m, win)) { const df = scheduleDateFor(code, n); const gs = groupsScheduled(code, df); if (gs.length) arr.push({ code, groups: gs, win }); }
    });
    return arr;
  }
  function renderCurrentShiftPanel() {
    const hosts = [document.getElementById('activeShiftsContainer'), document.getElementById('activeShiftsScan')];
    const rows = activeShiftsNow();
    const emptyMsg = `<div class="dash-shift-empty">Tidak ada shift terjadwal berjalan saat ini.</div>`;

    const CODE_FULL = {
      P: 'Shift Pagi',
      S: 'Shift Sore',
      M: 'Shift Malam',
      DAYTIME: 'Shift Daytime'
    };

    const content = rows.length === 0 ? emptyMsg : rows.map(r => {
      const time = `${shifts[r.code].start}–${shifts[r.code].end}`;
      const chips = r.groups.map(g => `<span class="dash-grp-pill">${g === 'DAYTIME' ? 'Daytime' : 'Grup ' + g}</span>`).join('');
      return `
      <div class="dash-shift-tile" data-shift="${r.code}">
        <div class="dash-shift-top">
          <span class="dash-shift-name">${CODE_FULL[r.code] || r.code}</span>
          <span class="dash-shift-time">${time}</span>
        </div>
        <div class="dash-shift-groups">${chips}</div>
      </div>`;
    }).join('');

    hosts.forEach(h => { if (h) h.innerHTML = content; });
  }

  // =========================================================================
  // SINGLE SOURCE OF TRUTH: DASHBOARD LIVE STATS (DESKTOP, MOBILE & MODALS)
  // =========================================================================
  let _dash24hFetched = false;

  function isEmpInactive(emp) {
    const s = String(emp?.status || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
    return s === 'nonaktif' || s === 'inactive';
  }
  window.isEmpInactive = isEmpInactive;

  function computeDashboardLiveStats() {
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const maxValidTs = nowMs + (5 * 60 * 1000);
    const rollingStart = nowMs - (24 * 60 * 60 * 1000);
    const sod = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), 0, 0, 0, 0).getTime();

    const allEmps = Array.isArray(employees) ? employees : [];
    const activeEmps = allEmps.filter(e => !isEmpInactive(e));
    const empByNid = new Map();
    allEmps.forEach(e => {
      if (e && e.nid) empByNid.set(String(e.nid).trim(), e);
    });

    const rawAtt = Array.isArray(attendance) ? attendance : [];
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

    // 1. Active On-Site (Rolling 24h chronological state machine — matches Emergency Muster 100%!)
    last24.sort((a, b) => a.ts - b.ts);
    const stateByNid = new Map();
    last24.forEach(r => {
      if (!r.nid) return;
      if (!['datang', 'late', 'pulang', 'break_out', 'break_in'].includes(r.status)) return;
      let st = stateByNid.get(r.nid);
      if (!st) { st = { status: null, rec: null, sessionStartTs: null }; stateByNid.set(r.nid, st); }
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
    stateByNid.forEach((st, nid) => {
      const emp = empByNid.get(nid);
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
      const emp = empByNid.get(nid);
      let isLate = false;
      if (emp) {
        let eff = effectiveShiftFor(emp, new Date(rec.ts));
        if (eff === 'OFF' && new Date(rec.ts).getHours() < 7) {
          const prevDay = new Date(rec.ts - 24 * 3600 * 1000);
          const prevEff = effectiveShiftFor(emp, prevDay);
          if (prevEff === 'M') eff = 'M';
        }
        isLate = (eff && eff !== 'OFF') ? !!calculateLateStatus(emp, rec.ts, eff) : false;
      } else {
        isLate = !!rec.late || rec.status === 'late';
      }

      const enriched = {
        ...rec,
        name: emp?.name || rec.name || nid,
        title: emp?.title || rec.title || '-',
        company: String(emp?.company || rec.company || 'Lainnya').trim() || 'Lainnya',
        late: isLate
      };
      if (isLate) lateList.push(enriched);
      else ontimeList.push(enriched);
    });

    ontimeList.sort((a, b) => b.ts - a.ts);
    lateList.sort((a, b) => b.ts - a.ts);

    const in24h = last24.filter(a => a.status === 'datang' || a.status === 'late').length;
    const out24h = last24.filter(a => a.status === 'pulang').length;

    return {
      nowMs,
      sod,
      activeEmps,
      empByNid,
      last24,
      todayValid,
      activeSiteList,
      onBreakList,
      ontimeList,
      lateList,
      in24h,
      out24h
    };
  }
  window.computeDashboardLiveStats = computeDashboardLiveStats;

  // Refactored Overtime Logic: "Daytime" Only + Today's Total (Active + Finished)
  const OT_THRESHOLD_MINUTES = 1;

  function getOvertimeData(forceActiveOnly = false) {
    const t = now();
    const sod = new Date(t.getFullYear(), t.getMonth(), t.getDate(), 0, 0, 0, 0).getTime();
    const todays = attendance
      .filter(a => a && !a.isGhost && Number(a.ts) >= sod)
      .map(a => ({ ...a, ts: Number(a.ts) }))
      .sort((a, b) => a.ts - b.ts);

    const results = [];
    const s = shifts['DAYTIME'];
    if (!s || !s.end) return results;

    const [sh, sm] = String(s.start || '07:30').split(':').map(Number);
    const [eh, em] = String(s.end).split(':').map(Number);
    const sEnd = new Date(t.getFullYear(), t.getMonth(), t.getDate(), eh === 24 ? 0 : eh, em || 0, 0, 0);
    if (eh === 24 || (eh === 0 && (em || 0) === 0) || (eh * 60 + (em || 0)) <= (sh * 60 + (sm || 0))) {
      sEnd.setDate(sEnd.getDate() + 1);
    }
    const sEndMs = sEnd.getTime();

    employees.forEach(e => {
      if (String(e.status || '').trim().toLowerCase() === 'non-aktif') return;
      const gRaw = String(e.shift || '').trim().toUpperCase();
      let isDaytime = gRaw === 'DAYTIME' || gRaw.includes('DAY') || gRaw === 'NON-SHIFT' || gRaw === 'REGULER';
      const effCode = effectiveShiftFor(e, t);
      if (effCode && effCode !== 'OFF' && effCode !== 'DAYTIME') isDaytime = false;
      if (!isDaytime) return;

      const empLogs = todays.filter(a => String(a.nid || '').trim() === String(e.nid || '').trim());
      const came = empLogs.find(a => a.status === 'datang' || a.status === 'late');
      if (!came) return;

      // Pick LATEST pulang strictly after earliest datang
      const pulangAfter = empLogs.filter(a => a.status === 'pulang' && a.ts > came.ts);
      const left = pulangAfter.length > 0 ? pulangAfter[pulangAfter.length - 1] : null;

      const isStillHere = !left;
      let otDurationMs = 0;
      if (isStillHere) {
        if (t.getTime() > sEndMs) otDurationMs = t.getTime() - sEndMs;
      } else if (left.ts > sEndMs) {
        otDurationMs = left.ts - sEndMs;
      }

      const otMins = Math.floor(otDurationMs / 60000);
      if (otMins >= OT_THRESHOLD_MINUTES && otMins <= 720) {
        const h = Math.floor(otMins / 60);
        const m = otMins % 60;
        results.push({
          nid: e.nid,
          name: e.name,
          title: e.title || '-',
          company: e.company || '-',
          status: isStillHere ? 'Aktif' : 'Pulang',
          shiftEnd: s.end,
          actualOut: isStillHere ? '-' : `${pad(new Date(left.ts).getHours())}:${pad(new Date(left.ts).getMinutes())}`,
          timeInStr: `${pad(new Date(came.ts).getHours())}:${pad(new Date(came.ts).getMinutes())}`,
          durationMs: otDurationMs,
          durationMins: otMins,
          desc: h > 0 ? (m > 0 ? `${h}j ${m}m` : `${h}j`) : `${m}m`,
          isLive: isStillHere
        });
      }
    });

    return results.sort((a, b) => b.durationMins - a.durationMins);
  }
  window.getOvertimeData = getOvertimeData;

  function renderOvertimePanel() {
    const targets = [
      { host: document.getElementById('overtimePanelScan'), count: document.getElementById('overtimeCount') },
      { host: document.getElementById('overtimePanelDash_Fixed'), count: document.getElementById('overtimeCountDash_Fixed') }
    ];

    const list = getOvertimeData();
    const countVal = list.length;

    targets.forEach(({ host, count }) => {
      if (!host || !count) return;
      if (countVal > 0) {
        // SHOW
        host.style.display = 'flex';
        host.style.setProperty('display', 'flex', 'important');
        host.classList.remove('hidden'); // Ensure no hidden class
        count.textContent = countVal;
        host.title = `Klik untuk melihat ${countVal} karyawan lembur (Daytime)`;
      } else {
        // HIDE
        host.style.display = 'none';
        host.style.setProperty('display', 'none', 'important');
        host.classList.add('hidden'); // Add helper class if exists

        // DEBUG: Nuclear Hide confirmation
        if (host.id.includes('_Fixed') && host.offsetParent !== null) {
          host.setAttribute('style', 'display:none !important; visibility:hidden !important; opacity:0 !important;');
        }
      }
    });
  }

  // New Modal UI for Overtime
  window.showOvertimeList = function () {
    const list = getOvertimeData();
    if (list.length === 0) {
      toast('Tidak ada data lembur untuk Shift Daytime hari ini.');
      return;
    }

    // Reuse existing modal structure if possible or create a dedicated one dynamically
    let modal = document.getElementById('modalOvertime');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'modalOvertime';
      modal.className = 'modal-overlay'; // Use existing class if available
      // If no generic modal class, style inline
      modal.style.position = 'fixed';
      modal.style.top = '0'; modal.style.left = '0'; modal.style.width = '100%'; modal.style.height = '100%';
      modal.style.background = 'rgba(0,0,0,0.5)'; modal.style.zIndex = '10000';
      modal.style.display = 'none';
      modal.style.justifyContent = 'center'; modal.style.alignItems = 'center';

      modal.innerHTML = `
         <div class="modal-content" style="background:var(--surface,#fff); padding:20px; border-radius:16px; width:90%; max-width:500px; max-height:80vh; overflow-y:auto; box-shadow:var(--shadow-lg);">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:16px">
               <h3 style="margin:0; color:var(--text)">📋 Lembur Hari Ini (Daytime)</h3>
               <button onclick="document.getElementById('modalOvertime').style.display='none'" style="background:none; border:none; font-size:1.5rem; cursor:pointer">&times;</button>
            </div>
            <div id="modalOvertimeBody"></div>
            <div style="margin-top:20px; text-align:right">
               <button onclick="document.getElementById('modalOvertime').style.display='none'" class="btn-primary" style="padding:8px 16px; border-radius:8px">Tutup</button>
            </div>
         </div>
       `;
      document.body.appendChild(modal);
    }

    // Populate Data
    const tbody = list.map((item, i) => `
       <div style="display:flex; justify-content:space-between; align-items:center; padding:10px 0; border-bottom:1px solid var(--line,#eee)">
          <div>
             <div style="font-weight:600; color:var(--text)">${i + 1}. ${item.name}</div>
             <div style="font-size:0.85rem; color:var(--text-muted)">
                ${item.isLive ? '<span style="color:var(--success); font-weight:bold">Sedang Lembur</span>' : `Pulang: ${item.actualOut}`} 
             </div>
          </div>
          <div style="text-align:right">
             <div style="font-weight:bold; color:var(--primary-600)">+${item.desc}</div>
             <div style="font-size:0.8rem; color:var(--text-muted)">Batas: ${item.shiftEnd}</div>
          </div>
       </div>
    `).join('');

    document.getElementById('modalOvertimeBody').innerHTML = tbody;

    // Show
    modal.style.display = 'flex';

    // Close on click outside
    modal.onclick = (e) => {
      if (e.target === modal) modal.style.display = 'none';
    };
  };

  window.showStatDetail = function (type) {
    const stats = computeDashboardLiveStats();
    const sod = stats.sod;
    let list = [], title = '';

    if (type === 'active_site') {
      title = 'Personil Aktif Di Lokasi (Live)';
      list = stats.activeSiteList;
    } else if (type === 'ontime') {
      title = 'Karyawan Tepat Waktu (Hari Ini)';
      list = stats.ontimeList;
    } else if (type === 'late') {
      title = 'Karyawan Terlambat (Hari Ini)';
      list = stats.lateList;
    }

    if (list.length === 0) {
      toast('Tidak ada data untuk kategori ini.');
      return;
    }

    // Modal Display Logic
    const modal = document.getElementById('activePersonnelModal');
    if (modal) {
      // Update Title
      const h3 = modal.querySelector('h3');
      if (h3) {
        h3.innerHTML = `${esc(title)} <button onclick="document.getElementById('activePersonnelModal').close()" style="background:none; border:none; font-size:1.2rem; cursor:pointer;">&times;</button>`;
      }

      // Generate List HTML
      const html = list.map((r, i) => {
        let name = r.name;
        if (!name) {
          const emp = employees.find(e => e.nid === r.nid);
          name = emp ? emp.name : r.nid;
        }
        const d = new Date(r.ts);
        const timeStr = d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
        
        const isYesterday = r.ts < sod;
        const alertLabel = isYesterday ? ` <span style="font-size: 0.7rem; background: #ef4444; color: white; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: bold; vertical-align: middle;">⚠️ MASUK KEMARIN</span>` : '';
        const nameColor = isYesterday ? 'color: #64748b;' : 'color: #1e293b;'; // slightly faded for yesterday

        return `
            <div style="padding: 10px; border-bottom: 1px solid #f1f5f9; display: flex; align-items: center; justify-content: space-between;">
              <div>
                <div style="font-weight: 600; ${nameColor}">${i + 1}. ${esc(name)}${alertLabel}</div>
                <div style="font-size: 0.85rem; color: ${isYesterday ? '#ef4444' : '#64748b'}; font-weight: ${isYesterday ? '500' : 'normal'};">${esc(r.company || '—')} • ${esc(r.title || '—')}</div>
              </div>
              <div style="text-align: right;">
                 <span class="badge ${r.late ? 'danger' : (r.status === 'datang' ? 'success' : 'light')}" style="font-size: 0.75rem;">${r.status === 'datang' ? 'MASUK' : r.status.toUpperCase()}</span>
                 <div style="font-size: 0.8rem; font-weight: 500; margin-top: 4px; color: ${isYesterday ? '#ef4444' : '#334155'};">${timeStr}</div>
              </div>
            </div>
           `;
      }).join('');

      document.getElementById('activePersonnelList').innerHTML = html;
      modal.showModal();

    } else {
      // Fallback to Alert if modal missing
      const lines = list.map((r, i) => {
        let name = r.name || r.nid;
        const timeStr = new Date(r.ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
        return `${i + 1}. ${name} (${r.status.toUpperCase()} - ${timeStr})`;
      });
      alert(title + "\n\n" + lines.join('\n'));
    }
  };

  // Helper for collapsible sections (fixing inline script lint errors)
  window.toggleCollapse = function (headerElement, storageKey) {
    const content = headerElement.nextElementSibling;
    if (!content) return;
    content.classList.toggle('hidden');
    const isHidden = content.classList.contains('hidden');
    const arrow = headerElement.querySelector('.arrow');
    if (arrow) arrow.textContent = isHidden ? '▶' : '▼';
    if (storageKey) localStorage.setItem(storageKey, isHidden ? '1' : '0');
  };

  // Start Loops (pause when tab hidden or off-dashboard)
  function runLoops() {
    if (document.hidden) return;
    const dash = document.getElementById('route-dashboard');
    if (dash && dash.classList.contains('hidden')) return;
    renderCurrentShiftPanel();
    renderOvertimePanel();
  }
  runLoops();
  setInterval(runLoops, 30000);

  // News widgets
  // News Carousel variables
  window.newsCarouselIntervals = {};

  function renderNewsWidgets() {
    ['#newsGridDash', '#newsGridScan'].forEach(sel => {
      const host = $(sel); if (!host) return; 
      
      // Clear previous interval for this host if exists
      if (window.newsCarouselIntervals[sel]) {
          clearInterval(window.newsCarouselIntervals[sel]);
      }
      
      host.innerHTML = '';
      
      const arr = [...news].sort((a, b) => b.ts - a.ts);
      if (arr.length === 0) { 
          const d = document.createElement('div'); 
          d.style.color = '#64748b'; 
          d.textContent = 'Belum ada informasi.'; 
          host.appendChild(d); 
          return; 
      }

      // Add a container for the carousel
      const container = document.createElement('div');
      container.className = 'news-carousel-container';
      host.appendChild(container);

      // Create slides
      const slides = [];
      arr.forEach((n, idx) => {
        const card = document.createElement('div'); 
        card.className = 'news-card news-card-slide' + (idx === 0 ? ' active' : '');
        card.setAttribute('data-hover-card', '');
        card.setAttribute('data-tooltip', 'Klik ikon pensil untuk mengedit info ini.');
        
        card.innerHTML = `<div class="title">${esc(n.title)}</div><div class="meta">${fmtTs(n.ts)}</div>
                        <div class="body">${esc(n.body || '').replace(/\n/g, '<br>')}${n.link ? ` • <a href="${esc(n.link)}" target="_blank" rel="noopener">Link</a>` : ''}</div>`;
        
        container.appendChild(card);
        slides.push(card);
      });

      // If more than 1 news, start carousel loop
      if (slides.length > 1) {
          let currentIndex = 0;
          let isPaused = false;

          // Pause on hover
          container.addEventListener('mouseenter', () => isPaused = true);
          container.addEventListener('mouseleave', () => isPaused = false);
          container.addEventListener('touchstart', () => isPaused = true);
          container.addEventListener('touchend', () => isPaused = false);

          window.newsCarouselIntervals[sel] = setInterval(() => {
              if (isPaused || document.hidden) return;
              const parentRoute = host.closest('.route');
              if (parentRoute && parentRoute.classList.contains('hidden')) return;

              const currentSlide = slides[currentIndex];
              currentSlide.classList.remove('active');
              currentSlide.classList.add('exit');

              currentIndex = (currentIndex + 1) % slides.length;
              
              const nextSlide = slides[currentIndex];
              nextSlide.classList.remove('exit');
              nextSlide.classList.add('active');

          }, 4500); // Ganti setiap 4.5 detik
      }
    });
  }


  // ===== Company Presence today (map — strictly active employees & 100% consistent with Active On-Site) =====
  function presentMapToday() {
    const stats = computeDashboardLiveStats();
    const totals = {};
    stats.activeEmps.forEach(e => {
      const c = String(e.company || 'Lainnya').trim() || 'Lainnya';
      totals[c] = (totals[c] || 0) + 1;
    });

    const counts = {};
    const detailsByComp = {};
    const namesByComp = {};

    stats.activeSiteList.forEach(rec => {
      const comp = String(rec.company || 'Lainnya').trim() || 'Lainnya';
      counts[comp] = (counts[comp] || 0) + 1;
      if (!totals[comp]) totals[comp] = counts[comp];

      if (!detailsByComp[comp]) detailsByComp[comp] = [];
      if (!namesByComp[comp]) namesByComp[comp] = [];

      namesByComp[comp].push(rec.name);
      detailsByComp[comp].push({
        name: rec.name,
        company: comp,
        title: rec.title || 'Employee',
        ts: rec.ts,
        timeStr: `${pad(new Date(rec.ts).getHours())}:${pad(new Date(rec.ts).getMinutes())}`
      });
    });

    return { counts, totals, namesByComp, detailsByComp };
  }

  // Live stats renderer for multiple targets
  function renderLiveCompanyStats() {
    const targets = ['#liveCompanyStats', '#liveCompanyStatsScan'];
    const { counts, totals } = presentMapToday();
    const companies = Object.keys(totals);
    companies.sort((a, b) => (counts[b] || 0) - (counts[a] || 0) || a.localeCompare(b));

    const chips = companies.map(c => {
      const hadir = counts[c] || 0, total = totals[c] || 0;
      const title = `${hadir} hadir dari ${total} karyawan`;
      return `<span class="stat-chip" title="${esc(title)}">${esc(c)}: <b>${hadir}</b> / ${total}</span>`;
    }).join(' ');

    const t = new Date();
    const ts = `${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;

    targets.forEach(sel => {
      const host = $(sel);
      if (!host) return;

      // Ensure creation for dashboard if missing (legacy logic, but cleaner now)
      if (sel === '#liveCompanyStats' && !host.parentElement) {
        // Fallback if not in DOM (handled by ensureLiveStatsUI previously)
        const grid = $('#companyPresenceGrid');
        if (grid) {
          const bar = document.createElement('div');
          bar.id = 'liveCompanyStats';
          bar.className = 'toolbar';
          bar.style.margin = '4px 0 10px';
          grid.parentElement.insertBefore(bar, grid);
          // Re-select
          renderLiveCompanyStats(); // Retry once
          return;
        }
      }

      // Update content
      if (companies.length === 0) {
        host.innerHTML = `<span class="muted">Belum ada data kehadiran.</span>`;
      } else {
        // Different header for scan page to avoid redundancy if title exists
        const isScan = sel.includes('Scan');
        const header = isScan ? '' : `<div class="live-row"><b>Statistik Kehadiran Langsung</b> <span class="muted">(${ts})</span></div>`;
        host.innerHTML = `${header}<div class="chip-wrap">${chips}</div>`;

        // Also update time spans if they exist separately
        if (isScan) $('#companyLiveTimeScan') && ($('#companyLiveTimeScan').textContent = ts);
        else $('#companyLiveTime') && ($('#companyLiveTime').textContent = ts);
      }
    });
  }

  // --- NEW: Company Detail Modal Logic ---
  window.openCompanyDetail = function (companyName) {
    const { detailsByComp } = presentMapToday();
    const list = detailsByComp[companyName] || [];

    // Sort by time (latest first? or earliest? Screenshot implies numerical list, maybe by arrival?)
    // Screenshot: 09.42, 09.29... Seems latest first.
    list.sort((a, b) => b.ts - a.ts);

    const container = $('#compDetailList');
    if (!container) return;

    if (list.length === 0) {
      container.innerHTML = `<div style="padding: 20px; text-align: center; color: #64748b;">Tidak ada personil aktif saat ini.</div>`;
    } else {
      container.innerHTML = list.map((item, idx) => `
        <div class="comp-detail-item">
          <div class="comp-detail-left">
            <div class="comp-detail-name">${idx + 1}. ${esc(item.name)}</div>
            <div class="comp-detail-sub">
              ${esc(item.company)} • ${esc(item.title)}
            </div>
          </div>
          <div class="comp-detail-right">
            <div class="comp-detail-lbl">MASUK</div>
            <div class="comp-detail-time">${item.timeStr}</div>
          </div>
        </div>
      `).join('');
    }

    // Show
    const modal = $('#companyDetailModal');
    if (modal) {
      modal.style.display = 'flex';
      // Animate?
      setTimeout(() => modal.classList.add('active'), 10);
    }
  };

  window.closeCompanyDetail = function () {
    const modal = $('#companyDetailModal');
    if (modal) {
      modal.classList.remove('active');
      setTimeout(() => modal.style.display = 'none', 200);
    }
  };

  // --- NEW: Redirect Company to Attendance Report ---
  window.viewCompanyAttendance = function (companyName) {
    // 1. Arahkan ke tab Laporan 24 Jam DULU (agar dropdown dirender)
    const navLink = document.querySelector('.navlink[data-route="attendance"]');
    if (navLink) {
      navLink.click(); // Trigger simulasi klik navlink
    }

    // 2. KEMUDIAN Set filter perusahaan di dropdown
    const cSel = $('#attCompanyFilter');
    if (cSel) {
      cSel.value = companyName;
    }
    
    // 3. Pastikan data tabel difilter ulang dengan nilai yang baru
    if (typeof filterAttendance === 'function') {
      filterAttendance();
    }
    
    // Opsional: Tutup modal/menu di mobile jika terbuka
    if (window.innerWidth <= 768) {
       const sb = document.querySelector('.sidebar');
       const ov = document.querySelector('.sidebar-overlay');
       if (sb && sb.classList.contains('active-mobile')) {
         sb.classList.remove('active-mobile');
         if(ov) ov.classList.remove('active');
       }
    }
  };


  function renderCompanyPresence() {
    const { counts, totals } = presentMapToday();
    const companies = Object.keys(totals);

    companies.sort((a, b) => (counts[b] || 0) - (counts[a] || 0) || a.localeCompare(b, 'id'));

    const html = companies.map((c) => {
      const hadir = counts[c] || 0;
      const total = totals[c] || 0;
      const pct = total > 0 ? Math.min(100, Math.round((hadir / total) * 100)) : 0;
      const isLive = hadir > 0 ? 'live' : (total === 0 ? 'empty' : '');
      const safeComp = esc(c).replace(/'/g, "\\'");

      return `
      <div class="company-card dash-comp-card ${isLive}" data-company="${esc(c)}"
           title="${esc(c)} — ${hadir} / ${total} aktif (${pct}%)"
           onclick="viewCompanyAttendance('${safeComp}');">
        <div class="dash-comp-top">
          <div class="dash-comp-info">
            <div class="name">${esc(c)}</div>
            <div class="sub">${hadir} / ${total} aktif (${pct}%)</div>
          </div>
          <div class="badge">${hadir}</div>
        </div>
        <div class="dash-comp-bar-track"><div class="dash-comp-bar-fill" style="width:${pct}%"></div></div>
      </div>`;
    }).join('');

    ['#companyPresenceGrid', '#companyPresenceGridScan', '#companyPresenceGridMobile'].forEach(sel => {
      const grid = $(sel);
      if (grid) {
        if (companies.length === 0) grid.innerHTML = '<div class="muted">Belum ada data karyawan aktif.</div>';
        else grid.innerHTML = html;
      }
    });

    const elCompPill = document.getElementById('dashCompCountPill');
    if (elCompPill) elCompPill.textContent = `${companies.length} Perusahaan`;

    startCompanyAutoScroll();
    renderLiveCompanyStats();
    window.dispatchEvent(new Event('attendance:update'));
  }

  // Seamless, hover-pausing vertical auto-scroll for Company Presence (handles 70+ companies smoothly)
  function startCompanyAutoScroll() {
    const card = document.getElementById('companyPresenceCard');
    const scroller = card?.querySelector('.dash-scroll-body');
    const grid = document.getElementById('companyPresenceGrid');
    if (!scroller || !grid) return;

    // Cancel any previous animation loop
    if (scroller._compCtrl) {
      scroller._compCtrl.active = false;
      cancelAnimationFrame(scroller._compCtrl.rafId);
      scroller._compCtrl = null;
    }

    // Remove previous mirror clone before re-measuring
    const oldClone = scroller.querySelector('.dash-comp-clone');
    if (oldClone) oldClone.remove();

    // Bind hover/touch/wheel/toggle listeners once
    if (!scroller._compState) {
      scroller._compState = { hovered: false, manualPaused: false, wheelPauseUntil: 0 };
      scroller.addEventListener('mouseenter', () => { scroller._compState.hovered = true; });
      scroller.addEventListener('mouseleave', () => { scroller._compState.hovered = false; });
      scroller.addEventListener('touchstart', () => { scroller._compState.hovered = true; }, { passive: true });
      scroller.addEventListener('touchend', () => { scroller._compState.hovered = false; }, { passive: true });
      scroller.addEventListener('wheel', () => { scroller._compState.wheelPauseUntil = Date.now() + 2500; }, { passive: true });

      const btnToggle = document.getElementById('btnToggleCompScroll');
      if (btnToggle) {
        btnToggle.addEventListener('click', () => {
          scroller._compState.manualPaused = !scroller._compState.manualPaused;
          btnToggle.textContent = scroller._compState.manualPaused ? '▶' : '⏸';
          btnToggle.title = scroller._compState.manualPaused ? 'Jalankan animasi gulir otomatis' : 'Jeda animasi gulir otomatis';
          btnToggle.classList.toggle('is-paused', scroller._compState.manualPaused);
        });
      }
    }

    // Defer measurement 1 frame so CSS Grid layout settles
    requestAnimationFrame(() => {
      if (window.innerWidth <= 768) return;
      const baseHeight = grid.offsetHeight;
      const viewHeight = scroller.clientHeight;
      const btnToggle = document.getElementById('btnToggleCompScroll');

      // Only animate if content actually overflows the visible panel
      if (baseHeight <= viewHeight + 6) {
        if (btnToggle) btnToggle.style.display = 'none';
        scroller.scrollTop = 0;
        return;
      }
      if (btnToggle) btnToggle.style.display = 'inline-grid';

      // Create seamless mirror clone outside #companyPresenceGrid (keeps original DOM queries exact)
      const clone = document.createElement('div');
      clone.className = 'dash-company-grid dash-comp-clone';
      clone.setAttribute('aria-hidden', 'true');
      clone.innerHTML = grid.innerHTML;
      scroller.appendChild(clone);

      const ctrl = { active: true, rafId: 0 };
      scroller._compCtrl = ctrl;

      let pos = scroller.scrollTop || 0;
      const SPEED_PX_PER_SEC = 24; // Smooth, readable executive ticker speed
      let lastTs = 0;

      function tickCompScroll(nowTs) {
        if (!ctrl.active) return;
        const dash = document.getElementById('route-dashboard');
        const st = scroller._compState;
        const canRun = !document.hidden &&
          window.innerWidth > 768 &&
          (!dash || !dash.classList.contains('hidden')) &&
          !st.hovered &&
          !st.manualPaused &&
          Date.now() > st.wheelPauseUntil;

        if (canRun) {
          if (lastTs > 0) {
            const dt = Math.min(0.05, (nowTs - lastTs) / 1000);
            const cycleH = grid.offsetHeight + 8; // grid height + top margin of clone
            if (cycleH > 0) {
              // Sync with manual scroll position if user previously scrolled
              if (Math.abs(scroller.scrollTop - pos) > 4) pos = scroller.scrollTop;
              pos += SPEED_PX_PER_SEC * dt;
              if (pos >= cycleH) pos -= cycleH;
              scroller.scrollTop = pos;
            }
          }
          lastTs = nowTs;
        } else {
          lastTs = 0;
          pos = scroller.scrollTop;
        }
        ctrl.rafId = requestAnimationFrame(tickCompScroll);
      }

      ctrl.rafId = requestAnimationFrame(tickCompScroll);
    });
  }

  // ===== Dashboard render (100% Unified Accuracy) =====
  function renderDashboard() {
    // Background fetch rolling 24h once per session so yesterday's Night Shift (M) arrivals are included in Active On-Site!
    if (!_dash24hFetched && window.sb && typeof window.ensureHistory === 'function') {
      _dash24hFetched = true;
      const nowMs = Date.now();
      window.ensureHistory(nowMs - 24 * 3600 * 1000, nowMs).then(() => {
        const sec = document.getElementById('route-dashboard');
        if (sec && !sec.classList.contains('hidden')) renderDashboard();
      }).catch(() => {});
    }

    const stats = computeDashboardLiveStats();
    const { activeEmps, empByNid, todayValid, activeSiteList, onBreakList, ontimeList, lateList, in24h, out24h } = stats;

    setTextAndBump('#statTotalEmp', activeEmps.length);
    setTextAndBump('#statTotalEmpScan', activeEmps.length);

    const byGroup = activeEmps.reduce((a, e) => {
      const g = e.shift || 'Lainnya';
      a[g] = (a[g] || 0) + 1;
      return a;
    }, {});
    const breakdown = Object.entries(byGroup)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, v]) => `${k === 'DAYTIME' ? 'Daytime' : 'Grup ' + k}: ${v}`)
      .join(' • ') || 'Belum ada data';
    $('#statShiftBreakdown') && ($('#statShiftBreakdown').textContent = breakdown);

    const activeOnSite = activeSiteList.length;
    setTextAndBump('#statScan24h', activeOnSite);
    setTextAndBump('#statScan24hScan', activeOnSite);
    setTextAndBump('#statIn24h', in24h);
    setTextAndBump('#statOut24h', out24h);

    const elOnBreakSub = document.getElementById('statOnBreakCount');
    if (elOnBreakSub) elOnBreakSub.textContent = String(onBreakList.length);

    const ontime = ontimeList.length;
    const late = lateList.length;
    const arrivedToday = ontime + late;
    setTextAndBump('#statOnTime', ontime);
    setTextAndBump('#statOnTimeScan', ontime);
    setTextAndBump('#statLate', late);
    setTextAndBump('#statLateScan', late);

    const ontimePct = arrivedToday > 0 ? ((ontime / arrivedToday) * 100).toFixed(1) : '0.0';
    const latePct = arrivedToday > 0 ? ((late / arrivedToday) * 100).toFixed(1) : '0.0';
    const bar = $('#onTimeBar');
    if (bar) bar.style.width = `${arrivedToday > 0 ? (ontime / arrivedToday) * 100 : 0}%`;
    const elOntimeSub = document.getElementById('statOnTimePct');
    if (elOntimeSub) elOntimeSub.textContent = arrivedToday > 0 ? `${ontimePct}% dari ${arrivedToday} hadir hari ini` : 'Belum ada kedatangan hari ini';
    const elLateSub = document.getElementById('statLatePct');
    if (elLateSub) elLateSub.textContent = arrivedToday > 0 ? `${latePct}% tingkat keterlambatan` : '0% keterlambatan hari ini';

    // Update Recent Activity Table (up to 25 latest today, strictly non-ghost, crisp badges + smooth live animation)
    const tbs = document.querySelectorAll('#tableRecent tbody');
    const recentList = [...todayValid].sort((a, b) => b.ts - a.ts).slice(0, 25);

    tbs.forEach(tb => {
      const wrap = tb.closest('.table-wrap');
      if (wrap?._scrollCtrl) {
        wrap._scrollCtrl.active = false;
        cancelAnimationFrame(wrap._scrollCtrl.rafId);
        if (wrap._scrollCtrl.spotTimer) clearInterval(wrap._scrollCtrl.spotTimer);
        wrap._scrollCtrl = null;
      }

      tb.innerHTML = '';
      if (recentList.length === 0) {
        const btnRec = document.getElementById('btnToggleRecentScroll');
        if (btnRec) btnRec.style.display = 'none';
        tb.innerHTML = '<tr><td colspan="5" class="dash-empty-cell">Belum ada aktivitas absensi hari ini.</td></tr>';
        return;
      }

      const rowsHtml = recentList.map((r, idx) => {
        const emp = empByNid.get(r.nid);
        const effShift = emp ? (effectiveShiftFor(emp, new Date(r.ts)) || emp.shift) : (r.shift || '-');
        const isArrival = r.status === 'datang' || r.status === 'late';
        const isLateRec = isArrival && emp && effShift !== 'OFF' ? !!calculateLateStatus(emp, r.ts, effShift) : !!r.late;

        let badgeCls = 'dash-st-in', stLabel = 'Masuk';
        if (r.status === 'pulang') { badgeCls = 'dash-st-out'; stLabel = 'Pulang'; }
        else if (r.status === 'break_out') { badgeCls = 'dash-st-break'; stLabel = 'Izin Keluar'; }
        else if (r.status === 'break_in') { badgeCls = 'dash-st-ret'; stLabel = 'Kembali'; }
        else if (isLateRec) { badgeCls = 'dash-st-late'; stLabel = 'Terlambat'; }

        const d = new Date(r.ts);
        const timeOnly = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        const grpTag = emp?.shift ? (emp.shift === 'DAYTIME' ? 'DT' : `Grup ${emp.shift}`) : '';

        return `<tr class="${idx === 0 ? 'dash-row-latest' : ''}">
          <td class="dash-mono">${timeOnly}</td>
          <td><span class="dash-st-badge ${badgeCls}">${stLabel}</span></td>
          <td class="dash-mono-muted">${esc(r.nid)}</td>
          <td class="dash-rec-name">${esc(emp?.name || r.name || r.nid)}</td>
          <td><span class="dash-shift-mini">${esc(CODE_TO_LABEL[effShift] || effShift)}${grpTag ? ' • ' + esc(grpTag) : ''}</span></td>
        </tr>`;
      }).join('');

      tb.innerHTML = rowsHtml;

      if (wrap && recentList.length >= 2) {
        if (!wrap._scrollState) {
          wrap._scrollState = { hovered: false, manualPaused: false, wheelPauseUntil: 0 };
          wrap.addEventListener('mouseenter', () => { wrap._scrollState.hovered = true; });
          wrap.addEventListener('mouseleave', () => { wrap._scrollState.hovered = false; });
          wrap.addEventListener('touchstart', () => { wrap._scrollState.hovered = true; }, { passive: true });
          wrap.addEventListener('touchend', () => { wrap._scrollState.hovered = false; }, { passive: true });
          wrap.addEventListener('wheel', () => { wrap._scrollState.wheelPauseUntil = Date.now() + 2500; }, { passive: true });

          const btnRec = document.getElementById('btnToggleRecentScroll');
          if (btnRec) {
            btnRec.addEventListener('click', () => {
              wrap._scrollState.manualPaused = !wrap._scrollState.manualPaused;
              btnRec.textContent = wrap._scrollState.manualPaused ? '▶' : '⏸';
              btnRec.title = wrap._scrollState.manualPaused ? 'Jalankan animasi aktivitas' : 'Jeda animasi aktivitas';
              btnRec.classList.toggle('is-paused', wrap._scrollState.manualPaused);
            });
          }
        }

        const btnRec = document.getElementById('btnToggleRecentScroll');
        if (btnRec) btnRec.style.display = 'inline-grid';

        requestAnimationFrame(() => {
          if (window.innerWidth <= 768) return;
          const baseBodyH = tb.offsetHeight;
          const theadH = wrap.querySelector('thead')?.offsetHeight || 28;
          const visibleRowsH = Math.max(60, wrap.clientHeight - theadH);

          const ctrl = { active: true, rafId: 0, spotTimer: null };
          wrap._scrollCtrl = ctrl;

          // Mode 1: Seamless vertical ticker whenever rows fill/exceed the visible table area
          if (baseBodyH > visibleRowsH - 12) {
            tb.innerHTML = rowsHtml + rowsHtml;
            let pos = 0;
            let lastTs = 0;
            const SPEED = 22; // smooth 22 px/sec live gate ticker

            function tickRecent(nowTs) {
              if (!ctrl.active) return;
              const dash = document.getElementById('route-dashboard');
              const st = wrap._scrollState;
              const canRun = !document.hidden &&
                window.innerWidth > 768 &&
                (!dash || !dash.classList.contains('hidden')) &&
                !st.hovered &&
                !st.manualPaused &&
                Date.now() > st.wheelPauseUntil;

              if (canRun) {
                if (lastTs > 0 && baseBodyH > 0) {
                  const dt = Math.min(0.05, (nowTs - lastTs) / 1000);
                  if (Math.abs(wrap.scrollTop - pos) > 4) pos = wrap.scrollTop;
                  pos += SPEED * dt;
                  if (pos >= baseBodyH) pos -= baseBodyH;
                  wrap.scrollTop = pos;
                }
                lastTs = nowTs;
              } else {
                lastTs = 0;
                pos = wrap.scrollTop;
              }
              ctrl.rafId = requestAnimationFrame(tickRecent);
            }
            ctrl.rafId = requestAnimationFrame(tickRecent);
          }

          // Mode 2 (always active subtly): smooth rotating live spotlight highlight across visible rows
          let spotIdx = 0;
          const trs = tb.querySelectorAll('tr');
          if (trs.length > 0) trs[0].classList.add('dash-row-spotlight');
          ctrl.spotTimer = setInterval(() => {
            if (!ctrl.active || document.hidden || window.innerWidth <= 768) return;
            const dash = document.getElementById('route-dashboard');
            const st = wrap._scrollState;
            if ((dash && dash.classList.contains('hidden')) || st.hovered || st.manualPaused) return;
            const rows = tb.querySelectorAll('tr');
            if (rows.length < 2) return;
            rows.forEach(r => r.classList.remove('dash-row-spotlight'));
            spotIdx = (spotIdx + 1) % recentList.length;
            if (rows[spotIdx]) rows[spotIdx].classList.add('dash-row-spotlight');
            if (rows[spotIdx + recentList.length]) rows[spotIdx + recentList.length].classList.add('dash-row-spotlight');
          }, 1800);
        });
      }
    });

    const countLabels = document.querySelectorAll('#recentCount');
    const recText = todayValid.length > recentList.length
      ? `(${recentList.length} dari ${todayValid.length} hari ini)`
      : `(${todayValid.length} aktivitas hari ini)`;
    countLabels.forEach(lbl => lbl.textContent = recText);

    renderCurrentShiftPanel();
    if (window.renderOvertimePanel) window.renderOvertimePanel();
    renderNewsWidgets();
    renderCompanyPresence();
    renderLiveCompanyStats();
    if (window.renderMobileDashboard) window.renderMobileDashboard();
    if (window.renderDashTopLateChart) window.renderDashTopLateChart();
  }

  let _topLateCacheTs = 0;
  let _topLateFetching = false;

  window.renderDashTopLateChart = async function () {
    const canvas = document.getElementById('chartDashTopLate');
    const ctx = canvas?.getContext('2d');
    if (!ctx) return;
    if (typeof Chart === 'undefined') return;
    if (window.innerWidth <= 768) return;
    if (_topLateFetching) return;

    const nowDate = new Date();
    const startOfMonthTs = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1, 0, 0, 0, 0).getTime();

    // Ensure full paginated month history once every 30s when online (eliminates 1,000-row cap!)
    if (window.sb && typeof window.ensureHistory === 'function' && (Date.now() - _topLateCacheTs) > 30000) {
      _topLateFetching = true;
      try {
        await window.ensureHistory(startOfMonthTs, Date.now());
        _topLateCacheTs = Date.now();
      } catch (e) {
        console.warn('TopLate history fetch failed:', e);
      } finally {
        _topLateFetching = false;
      }
    }

    const empByNid = new Map();
    employees.forEach(e => { if (e && e.nid) empByNid.set(String(e.nid).trim(), e); });

    // Deduplicate to 1 EARLIEST arrival per (NID, local YYYY-MM-DD) — 100% consistent with General Report!
    const earliestByEmpDay = new Map();
    (window.attendance || attendance || []).forEach(a => {
      if (!a || a.isGhost) return;
      if (a.status !== 'datang' && a.status !== 'late') return;
      const ts = Number(a.ts);
      if (isNaN(ts) || ts < startOfMonthTs || ts > Date.now() + 300000) return;
      const nid = String(a.nid || '').trim();
      if (!nid) return;
      const d = new Date(ts);
      const ymd = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      const key = `${nid}|${ymd}`;
      const prev = earliestByEmpDay.get(key);
      if (!prev || ts < prev.ts) earliestByEmpDay.set(key, { ...a, ts, nid });
    });

    const lateMap = new Map();
    earliestByEmpDay.forEach(rec => {
      const emp = empByNid.get(rec.nid);
      let isLate = false;
      if (emp) {
        let eff = effectiveShiftFor(emp, new Date(rec.ts));
        if (eff === 'OFF' && new Date(rec.ts).getHours() < 7) {
          const prevEff = effectiveShiftFor(emp, new Date(rec.ts - 86400000));
          if (prevEff === 'M') eff = 'M';
        }
        isLate = (eff && eff !== 'OFF') ? !!calculateLateStatus(emp, rec.ts, eff) : false;
      } else {
        isLate = !!rec.late || rec.status === 'late';
      }
      if (!isLate) return;
      const cur = lateMap.get(rec.nid) || { name: emp?.name || rec.name || rec.nid, nid: rec.nid, count: 0 };
      cur.count++;
      lateMap.set(rec.nid, cur);
    });

    const sorted = Array.from(lateMap.values())
      .sort((a, b) => (b.count - a.count) || a.name.localeCompare(b.name, 'id'))
      .slice(0, 10);

    const hasLate = sorted.length > 0;
    const labels = hasLate ? sorted.map(x => x.name) : ['Belum ada keterlambatan bulan ini'];
    const vals = hasLate ? sorted.map(x => x.count) : [0];

    const badgeEl = document.getElementById('dashTopLateBadge');
    if (badgeEl) {
      const totLateEvents = sorted.reduce((s, x) => s + x.count, 0);
      badgeEl.textContent = hasLate ? `${sorted.length} Orang • ${totLateEvents}x` : 'Nihil';
    }

    // Stop old CPU-burning 120ms dash-offset interval if any
    if (window._dashTopLateAnimInterval) {
      clearInterval(window._dashTopLateAnimInterval);
      window._dashTopLateAnimInterval = null;
    }

    const existing = Chart.getChart(canvas);
    if (existing) {
      try { existing.destroy(); } catch (e) { }
    }

    // Track spotlight index & hover state cleanly on canvas
    let spotlightIdx = 0;
    let dashOffset = 0;
    let chartHovered = false;
    if (!canvas._topLateHoverBound) {
      canvas._topLateHoverBound = true;
      canvas.addEventListener('mouseenter', () => { chartHovered = true; canvas._topLateHovered = true; });
      canvas.addEventListener('mouseleave', () => { chartHovered = false; canvas._topLateHovered = false; });
    }
    canvas._topLateHovered = false;

    const searchKeys = sorted.map(x => x.nid || x.name);

    // Lightweight inline plugin: draws clean integer counts above each bar
    const topLateValuePlugin = {
      id: 'topLateValuePlugin',
      afterDatasetsDraw(chart) {
        if (!hasLate) return;
        const { ctx: c } = chart;
        const meta = chart.getDatasetMeta(0);
        if (!meta || !meta.data) return;
        c.save();
        c.textAlign = 'center';
        c.textBaseline = 'bottom';
        meta.data.forEach((bar, i) => {
          const val = vals[i];
          if (!val) return;
          const isFocus = i === spotlightIdx;
          c.font = isFocus ? '800 11px Inter, system-ui, sans-serif' : '700 10px Inter, system-ui, sans-serif';
          c.fillStyle = isFocus ? '#b91c1c' : '#64748b';
          c.fillText(`${val}x`, bar.x, bar.y - 5);
        });
        c.restore();
      }
    };

    const makeBarColors = (activeIdx) => vals.map((_, i) =>
      !hasLate ? '#e2e8f0' : (i === activeIdx ? '#dc2626' : 'rgba(220, 38, 38, 0.58)')
    );
    const makeBarBorders = (activeIdx) => vals.map((_, i) =>
      !hasLate ? 'transparent' : (i === activeIdx ? '#ffd100' : '#dc2626')
    );

    const datasets = [
      {
        type: 'bar',
        label: 'Total Terlambat (kali)',
        data: vals,
        backgroundColor: makeBarColors(0),
        borderColor: makeBarBorders(0),
        borderWidth: vals.map((_, i) => (hasLate && i === 0 ? 2 : 0)),
        borderRadius: 6,
        maxBarThickness: 28,
        order: 2
      }
    ];

    if (hasLate && vals.length > 1) {
      datasets.push({
        type: 'line',
        label: 'Tren Keterlambatan',
        data: vals,
        borderColor: '#005b96',
        backgroundColor: 'rgba(0, 174, 239, 0.08)',
        borderWidth: 2,
        borderDash: [7, 5],
        borderDashOffset: 0,
        tension: 0.35,
        fill: false,
        pointRadius: vals.map((_, i) => (i === 0 ? 5 : 3)),
        pointBackgroundColor: vals.map((_, i) => (i === 0 ? '#ffd100' : '#00aeef')),
        pointBorderColor: '#003a6b',
        pointBorderWidth: 1.5,
        order: 1
      });
    }

    window.dashTopLateChart = new Chart(ctx, {
      data: { labels, datasets },
      plugins: [topLateValuePlugin],
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: {
          duration: 850,
          easing: 'easeOutQuart'
        },
        onHover: (e, activeEls) => {
          if (e.native && e.native.target) {
            e.native.target.style.cursor = (hasLate && activeEls && activeEls.length > 0) ? 'pointer' : 'default';
          }
        },
        onClick: (e, activeEls) => {
          if (!hasLate || !activeEls || activeEls.length === 0) return;
          const idx = activeEls[0].index;
          const key = searchKeys[idx];
          if (key) {
            const navLink = document.querySelector('.navlink[data-route="employees"]');
            if (navLink) navLink.click();
            setTimeout(() => {
              const searchBox = document.getElementById('searchEmp');
              if (searchBox) {
                searchBox.value = key;
                searchBox.dispatchEvent(new Event('input', { bubbles: true }));
              }
            }, 300);
          }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            enabled: hasLate,
            filter: (item) => item.datasetIndex === 0,
            callbacks: {
              label: (c) => ` ${c.parsed.y} kali terlambat bulan ini (klik untuk profil)`
            }
          }
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { maxRotation: 28, minRotation: 0, font: { size: 10, weight: '600' }, color: '#334155' }
          },
          y: {
            beginAtZero: true,
            suggestedMax: Math.max(5, Math.max(...vals, 0) + 1),
            grid: { color: '#f1f5f9' },
            ticks: { stepSize: 1, precision: 0, color: '#64748b', font: { size: 10 } }
          }
        }
      }
    });

    // Smooth lightweight live animation (flowing dashed trend + rotating spotlight bar)
    // Automatically pauses on hover, background tab, mobile, or off-dashboard
    if (hasLate) {
      let tickCounter = 0;
      window._dashTopLateAnimInterval = setInterval(() => {
        if (document.hidden || window.innerWidth <= 768 || canvas._topLateHovered || chartHovered) return;
        const dashRoute = document.getElementById('route-dashboard');
        if (dashRoute && dashRoute.classList.contains('hidden')) return;
        const ch = window.dashTopLateChart;
        if (!ch || !ch.data || !ch.data.datasets || !ch.data.datasets[0]) {
          clearInterval(window._dashTopLateAnimInterval);
          window._dashTopLateAnimInterval = null;
          return;
        }

        tickCounter++;
        // Flow the dashed trend overlay smoothly every tick (180ms)
        if (ch.data.datasets[1]) {
          dashOffset = (dashOffset - 2) % 24;
          ch.data.datasets[1].borderDashOffset = dashOffset;
        }

        // Rotate glowing spotlight highlight across Top 10 bars every ~1.8s (10 ticks)
        if (tickCounter % 10 === 0 && vals.length > 1) {
          spotlightIdx = (spotlightIdx + 1) % vals.length;
          ch.data.datasets[0].backgroundColor = makeBarColors(spotlightIdx);
          ch.data.datasets[0].borderColor = makeBarBorders(spotlightIdx);
          ch.data.datasets[0].borderWidth = vals.map((_, i) => (i === spotlightIdx ? 2 : 0));
          if (ch.data.datasets[1]) {
            ch.data.datasets[1].pointRadius = vals.map((_, i) => (i === spotlightIdx ? 5.5 : 3));
            ch.data.datasets[1].pointBackgroundColor = vals.map((_, i) => (i === spotlightIdx ? '#ffd100' : '#00aeef'));
          }
        }

        ch.update('none');
      }, 180);
    }
  };

  // Auto-tick mobile clock is now handled by the global tick() function to avoid heavy rendering every second
  renderDashboard();
  setInterval(() => {
    if (document.hidden) return;
    const dash = document.getElementById('route-dashboard');
    if (dash && dash.classList.contains('hidden')) return;
    renderLiveCompanyStats();
  }, 30000);

  // === MOBILE MENU TOGGLE (Re-added) ===
  window.toggleMobileMenu = function () {
    console.log('Toggle Mobile Menu Clicked');
    const sb = document.querySelector('.sidebar');
    const ov = document.querySelector('.sidebar-overlay');
    if (sb) sb.classList.toggle('active-mobile');
    if (ov) ov.classList.toggle('active');
  };

  // Close menu when clicking overlay
  const ov = document.querySelector('.sidebar-overlay');
  if (ov) ov.onclick = () => {
    document.querySelector('.sidebar')?.classList.remove('active-mobile');
    ov.classList.remove('active');
  };

  // Fullscreen
// Fullscreen Auto-Scaler
function fs(btnSel, targetSel) {
    const b = $(btnSel); if (!b) return; const t = $(targetSel) || document.documentElement;
    
    // Auto-scale logic (Menyesuaikan otomatis agar pas 1 layar penuh)
    const applyScale = () => {
      if (!document.fullscreenElement || document.fullscreenElement !== t) {
        t.style.zoom = 1;
        return;
      }
      
      // Reset zoom sementara untuk mendapatkan tinggi konten asli yang akurat
      t.style.zoom = 1;
      
      // Hitung tinggi asli
      const originalHeight = t.scrollHeight;
      const screenHeight = window.innerHeight;
      
      // Jika konten melebihi tinggi layar, perkecil ukurannya dengan zoom
      if (originalHeight > screenHeight) {
          // Sisakan sedikit ruang padding bawah (misal 20px)
          const scaleRatio = screenHeight / (originalHeight + 20); 
          t.style.zoom = scaleRatio;
      }
    };

    const sync = () => { 
        b.textContent = document.fullscreenElement ? '⛶ Keluar Penuh' : '⛶ Layar Penuh'; 
        if(document.fullscreenElement) {
            // Beri waktu sedikit agar browser selesai merender layout baru sebelum diukur
            setTimeout(applyScale, 150);
        }
    };
    
    b.addEventListener('click', () => { 
        if (!document.fullscreenElement) {
            t.requestFullscreen?.().catch(e => console.log(e));
        } else {
            document.exitFullscreen?.(); 
            t.style.zoom = 1;
        }
    });
    
    document.addEventListener('fullscreenchange', sync); 
    window.addEventListener('resize', () => {
        if(document.fullscreenElement === t) applyScale();
    });
    
    // Initial sync
    b.textContent = document.fullscreenElement ? '⛶ Keluar Penuh' : '⛶ Layar Penuh';
  }
  fs('#btnFull', '#route-scan'); fs('#btnFullDash', '#route-dashboard');

  // ===== Scan table + preview =====
  function renderMobileScanFeed() {
    const feed = $('#mobScanFeed'); if (!feed) return;
    const sod = new Date(todayISO() + 'T00:00:00').getTime();
    const rows = attendance.filter(a => a.ts >= sod).sort((a, b) => b.ts - a.ts).slice(0, 5); // Tampilkan maksimal 5 untuk scan history

    if (rows.length === 0) {
      feed.innerHTML = '<div style="text-align:center; padding:20px; color:#94a3b8; font-size:0.85rem;">Belum ada riwayat scan hari ini.</div>';
      return;
    }

    feed.innerHTML = rows.map(r => {
      const emp = employees.find(e => e.nid === r.nid);
      const photo = emp?.photo || 'data:image/svg+xml;charset=UTF-8,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 24 24%22 fill=%22%23cbd5e1%22%3E%3Cpath d=%22M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z%22/%3E%3C/svg%3E'; // Fallback SVG if needed
      const timeStr = new Date(r.ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }).replace('.', ':');

      let statusClass = 'in'; // default green
      let statusText = 'MASUK';

      if (r.status === 'pulang') { statusClass = 'out'; statusText = 'PULANG'; }
      else if (r.status === 'break_out') { statusClass = 'out'; statusText = 'IZIN KELUAR'; }
      else if (r.status === 'break_in') { statusClass = 'in'; statusText = 'KEMBALI'; }
      else if (r.late) { statusClass = 'out'; statusText = 'TERLAMBAT'; } // Visual alert for late

      return `
      <div class="mob-feed-card">
        <img src="${photo}" onerror="this.onerror=null; this.src='data:image/svg+xml;charset=UTF-8,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 24 24%22 fill=%22%23cbd5e1%22%3E%3Cpath d=%22M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z%22/%3E%3C/svg%3E'" style="background:#eee; object-fit:cover;">
        <div class="info">
          <h4>${r.name}</h4>
          <p>${timeStr} • ${r.company || '-'}</p>
        </div>
        <div class="status ${statusClass}">${statusText}</div>
      </div>
      `;
    }).join('');
  }
  function renderScanTable() {
    const tb = $('#tableScan tbody');
    if (tb) {
      const sod = new Date(todayISO() + 'T00:00:00').getTime();
      const rows = attendance.filter(a => a.ts >= sod).sort((a, b) => b.ts - a.ts).slice(0, 5); // Tampilkan maksimal 5 untuk scan history
      tb.innerHTML = ''; rows.forEach(r => {
        const tr = document.createElement('tr');
        tr.innerHTML = `<td>${fmtTs(r.ts)}</td><td>${capStatus(r.status)}</td><td>${r.nid}</td>
                      <td>${r.name}</td><td>${r.title}</td><td>${r.company}</td>
                      <td>${CODE_TO_LABEL[r.shift] || r.shift || ''}</td><td>${r.note || ''}</td>`;
        tb.appendChild(tr);
      });
    }
    // Also update mobile feed whenever desktop table is updated
    renderMobileScanFeed();
  }
  function renderScanPreview(emp, rec) {
    // 1. Update existing small UI (fallback)
    $('#scanName') && ($('#scanName').textContent = emp?.name || '-');
    $('#scanNID') && ($('#scanNID').textContent = emp?.nid || '-');
    $('#scanTitle') && ($('#scanTitle').textContent = emp?.title || '-');
    $('#scanCompany') && ($('#scanCompany').textContent = emp?.company || '-');
    const shiftLabel = rec ? (CODE_TO_LABEL[rec.shift] || rec.shift) : (emp?.shift ? `Grup ${emp.shift}` : '-');
    $('#scanShift') && ($('#scanShift').textContent = shiftLabel);
    $('#scanPhoto') && ($('#scanPhoto').style && ($('#scanPhoto').style.backgroundImage = emp?.photo ? `url(${emp.photo})` : ''));
    const pill = $('#scanShiftCheck');
    if (pill) {
      if (rec) { pill.textContent = rec.note; pill.className = 'pill light ' + (rec.okShift ? (rec.late ? 'warn' : '') : 'danger'); $('#scanTs') && ($('#scanTs').textContent = fmtTs(rec.ts)); }
      else { pill.textContent = '-'; $('#scanTs') && ($('#scanTs').textContent = '-'); }
    }

    // 2. Center-Stage Pop-Up Modal Logic
    if (emp && rec) {
      const modal = $('#scanSuccessModal');
      if (modal) {
        // Populate Data
        $('#ssName').textContent = emp.name || '-';
        $('#ssNID').textContent = 'NID: ' + (emp.nid || '-');
        $('#ssTitle').textContent = emp.title || '-';
        $('#ssCompany').textContent = emp.company || '-';
        $('#ssPhoto').style.backgroundImage = emp.photo ? `url(${emp.photo})` : '';
        $('#ssModalTime').textContent = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }).replace('.', ':');
        
        // Status Badge Logic
        const badge = $('#ssStatusBadge');
        if (rec.type === 'IN') {
          if (!rec.okShift) {
             badge.textContent = '⛔ SALAH SHIFT';
             badge.className = 'ss-status-badge danger';
          } else if (rec.late) {
             badge.textContent = '⚠️ TERLAMBAT';
             badge.className = 'ss-status-badge late';
          } else {
             badge.textContent = '✅ MASUK TEPAT WAKTU';
             badge.className = 'ss-status-badge';
          }
        } else {
           badge.textContent = '👋 PULANG';
           badge.className = 'ss-status-badge late'; // Yellow/Orange tint for out
        }

        $('#ssNote').textContent = rec.note || 'Scan Berhasil';

        // Show Modal
        modal.classList.remove('hidden');

        // Hide after 3 seconds
        if (window._scanModalTimer) clearTimeout(window._scanModalTimer);
        window._scanModalTimer = setTimeout(() => {
          modal.classList.add('hidden');
        }, 3000);
      }
    }
  }
  function nextStatusFor(nid) {
    const sod = new Date(todayISO() + 'T00:00:00').getTime();
    // Filter ONLY 'datang' and 'pulang' to toggle main shift status
    // Use "Last Status" logic instead of "Count % 2" to avoid "Double Masuk" death spiral
    // DEBUG: Filter for today's records
    const todays = attendance.filter(a => a.nid === nid && a.ts >= sod && (a.status === 'datang' || a.status === 'pulang'));

    if (todays.length === 0) {
      return 'datang';
    }

    // Sort desc to get latest
    todays.sort((a, b) => b.ts - a.ts);
    const last = todays[0];

    const next = last.status === 'datang' ? 'pulang' : 'datang';
    return next;
  }
  function parseRaw(s) { if (!s) return null; const p = s.split('|'); return (p.length >= 4) ? { nid: p[0], name: p[1], title: p[2], company: p[3] } : { nid: s }; }
  function findEmp(p) { if (!p) return null; let e = employees.find(x => x.nid == p.nid); if (!e && p.name) { e = employees.find(x => x.name.toLowerCase() === p.name.toLowerCase()); } return e; }

  // ====== SCAN INPUT: clear otomatis & anti-menumpuk ======
  const SCAN_DEBOUNCE = 150, SCAN_WINDOW = 500; let scanTimer = null, lastScan = { v: '', t: 0 };

  function clearScanInputNow() {
    // Force clear synchronously
    const inps = [$('#scanInput'), $('#mobScanInput')];
    inps.forEach(inp => {
      if (inp) {
        inp.value = '';
        inp.dispatchEvent(new Event('change')); // notify dom
      }
    });

    // Re-focus after UI renders
    setTimeout(() => {
      inps.forEach(inp => { if (inp) { inp.focus(); } });
    }, 50);
  }

  function tryScan(v) {
    clearScanInputNow(); // CLEAR FIRST BEFORE PROCESSING
    const t = Date.now();
    if (v === lastScan.v && (t - lastScan.t) < SCAN_WINDOW) { lastScan.t = t; return; }
    lastScan = { v, t };
    handleScan(v);
  }

  // --- Desktop Input Listeners ---
  $('#scanInput')?.addEventListener('input', e => {
    const v = e.target.value.trim();
    if (scanTimer) clearTimeout(scanTimer);
    if (!v) return;

    // Use debounce to wait for fast typing to finish, or rely on Enter key from scanner
    scanTimer = setTimeout(() => { tryScan(v); }, SCAN_DEBOUNCE);
  });

  $('#scanInput')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
      const v = $('#scanInput').value.trim();
      if (v) { tryScan(v); }
    }
  });

  // --- Mobile Input Listeners (Fix for data stacking on mobile/other devices) ---
  $('#mobScanInput')?.addEventListener('input', e => {
    const v = e.target.value.trim();
    if (scanTimer) clearTimeout(scanTimer);
    if (!v) return;

    // Use debounce to wait for fast typing to finish, or rely on Enter key from scanner
    scanTimer = setTimeout(() => { tryScan(v); }, SCAN_DEBOUNCE);
  });
  $('#mobScanInput')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
      const v = $('#mobScanInput').value.trim();
      if (v) { tryScan(v); }
    }
  });

  // Submit Button for Mobile Keyboard
  $('#btnMobSubmit')?.addEventListener('click', e => {
    e.preventDefault();
    if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
    const v = $('#mobScanInput')?.value.trim();
    if (v) { tryScan(v); }
  });

  window.addEventListener('load', () => {
    $('#scanInput')?.focus();
    $('#mobScanInput')?.focus();
  });

  // Update UI on successful scan
  window.addEventListener('scan:success', (e) => {
    // e.detail contains {emp, rec}
    const { emp, rec } = e.detail;
    renderScanPreview(emp, rec);
    renderScanTable(); // Updates both Desktop Table & Mobile Feed
    renderScanStats(); // Update stats
  });

  let scanMode = 'auto'; // auto, break_out, break_in

  // Break Buttons UI Logic
  function setScanMode(mode) {
    scanMode = mode;
    const indicator = $('#breakModeIndicator');
    const txt = $('#breakModeIndicator span');
    const btnCancel = $('#btnBreakCancel');

    if (mode === 'auto') {
      indicator?.classList.add('hidden');
      btnCancel && (btnCancel.style.display = 'none');
      $('#scanInput')?.focus();
    } else {
      indicator?.classList.remove('hidden');
      txt.textContent = (mode === 'break_out') ? 'IZIN KELUAR / ISTIRAHAT' : 'KEMBALI MASUK';
      txt.style.color = (mode === 'break_out') ? 'var(--warning-600)' : 'var(--primary-600)';
      btnCancel && (btnCancel.style.display = 'inline-block');
      $('#scanInput')?.focus();
    }
  }

  $('#btnBreakOut')?.addEventListener('click', () => setScanMode('break_out'));
  $('#btnBreakIn')?.addEventListener('click', () => setScanMode('break_in'));
  $('#btnBreakCancel')?.addEventListener('click', () => setScanMode('auto'));

  // ===== CAMERA SCANNER LOGIC =====
  let cameraObj = null; // Html5Qrcode instance
  let isCamOpen = false;

  async function toggleCamera() {
    // Detect active view (Desktop or Mobile)
    const mobView = document.getElementById('mobScanView');
    const isMobile = mobView && getComputedStyle(mobView).display !== 'none';
    const boxId = isMobile ? 'readerMob' : 'reader';

    // Buttons
    const btnTxtDesktop = $('#btnCamText');
    const btnMob = $('#btnCamToggleMob');

    const box = document.getElementById(boxId);
    if (!box) return alert('Error: Element kamera tidak ditemukan');

    if (isCamOpen) {
      // STOP
      if (cameraObj) {
        try { await cameraObj.stop(); } catch (e) { console.error('Stop error:', e); }
        try { cameraObj.clear(); } catch (e) { console.error('Clear error:', e); }
      }
      box.style.display = 'none';
      box.classList.add('hidden');

      if (btnTxtDesktop) btnTxtDesktop.textContent = "Buka Kamera";
      if (btnMob) btnMob.innerHTML = "📸 Buka Kamera";

      isCamOpen = false;
      cameraObj = null; // Destroy instance
    } else {
      // START (lazy-load Html5Qrcode on first camera open)
      if (!window.Html5Qrcode && typeof window.ensureHtml5Qrcode === 'function') {
        try { await window.ensureHtml5Qrcode(); } catch (e) { console.error(e); }
      }
      if (!window.Html5Qrcode) { alert('Library Kamera belum siap. Periksa koneksi internet.'); return; }

      box.style.display = 'block';
      box.classList.remove('hidden');

      if (btnTxtDesktop) btnTxtDesktop.textContent = "Tutup Kamera";
      if (btnMob) btnMob.innerHTML = "❌ Tutup Kamera";

      // Create fresh instance for the visible container
      try {
        cameraObj = new Html5Qrcode(boxId);
        isCamOpen = true;
        await cameraObj.start(
          { facingMode: "environment" },
          { fps: 10, qrbox: { width: 250, height: 250 } },
          (txt) => {
            // Success
            if (txt) {
              const inp = isMobile ? $('#mobScanInput') : $('#scanInput');
              if (inp) inp.value = txt;

              handleScan(txt);

              // Pause
              if (cameraObj) cameraObj.pause();
              setTimeout(() => { if (isCamOpen && cameraObj) cameraObj.resume(); }, 2500);
            }
          },
          (err) => { /* ignore frame errors */ }
        );
      } catch (err) {
        alert("Gagal akses kamera: " + err);
        isCamOpen = false;
        box.style.display = 'none';
        if (btnTxtDesktop) btnTxtDesktop.textContent = "Buka Kamera";
        if (btnMob) btnMob.textContent = "📸 Buka Kamera";
        cameraObj = null;
      }
    }
  }

  // Bind Button
  $('#btnCamToggle')?.addEventListener('click', toggleCamera);
  window.toggleCamera = toggleCamera; // Expose for Mobile Button


  // HELPER: Centralized Late Logic (Phase 3)
  function calculateLateStatus(emp, ts, shiftCode) {
    if (!shiftCode || shiftCode === 'OFF') return false;
    const sDef = (window.shifts && window.shifts[shiftCode]) ? window.shifts[shiftCode] : null;
    if (!sDef || !sDef.start) return false;

    // Construct Start Time for the Shift Day
    const baseDay = scheduleDateFor(shiftCode, new Date(ts));
    const [sh, sm] = sDef.start.split(':').map(Number);
    const shiftStart = new Date(baseDay);
    shiftStart.setHours(sh, sm, 0, 0);

    // Tolerance 5 Minutes
    return ts >= (shiftStart.getTime() + 5 * 60 * 1000);
  }
  window.calculateLateStatus = calculateLateStatus;

  // Double Scan Prevention Map (NID -> Timestamp)
  const lastScanMap = new Map();

  function showSuccessOverlay(emp, statusText) {
    let overlay = document.getElementById('scanSuccessOverlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'scanSuccessOverlay';
      overlay.style.cssText = `
        position: fixed; top: 0; left: 0; width: 100%; height: 100%;
        background: #10b981; z-index: 99999; display: flex;
        flex-direction: column; align-items: center; justify-content: center;
        color: white; opacity: 0; transition: opacity 0.2s; pointer-events: none;
      `;
      overlay.innerHTML = `
        <div style="font-size: 5rem;">✅</div>
        <h1 style="font-size: 2.5rem; margin: 10px 0; font-weight: 800;">BERHASIL</h1>
        <div id="overlayEmpName" style="font-size: 1.5rem; font-weight: 500;"></div>
        <div id="overlayStatus" style="font-size: 1.2rem; opacity: 0.9; margin-top:5px; text-transform:uppercase"></div>
      `;
      document.body.appendChild(overlay);
    }

    // Update Content
    overlay.querySelector('#overlayEmpName').textContent = emp.name;
    overlay.querySelector('#overlayStatus').textContent = statusText;

    // Show
    overlay.style.opacity = '1';
    overlay.style.pointerEvents = 'all'; // Block clicks

    // Play Sound if available
    // const audio = new Audio('assets/beep.mp3'); audio.play().catch(()=>{});

    // Hide after 1.5s
    setTimeout(() => {
      overlay.style.opacity = '0';
      overlay.style.pointerEvents = 'none';
    }, 1500);
  }

  function handleScan(raw) {
    window.handleScan = handleScan; // Auto-expose self for external calls
    const parsed = parseRaw(raw); const ts = now(); const emp = findEmp(parsed);
    if (!emp) {
      toast('Karyawan tidak ditemukan di database.');
      renderScanPreview({ nid: parsed?.nid || '—', name: 'Tidak ditemukan', title: '—', company: '—', shift: '—', photo: '' }, null);
      const pill = $('#scanShiftCheck'); if (pill) { pill.textContent = 'Belum terdaftar'; pill.className = 'pill light danger'; }
      $('#scanTs') && ($('#scanTs').textContent = fmtTs(ts)); return;
    }

    if (emp.status === 'Non-Aktif') {
      toast('Karyawan berstatus Non-Aktif. Scan ditolak.');
      renderScanPreview(emp, null);
      const pill = $('#scanShiftCheck'); if (pill) { pill.textContent = 'Status: Non-Aktif'; pill.className = 'pill light danger'; }
      $('#scanTs') && ($('#scanTs').textContent = fmtTs(ts)); return;
    }

    // === DOUBLE SCAN PREVENTION (7 Seconds Cooldown) ===
    const lastTime = lastScanMap.get(emp.nid) || 0;
    if (ts.getTime() - lastTime < 7000) {
      toast(`⏳ Tunggu 7 detik sebelum scan ${emp.name} lagi.`);
      return;
    }
    lastScanMap.set(emp.nid, ts.getTime());

    let effShift = effectiveShiftFor(emp, ts);
    let noteOverride = ''; if (effShift === 'OFF') { noteOverride = 'Libur'; }

    // Logic Break vs Auto
    let status = 'datang';
    if (scanMode === 'break_out') {
      status = 'break_out';
      noteOverride = 'Izin Keluar / Istirahat';
    } else if (scanMode === 'break_in') {
      status = 'break_in';
      noteOverride = 'Kembali dari Istirahat';
    } else {
      status = nextStatusFor(emp.nid);

      // === CONTEXT AWARE LOGIC: Night Shift Detection (DATA PRIORITY) ===
      // Philosophy: If they scanned IN yesterday (or late night) and haven't scanned OUT,
      // it MUST be a checkout, regardless of what the Roster says for today.

      // 1. Get Global Last Record for this person
      const lastRec = attendance.slice().reverse().find(a => a.nid === emp.nid);

      if (lastRec && lastRec.status === 'datang') {
        // Calculate hours since last scan
        const hoursSinceLast = (ts.getTime() - lastRec.ts) / (1000 * 60 * 60);

        // Conditions:
        // A. It's Morning (< 14:00) - Typical Night Shift checkout time.
        // B. Last scan was recent (< 20 hours) but not too recent (avoid double tap).
        // C. Last scan was NOT today (Must be a cross-day shift).
        // D. Last scan was ACTUALLY for Shift Malam ('M') or late at night.
        const isSameDay = new Date(lastRec.ts).getDate() === ts.getDate();
        const wasNightShift = lastRec.shift === 'M' || new Date(lastRec.ts).getHours() >= 18;

        if (ts.getHours() < 14 && hoursSinceLast < 20 && !isSameDay && wasNightShift) {
          console.log(`Context-Aware: Detected Night Shift Checkout for ${emp.name}. Gap: ${hoursSinceLast.toFixed(1)}h`);

          status = 'pulang';
          // CRITICAL: Force Shift 'M' so validation runs against Night Shift Rules (End 07:30)
          // This fixes the "Outside Shift" bug when Roster says "OFF" or "P"
          effShift = 'M';
          noteOverride = 'Pulang Shift Malam (Auto-Detected)';
        } else if (!isSameDay && !wasNightShift) {
           // If it's a new day and they didn't work the night shift yesterday,
           // we assume they just forgot to check out yesterday.
           // So today is a fresh IN (Datang).
           status = 'datang';
        }
      }
    }

    const sWin = effShift === 'OFF' ? null : shiftWindow(effShift);
    const inWin = sWin ? isInWindow(minutesOf(ts), sWin) : false;

    // === Late calc yang akurat (berdasarkan tanggal basis shift) ===
    // === Late calc yang akurat (berdasarkan tanggal basis shift) ===
    let late = false;
    if (effShift !== 'OFF' && status === 'datang' && sWin) {
      late = calculateLateStatus(emp, ts.getTime(), effShift);
    }

    // Reset mode back to auto after scan
    if (scanMode !== 'auto') setScanMode('auto');

    const rec = {
      ts: ts.getTime(), status,
      nid: emp.nid, name: emp.name, title: emp.title, company: emp.company,
      shift: effShift, okShift: inWin,
      note: noteOverride || (status === 'datang' ? (late ? 'Terlambat' : 'On-time') : '—') + (inWin ? '' : ' • Di luar jam shift'),
      late: !!late
    };

    attendance.push(rec); save(LS_ATT, attendance); syncGlobals();

    // Show Success Overlay
    showSuccessOverlay(emp, status === 'datang' ? 'MASUK' : (status === 'pulang' ? 'PULANG' : status));
    pushAttendance(rec);
    renderScanPreview(emp, rec); renderScanTable(); renderDashboard(); updateScanLiveCircle(true);
    window.dispatchEvent(new Event('scan:saved'));
    window.dispatchEvent(new Event('attendance:changed'));
    window.dispatchEvent(new Event('attendance:update'));
    renderScanStats();
  }

  // Explicitly expose handleScan to window for mobile-camera.js
  window.handleScan = handleScan;

  // == NEW REPORT: Analisis Izin/Istirahat (Full Page — 100% Accuracy Engine) ==
  let analysisListenersBound = false;

  function renderAnalysisPage() {
    // Default month to current if empty
    const mPicker = $('#filterAnalysisMonth');
    if (mPicker && !mPicker.value) mPicker.value = todayISO().slice(0, 7);

    // Populate Company Filter (preserving current selection)
    const cSel = $('#filterAnalysisCompany');
    if (cSel) {
      const currentVal = cSel.value;
      const companies = [...new Set(employees.map(e => (e.company || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'id'));
      cSel.innerHTML = '<option value="">Semua Perusahaan</option>' +
        companies.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
      if (currentVal && companies.includes(currentVal)) cSel.value = currentVal;
    }

    if (!analysisListenersBound) {
      analysisListenersBound = true;
      $('#filterAnalysisMonth')?.addEventListener('change', () => window.renderBreakAnalysis());
      $('#filterAnalysisCompany')?.addEventListener('change', () => window.renderBreakAnalysis());
      $('#filterAnalysisSearch')?.addEventListener('input', () => window.renderBreakAnalysis(true));
    }

    // Auto-load current month immediately when opening the page
    window.renderBreakAnalysis();
  }

  // Human readable duration
  function formatDuration(mins) {
    const mTotal = Math.max(0, Math.round(mins || 0));
    if (mTotal < 60) return mTotal + 'm';
    const h = Math.floor(mTotal / 60);
    const m = mTotal % 60;
    return m > 0 ? `${h}j ${m}m` : `${h}j`;
  }

  // SINGLE SOURCE OF TRUTH for Break Analysis UI & PDF Export (100% identical!)
  async function computeBreakAnalysisData(monthStr, companyFilter, skipFetch = false) {
    const parts = String(monthStr || '').split('-').map(Number);
    if (parts.length !== 2 || parts.some(isNaN)) {
      return { sorted: [], totalSessions: 0, completedSessions: 0, pendingSessions: 0, totalDurationMins: 0, avgDurationMins: 0 };
    }
    const [year, month] = parts;
    const start = new Date(year, month - 1, 1, 0, 0, 0, 0).getTime();
    const end = new Date(year, month, 0, 23, 59, 59, 999).getTime();

    // Fetch full paginated history with -24h lookback & +12h lookahead (catches cross-month returns!)
    if (!skipFetch && typeof window.ensureHistory === 'function') {
      await window.ensureHistory(start - 86400000, end + (12 * 3600 * 1000));
    }

    const empMap = new Map();
    (window.employees || employees || []).forEach(e => {
      if (e && e.nid) empMap.set(String(e.nid).trim(), e);
    });

    const targetComp = String(companyFilter || '').trim();
    const rawList = (window.attendance || attendance || [])
      .filter(a => {
        if (!a || a.isGhost) return false;
        const ts = Number(a.ts);
        if (isNaN(ts) || ts < (start - 86400000) || ts > (end + 12 * 3600 * 1000)) return false;
        return a.status === 'break_out' || a.status === 'break_in' || a.status === 'pulang' || a.status === 'datang';
      })
      .map(a => ({ ...a, ts: Number(a.ts), nid: String(a.nid || '').trim() }))
      .filter(a => a.nid !== '')
      .sort((a, b) => a.ts - b.ts);

    // Pair break_out -> break_in per NID accurately:
    // - Anti double-tap: ignore duplicate break_out within 2 minutes of an open break_out
    // - Max session duration sanity cap: 12 hours (prevents pairing across separate days!)
    // - A shift boundary ('pulang' or new 'datang') closes an open break_out as unreturned instead of pairing next day
    const MAX_BREAK_MS = 12 * 3600 * 1000;
    const DOUBLE_TAP_MS = 2 * 60 * 1000;
    const grouped = new Map();

    rawList.forEach(r => {
      const emp = empMap.get(r.nid);
      const comp = String(emp?.company || r.company || '').trim();
      const name = String(emp?.name || r.name || r.nid).trim();
      if (targetComp && comp !== targetComp) return;

      if (!grouped.has(r.nid)) {
        grouped.set(r.nid, { nid: r.nid, name, company: comp || '-', sessions: [] });
      }
      const entry = grouped.get(r.nid);
      const sessions = entry.sessions;
      const last = sessions.length > 0 ? sessions[sessions.length - 1] : null;

      if (r.status === 'break_out') {
        if (last && !last.in && !last.closedByShift && (r.ts - last.out) <= DOUBLE_TAP_MS) {
          return; // Ignore accidental double-tap break_out
        }
        sessions.push({ out: r.ts, in: null, closedByShift: false });
      } else if (r.status === 'break_in') {
        if (last && last.out && !last.in && !last.closedByShift) {
          const diff = r.ts - last.out;
          if (diff > 0 && diff <= MAX_BREAK_MS) {
            last.in = r.ts;
          }
        }
      } else if (r.status === 'pulang' || r.status === 'datang') {
        // Shift boundary: do not let a subsequent day's break_in pair with a stale open break_out
        if (last && !last.in) {
          last.closedByShift = true;
        }
      }
    });

    const sorted = [];
    grouped.forEach(val => {
      // Include sessions whose break_out happened in [start, end], OR started before start and returned in [start, end]
      const validSessions = val.sessions.filter(s => {
        if (!s.out) return false;
        if (s.out >= start && s.out <= end) return true;
        if (s.out < start && s.in && s.in >= start && s.in <= end) return true;
        return false;
      });

      if (validSessions.length > 0) {
        let empTotalMins = 0;
        let empPending = 0;
        validSessions.forEach(s => {
          if (s.out && s.in) empTotalMins += Math.round((s.in - s.out) / 60000);
          else empPending++;
        });
        sorted.push({
          nid: val.nid,
          name: val.name,
          company: val.company,
          sessions: validSessions,
          count: validSessions.length,
          totalMins: empTotalMins,
          pendingCount: empPending
        });
      }
    });

    // Sort by frequency desc, then total duration desc, then name asc
    sorted.sort((a, b) => (b.count - a.count) || (b.totalMins - a.totalMins) || a.name.localeCompare(b.name, 'id'));

    let totalSessions = 0;
    let totalDurationMins = 0;
    let completedSessions = 0;
    let pendingSessions = 0;

    sorted.forEach(row => {
      totalSessions += row.sessions.length;
      row.sessions.forEach(s => {
        if (s.out && s.in) {
          totalDurationMins += Math.round((s.in - s.out) / 60000);
          completedSessions++;
        } else {
          pendingSessions++;
        }
      });
    });

    const avgDurationMins = completedSessions > 0 ? Math.round(totalDurationMins / completedSessions) : 0;
    return { sorted, totalSessions, completedSessions, pendingSessions, totalDurationMins, avgDurationMins };
  }

  window.renderBreakAnalysis = async function (skipFetch = false) {
    const m = $('#filterAnalysisMonth')?.value;
    const c = $('#filterAnalysisCompany')?.value || '';
    const searchQ = ($('#filterAnalysisSearch')?.value || '').trim().toLowerCase();
    const tbody = $('#tableAnalysis tbody');
    if (!tbody) return;

    if (!m) { toast('Pilih bulan terlebih dahulu.'); return; }

    if (!skipFetch) {
      tbody.innerHTML = '<tr><td colspan="6" class="anl-empty-cell">⏳ Mengambil dan memverifikasi data izin keluar...</td></tr>';
    }

    const elCards = document.getElementById('analysisSummaryCards');
    if (elCards) elCards.style.display = 'grid';

    try {
      const data = await computeBreakAnalysisData(m, c, skipFetch);
      let rows = data.sorted;

      if (searchQ) {
        rows = rows.filter(r =>
          r.name.toLowerCase().includes(searchQ) ||
          r.nid.toLowerCase().includes(searchQ) ||
          r.company.toLowerCase().includes(searchQ)
        );
      }

      // Recalculate summary strictly on displayed rows so cards === table 100%!
      let shownSessions = 0, shownCompleted = 0, shownPending = 0, shownMins = 0;
      rows.forEach(r => {
        shownSessions += r.sessions.length;
        r.sessions.forEach(s => {
          if (s.out && s.in) {
            shownMins += Math.round((s.in - s.out) / 60000);
            shownCompleted++;
          } else {
            shownPending++;
          }
        });
      });
      const shownAvg = shownCompleted > 0 ? Math.round(shownMins / shownCompleted) : 0;
      const formattedAvg = shownCompleted > 0 ? formatDuration(shownAvg) : '—';

      const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
      setTxt('analysisSummaryTotalEmp', String(rows.length));
      setTxt('analysisSummaryTotalEmpSub', `${new Set(rows.map(r => r.company)).size} perusahaan tercatat`);
      setTxt('analysisSummaryTotalFreq', String(shownSessions));
      setTxt('analysisSummaryTotalFreqSub', `${shownCompleted} selesai • ${shownPending} belum kembali`);
      setTxt('analysisSummaryAvgDuration', formattedAvg);
      setTxt('analysisSummaryAvgDurationSub', shownCompleted > 0 ? `Total akumulasi: ${formatDuration(shownMins)}` : 'Belum ada sesi selesai');

      // Update Header Banner Pills
      setTxt('anlHdrPeriod', m);
      setTxt('anlHdrSessions', String(shownSessions));
      setTxt('anlHdrPending', String(shownPending));
      setTxt('anlCountPill', `${rows.length} Karyawan`);

      if (rows.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="6" class="anl-empty-cell">
              <div class="anl-empty-title">Tidak ada data izin keluar untuk periode ${esc(m)}</div>
              <div class="anl-empty-sub">${c || searchQ ? 'Coba ubah filter perusahaan atau kata kunci pencarian.' : 'Belum ada catatan scan Izin Keluar pada bulan terpilih.'}</div>
            </td>
          </tr>`;
        return;
      }

      const hm = (ts) => ts ? `${pad(new Date(ts).getHours())}:${pad(new Date(ts).getMinutes())}` : '...';
      const dt = (ts) => ts ? `${pad(new Date(ts).getDate())}/${pad(new Date(ts).getMonth() + 1)}` : '';

      // Safe toggle by row index (fixes crash on NIDs containing dots like "005050CV.TF"!)
      window.toggleExtraBreaks = function (rowKey, btn, count) {
        const extras = document.querySelectorAll(`[data-extra-row="${rowKey}"]`);
        if (extras.length === 0) return;
        const isHidden = extras[0].classList.contains('is-hidden');
        extras.forEach(el => el.classList.toggle('is-hidden', !isHidden));
        if (isHidden) {
          btn.textContent = 'Sembunyikan';
          btn.classList.add('is-expanded');
        } else {
          btn.textContent = `+${count} Sesi Lainnya`;
          btn.classList.remove('is-expanded');
        }
      };

      tbody.innerHTML = rows.map((row, i) => {
        const rank = i + 1;
        const rankCls = rank === 1 ? 'rank-1' : (rank === 2 ? 'rank-2' : (rank === 3 ? 'rank-3' : ''));
        const safeKey = `r${i}`;
        const safeNidArg = esc(row.nid).replace(/'/g, "\\'");

        const sessionHtmls = row.sessions.map((s, idx) => {
          const tDate = dt(s.out);
          const tOut = hm(s.out);
          const tIn = hm(s.in);
          const isPending = !s.in;
          const mins = (s.out && s.in) ? Math.round((s.in - s.out) / 60000) : 0;
          const isLong = !isPending && mins > 60;

          const durHtml = isPending
            ? `<span class="anl-dur-pending">(Belum Kembali)</span>`
            : `<span class="anl-dur ${isLong ? 'is-long' : ''}">(${formatDuration(mins)})</span>`;

          const chipCls = isPending ? 'anl-chip is-pending' : (isLong ? 'anl-chip is-long' : 'anl-chip');
          const hiddenAttr = idx >= 3 ? ` data-extra-row="${safeKey}"` : '';
          const hiddenCls = idx >= 3 ? ' is-hidden' : '';

          return `<div class="${chipCls}${hiddenCls}"${hiddenAttr}>
            <span class="anl-chip-date">${tDate}</span>
            <span class="anl-chip-time">${tOut}–${tIn}</span>
            ${durHtml}
            <button type="button" class="anl-chip-del" onclick="deleteBreakSession(${s.out}, ${s.in || 'null'}, '${safeNidArg}')" title="Hapus Sesi">&times;</button>
          </div>`;
        });

        let toggleBtnHtml = '';
        if (row.sessions.length > 3) {
          const extraCount = row.sessions.length - 3;
          toggleBtnHtml = `<button type="button" class="anl-toggle-btn" onclick="toggleExtraBreaks('${safeKey}', this, ${extraCount})">+${extraCount} Sesi Lainnya</button>`;
        }

        return `<tr>
          <td class="td-center"><span class="anl-rank-badge ${rankCls}">${rank}</span></td>
          <td><span class="anl-nid">${esc(row.nid)}</span></td>
          <td><div class="anl-name">${esc(row.name)}</div></td>
          <td><span class="anl-comp">${esc(row.company)}</span></td>
          <td class="td-center">
            <span class="anl-freq-pill">${row.count}x</span>
            ${row.totalMins > 0 ? `<div class="anl-freq-sub">${formatDuration(row.totalMins)}</div>` : ''}
          </td>
          <td>
            <div class="anl-chips-wrap">
              ${sessionHtmls.join('')}
              ${toggleBtnHtml}
            </div>
          </td>
        </tr>`;
      }).join('');
    } catch (error) {
      console.error('Gagal menganalisis izin:', error);
      tbody.innerHTML = `<tr><td colspan="6" class="anl-empty-cell" style="color:#b91c1c;">Gagal memuat data: ${esc(error.message)}</td></tr>`;
    }
  };

  window.deleteBreakSession = async function (tsOut, tsIn, nid) {
    if (!confirm('Apakah Anda yakin ingin menghapus data izin/istirahat ini?')) return;

    // Filter out strictly matching NID + timestamps so concurrent records of other employees are never touched
    attendance = attendance.filter(a => {
      const sameNid = !nid || String(a.nid || '').trim() === String(nid).trim();
      if (!sameNid) return true;
      return Number(a.ts) !== Number(tsOut) && (!tsIn || Number(a.ts) !== Number(tsIn));
    });
    save(LS_ATT, attendance);
    syncGlobals();

    window.renderBreakAnalysis(true);
    renderDashboard();

    try {
      await delAttendance(tsOut);
      if (tsIn) await delAttendance(tsIn);
      toast('Data izin berhasil dihapus.');
    } catch (err) {
      console.error(err);
      toast('Gagal hapus server: ' + err.message);
    }
  };

  window.exportBreakAnalysisPDF = async function () {
    if (!window.jspdf && typeof window.ensureJsPDF === 'function') {
      try { await window.ensureJsPDF(); } catch (e) { console.error(e); }
    }
    const { jsPDF } = window.jspdf || {};
    if (!jsPDF) { alert('Library jsPDF belum dimuat.'); return; }

    const m = $('#filterAnalysisMonth')?.value;
    const c = $('#filterAnalysisCompany')?.value || '';
    if (!m) { toast('Pilih bulan terlebih dahulu.'); return; }

    // Uses the EXACT same shared function as UI (including Supabase history fetch!)
    const data = await computeBreakAnalysisData(m, c, false);
    const sorted = data.sorted;
    if (sorted.length === 0) { alert('Tidak ada data untuk diekspor.'); return; }

    const doc = new jsPDF('p', 'mm', 'a4');

    // PLN NPS Corporate Navy Header + Gold Stripe
    doc.setFillColor(0, 58, 107);
    doc.rect(0, 0, 210, 24, 'F');
    doc.setFillColor(255, 209, 0);
    doc.rect(0, 24, 210, 2, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13.5);
    doc.setTextColor(255, 255, 255);
    doc.text('LAPORAN ANALISIS IZIN KELUAR & ISTIRAHAT', 14, 11);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(210, 235, 252);
    doc.text(`PT PLN Nusantara Power Services  |  Periode: ${m}  |  Filter: ${c || 'Semua Perusahaan'}`, 14, 17);
    doc.text(`Total: ${sorted.length} Karyawan, ${data.totalSessions} Sesi (Rata-rata: ${data.completedSessions > 0 ? formatDuration(data.avgDurationMins) : '-'})  |  Dicetak: ${new Date().toLocaleString('id-ID')}`, 14, 21.5);

    const headers = [['Rank', 'NID', 'Nama & Perusahaan', 'Frekuensi', 'Detail Waktu (Keluar - Kembali)']];
    const fmtDT = (ts) => {
      if (!ts) return '...';
      const d = new Date(ts);
      return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };

    const fullData = sorted.map((row, i) => {
      const detailStr = row.sessions.map(s => {
        const strOut = fmtDT(s.out);
        const strIn = s.in ? fmtDT(s.in) : '...';
        const durStr = (s.out && s.in)
          ? ` (${formatDuration(Math.round((s.in - s.out) / 60000))})`
          : ' (Belum Kembali)';
        return `${strOut} s/d ${strIn}${durStr}`;
      }).join('\n');

      return [
        i + 1,
        row.nid,
        `${row.name}\n(${row.company || '-'})`,
        `${row.count}x` + (row.totalMins > 0 ? `\n${formatDuration(row.totalMins)}` : ''),
        detailStr
      ];
    });

    doc.autoTable({
      head: headers,
      body: fullData,
      startY: 31,
      theme: 'striped',
      headStyles: { fillColor: [0, 58, 107], textColor: [255, 255, 255], fontSize: 8.5, fontStyle: 'bold' },
      styles: { fontSize: 8, cellPadding: 2.2, textColor: [15, 41, 66] },
      alternateRowStyles: { fillColor: [246, 250, 254] },
      columnStyles: {
        0: { halign: 'center', cellWidth: 12 },
        1: { cellWidth: 26 },
        2: { cellWidth: 46 },
        3: { halign: 'center', cellWidth: 20 },
        4: { cellWidth: 78 }
      }
    });

    doc.save(`Analisis_Izin_Detail_${m}.pdf`);
  };

  // ===== Employees =====
  const empTBody = $('#tableEmp tbody'); let editIdx = -1;
  // ===== Debounce Utility =====
  function debounce(func, wait) {
    let timeout;
    return function (...args) {
      const context = this;
      clearTimeout(timeout);
      timeout = setTimeout(() => func.apply(context, args), wait);
    };
  }

  // ===== Pagination State =====
  let empLimit = 50;
  const empStep = 100;
  let currentFilteredEmp = [];

  // Helper: Initials for employees without photo
  function getEmpInitials(name) {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  // Helper: Corporate group badge styling
  function getEmpGroupBadgeHtml(emp) {
    if (isEmpInactive(emp)) {
      return `<span class="emp-badge emp-badge-inactive">Non-Aktif</span>`;
    }
    const rawShift = String(emp.shift || '-').trim();
    const upper = rawShift.toUpperCase();
    let cls = 'emp-badge-daytime';
    if (upper === 'A' || upper === 'GROUP A') cls = 'emp-badge-a';
    else if (upper === 'B' || upper === 'GROUP B') cls = 'emp-badge-b';
    else if (upper === 'C' || upper === 'GROUP C') cls = 'emp-badge-c';
    else if (upper === 'D' || upper === 'GROUP D') cls = 'emp-badge-d';
    const label = upper === 'DAYTIME' ? 'Daytime' : (rawShift === '-' ? '-' : `Grup ${rawShift}`);
    return `<span class="emp-badge ${cls}">${esc(label)}</span>`;
  }

  // === BULK EMPLOYEE SELECTION STATE (OPSI 1) ===
  const selectedEmpNids = new Set();

  function updateEmpBulkBar() {
    const bar = document.getElementById('empBulkActionBar');
    if (!bar) return;

    // Bersihkan NID yang mungkin sudah dihapus
    const empByNid = new Map(employees.map(e => [String(e.nid), e]));
    for (const nid of [...selectedEmpNids]) {
      if (!empByNid.has(nid)) selectedEmpNids.delete(nid);
    }

    const totalSel = selectedEmpNids.size;
    if (totalSel === 0) {
      bar.classList.add('hidden');
      return;
    }

    let activeSel = 0, inactiveSel = 0;
    selectedEmpNids.forEach(nid => {
      const emp = empByNid.get(nid);
      if (emp && isEmpInactive(emp)) inactiveSel++;
      else activeSel++;
    });

    const badge = document.getElementById('empBulkCountBadge');
    const breakdown = document.getElementById('empBulkBreakdown');
    const btnDeact = document.getElementById('btnBulkDeactivate');
    const btnAct = document.getElementById('btnBulkActivate');

    if (badge) badge.textContent = String(totalSel);
    if (breakdown) breakdown.textContent = `${activeSel} Aktif • ${inactiveSel} Non-Aktif`;

    if (btnDeact) {
      btnDeact.classList.toggle('hidden', activeSel === 0);
      btnDeact.textContent = `Non-Aktifkan (${activeSel})`;
    }
    if (btnAct) {
      btnAct.classList.toggle('hidden', inactiveSel === 0);
      btnAct.textContent = `Aktifkan Kembali (${inactiveSel})`;
    }
    bar.classList.remove('hidden');
  }

  function syncCompanyCheckboxesUI() {
    document.querySelectorAll('#employeeListContainer .emp-company-card').forEach(card => {
      const compName = card.dataset.compName || '';
      const compCb = card.querySelector('.emp-comp-check');
      if (!compCb) return;
      const allInComp = currentFilteredEmp.filter(e => ((e.company || 'Tanpa Perusahaan').trim() || 'Tanpa Perusahaan') === compName);
      if (allInComp.length === 0) {
        compCb.checked = false;
        compCb.indeterminate = false;
        return;
      }
      const selCount = allInComp.filter(e => selectedEmpNids.has(String(e.nid))).length;
      compCb.checked = selCount === allInComp.length;
      compCb.indeterminate = selCount > 0 && selCount < allInComp.length;
    });
  }

  window.clearEmpSelection = function () {
    selectedEmpNids.clear();
    document.querySelectorAll('#employeeListContainer .emp-row-check, #employeeListContainer .emp-comp-check').forEach(cb => {
      cb.checked = false;
      cb.indeterminate = false;
    });
    document.querySelectorAll('#employeeListContainer tr.emp-row-selected').forEach(tr => tr.classList.remove('emp-row-selected'));
    updateEmpBulkBar();
  };

  window.toggleEmpCompanySelect = function (cbEl, compName) {
    const checked = !!cbEl.checked;
    const targets = currentFilteredEmp.filter(e => ((e.company || 'Tanpa Perusahaan').trim() || 'Tanpa Perusahaan') === compName);
    targets.forEach(e => {
      const id = String(e.nid);
      if (checked) selectedEmpNids.add(id);
      else selectedEmpNids.delete(id);
    });
    const card = cbEl.closest('.emp-company-card');
    if (card) {
      card.querySelectorAll('.emp-row-check').forEach(rc => {
        rc.checked = checked;
        rc.closest('tr')?.classList.toggle('emp-row-selected', checked);
      });
    }
    cbEl.indeterminate = false;
    updateEmpBulkBar();
  };

  // === BATCH UPDATE STATUS KE SUPABASE (HEMAT BANDWIDTH — HANYA KOLOM STATUS & UPDATED_AT) ===
  async function bulkUpdateEmployeeStatus(nidList, targetStatus) {
    const uniqueNids = [...new Set((nidList || []).map(x => String(x).trim()).filter(Boolean))];
    if (uniqueNids.length === 0) return false;

    const affected = employees.filter(e => uniqueNids.includes(String(e.nid)) && (targetStatus === 'Non-Aktif' ? !isEmpInactive(e) : isEmpInactive(e)));
    if (affected.length === 0) {
      toast(`Semua karyawan terpilih sudah berstatus ${targetStatus}.`);
      return false;
    }

    const sampleNames = affected.slice(0, 5).map(e => `${e.name} (${e.nid})`).join('\n• ');
    const moreText = affected.length > 5 ? `\n...dan ${affected.length - 5} karyawan lainnya.` : '';
    const actionLabel = targetStatus === 'Non-Aktif' ? 'MENONAKTIFKAN' : 'MENGAKTIFKAN KEMBALI';
    const confirmMsg = `Anda yakin ingin ${actionLabel} ${affected.length} karyawan?\n\n• ${sampleNames}${moreText}\n\n${targetStatus === 'Non-Aktif' ? 'Karyawan Non-Aktif tidak akan dihitung di Total Karyawan & tidak bisa scan gerbang, namun riwayat absensi lama tetap tersimpan.' : 'Karyawan akan kembali masuk hitungan aktif & dapat scan gerbang.'}`;

    if (!confirm(confirmMsg)) return false;

    const affectedNids = affected.map(e => e.nid);
    const updatedAt = new Date().toISOString();

    // 1. Push batch ke Supabase dulu (chunk 150 NID per request agar cepat & aman)
    if (sb) {
      toast(`⏳ Menyimpan perubahan status ${affectedNids.length} karyawan ke Cloud...`);
      const CHUNK = 150;
      for (let i = 0; i < affectedNids.length; i += CHUNK) {
        const slice = affectedNids.slice(i, i + CHUNK);
        const { error } = await sb.from('employees')
          .update({ status: targetStatus, updated_at: updatedAt })
          .in('nid', slice);
        if (error) {
          console.error('bulkUpdateEmployeeStatus Supabase error:', error);
          alert(`Gagal menyimpan perubahan massal ke Cloud:\n${error.message}`);
          return false;
        }
      }
    }

    // 2. Setelah server sukses, perbarui lokal & seluruh tampilan secara konsisten
    const nidSet = new Set(affectedNids.map(String));
    employees.forEach(e => {
      if (nidSet.has(String(e.nid))) e.status = targetStatus;
    });
    save(LS_EMP, employees);
    syncGlobals();
    selectedEmpNids.clear();
    updateEmpBulkBar();
    renderEmployees(true);
    renderDashboard();
    window.dispatchEvent(new Event('data:synced'));

    toast(`✅ ${affectedNids.length} karyawan berhasil diubah menjadi ${targetStatus}.`);
    return true;
  }

  window.runBulkStatusUpdate = async function (targetStatus) {
    const nids = [...selectedEmpNids];
    await bulkUpdateEmployeeStatus(nids, targetStatus);
  };

  // === OPSI 2: DETEKSI KARYAWAN TIDAK PERNAH SCAN > X HARI ===
  let _dormantLastScanMap = null; // Map<nid, latestTs>
  let _dormantLastFetchedAt = 0;
  let _dormantCandidates = [];
  const _dormantSelected = new Set();

  async function fetchLastScanMapForDormant(forceCloud = false) {
    const map = new Map();
    const addRec = (nid, ts) => {
      const k = String(nid || '').trim();
      const t = Number(ts);
      if (!k || isNaN(t)) return;
      const prev = map.get(k);
      if (!prev || t > prev) map.set(k, t);
    };

    // 1. Masukkan data lokal terlebih dahulu
    (attendance || []).forEach(a => {
      if (a && !a.isGhost) addRec(a.nid, a.ts);
    });

    // 2. Tarik ringkasan (nid, ts) dari Supabase 120 hari terakhir (ringan — hanya 2 kolom!)
    const cacheFresh = _dormantLastScanMap && (Date.now() - _dormantLastFetchedAt < 5 * 60 * 1000);
    if (!forceCloud && cacheFresh) {
      _dormantLastScanMap.forEach((t, k) => addRec(k, t));
      return map;
    }

    if (sb) {
      const since120 = Date.now() - (120 * 24 * 3600 * 1000);
      const PAGE = 1000;
      let from = 0;
      while (true) {
        const { data, error } = await sb.from('attendance')
          .select('nid, ts')
          .gte('ts', since120)
          .order('ts', { ascending: false })
          .range(from, from + PAGE - 1);
        if (error) {
          console.warn('Dormant attendance query warning:', error);
          break;
        }
        if (!data || data.length === 0) break;
        data.forEach(r => addRec(r.nid, r.ts));
        if (data.length < PAGE || from >= 30000) break;
        from += PAGE;
      }
      _dormantLastScanMap = new Map(map);
      _dormantLastFetchedAt = Date.now();
    }
    return map;
  }

  function renderDormantTable() {
    const tbody = document.getElementById('dormantTableBody');
    const compFilter = document.getElementById('dormantCompanyFilter')?.value || '';
    const q = (document.getElementById('dormantSearchInput')?.value || '').trim().toLowerCase();
    const statusEl = document.getElementById('dormantStatusText');
    const selPill = document.getElementById('dormantSelectedPill');
    const btnDeact = document.getElementById('btnDormantDeactivate');
    const checkAll = document.getElementById('dormantCheckAll');
    if (!tbody) return;

    const visible = _dormantCandidates.filter(c => {
      if (compFilter && c.company !== compFilter) return false;
      if (q && !(c.name + ' ' + c.nid + ' ' + c.company + ' ' + c.title).toLowerCase().includes(q)) return false;
      return true;
    });

    const daysVal = document.getElementById('dormantDaysSelect')?.value || '30';
    const labelMode = daysVal === 'never' ? 'belum ada log scan (120 hari terakhir)' : `tidak scan > ${daysVal} hari`;
    if (statusEl) {
      statusEl.textContent = `Ditemukan ${visible.length} karyawan aktif ${labelMode}`;
    }

    if (visible.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="dormant-empty">🎉 Tidak ada karyawan aktif yang memenuhi kriteria ini. Semua karyawan aktif rutin melakukan scan!</td></tr>`;
    } else {
      tbody.innerHTML = visible.map(c => {
        const checked = _dormantSelected.has(c.nid) ? 'checked' : '';
        const lastBadge = c.lastTs
          ? `<span class="dormant-age-badge warn">${c.daysAgo} hari lalu</span><div class="dormant-date-sub">${new Date(c.lastTs).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })}</div>`
          : `<span class="dormant-age-badge danger">Tidak Ada Log</span><div class="dormant-date-sub">&gt; 120 hari / belum pernah</div>`;
        return `
          <tr class="${checked ? 'emp-row-selected' : ''}">
            <td style="text-align:center;"><input type="checkbox" class="dormant-row-cb" data-nid="${esc(c.nid)}" ${checked}></td>
            <td><span class="emp-nid-text">${esc(c.nid)}</span></td>
            <td>
              <div class="dormant-emp-name">${esc(c.name)}</div>
              <div class="dormant-emp-job">${esc(c.title || '—')} • ${esc(c.shift || '-')}</div>
            </td>
            <td>${esc(c.company)}</td>
            <td>${lastBadge}</td>
          </tr>`;
      }).join('');
    }

    const visSelCount = visible.filter(c => _dormantSelected.has(c.nid)).length;
    if (checkAll) {
      checkAll.checked = visible.length > 0 && visSelCount === visible.length;
      checkAll.indeterminate = visSelCount > 0 && visSelCount < visible.length;
    }
    if (selPill) selPill.textContent = `${_dormantSelected.size} dipilih`;
    if (btnDeact) {
      btnDeact.disabled = _dormantSelected.size === 0;
      btnDeact.textContent = `Non-Aktifkan Terpilih (${_dormantSelected.size})`;
    }
  }

  window.runDormantScan = async function (forceCloud = false) {
    const tbody = document.getElementById('dormantTableBody');
    const statusEl = document.getElementById('dormantStatusText');
    const btnScan = document.getElementById('btnRunDormantCheck');
    const daysVal = document.getElementById('dormantDaysSelect')?.value || '30';

    if (tbody) tbody.innerHTML = `<tr><td colspan="5" class="dormant-empty">⏳ Memeriksa riwayat absensi dari database...</td></tr>`;
    if (statusEl) statusEl.textContent = 'Menghitung tanggal scan terakhir karyawan aktif...';
    if (btnScan) btnScan.disabled = true;

    try {
      const lastMap = await fetchLastScanMapForDormant(forceCloud);
      const nowMs = Date.now();
      const daysNum = daysVal === 'never' ? null : Number(daysVal);
      const cutoffMs = daysNum ? (nowMs - daysNum * 24 * 3600 * 1000) : null;

      const activeList = employees.filter(e => e && e.nid && !isEmpInactive(e));
      _dormantCandidates = [];

      activeList.forEach(e => {
        const nid = String(e.nid).trim();
        const lastTs = lastMap.get(nid) || null;
        const isDormant = daysVal === 'never'
          ? !lastTs
          : (!lastTs || lastTs < cutoffMs);
        if (isDormant) {
          const daysAgo = lastTs ? Math.floor((nowMs - lastTs) / (24 * 3600 * 1000)) : 9999;
          _dormantCandidates.push({
            nid,
            name: e.name || nid,
            title: e.title || '',
            company: (e.company || 'Tanpa Perusahaan').trim() || 'Tanpa Perusahaan',
            shift: e.shift || '-',
            lastTs,
            daysAgo
          });
        }
      });

      // Urutkan dari yang paling lama tidak scan (belum pernah scan di paling atas)
      _dormantCandidates.sort((a, b) => b.daysAgo - a.daysAgo || a.company.localeCompare(b.company) || a.name.localeCompare(b.name));

      // Populate company filter dropdown
      const compSel = document.getElementById('dormantCompanyFilter');
      if (compSel) {
        const prevVal = compSel.value;
        const comps = [...new Set(_dormantCandidates.map(c => c.company))].sort();
        compSel.innerHTML = '<option value="">Semua Perusahaan (' + comps.length + ')</option>' +
          comps.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
        if (comps.includes(prevVal)) compSel.value = prevVal;
      }

      // Reset selection to empty so admin consciously selects (or clicks Pilih Semua)
      _dormantSelected.clear();
      renderDormantTable();
    } finally {
      if (btnScan) btnScan.disabled = false;
    }
  };

  window.openDormantModal = function () {
    const dlg = document.getElementById('dormantEmpModal');
    if (!dlg) return;
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', 'open');
    window.runDormantScan(false);
  };

  window.deactivateSelectedDormant = async function () {
    const nids = [..._dormantSelected];
    if (nids.length === 0) return;
    const ok = await bulkUpdateEmployeeStatus(nids, 'Non-Aktif');
    if (ok) {
      _dormantSelected.clear();
      await window.runDormantScan(false);
    }
  };

  // Bind Dormant Modal Events once
  document.getElementById('dormantDaysSelect')?.addEventListener('change', () => window.runDormantScan(false));
  document.getElementById('dormantCompanyFilter')?.addEventListener('change', () => renderDormantTable());
  document.getElementById('dormantSearchInput')?.addEventListener('input', debounce(() => renderDormantTable(), 180));
  document.getElementById('dormantCheckAll')?.addEventListener('change', (e) => {
    const checked = !!e.target.checked;
    document.querySelectorAll('#dormantTableBody .dormant-row-cb').forEach(cb => {
      cb.checked = checked;
      const nid = cb.dataset.nid;
      if (checked) _dormantSelected.add(nid);
      else _dormantSelected.delete(nid);
      cb.closest('tr')?.classList.toggle('emp-row-selected', checked);
    });
    const selPill = document.getElementById('dormantSelectedPill');
    const btnDeact = document.getElementById('btnDormantDeactivate');
    if (selPill) selPill.textContent = `${_dormantSelected.size} dipilih`;
    if (btnDeact) {
      btnDeact.disabled = _dormantSelected.size === 0;
      btnDeact.textContent = `Non-Aktifkan Terpilih (${_dormantSelected.size})`;
    }
  });
  document.getElementById('dormantTableBody')?.addEventListener('change', (e) => {
    const cb = e.target.closest('.dormant-row-cb');
    if (!cb) return;
    const nid = cb.dataset.nid;
    if (cb.checked) _dormantSelected.add(nid);
    else _dormantSelected.delete(nid);
    cb.closest('tr')?.classList.toggle('emp-row-selected', cb.checked);
    renderDormantTable();
  });

  function renderEmployees(reset = true) {
    const container = document.getElementById('employeeListContainer');
    if (!container) return;

    if (reset) {
      container.innerHTML = '';
      empLimit = empStep;
      const q = $('#searchEmp')?.value?.toLowerCase().trim() || '';
      const gr = $('#filterEmpGroup')?.value || ''; // Group filter
      const showInactive = $('#showInactiveEmp')?.checked;

      currentFilteredEmp = employees.filter(e => {
        // 1. Text Search
        const matchText = (e.nid + ' ' + e.name + ' ' + (e.title || '') + ' ' + (e.company || '')).toLowerCase().includes(q);
        // 2. Group Filter
        const matchGroup = gr ? (e.shift === gr) : true;
        // 3. Status Filter
        const matchStatus = showInactive ? true : !isEmpInactive(e);

        return matchText && matchGroup && matchStatus;
      });
      currentFilteredEmp.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    }

    // Update KPI Header Summary
    const totalActiveCount = employees.filter(e => !isEmpInactive(e)).length;
    const totalCompaniesCount = new Set(currentFilteredEmp.map(e => (e.company || 'Tanpa Perusahaan').trim())).size;
    const elTot = document.getElementById('empStatTotal');
    const elComp = document.getElementById('empStatCompanies');
    const elShow = document.getElementById('empStatShowing');
    if (elTot) elTot.textContent = totalActiveCount;
    if (elComp) elComp.textContent = totalCompaniesCount;
    if (elShow) elShow.textContent = currentFilteredEmp.length;

    if (currentFilteredEmp.length === 0) {
      container.innerHTML = `
        <div class="emp-empty-state">
          <div class="emp-empty-icon">🔍</div>
          <div class="emp-empty-title">Tidak ada data karyawan ditemukan</div>
          <div class="emp-empty-sub">Coba ubah kata kunci pencarian atau filter grup di atas.</div>
        </div>`;
      updateEmpBulkBar();
      return;
    }

    // Slice data for this chunk
    const showing = currentFilteredEmp.slice(0, empLimit);
    const more = currentFilteredEmp.length > empLimit;

    // Group by Company
    const groups = {};
    showing.forEach(e => {
      const company = (e.company || 'Tanpa Perusahaan').trim() || 'Tanpa Perusahaan';
      if (!groups[company]) groups[company] = [];
      groups[company].push(e);
    });

    // Total count per company across all filtered records (for accurate badge & Select-All)
    const totalByComp = {};
    const selectedByComp = {};
    currentFilteredEmp.forEach(e => {
      const company = (e.company || 'Tanpa Perusahaan').trim() || 'Tanpa Perusahaan';
      totalByComp[company] = (totalByComp[company] || 0) + 1;
      if (selectedEmpNids.has(String(e.nid))) {
        selectedByComp[company] = (selectedByComp[company] || 0) + 1;
      }
    });

    let fullHtml = '';
    const companies = Object.keys(groups).sort();
    const getCState = (k) => localStorage.getItem('COLLAPSE_' + k) === '1';

    // Crisp SVG icons for action buttons
    const icoView = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;
    const icoEdit = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>`;
    const icoCard = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"></rect><circle cx="9" cy="10" r="2"></circle><path d="M15 8h2"></path><path d="M15 12h2"></path><path d="M7 16h10"></path></svg>`;
    const icoDel  = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`;
    const icoBldg = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18"></path><path d="M5 21V7l8-4v18"></path><path d="M19 21V11l-6-4"></path><path d="M9 9h1"></path><path d="M9 13h1"></path><path d="M9 17h1"></path></svg>`;
    const icoChev = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>`;

    companies.forEach(comp => {
      const list = groups[comp];
      list.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
      const key = 'EMP_' + comp.replace(/[^a-zA-Z0-9]+/g, '_');
      const isHidden = getCState(key);
      const totalInComp = totalByComp[comp] || list.length;
      const selInComp = selectedByComp[comp] || 0;
      const allCompChecked = totalInComp > 0 && selInComp === totalInComp;
      const countText = list.length < totalInComp ? `${list.length} dari ${totalInComp} Karyawan` : `${list.length} Karyawan`;
      const safeCompJs = comp.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

      let tableHtml = `
      <div class="card emp-company-card ${isHidden ? 'is-collapsed' : ''}" data-comp-key="${key}" data-comp-name="${esc(comp)}">
        <div class="emp-company-header" onclick="window.toggleEmpCompanyCard(this, '${key}')">
          <div class="emp-company-left">
            <label class="emp-comp-check-wrap" onclick="event.stopPropagation()" title="Pilih semua karyawan di ${esc(comp)}">
              <input type="checkbox" class="emp-comp-check" ${allCompChecked ? 'checked' : ''} onchange="window.toggleEmpCompanySelect(this, '${safeCompJs}')">
            </label>
            <div class="emp-company-icon">${icoBldg}</div>
            <div class="emp-company-meta">
              <div class="emp-company-name">${esc(comp)}</div>
              <div class="emp-company-sub">
                <span class="emp-count-pill">${countText}</span>
              </div>
            </div>
          </div>
          <div class="emp-company-toggle arrow" aria-label="Toggle">${icoChev}</div>
        </div>
        <div class="company-body table-wrap ${isHidden ? 'hidden' : ''}">
          <table class="emp-table">
            <colgroup>
              <col class="col-check">
              <col class="col-photo">
              <col class="col-nid">
              <col class="col-name">
              <col class="col-job">
              <col class="col-shift">
              <col class="col-action">
            </colgroup>
            <thead>
              <tr>
                <th class="th-check" title="Pilih">✓</th>
                <th data-i18n="col_photo">Foto</th>
                <th data-i18n="table_nid">NID</th>
                <th data-i18n="table_name">Nama</th>
                <th data-i18n="col_job">Jabatan</th>
                <th data-i18n="table_shift">Grup</th>
                <th class="th-action" data-i18n="table_action">Aksi</th>
              </tr>
            </thead>
            <tbody>
      `;

      list.forEach(e => {
        const isInactive = isEmpInactive(e);
        const isSelected = selectedEmpNids.has(String(e.nid));
        const rowClass = [isInactive ? 'emp-row-inactive' : '', isSelected ? 'emp-row-selected' : ''].filter(Boolean).join(' ');
        const groupLabel = getEmpGroupBadgeHtml(e);
        const safeNid = esc(e.nid || '-');
        const safeName = esc(e.name || '-');
        const safeTitle = (e.title && String(e.title).trim()) ? esc(e.title) : '<span class="emp-muted-dash">—</span>';
        const avatarHtml = e.photo
          ? `<div class="emp-avatar has-photo" style="background-image:url('${esc(e.photo)}')"></div>`
          : `<div class="emp-avatar emp-avatar-initials">${esc(getEmpInitials(e.name))}</div>`;

        tableHtml += `
          <tr class="${rowClass}">
            <td class="td-check" data-label="Pilih">
              <input type="checkbox" class="emp-row-check" data-nid="${safeNid}" ${isSelected ? 'checked' : ''} aria-label="Pilih ${safeName}">
            </td>
            <td data-label="Foto">${avatarHtml}</td>
            <td data-label="NID"><span class="emp-nid-text">${safeNid}</span></td>
            <td data-label="Nama"><span class="emp-name-text" title="${safeName}">${safeName}</span></td>
            <td data-label="Jabatan"><span class="emp-job-text">${safeTitle}</span></td>
            <td data-label="Grup">${groupLabel}</td>
            <td data-label="Aksi">
              <div class="emp-action-bar">
                <button type="button" class="btn small emp-act-btn act-view" data-act="view" data-id="${safeNid}" title="Lihat Detail">${icoView}</button>
                <button type="button" class="btn small emp-act-btn act-edit" data-act="edit" data-id="${safeNid}" title="Edit Data">${icoEdit}</button>
                <button type="button" class="btn small emp-act-btn act-card" data-act="barcode" data-id="${safeNid}" title="Unduh ID Card / QR">${icoCard}</button>
                <button type="button" class="btn small emp-act-btn act-del" data-act="del" data-id="${safeNid}" title="Hapus Karyawan">${icoDel}</button>
              </div>
            </td>
          </tr>
        `;
      });
      tableHtml += `</tbody></table></div></div>`;
      fullHtml += tableHtml;
    });

    if (more) {
      fullHtml += `
      <div class="emp-load-more-wrap">
        <button type="button" class="btn primary emp-btn-loadmore" id="btnLoadMoreEmp" onclick="loadMoreEmp()">⬇️ Muat Lebih Banyak (${currentFilteredEmp.length - empLimit} tersisa)</button>
      </div>
    `;
    }

    container.innerHTML = fullHtml;
    syncCompanyCheckboxesUI();
    updateEmpBulkBar();

    // Update toggle-all button label
    const toggleAllBtn = document.getElementById('btnToggleAllEmpComp');
    if (toggleAllBtn) {
      const allCollapsed = companies.length > 0 && companies.every(c => getCState('EMP_' + c.replace(/[^a-zA-Z0-9]+/g, '_')));
      toggleAllBtn.textContent = allCollapsed ? '↕ Buka Semua' : '↕ Lipat Semua';
    }

    if (window.translationManager) {
      window.translationManager.applyLanguage(window.translationManager.currentLang);
    }
  }

  window.toggleEmpCompanyCard = function (headerEl, key) {
    const card = headerEl.closest('.emp-company-card');
    if (!card) return;
    const body = card.querySelector('.company-body');
    if (!body) return;
    body.classList.toggle('hidden');
    const isHidden = body.classList.contains('hidden');
    card.classList.toggle('is-collapsed', isHidden);
    localStorage.setItem('COLLAPSE_' + key, isHidden ? '1' : '0');
  };

  window.toggleAllEmpCompanies = function () {
    const cards = document.querySelectorAll('#employeeListContainer .emp-company-card');
    if (!cards.length) return;
    const anyOpen = [...cards].some(c => !c.classList.contains('is-collapsed'));
    const nextCollapse = anyOpen;
    cards.forEach(card => {
      const body = card.querySelector('.company-body');
      const key = card.dataset.compKey;
      if (body) body.classList.toggle('hidden', nextCollapse);
      card.classList.toggle('is-collapsed', nextCollapse);
      if (key) localStorage.setItem('COLLAPSE_' + key, nextCollapse ? '1' : '0');
    });
    const btn = document.getElementById('btnToggleAllEmpComp');
    if (btn) btn.textContent = nextCollapse ? '↕ Buka Semua' : '↕ Lipat Semua';
  };

  window.loadMoreEmp = function () {
    empLimit += empStep;
    renderEmployees(false); // Render false = keep filtering, just expand limit
  };
  // Debounce Search
  $('#searchEmp')?.addEventListener('input', debounce(() => {
    renderEmployees(true);
  }, 300));

  // === Event Delegation for Employee List Checkboxes & Actions ===
  $('#employeeListContainer')?.addEventListener('change', e => {
    const cb = e.target.closest('.emp-row-check');
    if (!cb) return;
    const nid = String(cb.dataset.nid || '');
    if (!nid) return;
    if (cb.checked) selectedEmpNids.add(nid);
    else selectedEmpNids.delete(nid);
    cb.closest('tr')?.classList.toggle('emp-row-selected', cb.checked);
    syncCompanyCheckboxesUI();
    updateEmpBulkBar();
  });

  $('#employeeListContainer')?.addEventListener('click', async e => {
    const btn = e.target.closest('.btn'); // Handle button clicks only
    if (!btn) return;
    const act = btn.dataset.act;
    const nid = btn.dataset.id;
    if (!act || !nid) return;

    const emp = employees.find(x => x.nid === nid);
    const idx = employees.findIndex(x => x.nid === nid);
    if (!emp) return;

    if (act === 'edit') {
      openEmp(emp, idx);
    } else if (act === 'view') {
      showEmployeeDetail(emp);
    } else if (act === 'del') {
      if (confirm(`Hapus karyawan ${emp.name}?`)) {
        employees.splice(idx, 1);
        save(LS_EMP, employees); syncGlobals();
        delEmployee(nid); // Sync delete
        renderEmployees(); renderDashboard();
        toast('Karyawan dihapus.');
      }
    } else if (act === 'barcode') {
      dlBarcode(emp);
    }
  });

  function setCompanyUI(companyText = '') {
    const sel = $('#fCompanySel'); const wrap = $('#wrapCompanyOther'); const other = $('#fCompanyOther');
    if (!sel) return;
    const options = [...sel.options].map(o => o.value || o.textContent);
    const norm = s => String(s || '').trim().toLowerCase();
    if (!companyText) { sel.value = ''; wrap.classList.add('hidden'); other.value = ''; return; }
    const match = options.find(v => norm(v) === norm(companyText));
    if (match && match !== 'OTHER') { sel.value = match; wrap.classList.add('hidden'); other.value = ''; }
    else { sel.value = 'OTHER'; wrap.classList.remove('hidden'); other.value = companyText; }
  }
  function readCompanyFromUI() {
    const sel = $('#fCompanySel'); if (!sel) return '';
    if (sel.value === 'OTHER') return $('#fCompanyOther').value.trim();
    return sel.value || '';
  }
  $('#fCompanySel')?.addEventListener('change', () => {
    const wrap = $('#wrapCompanyOther');
    if ($('#fCompanySel').value === 'OTHER') { wrap.classList.remove('hidden'); }
    else { wrap.classList.add('hidden'); $('#fCompanyOther').value = ''; }
  });

  // Camera
  let camStream = null, camFacing = 'user', camDataUrl = null;
  function stopCam() { camStream?.getTracks()?.forEach(t => t.stop()); camStream = null; }
  async function startCam(facing = 'user') {
    stopCam();
    camFacing = facing;
    const base = { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: { ideal: facing } };
    try { camStream = await navigator.mediaDevices.getUserMedia({ video: { ...base, facingMode: { exact: facing } }, audio: false }); }
    catch { camStream = await navigator.mediaDevices.getUserMedia({ video: base, audio: false }); }
    const v = $('#camVideo'); v.srcObject = camStream; await v.play();
  }
  function ensureCamDialog() {
    let dlg = $('#camDialog');
    if (dlg) return dlg;
    dlg = document.createElement('dialog'); dlg.id = 'camDialog'; dlg.className = 'camdlg';
    dlg.innerHTML = `
      <div class="cam-box">
        <div class="cam-head"><span>Ambil Foto</span><button class="btn" id="camClose">Tutup</button></div>
        <div class="cam-view"><video id="camVideo" autoplay playsinline muted></video></div>
        <div class="cam-actions">
          <div style="display:flex;gap:8px">
            <button class="btn" id="camSwitch">🔁 Tukar Kamera</button>
            <button class="btn warn" id="camRetry">↺ Muat Ulang</button>
          </div>
          <div style="display:flex;gap:8px">
            <button class="btn" id="camCancel">Batal</button>
            <button class="btn primary" id="camCapture">📸 Ambil</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('close', stopCam);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); dlg.close(); });
    dlg.querySelector('#camClose').onclick = () => dlg.close();
    dlg.querySelector('#camCancel').onclick = () => dlg.close();
    dlg.querySelector('#camRetry').onclick = () => startCam(camFacing).catch(() => toast('Gagal memulai kamera.'));
    dlg.querySelector('#camSwitch').onclick = () => startCam(camFacing === 'user' ? 'environment' : 'user').catch(() => toast('Tidak bisa beralih kamera.'));
    dlg.querySelector('#camCapture').onclick = () => {
      const v = $('#camVideo'); if (!v.videoWidth) { toast('Video belum siap.'); return; }
      const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
      const ctx = c.getContext('2d'); ctx.drawImage(v, 0, 0, c.width, c.height);
      camDataUrl = c.toDataURL('image/jpeg', 0.92);
      dlg.close();
      let thumb = $('#empPhotoPreview');
      if (!thumb) {
        thumb = document.createElement('img');
        thumb.id = 'empPhotoPreview';
        thumb.className = 'cam-thumb';
        const anchor = $('#btnCamBack')?.parentElement || $('#btnCamFront')?.parentElement || $('#fPhotoFile')?.parentElement;
        anchor?.appendChild(thumb);
      }
      thumb.src = camDataUrl;
      toast('Foto diambil. Akan dipakai saat Simpan.');
    };
    return dlg;
  }
  async function openCamera(facing = 'user') {
    if (!navigator.mediaDevices?.getUserMedia) { toast('Kamera tidak didukung di browser ini.'); return; }
    const dlg = ensureCamDialog();
    try { await dlg.showModal?.(); await startCam(facing); }
    catch (err) {
      toast('Gagal membuka kamera. Coba izinkan akses kamera atau gunakan Upload.');
      dlg.open && dlg.close();
      $('#fPhotoFile')?.click();
    }
  }
  $('#btnCamFront')?.addEventListener('click', () => openCamera('user'));
  $('#btnCamBack')?.addEventListener('click', () => openCamera('environment'));

  function readImageFromAny() {
    return new Promise(res => {
      if (camDataUrl) return res(camDataUrl);
      const f = $('#fPhotoFile')?.files?.[0];
      if (!f) return res(null);
      const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(f);
    });
  }

  // Employees open/save/delete
  const employeeContainer = document.getElementById('employeeListContainer');
  employeeContainer?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return; const nid = b.dataset.id; const idx = employees.findIndex(x => x.nid == nid); if (idx < 0) return;
    if (b.dataset.act === 'edit') { openEmp(employees[idx], idx); }
    else if (b.dataset.act === 'del') {
      if (confirm(`Hapus karyawan ${employees[idx].name}?`)) {
        employees.splice(idx, 1); save(LS_EMP, employees); syncGlobals();
        delEmployee(nid);
        renderEmployees(); renderDashboard(); toast('Data karyawan dihapus.'); initMonthlyScheduler();
      }
    }
    else if (b.dataset.act === 'barcode') { dlBarcode(employees[idx]); }
  });
  $('#btnExportEmp')?.addEventListener('click', () => exportExcelEmployees());
  $('#searchEmp')?.addEventListener('input', debounce(() => renderEmployees(true), 300));
  $('#filterEmpGroup')?.addEventListener('change', () => renderEmployees(true)); // Filter Group
  $('#showInactiveEmp')?.addEventListener('change', () => renderEmployees(true)); // Status filter
  $('#btnAddEmp')?.addEventListener('click', () => openEmp());

  async function exportExcelEmployees() {
    if (!employees || employees.length === 0) {
      alert('Tidak ada data karyawan untuk diexport.');
      return;
    }
    if (typeof XLSX === 'undefined' && typeof window.ensureXLSX === 'function') {
      try { await window.ensureXLSX(); } catch (e) { alert('Library Excel gagal dimuat.'); return; }
    }

    // Prepare data
    const data = employees.map(e => ({
      NID: e.nid,
      Nama: e.name,
      Jabatan: e.title,
      Perusahaan: e.company,
      Grup: e.shift // emp.shift stores GROUP code (A/B/C/D/DAYTIME)
    }));

    // Create Worksheet
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Data Karyawan");

    // Save
    const dateStr = new Date().toISOString().split('T')[0];
    XLSX.writeFile(wb, `Data_Karyawan_${dateStr}.xlsx`);
  }

  // Sync Button Logic
  $('#btnSyncEmp')?.addEventListener('click', async () => {
    if (!confirm(`Upload ${employees.length} data karyawan ke Cloud (Supabase)?`)) return;

    let successCount = 0;
    let failCount = 0;
    toast('Sedang mengupload data...');

    // Batch insert using logic similar to pushEmployee but ideally batch execution if possible
    // Use simple loop for now
    for (const emp of employees) {
      if (!emp.nid) continue;
      const ok = await pushEmployee(emp);
      if (ok) successCount++; else failCount++;
    }

    alert(`Sync Selesai!\nBerhasil: ${successCount}\nGagal: ${failCount}`);
  });

  function openEmp(data = null, index = -1) {
    editIdx = index;
    camDataUrl = null;
    $('#empPhotoPreview')?.remove();
    const dupBanner = document.getElementById('empDupInlineBanner');
    if (dupBanner) { dupBanner.classList.add('hidden'); dupBanner.innerHTML = ''; }

    $('#empModalTitle').textContent = t(index >= 0 ? 'modal_title_edit_emp' : 'modal_title_add_emp');
    $('#fNid').value = data?.nid || ''; $('#fName').value = data?.name || '';
    $('#fTitle').value = data?.title || '';
    setCompanyUI(data?.company || '');
    $('#fShift').value = (data?.shift && SHIFT_KEYS.includes(data.shift)) ? data.shift : 'A';
    if ($('#fStatus')) $('#fStatus').value = data?.status || 'Aktif';
    $('#fPhoto').value = data?.photo || '';
    $('#fPhotoFile').value = '';
    $('#empModal')?.showModal();
  }
  function closeEmp() {
    $('#empModal')?.close();
    const dupBanner = document.getElementById('empDupInlineBanner');
    if (dupBanner) { dupBanner.classList.add('hidden'); dupBanner.innerHTML = ''; }
  }
  $('#btnCloseEmp')?.addEventListener('click', closeEmp);
  $('#btnExitEmp')?.addEventListener('click', closeEmp);

  // === SMART DUPLICATE EMPLOYEE DETECTION (NAMA / NID SAMA — REAKTIVASI / EDIT PERUSAHAAN) ===
  function normEmpName(v) {
    return String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }
  function normEmpNid(v) {
    return String(v || '').trim().toLowerCase();
  }

  function findDuplicateEmployees(nid, name) {
    const nNid = normEmpNid(nid);
    const nName = normEmpName(name);
    let exactNidMatch = null;
    const matches = [];
    const seen = new Set();

    employees.forEach((e, idx) => {
      if (!e || !e.nid) return;
      const isNidHit = !!nNid && normEmpNid(e.nid) === nNid;
      const isNameHit = !!nName && nName.length >= 2 && normEmpName(e.name) === nName;
      if (isNidHit || isNameHit) {
        const key = String(e.nid);
        if (!seen.has(key)) {
          seen.add(key);
          const item = { emp: e, idx, isNidHit, isNameHit };
          if (isNidHit) {
            exactNidMatch = item;
            matches.unshift(item);
          } else {
            matches.push(item);
          }
        }
      }
    });
    return { exactNidMatch, matches };
  }

  function updateEmpInlineDupHint() {
    const banner = document.getElementById('empDupInlineBanner');
    if (!banner) return;
    if (editIdx >= 0) {
      banner.classList.add('hidden');
      banner.innerHTML = '';
      return;
    }
    const nidVal = $('#fNid')?.value || '';
    const nameVal = $('#fName')?.value || '';
    const { exactNidMatch, matches } = findDuplicateEmployees(nidVal, nameVal);
    if (matches.length === 0) {
      banner.classList.add('hidden');
      banner.innerHTML = '';
      return;
    }
    const first = matches[0].emp;
    const statusLbl = isEmpInactive(first) ? 'Non-Aktif' : 'Aktif';
    const reason = exactNidMatch ? `NID "${esc(first.nid)}"` : `Nama "${esc(first.name)}"`;
    banner.innerHTML = `
      <div class="emp-dup-inline-text">
        ⚠️ <b>${reason}</b> sudah terdaftar (${esc(first.company || '-')} • <b>${statusLbl}</b>)${matches.length > 1 ? ` + ${matches.length - 1} data lainnya` : ''}. Klik <b>Simpan</b> untuk memilih opsi gunakan data lama atau ubah perusahaannya.
      </div>`;
    banner.classList.remove('hidden');
  }

  $('#fNid')?.addEventListener('input', debounce(updateEmpInlineDupHint, 220));
  $('#fName')?.addEventListener('input', debounce(updateEmpInlineDupHint, 220));

  function openDuplicateChoiceModal(draftEmp, dupInfo) {
    return new Promise((resolve) => {
      const dlg = document.getElementById('empDupModal');
      const listEl = document.getElementById('empDupList');
      const titleEl = document.getElementById('empDupModalTitle');
      const subEl = document.getElementById('empDupModalSub');
      const noteEl = document.getElementById('empDupNote');
      const btnUse = document.getElementById('btnDupUseExisting');
      const btnEdit = document.getElementById('btnDupEditCompany');
      const btnNew = document.getElementById('btnDupCreateNew');
      const btnCancel = document.getElementById('btnDupCancel');
      const btnX = document.getElementById('btnDupCloseX');
      if (!dlg || !listEl) return resolve({ action: 'cancel' });

      const { exactNidMatch, matches } = dupInfo;
      let selectedIdx = 0;

      if (titleEl) {
        titleEl.textContent = exactNidMatch
          ? 'NID / Barcode Sudah Terdaftar'
          : 'Nama Karyawan Sudah Terdaftar di Database';
      }
      if (subEl) {
        subEl.textContent = 'Apakah karyawan yang Anda maksud adalah data di bawah ini? Jika ya, Anda tidak perlu membuat barcode ulang.';
      }

      const renderCards = () => {
        listEl.innerHTML = matches.map((m, i) => {
          const e = m.emp;
          const inactive = isEmpInactive(e);
          const sel = i === selectedIdx;
          const matchTag = m.isNidHit && m.isNameHit
            ? 'NID & Nama Sama'
            : (m.isNidHit ? 'NID Sama' : 'Nama Sama');
          const avatarHtml = e.photo
            ? `<div class="emp-dup-avatar has-photo" style="background-image:url('${esc(e.photo)}')"></div>`
            : `<div class="emp-dup-avatar">${esc(getEmpInitials(e.name))}</div>`;
          const compChanged = draftEmp.company && String(draftEmp.company).trim().toLowerCase() !== String(e.company || '').trim().toLowerCase();
          return `
            <div class="emp-dup-card ${sel ? 'is-selected' : ''}" data-dup-i="${i}">
              <input type="radio" name="empDupPick" value="${i}" ${sel ? 'checked' : ''} aria-label="Pilih ${esc(e.name)}">
              ${avatarHtml}
              <div class="emp-dup-card-info">
                <div class="emp-dup-card-top">
                  <strong>${esc(e.name)}</strong>
                  <span class="emp-dup-status ${inactive ? 'st-inactive' : 'st-active'}">${inactive ? 'NON-AKTIF' : 'AKTIF'}</span>
                  <span class="emp-dup-match-tag">${matchTag}</span>
                </div>
                <div class="emp-dup-card-meta">
                  <span>NID: <b>${esc(e.nid)}</b></span> •
                  <span>Jabatan: <b>${esc(e.title || '-')}</b></span> •
                  <span>Grup: <b>${esc(e.shift || '-')}</b></span>
                </div>
                <div class="emp-dup-card-comp">
                  Perusahaan Saat Ini: <b>${esc(e.company || '-')}</b>
                  ${compChanged ? `<span class="emp-dup-comp-diff">→ Form baru: ${esc(draftEmp.company)}</span>` : ''}
                </div>
              </div>
            </div>`;
        }).join('');

        const picked = matches[selectedIdx]?.emp;
        if (btnUse && picked) {
          btnUse.textContent = isEmpInactive(picked)
            ? '✅ Ya, Aktifkan & Gunakan Barcode Lama'
            : '✅ Ya, Gunakan Data Ini (Tidak Buat Ulang)';
        }
      };

      renderCards();

      const onListClick = (ev) => {
        const card = ev.target.closest('.emp-dup-card');
        if (!card) return;
        selectedIdx = Number(card.dataset.dupI) || 0;
        renderCards();
      };
      listEl.addEventListener('click', onListClick);

      if (btnNew) {
        btnNew.classList.toggle('hidden', !!exactNidMatch);
      }
      if (noteEl) {
        noteEl.textContent = exactNidMatch
          ? 'Catatan: NID sudah digunakan oleh data di atas sehingga tidak bisa dibuat ganda. Pilih "Aktifkan & Gunakan" atau "Edit / Pindah Perusahaan".'
          : 'Jika memang orang yang berbeda (kebetulan namanya sama dengan NID berbeda), klik "Bukan, Buat Baru".';
      }

      const cleanup = (result) => {
        listEl.removeEventListener('click', onListClick);
        btnUse?.removeEventListener('click', onUse);
        btnEdit?.removeEventListener('click', onEdit);
        btnNew?.removeEventListener('click', onNew);
        btnCancel?.removeEventListener('click', onCancel);
        btnX?.removeEventListener('click', onCancel);
        dlg.removeEventListener('cancel', onDialogCancel);
        if (dlg.open) dlg.close();
        resolve(result);
      };

      const onUse = () => cleanup({ action: 'use_existing', match: matches[selectedIdx] });
      const onEdit = () => cleanup({ action: 'edit_company', match: matches[selectedIdx] });
      const onNew = () => cleanup({ action: 'create_new' });
      const onCancel = () => cleanup({ action: 'cancel' });
      const onDialogCancel = (ev) => { ev.preventDefault(); cleanup({ action: 'cancel' }); };

      btnUse?.addEventListener('click', onUse);
      btnEdit?.addEventListener('click', onEdit);
      btnNew?.addEventListener('click', onNew);
      btnCancel?.addEventListener('click', onCancel);
      btnX?.addEventListener('click', onCancel);
      dlg.addEventListener('cancel', onDialogCancel);

      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', 'open');
    });
  }


  // ===== Image Compression Utility =====
  function compressImage(file, maxWidth, maxHeight, quality) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = event => {
        const img = new Image();
        img.src = event.target.result;
        img.onload = () => {
          let width = img.width;
          let height = img.height;

          if (width > height) {
            if (width > maxWidth) {
              height *= maxWidth / width;
              width = maxWidth;
            }
          } else {
            if (height > maxHeight) {
              width *= maxHeight / height;
              height = maxHeight;
            }
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.onerror = reject;
      };
      reader.onerror = reject;
    });
  }

  $('#btnSaveEmp')?.addEventListener('click', async e => {
    e.preventDefault();

    // Use compressImage for file uploads to ensure they fit in DB and upload faster
    let imgDataUrl = '';
    const fileInput = $('#fPhotoFile');
    if (camDataUrl) {
      imgDataUrl = camDataUrl;
    } else if (fileInput && fileInput.files && fileInput.files[0]) {
      try {
        // Compress to max 800x800, quality 0.8
        imgDataUrl = await compressImage(fileInput.files[0], 400, 400, 0.6);
      } catch (err) {
        console.error("Compression error", err);
        alert('Gagal memproses gambar: ' + err.message);
        return;
      }
    } else {
      // Read from URL input or keep existing
      // If no new file, we don't change anything unless user cleared it
      // But wait, existing logic used readImageFromAny.
      // Let's stick to the flow:
    }

    // Logic to resolve final photo string
    let finalPhoto = imgDataUrl;
    if (!finalPhoto) {
      // If no new file/cam, check if there is a manual URL in text input
      finalPhoto = $('#fPhoto').value.trim();
    }

    const emp = {
      nid: $('#fNid').value.trim(),
      name: $('#fName').value.trim(),
      title: $('#fTitle').value.trim(),
      company: readCompanyFromUI(),
      shift: $('#fShift').value,
      photo: finalPhoto || '',
      status: $('#fStatus') ? $('#fStatus').value : 'Aktif'
    };

    if (!emp.nid || !emp.name) {
      alert('NID & Nama wajib diisi!');
      return;
    }

    if (editIdx >= 0) {
      employees[editIdx] = emp;
    } else {
      const dupInfo = findDuplicateEmployees(emp.nid, emp.name);
      if (dupInfo.matches.length > 0) {
        const choice = await openDuplicateChoiceModal(emp, dupInfo);
        if (!choice || choice.action === 'cancel') return;

        if (choice.action === 'use_existing' && choice.match) {
          const existing = choice.match.emp;
          const wasInactive = isEmpInactive(existing);
          if (wasInactive) {
            existing.status = 'Aktif';
            save(LS_EMP, employees);
            syncGlobals();
            renderEmployees(true);
            renderDashboard();
            $('#empModal')?.close();
            toast(`✅ ${existing.name} (${existing.nid}) diaktifkan kembali — barcode lama siap dipakai!`);
            pushEmployee(existing).then(ok => {
              if (ok) toast('✅ Status Aktif tersinkron ke server.');
            });
          } else {
            $('#empModal')?.close();
            toast(`ℹ️ Menggunakan data aktif ${existing.name} (${existing.nid}) — tidak perlu buat barcode ulang.`);
          }
          return;
        }

        if (choice.action === 'edit_company' && choice.match) {
          const existing = choice.match.emp;
          const existingIdx = choice.match.idx;
          const typedCompany = emp.company;
          // Buka data lama dalam mode Edit dengan status otomatis Aktif
          editIdx = existingIdx;
          $('#empModalTitle').textContent = t('modal_title_edit_emp');
          $('#fNid').value = existing.nid || '';
          $('#fName').value = existing.name || '';
          $('#fTitle').value = existing.title || emp.title || '';
          setCompanyUI(typedCompany || existing.company || '');
          $('#fShift').value = (existing.shift && SHIFT_KEYS.includes(existing.shift)) ? existing.shift : (emp.shift || 'A');
          if ($('#fStatus')) $('#fStatus').value = 'Aktif';
          $('#fPhoto').value = existing.photo || '';
          const dupBanner = document.getElementById('empDupInlineBanner');
          if (dupBanner) {
            dupBanner.innerHTML = `<div class="emp-dup-inline-text emp-dup-inline-info">✏️ <b>Mode Edit Data Lama (${esc(existing.nid)})</b> — Status otomatis diset ke <b>Aktif</b>. Silakan sesuaikan <b>Perusahaan</b> lalu klik <b>Simpan</b>.</div>`;
            dupBanner.classList.remove('hidden');
          }
          // Fokus langsung ke kolom Perusahaan agar mudah diubah
          const compFocusEl = $('#fCompanySel')?.value === 'OTHER' ? $('#fCompanyOther') : $('#fCompanySel');
          if (compFocusEl) {
            compFocusEl.focus();
            compFocusEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
          toast(`✏️ Silakan ubah nama perusahaan untuk ${existing.name}, lalu klik Simpan.`);
          return;
        }

        // choice.action === 'create_new' -> lanjut simpan sebagai karyawan baru (NID berbeda)
      }
      employees.push(emp);
    }

    save(LS_EMP, employees); syncGlobals();

    // Save locally first
    renderEmployees(); renderDashboard(); $('#empModal')?.close();
    toast('Data tersimpan di lokal. Mengirim ke server...');

    // Sync to Supabase
    pushEmployee(emp).then(success => {
      if (success) toast('✅ Sinkronisasi server berhasil.');
      else toast('❌ Gagal sinkronisasi ke server (cek koneksi/size).');
    });

    initMonthlyScheduler();
  });

  // Import/Export employees
  $('#btnImportEmp')?.addEventListener('click', () => $('#fileImportEmp').click());
  $('#fileImportEmp')?.addEventListener('change', async ev => {
    const file = ev.target.files[0]; if (!file) return;
    if (typeof XLSX === 'undefined' && typeof window.ensureXLSX === 'function') {
      try { await window.ensureXLSX(); } catch (e) { alert('Library Excel gagal dimuat.'); return; }
    }
    const data = await file.arrayBuffer(); const wb = XLSX.read(data);
    const ws = wb.Sheets[wb.SheetNames[0]]; const rows = XLSX.utils.sheet_to_json(ws);
    let up = 0, add = 0;
    rows.forEach(r => {
      const emp = {
        nid: String(r.NID ?? r.nid ?? '').trim(), name: String(r.Nama ?? r.name ?? '').trim(), title: String(r.Jabatan ?? r.title ?? ''), company: String(r.Perusahaan ?? r.company ?? ''),
        shift: String(r.Grup ?? r.Shift ?? 'A'), photo: String(r.FotoURL ?? r.photo ?? '')
      };
      if (!emp.nid || !emp.name) return;
      const i = employees.findIndex(e => e.nid == emp.nid);
      if (i >= 0) { employees[i] = emp; up++; } else { employees.push(emp); add++; }
    });
    save(LS_EMP, employees); syncGlobals(); renderEmployees(); renderDashboard(); initMonthlyScheduler();
    employees.forEach(e => pushEmployee(e));
    toast(`Import selesai. Tambah ${add}, Update ${up}.`); ev.target.value = '';
  });
  $('#btnExportEmp')?.addEventListener('click', async () => {
    if (typeof XLSX === 'undefined' && typeof window.ensureXLSX === 'function') {
      try { await window.ensureXLSX(); } catch (e) { toast('Library Excel gagal dimuat.'); return; }
    }
    const rows = employees.map(e => ({ NID: e.nid, Nama: e.name, Jabatan: e.title, Perusahaan: e.company, Grup: e.shift, FotoURL: e.photo }));
    const ws = XLSX.utils.json_to_sheet(rows); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Karyawan'); XLSX.writeFile(wb, 'karyawan.xlsx');
  });
  $('#btnTemplateEmp')?.addEventListener('click', async () => {
    if (typeof XLSX === 'undefined' && typeof window.ensureXLSX === 'function') {
      try { await window.ensureXLSX(); } catch (e) { toast('Library Excel gagal dimuat.'); return; }
    }
    const rows = [{ NID: 'EMP001', Nama: 'Nama Lengkap', Jabatan: 'Operator', Perusahaan: 'PT PLN NPS', Grup: 'Group A', FotoURL: 'https://…' }];
    const ws = XLSX.utils.json_to_sheet(rows); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Template'); XLSX.writeFile(wb, 'template_karyawan.xlsx');
  });

  // QR code download
  async function dlBarcode(emp) {
    const payload = `${emp.nid}|${emp.name}|${emp.title}|${emp.company}`;
    if (typeof QRCode === 'undefined' && typeof window.ensureQRCode === 'function') {
      try { await window.ensureQRCode(); } catch (e) { console.error(e); }
    }
    if (typeof QRCode === 'undefined') { toast('Library QRCode belum dimuat. Periksa koneksi internet.'); return; }
    const tmp = document.createElement('div'); tmp.style.position = 'fixed'; tmp.style.left = '-9999px'; document.body.appendChild(tmp);
    new QRCode(tmp, { text: payload, width: 260, height: 260, correctLevel: QRCode.CorrectLevel.M });
    let qCanvas = tmp.querySelector('canvas');
    if (!qCanvas) {
      const img = tmp.querySelector('img');
      if (img) {
        await new Promise(res => { if (img.complete) res(); else img.onload = res; });
        qCanvas = document.createElement('canvas');
        qCanvas.width = img.naturalWidth; qCanvas.height = img.naturalHeight;
        qCanvas.getContext('2d').drawImage(img, 0, 0);
      }
    }
    document.body.removeChild(tmp);
    if (!qCanvas) { toast('Gagal membuat QR.'); return; }
    const W = 560, H = 300, PAD = 16, out = document.createElement('canvas'); out.width = W; out.height = H; const ctx = out.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    const qrSize = H - 2 * PAD; ctx.drawImage(qCanvas, PAD, PAD, qrSize, qrSize);
    const xText = PAD * 2 + qrSize, y0 = PAD + 26, lh = 24;
    ctx.fillStyle = '#000'; ctx.font = 'bold 22px Inter, Arial, sans-serif'; ctx.fillText(emp.name || '', xText, y0);
    ctx.font = '16px Inter, Arial, sans-serif'; ctx.fillText(`NID: ${emp.nid || ''}`, xText, y0 + lh);
    ctx.fillText(emp.title || '', xText, y0 + lh * 2); ctx.fillText(emp.company || '', xText, y0 + lh * 3);
    const a = document.createElement('a'); a.download = `QR_${emp.nid || 'EMP'}.png`; a.href = out.toDataURL('image/png'); a.click();
  }

  // ===== Pengaturan Shift =====
  function tryReadAltShiftRows() {
    const map = {};
    const rows = [...document.querySelectorAll('tr, .shift-row')];
    rows.forEach(row => {
      const sel = row.querySelector('select');
      if (!sel) return;
      const label = (sel.value || sel.options?.[sel.selectedIndex]?.text || '').toLowerCase();
      let code = null;
      if (label.includes('pagi') || label.includes('(p)')) code = 'A';
      else if (label.includes('sore') || label.includes('(s)')) code = 'B';
      else if (label.includes('malam') || label.includes('(m)')) code = 'C';
      else if (label.includes('shift d') || label.includes('(d)')) code = 'D';
      else if (label.includes('day') || label.includes('(day)')) code = 'DAYTIME';
      else if (label.includes('libur') || label.includes('(l)')) code = 'OFF';
      if (!code) return;
      const inputs = [...row.querySelectorAll('input')];
      const start = normalizeTime(inputs[0]?.value || '');
      const end = normalizeTime(inputs[1]?.value || '');
      if (code !== 'OFF' && start && end) map[code] = { start, end };
    });
    return Object.keys(map).length ? map : null;
  }
  function pickVal(id1, id2) {
    const a = document.querySelector(id1);
    if (a && a.value) return normalizeTime(a.value);
    const b = document.querySelector(id2);
    return b ? normalizeTime(b.value) : '';
  }
  function getShiftInputs() {
    const alt = tryReadAltShiftRows();
    if (alt) {
      return {
        pagi: alt.A || { start: '08:00', end: '16:00' },
        sore: alt.B || { start: '16:00', end: '24:00' },
        malam: alt.C || { start: '24:00', end: '07:00' },
        shiftd: alt.D || { start: '07:30', end: '15:30' },
        day: alt.DAYTIME || { start: '07:30', end: '16:00' }
      };
    }
    const pagi = {
      start: pickVal('#shiftPagiStart', '#shiftAStart') || '08:00',
      end: pickVal('#shiftPagiEnd', '#shiftAEnd') || '16:00'
    };
    const sore = {
      start: pickVal('#shiftSoreStart', '#shiftBStart') || '16:00',
      end: pickVal('#shiftSoreEnd', '#shiftBEnd') || '24:00'
    };
    const malam = {
      start: pickVal('#shiftMalamStart', '#shiftCStart') || '24:00',
      end: pickVal('#shiftMalamEnd', '#shiftCEnd') || '07:00'
    };
    const shiftd = {
      start: pickVal('#shiftDStart') || '07:30',
      end: pickVal('#shiftDEnd') || '15:30'
    };
    const day = {
      start: pickVal('#shiftDayStart') || '07:30',
      end: pickVal('#shiftDayEnd') || '16:00'
    };
    return { pagi, sore, malam, shiftd, day };
  }
  function renderShiftForm() {
    // FIX: Read from Shift keys (P/S/M), not Group keys (A/B/C)
    const pagi = shifts.P || { start: '07:30', end: '15:30' };
    const sore = shifts.S || { start: '15:30', end: '23:30' };
    const malam = shifts.M || { start: '23:30', end: '07:30' };

    $('#shiftPagiStart') && ($('#shiftPagiStart').value = pagi.start);
    $('#shiftPagiEnd') && ($('#shiftPagiEnd').value = pagi.end);
    $('#shiftSoreStart') && ($('#shiftSoreStart').value = sore.start);
    $('#shiftSoreEnd') && ($('#shiftSoreEnd').value = sore.end);
    $('#shiftMalamStart') && ($('#shiftMalamStart').value = malam.start);
    $('#shiftMalamEnd') && ($('#shiftMalamEnd').value = malam.end);

    $('#shiftDayStart') && ($('#shiftDayStart').value = shifts.DAYTIME?.start || '07:30');
    $('#shiftDayEnd') && ($('#shiftDayEnd').value = shifts.DAYTIME?.end || '16:00');
  }
  $('#btnSaveShift')?.addEventListener('click', async () => {
    const btn = $('#btnSaveShift');
    const { pagi, sore, malam, day } = getShiftInputs();
    // FIX: Save with Shift keys (P/S/M/DAYTIME), not Group keys (A/B/C/D)
    shifts = {
      P: { start: normalizeTime(pagi.start), end: normalizeTime(pagi.end) },
      S: { start: normalizeTime(sore.start), end: normalizeTime(sore.end) },
      M: { start: normalizeTime(malam.start), end: normalizeTime(malam.end) },
      DAYTIME: { start: normalizeTime(day.start), end: normalizeTime(day.end) }
    };
    save(LS_SHIFTS, shifts); syncGlobals();
    renderDashboard(); renderCurrentShiftPanel();

    // Sync
    if (btn) { btn.disabled = true; btn.textContent = 'Syncing...'; }
    try {
      if (sb) {
        await pushShifts();
        toast('Pengaturan shift disimpan & disinkronkan.');
      } else {
        toast('Disimpan lokal (Offline).');
      }
    } catch (err) {
      alert('Gagal sync shift: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Simpan Perubahan'; }
    }
  });

  // ===== Attendance (laporan) =====
  function renderAttendance() {
    const toLocalYMD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const to = new Date(), from = new Date(to.getTime() - 24 * 3600 * 1000);
    $('#attFrom').value = toLocalYMD(from); $('#attTo').value = toLocalYMD(to);

    // POPULATE COMPANY FILTER
    const cSel = $('#attCompanyFilter');
    if (cSel) {
      const currentVal = cSel.value;
      const comps = [...new Set(employees.map(e => (e.company || '').trim()).filter(Boolean))].sort();
      cSel.innerHTML = '<option value="">Semua Perusahaan</option>' +
        comps.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
      cSel.value = currentVal;
    }

    filterAttendance();
  }
  // Shared filter logic
  function getFilteredAttendanceRows() {
    // 1. Prepare Date Range
    const fromVal = $('#attFrom').value;
    const toVal = $('#attTo').value;
    if (!fromVal || !toVal) return [];

    const dFrom = new Date(fromVal); dFrom.setHours(0, 0, 0, 0); const tFrom = dFrom.getTime();
    const dTo = new Date(toVal); dTo.setHours(23, 59, 59, 999); const tTo = dTo.getTime();

    // Use Window Globals
    let atts = window.attendance || attendance || [];
    if (!Array.isArray(atts)) atts = [];

    const shfs = window.shifts || shifts || {};

    // Inputs
    const q = ($('#attSearch')?.value || '').toLowerCase().trim();
    const gr = $('#attGroupFilter')?.value || '';
    const st = $('#attStatusFilter')?.value || '';
    const co = $('#attCompanyFilter')?.value || ''; // New Company Filter

    // === ABSENTEEISM LOGIC (Ghost Records) ===
    if (st === 'UNKNOWN') {
      const ghosts = [];
      // Cache existing 'datang' records
      const presenceMap = new Set();
      atts.forEach(a => {
        if (a.ts >= tFrom && a.ts <= tTo) {
          const dateKey = new Date(a.ts).toISOString().slice(0, 10);
          presenceMap.add(`${a.nid}|${dateKey}`);
        }
      });

      let loop = new Date(dFrom);
      while (loop <= dTo) {
        const dateKey = loop.toISOString().slice(0, 10);

        employees.forEach(e => {
          // 1. Filter Check
          if (q && !(e.name + ' ' + e.nid + ' ' + (e.company || '')).toLowerCase().includes(q)) return;
          // 1. Filter Check (Name/Company)
          if (q && !(e.name + ' ' + e.nid + ' ' + (e.company || '')).toLowerCase().includes(q)) return;
          if (co && (e.company || '').trim() !== co) return;

          // 2. Schedule Check (First)
          const checkDate = new Date(loop); checkDate.setHours(12, 0, 0, 0);
          const code = window.effectiveShiftFor ? window.effectiveShiftFor(e, checkDate) : e.shift;

          // 3. Filter Check (Group - Standardized)
          if (gr && code !== gr) return;

          // 2. Presence Check
          // 4. Presence Check & Off Check
          if (presenceMap.has(`${e.nid}|${dateKey}`)) return;
          if (!code || code === 'OFF') return;

          // 4. Create Ghost Record
          const s = shfs[code] || { start: '08:00' };
          const [hh, mm] = s.start.split(':').map(Number);
          const ts = new Date(loop); ts.setHours(hh, mm, 0, 0);

          ghosts.push({
            ts: ts.getTime(),
            status: 'alpha',
            nid: e.nid,
            name: e.name,
            title: e.title,
            company: e.company,
            shift: code,
            note: 'Tidak Hadir',
            late: false,
            isGhost: true
          });
        });
        loop.setDate(loop.getDate() + 1);
      }
      return ghosts.sort((a, b) => b.ts - a.ts);
    }

    return atts.filter(a => {
      // 1. Check Date Range
      if (a.ts < tFrom || a.ts > tTo) return false;

      // 2. Check Search (Name or NID)
      if (q) {
        if (!(a.name + ' ' + a.nid).toLowerCase().includes(q)) return false;
      }

      // 3. Check Group (Standardized)
      if (gr) {
        const emp = employees.find(e => e.nid === a.nid);
        if (!emp) return false;
        // Use effective shift for the date of attendance
        const eff = window.effectiveShiftFor ? window.effectiveShiftFor(emp, new Date(a.ts)) : emp.shift;
        if (eff !== gr) return false;
      }

      // 4. Check Company
      if (co) {
        const emp = employees.find(e => e.nid === a.nid);
        // Note: use 'attendance.company' snapshot OR 'employee.company'?
        // Usually attendance snapshot is better, but local attendance might have company string.
        const comp = a.company || (emp?.company || '');
        if ((comp || '').trim() !== co) return false;
      }

      // 4. Check Status
      if (st) {
        if (st === 'LATE') {
          // Retroactive Late Check
          const emp = employees.find(e => e.nid === a.nid);
          const eff = emp ? (window.effectiveShiftFor ? window.effectiveShiftFor(emp, new Date(a.ts)) : emp.shift) : a.shift;
          return a.status === 'datang' && calculateLateStatus(emp, a.ts, eff);
        }
        if (st === 'ONTIME') {
          const emp = employees.find(e => e.nid === a.nid);
          const eff = emp ? (window.effectiveShiftFor ? window.effectiveShiftFor(emp, new Date(a.ts)) : emp.shift) : a.shift;
          return a.status === 'datang' && !calculateLateStatus(emp, a.ts, eff);
        }
        // Note: UNKNOWN handled above
        if (st === 'OVERTIME') {
          if (a.status !== 'pulang') return false;

          // Use effective shift to get correct end time
          const emp = employees.find(e => e.nid === a.nid);
          const eff = emp ? (window.effectiveShiftFor ? window.effectiveShiftFor(emp, new Date(a.ts)) : emp.shift) : a.shift;
          const sDef = shfs[eff];

          if (!sDef || !sDef.end) return false;
          const d = new Date(a.ts);
          const scanMins = d.getHours() * 60 + d.getMinutes();
          const [h, m] = sDef.end.split(':').map(Number);
          const endMins = h * 60 + m;
          return scanMins > (endMins + 10);
        }
        return false;
      }
      return true;
    }).sort((a, b) => b.ts - a.ts);
  }

  // Helper: Update Laporan 24 Jam KPI counters
  function updateAttKpis(rows) {
    const list = Array.isArray(rows) ? rows : [];
    let cntIn = 0, cntLate = 0, cntOut = 0;
    list.forEach(r => {
      if (r.status === 'datang') {
        cntIn++;
        if (r.late) cntLate++;
      } else if (r.status === 'pulang') {
        cntOut++;
      }
    });
    const elTot = document.getElementById('attStatTotal');
    const elIn = document.getElementById('attStatIn');
    const elLate = document.getElementById('attStatLate');
    const elOut = document.getElementById('attStatOut');
    if (elTot) elTot.textContent = list.length;
    if (elIn) elIn.textContent = cntIn;
    if (elLate) elLate.textContent = cntLate;
    if (elOut) elOut.textContent = cntOut;
  }

  // Helper: Corporate status badge for Laporan 24 Jam
  function buildAttStatusBadge(r) {
    if (r.isGhost || r.status === 'alpha' || r.status === 'UNKNOWN') {
      return `<span class="att-badge att-badge-absent">Tanpa Ket.</span>`;
    }
    if (r.status === 'datang') {
      return r.late
        ? `<span class="att-badge att-badge-late">Masuk • Telat</span>`
        : `<span class="att-badge att-badge-in">Masuk</span>`;
    }
    if (r.status === 'break_out') {
      return `<span class="att-badge att-badge-break">Izin Keluar</span>`;
    }
    if (r.status === 'break_in') {
      return `<span class="att-badge att-badge-return">Kembali</span>`;
    }
    return `<span class="att-badge att-badge-out">Pulang</span>`;
  }

  function filterAttendance() {
    const tb = $('#tableAtt tbody'); if (!tb) return;
    const rows = getFilteredAttendanceRows();
    updateAttKpis(rows);

    // --- HITUNG KARYAWAN AKTIF (HARI INI) & WARNA PANEL ---
    const activeSet = new Set();
    let hlColor = '#005b96'; // Corporate PLN blue default
    
    if (typeof attendance !== 'undefined') {
      const sod = new Date(todayISO() + 'T00:00:00').getTime();
      const lastStatus = new Map();
      attendance.filter(a => a.ts >= sod)
        .sort((a, b) => a.ts - b.ts)
        .forEach(a => lastStatus.set(a.nid, a.status));
      lastStatus.forEach((stat, nid) => { 
        if (stat === 'datang' || stat === 'break_in') activeSet.add(nid); 
      });

      const co = $('#attCompanyFilter')?.value || '';
      if (co && typeof presentMapToday === 'function') {
        const { counts, totals } = presentMapToday();
        const companies = Object.keys(totals).sort((a, b) => (counts[b] || 0) - (counts[a] || 0));
        const idx = companies.indexOf(co);
        if (idx !== -1) {
          const COLORS = ['#ef4444', '#f59e0b', '#10b981', '#8b5cf6'];
          hlColor = COLORS[idx % 4];
        }
      }
    }
    // ----------------------------------------

    if (rows.length === 0) {
      tb.innerHTML = `<tr><td colspan="10" class="att-empty-cell">Tidak ada data kehadiran pada rentang & filter ini.</td></tr>`;
      const expBtn = $('#btnExportAtt');
      if (expBtn) expBtn.dataset.count = 0;
      const cbAll = $('#cbSelectAllAtt');
      if (cbAll) cbAll.checked = false;
      updateBulkDeleteBtnState();
      return;
    }

    const icoEdit = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>`;
    const icoDel = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`;

    const frag = document.createDocumentFragment();
    rows.forEach(r => {
      const tr = document.createElement('tr');
      tr.dataset.ts = r.ts;
      if (r.isGhost || r.status === 'alpha') tr.className = 'att-row-absent';

      const statusBadge = buildAttStatusBadge(r);
      const delBtn = r.isGhost ? '' : `
        <div class="att-row-actions">
          <button type="button" class="btn small att-act-btn act-edit" data-act="edit-att" title="Edit Data">${icoEdit}</button>
          <button type="button" class="btn small att-act-btn act-del" data-act="del-att" title="Hapus Data">${icoDel}</button>
        </div>`;

      const checkboxTd = r.isGhost
        ? `<td class="td-cb"></td>`
        : `<td class="td-cb"><input type="checkbox" class="cb-att-row" data-ts="${r.ts}"></td>`;
      
      const isActive = activeSet.has(r.nid);
      const nameDisplay = isActive 
        ? `<span class="att-name-strong" style="color:${hlColor}">${esc(r.name)}</span><span class="att-live-tag" style="background:${hlColor}">AKTIF</span>` 
        : `<span class="att-name-strong">${esc(r.name)}</span>`;

      const shiftTxt = CODE_TO_LABEL[r.shift] || r.shift || '-';
      const shiftHtml = shiftTxt !== '-' ? `<span class="att-shift-pill">${esc(shiftTxt)}</span>` : '<span class="att-dash">—</span>';

      tr.innerHTML = `
        ${checkboxTd}
        <td data-label="Waktu"><span class="att-mono">${fmtTs(r.ts)}</span></td>
        <td data-label="Status">${statusBadge}</td>
        <td data-label="NID"><span class="att-mono">${esc(r.nid || '-')}</span></td>
        <td data-label="Nama">${nameDisplay}</td>
        <td data-label="Jabatan"><span class="att-muted-val">${esc(r.title || '—')}</span></td>
        <td data-label="Perusahaan"><span class="att-comp-val">${esc(r.company || '—')}</span></td>
        <td data-label="Shift">${shiftHtml}</td>
        <td data-label="Keterangan"><span class="att-note-val">${esc(r.note || '—')}</span></td>
        <td data-label="Aksi" class="td-act">${delBtn}</td>`;
      frag.appendChild(tr);
    });
    tb.innerHTML = '';
    tb.appendChild(frag);

    const expBtn = $('#btnExportAtt');
    if (expBtn) expBtn.dataset.count = rows.length;

    // Reset selection state on re-render
    const cbAll = $('#cbSelectAllAtt');
    if (cbAll) cbAll.checked = false;
    updateBulkDeleteBtnState();
  }

  function updateBulkDeleteBtnState() {
    const checkedBoxes = document.querySelectorAll('.cb-att-row:checked');
    const btnDelSelected = $('#btnDeleteSelectedAtt');
    const countSpan = $('#countSelectedAtt');

    if (btnDelSelected && countSpan) {
      const count = checkedBoxes.length;
      countSpan.textContent = count;
      btnDelSelected.style.display = count > 0 ? 'flex' : 'none';
    }
  }

  // Handle Select All Checkbox
  $('#cbSelectAllAtt')?.addEventListener('change', (e) => {
    const isChecked = e.target.checked;
    document.querySelectorAll('.cb-att-row').forEach(cb => {
      cb.checked = isChecked;
    });
    updateBulkDeleteBtnState();
  });

  // Handle individual row checkbox change
  $('#tableAtt tbody')?.addEventListener('change', (e) => {
    if (e.target.classList.contains('cb-att-row')) {
      const allCbs = document.querySelectorAll('.cb-att-row');
      const checkedCbs = document.querySelectorAll('.cb-att-row:checked');
      const cbAll = $('#cbSelectAllAtt');
      if (cbAll) {
        cbAll.checked = (allCbs.length > 0 && allCbs.length === checkedCbs.length);
      }
      updateBulkDeleteBtnState();
    }
  });

  // Handle Bulk Delete Button Click
  $('#btnDeleteSelectedAtt')?.addEventListener('click', async () => {
    const checkedBoxes = Array.from(document.querySelectorAll('.cb-att-row:checked'));
    if (checkedBoxes.length === 0) return;

    if (confirm(`Apakah Anda yakin ingin menghapus ${checkedBoxes.length} data kehadiran yang dipilih?`)) {
      const tsToDelete = checkedBoxes.map(cb => Number(cb.dataset.ts)).filter(ts => ts > 0);

      toast(`${tsToDelete.length} baris sedang dihapus dari server...`);
      updateBulkDeleteBtnState(); // hide button

      let successCount = 0;
      // Delete from cloud one by one
      for (const ts of tsToDelete) {
        try {
          await delAttendance(ts);
          
          // Remove from local memory only if successful
          attendance = attendance.filter(a => a.ts !== ts);
          successCount++;
        } catch (err) {
          console.error(`Failed to delete attendance ${ts}:`, err);
        }
      }
      
      if (successCount > 0) {
        save(LS_ATT, attendance);
        syncGlobals();
        filterAttendance();
        renderDashboard();
        renderScanTable();
        renderScanStats();
      }
      
      toast(`Proses hapus selesai. Berhasil: ${successCount}, Gagal: ${tsToDelete.length - successCount}`);
    }
  });
  $('#btnFilterAtt')?.addEventListener('click', filterAttendance);
  // Realtime search & group filter & DATE filter
  $('#attSearch')?.addEventListener('input', filterAttendance);
  $('#attSearch')?.addEventListener('input', filterAttendance);
  $('#attGroupFilter')?.addEventListener('change', filterAttendance);
  $('#attCompanyFilter')?.addEventListener('change', filterAttendance);
  $('#attStatusFilter')?.addEventListener('change', filterAttendance);
  $('#attStatusFilter')?.addEventListener('change', filterAttendance);
  $('#attFrom')?.addEventListener('change', filterAttendance);
  $('#attTo')?.addEventListener('change', filterAttendance);

  // Expose for debugging/testing
  window.getFilteredAttendanceRows = getFilteredAttendanceRows;

  $('#tableAtt tbody')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button'); if (!btn) return;
    const tr = btn.closest('tr'); const ts = Number(tr?.dataset.ts || '0'); if (!ts) return;

    // Handle Edit
    if (btn.dataset.act === 'edit-att') {
      openEditAtt(ts);
      return;
    }

    // Handle Delete (Online-Only: server dulu, baru local)
    if (btn.dataset.act === 'del-att') {
      if (confirm('Hapus baris kehadiran ini? Data akan dihapus permanen dari server.')) {
        toast('Menghapus dari server...');
        try {
          await delAttendance(ts);
          // Hanya hapus dari lokal jika server berhasil
          const idx = attendance.findIndex(a => a.ts === ts);
          if (idx >= 0) attendance.splice(idx, 1);
          save(LS_ATT, attendance);
          syncGlobals();
          filterAttendance();
          renderDashboard();
          renderScanTable();
          renderScanStats();
          toast('✅ Data berhasil dihapus dari server.');
        } catch (err) {
          // delAttendance sudah menampilkan alert, tidak perlu alert lagi
          console.error('Delete gagal:', err);
        }
      }
    }
  });

  // ===== EDIT ATTENDANCE LOGIC =====
  function openEditAtt(ts) {
    const rec = attendance.find(a => a.ts === ts);
    if (!rec) return toast('Data tidak ditemukan.');

    // Populate Form
    const d = new Date(rec.ts);
    $('#editAttOriginalTs').value = rec.ts;

    // --- POPULATE DROPDOWNS ---
    const nameSel = $('#editAttName');
    const titleSel = $('#editAttTitle');
    const compSel = $('#editAttCompany');

    // 1. Names (Value = NID)
    const sortedEmps = [...employees].sort((a, b) => a.name.localeCompare(b.name));
    nameSel.innerHTML = sortedEmps.map(e => `<option value="${e.nid}">${esc(e.name)}</option>`).join('');
    nameSel.value = rec.nid; // Select current

    // 2. Titles (Unique)
    const titles = [...new Set(employees.map(e => e.title).filter(Boolean))].sort();
    titleSel.innerHTML = titles.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
    titleSel.value = rec.title || (titles[0] || ''); // Try to match or default

    // 3. Companies (Unique)
    const comps = [...new Set(employees.map(e => e.company).filter(Boolean))].sort();
    compSel.innerHTML = comps.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    compSel.value = rec.company || (comps[0] || '');

    // NID (Auto-filled but show current)
    $('#editAttNid').value = rec.nid;

    // EVENT LISTENER: Change Name -> Auto Update Details
    nameSel.onchange = () => {
      const selectedNid = nameSel.value;
      const emp = employees.find(e => e.nid === selectedNid);
      if (emp) {
        $('#editAttNid').value = emp.nid;
        $('#editAttTitle').value = emp.title || '';
        $('#editAttCompany').value = emp.company || '';
        $('#editAttShift').value = emp.shift || 'A'; // emp.shift stores GROUP code
      }
    };

    // Split Date & Time for inputs
    // Local Time format required for inputs
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');

    $('#editAttDate').value = `${yyyy}-${mm}-${dd}`;
    $('#editAttTime').value = `${hh}:${min}`;

    $('#editAttStatus').value = rec.status;
    $('#editAttNote').value = rec.note;

    // Set Shift (Fallback to A if missing)
    $('#editAttShift').value = rec.shift || 'A';

    document.getElementById('modalEditAtt').showModal();
  }

  $('#btnSaveEditAtt')?.addEventListener('click', async () => {
    const oldTs = Number($('#editAttOriginalTs').value);
    const dateStr = $('#editAttDate').value;
    const timeStr = $('#editAttTime').value;
    const newStatus = $('#editAttStatus').value;
    const newNote = $('#editAttNote').value;
    const newShift = $('#editAttShift').value;

    if (!dateStr || !timeStr) return toast('Tanggal dan Jam wajib diisi.');

    const newTs = new Date(`${dateStr}T${timeStr}:00`).getTime();
    const idx = attendance.findIndex(a => a.ts === oldTs);
    if (idx < 0) return toast('Data asli tidak ditemukan (mungkin sudah dihapus).');

    const rec = { ...attendance[idx] };
    const nid = $('#editAttNid').value;
    const emp = employees.find(e => e.nid === nid);
    const name = emp ? emp.name : rec.name;

    rec.ts = newTs;
    rec.status = newStatus;
    rec.shift = newShift;
    rec.nid = nid;
    rec.name = name;
    rec.title = $('#editAttTitle').value;
    rec.company = $('#editAttCompany').value;

    const tempEmp = emp || { nid: nid, shift: newShift };
    const effShift = effectiveShiftFor(tempEmp, newTs);
    const isLate = (newStatus === 'datang') && calculateLateStatus(tempEmp, newTs, effShift);
    rec.late = !!isLate;
    const sWin = effShift === 'OFF' ? null : shiftWindow(effShift);
    rec.okShift = sWin ? isInWindow(minutesOf(new Date(newTs)), sWin) : false;

    if (newStatus === 'datang') {
      if (!newNote || newNote === 'On-time' || newNote === 'Terlambat' || newNote.includes('di luar jam shift')) {
        rec.note = (isLate ? 'Terlambat' : 'On-time') + (rec.okShift ? '' : ' • Di luar jam shift');
      } else {
        rec.note = newNote;
      }
    } else {
      rec.note = newNote;
    }

    const btn = $('#btnSaveEditAtt');
    const originalText = btn.innerHTML;
    btn.innerHTML = '⏳ Menyimpan...';
    btn.disabled = true;

    // Online-Only: Kirim ke server DULU, baru update lokal
    toast('Menyimpan perubahan ke server...');
    try {
      if (oldTs !== newTs) {
        // Hapus lama, insert baru
        await delAttendance(oldTs);
        await pushAttendance(rec);
      } else {
        // Hanya update
        await updateAttendance(oldTs, rec);
      }

      // Jika server berhasil, baru update lokal
      attendance.splice(idx, 1);
      attendance.push(rec);
      attendance.sort((a, b) => a.ts - b.ts);
      save(LS_ATT, attendance);
      syncGlobals();

      // Tutup modal segera setelah sukses simpan
      const modal = document.getElementById('modalEditAtt');
      if (modal && typeof modal.close === 'function') {
        modal.close();
      }
      
      toast('✅ Perubahan berhasil disimpan.');

      // Update UI (jika error di sini, modal sudah tertutup)
      filterAttendance();
      renderDashboard();
    } catch (err) {
      console.error('Edit gagal:', err);
      // Alert sudah ditampilkan oleh delAttendance/pushAttendance
      // Jangan tutup modal agar user bisa coba lagi
    } finally {
      // Kembalikan tombol ke keadaan semula
      btn.innerHTML = originalText;
      btn.disabled = false;
    }
  });
  $('#btnExportAtt')?.addEventListener('click', async () => {
    if (typeof XLSX === 'undefined' && typeof window.ensureXLSX === 'function') {
      try { await window.ensureXLSX(); } catch (e) { toast('Library Excel gagal dimuat.'); return; }
    }
    // USE SHARED FILTER FUNCTION so export matches display
    const rows = getFilteredAttendanceRows().map(r => ({
      Waktu: fmtTs(r.ts),
      Status: capStatus(r.status),
      NID: r.nid,
      Nama: r.name,
      Jabatan: r.title,
      Perusahaan: r.company,
      Shift: CODE_TO_LABEL[r.shift] || r.shift || '',
      Keterangan: r.note || ''
    }));

    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Kehadiran');

    // Use the from-to values for filename
    const fName = `kehadiran_${$('#attFrom').value}_sd_${$('#attTo').value}.xlsx`;
    XLSX.writeFile(wb, fName);
  });

  // ===== Latest info =====
  function renderLatest() {
    const tb = $('#tableNews tbody'); if (!tb) return;
    const allSorted = [...news].sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));

    // Update PLN Corporate Header KPIs
    const now = new Date();
    const curY = now.getFullYear(), curM = now.getMonth();
    const monthCount = allSorted.filter(n => {
      const d = new Date(Number(n.ts) || 0);
      return d.getFullYear() === curY && d.getMonth() === curM;
    }).length;
    const linkCount = allSorted.filter(n => n.link && String(n.link).trim() !== '').length;
    const setKpi = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setKpi('newsKpiTotal', String(allSorted.length));
    setKpi('newsKpiMonth', String(monthCount));
    setKpi('newsKpiLinks', String(linkCount));

    // Apply live search filter
    const q = ($('#newsSearch')?.value || '').trim().toLowerCase();
    const filtered = q
      ? allSorted.filter(n =>
          String(n.title || '').toLowerCase().includes(q) ||
          String(n.body || '').toLowerCase().includes(q) ||
          String(n.link || '').toLowerCase().includes(q)
        )
      : allSorted;

    setKpi('newsCountPill', q ? `${filtered.length} / ${allSorted.length} Info` : `${allSorted.length} Info`);

    tb.innerHTML = '';
    if (filtered.length === 0) {
      tb.innerHTML = `
        <tr>
          <td colspan="4" class="info-empty-cell">
            <div class="info-empty-title">${q ? 'Tidak ada informasi yang cocok dengan pencarian' : 'Belum ada informasi terbaru'}</div>
            <div class="info-empty-sub">${q ? 'Coba kata kunci lain atau kosongkan kolom pencarian.' : 'Klik tombol "+ Tambah Info" untuk mempublikasikan pengumuman baru.'}</div>
          </td>
        </tr>`;
      return;
    }

    const sevenDaysMs = 7 * 24 * 3600 * 1000;
    const nowMs = Date.now();

    filtered.forEach(n => {
      const tsNum = Number(n.ts) || 0;
      const d = new Date(tsNum);
      const dateLabel = isNaN(d.getTime()) ? '-' : d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
      const timeLabel = isNaN(d.getTime()) ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())} WITA`;
      const isNew = tsNum > 0 && (nowMs - tsNum) <= sevenDaysMs;
      const bodyHtml = esc(n.body || '').replace(/\n/g, '<br>') || '<span class="info-muted-dash">—</span>';
      const linkHtml = n.link && String(n.link).trim()
        ? `<div class="info-link-wrap"><a class="info-link-pill" href="${esc(n.link)}" target="_blank" rel="noopener noreferrer">🔗 Buka Tautan ↗</a></div>`
        : '';

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>
          <div class="info-date-main">${dateLabel}</div>
          <div class="info-time-sub">${timeLabel}</div>
        </td>
        <td>
          <div class="info-title-text">${esc(n.title)}</div>
          ${isNew ? '<span class="info-new-badge">BARU</span>' : ''}
        </td>
        <td>
          <div class="info-body-text">${bodyHtml}</div>
          ${linkHtml}
        </td>
        <td class="td-right">
          <div class="info-row-actions">
            <button type="button" class="info-act-btn act-edit" data-act="edit-news" data-ts="${n.ts}" title="Edit Info">
              <svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
            </button>
            <button type="button" class="info-act-btn act-del" data-act="del-news" data-ts="${n.ts}" title="Hapus Info">
              <svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
            </button>
          </div>
        </td>`;
      tb.appendChild(tr);
    });
  }
  $('#newsSearch')?.addEventListener('input', renderLatest);
  function openNews(data = null, id = null) {
    const d = $('#newsModal'); if (!d) return;
    newsEditingId = id; // Set global

    $('#nTitle').value = data?.title || '';
    $('#nBody').value = data?.body || '';
    $('#nLink').value = data?.link || '';
    d.showModal();
  }
  $('#btnAddNews')?.addEventListener('click', () => openNews(null, null));
  $('#btnBackNews')?.addEventListener('click', (e) => { e.preventDefault(); $('#newsModal')?.close(); });
  $('#newsModal')?.addEventListener('close', () => { const d = $('#newsModal'); if (d) d.dataset.ts = ''; });
  // Old btnSaveNews listener removed to prefer the async version below
  // $('#btnSaveNews')?.addEventListener('click', ... );
  $('#tableNews')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const ts = Number(b.dataset.ts || '0');
    if (!ts) return;

    const idx = news.findIndex(n => Number(n.ts) === ts);
    if (idx < 0) return;

    if (b.dataset.act === 'edit-news') openNews(news[idx], news[idx].id || news[idx].ts);
    if (b.dataset.act === 'del-news') {
      if (confirm('Hapus info ini?')) {
        news.splice(idx, 1);
        save(LS_NEWS, news);
        renderLatest();
        renderNewsWidgets();
        toast('Info dihapus.');
        delNews(ts); // Ensure DB sync
      }
    }
  });

  // ===== Scheduler =====
  function daysIn(y, m0) { return new Date(y, m0 + 1, 0).getDate(); }
  function ensureMonth(id) { if (!sched[id]) sched[id] = {}; }
  function renderSchedTable() {
    const host = $('#tableSched'); if (!host) return;
    host.classList.add('compact');
    const mp = $('#schedMonth'); if (!mp.value) mp.value = monthKey(new Date());
    const id = mp.value;
    const [yy, mm] = id.split('-').map(Number); const dim = daysIn(yy, mm - 1);
    ensureMonth(id);
    const head = [...Array(dim)].map((_, i) => {
      const d = new Date(yy, mm - 1, i + 1);
      const dayOfWeek = d.getDay();
      const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
      const wd = d.toLocaleDateString('id-ID', { weekday: 'short' });
      return `<th class="${isWeekend ? 'sched-weekend' : ''}"><span class="sched-dnum">${i + 1}</span><small class="sched-wd">${wd}</small></th>`;
    }).join('');
    host.innerHTML = `<thead><tr><th class="sched-sticky-col">Grup</th>${head}</tr></thead><tbody></tbody>`;
    const tb = host.querySelector('tbody');
    // Dropdown options = shift assignments (Pagi, Sore, Malam, Libur, Daytime)
    const SCHED_OPTIONS = [
      { code: 'P', label: 'Pagi' },
      { code: 'S', label: 'Sore' },
      { code: 'M', label: 'Malam' },
      { code: 'OFF', label: 'Libur' },
      { code: 'DAYTIME', label: 'Daytime' }
    ];
    const opts = SCHED_OPTIONS.map(o => `<option value="${o.code}">${o.label}</option>`).join('');
    const optsHtml = `<option value="">—</option>${opts}`;
    // Rows = Groups (A, B, C, D, DAYTIME)
    GROUP_KEYS.forEach(groupName => {
      const tr = document.createElement('tr');
      const gLabel = groupName === 'DAYTIME' ? 'Daytime' : `Grup ${groupName}`;
      let cells = `<td class="sched-sticky-col"><span class="sched-group-tag">${esc(gLabel)}</span></td>`;
      for (let d = 1; d <= dim; d++) {
        const dayOfWeek = new Date(yy, mm - 1, d).getDay();
        const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
        cells += `<td class="${isWeekend ? 'sched-weekend' : ''}"><select class="sched" data-group="${groupName}" data-day="${d}" title="Jadwal Grup ${groupName} tgl ${d}">${optsHtml}</select></td>`;
      }
      tr.innerHTML = cells; tb.appendChild(tr);
    });
    // Set values + color-code via data-val
    host.querySelectorAll('select.sched').forEach(s => {
      const group = s.dataset.group, day = s.dataset.day;
      if (sched[id] && sched[id][group] && sched[id][group][day]) {
        let val = sched[id][group][day];
        if (val === 'A') val = 'P';
        if (val === 'B') val = 'S';
        if (val === 'C') val = 'M';
        if (val === 'D') val = 'OFF';
        s.value = val;
      }
      s.dataset.val = s.value || '';
    });
    tb.querySelectorAll('select.sched').forEach(sel => {
      sel.addEventListener('change', e => {
        const group = e.target.dataset.group, day = +e.target.dataset.day, val = e.target.value;
        e.target.dataset.val = val || '';
        const monthId = $('#schedMonth').value;
        ensureMonth(monthId);
        if (!sched[monthId][group]) sched[monthId][group] = {};
        if (val) sched[monthId][group][day] = val; else delete sched[monthId][group][day];
      });
    });
  }
  function initMonthlyScheduler() {
    const el = $('#schedMonth');
    if (!el) return;
    if (!el.value) el.value = monthKey(new Date());
    el.max = '2030-12'; // Enforce max via JS
    ensureMonth(el.value);
    renderSchedTable();
  }
  $('#schedMonth')?.addEventListener('change', async () => {
    const id = $('#schedMonth').value;
    if (sb && id) {
      try {
        const { data: sc } = await sb.from('shift_monthly').select('*').eq('month', id).single();
        if (sc && sc.data) {
          sched[id] = sc.data;
          save(LS_SCHED, sched);
          syncGlobals();
        }
      } catch (err) {
        console.warn('Schedule for this month not found in DB or error:', err);
      }
    }
    renderSchedTable();
  });
  $('#btnSchedSave')?.addEventListener('click', async () => {
    const btn = $('#btnSchedSave');
    save(LS_SCHED, sched);
    syncGlobals();
    const m = $('#schedMonth').value;
    renderCurrentShiftPanel();

    if (btn) { btn.disabled = true; btn.textContent = 'Syncing...'; }
    try {
      if (sb) {
        await pushSched(m);
        toast(`Jadwal bulan ${m} disimpan & disinkronkan.`);
      } else {
        toast(`Jadwal ${m} disimpan lokal.`);
      }
    } catch (err) {
      alert('Gagal sync jadwal: ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Simpan Jadwal'; }
    }
  });
  $('#btnSchedReset')?.addEventListener('click', async () => {
    const id = $('#schedMonth').value; if (!id) return;
    if (confirm('Kosongkan jadwal untuk bulan ini?')) {
      sched[id] = {}; save(LS_SCHED, sched); syncGlobals(); renderSchedTable(); renderCurrentShiftPanel();
      if (sb && typeof pushSched === 'function') {
        try {
          await pushSched(id);
          toast(`Jadwal bulan ${id} dikosongkan & disinkronkan ke server.`);
        } catch (err) {
          alert('Jadwal dikosongkan lokal, gagal sync ke server: ' + err.message);
        }
      } else {
        toast('Bulan dikosongkan (Lokal).');
      }
    }
  });
  $('#btnSchedDownload')?.addEventListener('click', async () => {
    if (typeof XLSX === 'undefined' && typeof window.ensureXLSX === 'function') {
      try { await window.ensureXLSX(); } catch (e) { toast('Library Excel gagal dimuat.'); return; }
    }
    const id = $('#schedMonth').value || monthKey(new Date()); const [yy, mm] = id.split('-').map(Number); const dim = daysIn(yy, mm - 1); ensureMonth(id);
    const rows = GROUP_KEYS.map(group => {
      const row = { Grup: group };
      for (let d = 1; d <= dim; d++) {
        const code = sched[id]?.[group]?.[d] || '';
        row['D' + d] = (CODE_TO_LABEL[code] || code);
      }
      return row;
    });
    const headers = ['Grup', ...Array.from({ length: dim }, (_, i) => 'D' + (i + 1))];
    const ws = XLSX.utils.json_to_sheet(rows, { header: headers }); const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, `Jadwal_${id}`); XLSX.writeFile(wb, `jadwal_grup_${id}.xlsx`);
  });
  $('#btnSchedImport')?.addEventListener('click', () => $('#fileImportSched').click());
  $('#fileImportSched')?.addEventListener('change', async ev => {
    const file = ev.target.files[0]; if (!file) return;
    if (typeof XLSX === 'undefined' && typeof window.ensureXLSX === 'function') {
      try { await window.ensureXLSX(); } catch (e) { toast('Library Excel gagal dimuat.'); return; }
    }
    const id = $('#schedMonth').value || monthKey(new Date()); const [yy, mm] = id.split('-').map(Number); const dim = daysIn(yy, mm - 1); ensureMonth(id);
    const data = await file.arrayBuffer(); const wb = XLSX.read(data); const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
    let applied = 0;
    rows.forEach(r => {
      const group = String(r.Grup || r.grup || '').trim();
      if (!group || !GROUP_KEYS.includes(group)) return;
      if (!sched[id][group]) sched[id][group] = {};
      for (let d = 1; d <= dim; d++) {
        let v = String(r['D' + d] || '').trim(); if (!v) { delete sched[id][group][d]; continue; }
        const key = LABEL_TO_CODE[v.toLowerCase()] || (['A', 'B', 'C', 'D', 'DAYTIME', 'OFF'].includes(v) ? v : null) || (v.toLowerCase() === 'l' ? 'OFF' : null);
        if (key) { sched[id][group][d] = key; applied++; }
      }
    });
    save(LS_SCHED, sched); syncGlobals(); renderSchedTable(); toast(`Import jadwal: ${applied} sel terisi.`); ev.target.value = ''; renderCurrentShiftPanel();
  });

  // ===== Seeds =====
  // ===== Seeds (Disabled & Cleanup) =====
  // 1. Force cleanup old seeds (Only runs if they exist)
  const seedTitles = ['Sosialisasi K3', 'Maintenance'];
  const seedEmps = ['Chris Jonathan', 'Syafranah San', 'Devon Lane'];

  let dirty = false;

  // Cleanup News
  const newsToDelete = news.filter(n => seedTitles.includes(n.title));
  if (newsToDelete.length > 0) {
    newsToDelete.forEach(n => delNews(n.ts)); // Delete from Cloud
    news = news.filter(n => !seedTitles.includes(n.title)); // Delete from Local
    save(LS_NEWS, news);
    dirty = true;
  }

  // Cleanup Employees
  const empsToDelete = employees.filter(e => seedEmps.includes(e.name));
  if (empsToDelete.length > 0) {
    empsToDelete.forEach(e => delEmployee(e.nid)); // Delete from Cloud
    employees = employees.filter(e => !seedEmps.includes(e.name)); // Delete from Local
    save(LS_EMP, employees);
    dirty = true;
  }

  if (dirty) {
    syncGlobals();
    console.log('🧹 Seed data cleaned up automatically.');
  }

  // (Original Seed Logic Disabled)


  // ===== Scan stats proxy (pakai script inline yang sudah ada) =====
  function renderScanStats() {
    if (typeof window.refreshScanStats === 'function') {
      try { window.refreshScanStats(); } catch { }
    }
  }

  // ===== LIVE CIRCLE di kanan hasil scan (nonaktif - scan dialihkan ke scan.html) =====
  function ensureScanLiveCircle() { return; } // DISABLED
  function updateScanLiveCircle(pulse = false) { return; } // DISABLED

  // ===== Init page sections (route aktif di-render oleh appRoute, hindari render berulang saat boot) =====
  function renderScanPage() { return; }

  const routeShifts = $('#route-shifts');
  if (routeShifts && !routeShifts.classList.contains('hidden')) {
    renderShiftForm(); initMonthlyScheduler();
  }

  // Compact stat cards
  (function injectCompactCards() {
    const st = document.createElement('style');
    st.textContent = `.grid-3 .card.stat{padding:12px 14px;border-radius:16px}.card.stat .stat-value{font-size:28px}.card.stat .progress-bar{height:10px}`;
    document.head.appendChild(st);
  })();

  // periodic
  window.addEventListener('attendance:update', renderLiveCompanyStats);

  // ===== Education Logic (Migrated) =====
  // LS_EDU, loadEdu, saveEdu moved to top
  const makeId = () => 'e_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  let eduEditingId = null;
  let eduCurrentImg = null;

  function renderEduTable() {
    const tbody = document.querySelector('#tableEdu tbody'); if (!tbody) return;

    // Auto-fix missing IDs
    let list = loadEdu();
    let dirty = false;
    list.forEach(x => { if (!x.id) { x.id = makeId(); dirty = true; } });
    if (dirty) { saveEdu(list); }

    const rowsAll = list.sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));

    // Update PLN Corporate Header KPIs
    const now = new Date();
    const curY = now.getFullYear(), curM = now.getMonth();
    const monthCount = rowsAll.filter(r => {
      const d = new Date(Number(r.ts) || 0);
      return d.getFullYear() === curY && d.getMonth() === curM;
    }).length;
    const imgCount = rowsAll.filter(r => r.img && String(r.img).trim() !== '').length;
    const setKpi = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setKpi('eduKpiTotal', String(rowsAll.length));
    setKpi('eduKpiMonth', String(monthCount));
    setKpi('eduKpiImages', String(imgCount));

    // Apply live search filter
    const q = ($('#eduSearch')?.value || '').trim().toLowerCase();
    const rows = q
      ? rowsAll.filter(r =>
          String(r.title || '').toLowerCase().includes(q) ||
          String(r.body || '').toLowerCase().includes(q)
        )
      : rowsAll;

    setKpi('eduCountPill', q ? `${rows.length} / ${rowsAll.length} Materi` : `${rowsAll.length} Materi`);

    if (rows.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" class="info-empty-cell">
            <div class="info-empty-title">${q ? 'Tidak ada materi edukasi yang cocok' : 'Belum ada materi edukasi'}</div>
            <div class="info-empty-sub">${q ? 'Coba kata kunci lain atau kosongkan kolom pencarian.' : 'Klik tombol "+ Tambah Edukasi" untuk menambahkan materi keselamatan & panduan.'}</div>
          </td>
        </tr>`;
      return;
    }

    const sevenDaysMs = 7 * 24 * 3600 * 1000;
    const nowMs = Date.now();

    tbody.innerHTML = rows.map(r => {
      const tsNum = Number(r.ts) || 0;
      const d = new Date(tsNum);
      const dateLabel = isNaN(d.getTime()) ? '-' : d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
      const timeLabel = isNaN(d.getTime()) ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())} WITA`;
      const isNew = tsNum > 0 && (nowMs - tsNum) <= sevenDaysMs;
      const imgCell = r.img
        ? `<img src="${r.img}" alt="${esc(r.title)}" class="edu-corp-thumb" onclick="window.open(this.src,'_blank')" title="Klik untuk melihat gambar penuh">`
        : `<span class="edu-no-img">Tanpa<br>Gambar</span>`;

      return `<tr data-id="${r.id}">
        <td>
          <div class="info-date-main">${dateLabel}</div>
          <div class="info-time-sub">${timeLabel}</div>
        </td>
        <td>
          <div class="info-title-text">${esc(r.title)}</div>
          ${isNew ? '<span class="info-new-badge">BARU</span>' : ''}
        </td>
        <td>
          <div class="info-body-text">${esc(r.body || '').replace(/\n/g, '<br>') || '<span class="info-muted-dash">—</span>'}</div>
        </td>
        <td class="td-center">${imgCell}</td>
        <td class="td-right">
          <div class="info-row-actions">
            <button type="button" class="info-act-btn act-edit btn-edu-edit" title="Edit Materi">
              <svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
            </button>
            <button type="button" class="info-act-btn act-del btn-edu-del" title="Hapus Materi">
              <svg width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
            </button>
          </div>
        </td>
      </tr>`;
    }).join('');
  }
  $('#eduSearch')?.addEventListener('input', renderEduTable);

  // === Event Delegation for Education Table ===
  $('#tableEdu')?.addEventListener('click', e => {
    const btnEdit = e.target.closest('.btn-edu-edit');
    const btnDel = e.target.closest('.btn-edu-del');

    if (btnDel) {
      const id = btnDel.closest('tr')?.dataset.id; if (!id) return;
      if (confirm('Hapus item education ini?')) {
        const next = loadEdu().filter(x => x.id !== id);
        saveEdu(next); renderEduTable(); renderHighlights();
        window.dispatchEvent(new CustomEvent('education:changed'));
        delEdu(id);
        toast('Education dihapus.');
      }
    }

    if (btnEdit) {
      const id = btnEdit.closest('tr')?.dataset.id; if (!id) return;
      const item = loadEdu().find(x => x.id === id); if (!item) return;
      eduEditingId = id;
      eduCurrentImg = item.img || null;
      document.querySelector('#eduModalTitle').textContent = 'Ubah Education';
      document.querySelector('#eTitle').value = item.title || '';
      document.querySelector('#eBody').value = item.body || '';
      document.querySelector('#eImage').value = '';
      updateEduPreview();
      document.querySelector('#eduModal').showModal();
    }
  });


  // Variabel global untuk animasi agar bisa dihentikan/restart
  window.eduMarqueeReq = null;
  window.eduMarqueePaused = false;

  function renderHighlights() {
    const hostStandalone = document.querySelector('#eduList');
    const hostInRecent = document.querySelector('#eduListRecent');
    const rc = document.getElementById('recentCard');

    const items = loadEdu().sort((a, b) => b.ts - a.ts); // Semua data
    
    const defaultAvatar = 'data:image/svg+xml;charset=UTF-8,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 24 24%22 fill=%22%2394a3b8%22%3E%3Cpath d=%22M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z%22/%3E%3C/svg%3E';
    
    // Buat HTML item
    const generateItems = (dataList) => {
        return dataList.map((it, idx) => {
            const img = it.img || defaultAvatar;
            return `
              <div class="edu-item marquee-item" data-id="${it.id || idx}" onclick="$('.navlink[data-route=\\'education\\']').click()">
                <img class="thumb" src="${img}" alt="" onerror="this.onerror=null; this.src='${defaultAvatar}'">
                <div class="edu-content-wrapper">
                  <div class="edu-header">
                    <div class="t">${esc(it.title)}</div>
                    <div class="meta">${fmtTs(it.ts)}</div>
                  </div>
                  <div class="d">${esc(it.body).replace(/\n/g, ' ')}</div>
                </div>
              </div>`;
        }).join('');
    };

    if (items.length === 0) {
        const emptyHtml = `<div class="muted">Belum ada data education.</div>`;
        if (hostInRecent) hostInRecent.innerHTML = emptyHtml;
        if (hostStandalone) hostStandalone.innerHTML = emptyHtml;
        if (rc) rc.setAttribute('data-has-edu', '0');
        return;
    }

    // Jika item sedikit, duplikasi agar animasi bergulir bisa mulus (infinite)
    let displayItems = [...items];
    while(displayItems.length < 6 && displayItems.length > 0) {
        displayItems = [...displayItems, ...items];
    }
    
    const html = `
      <div class="edu-marquee-container" id="eduMarqueeContainer">
          <div class="edu-marquee-track" id="eduMarqueeTrack">
              ${generateItems(displayItems)}
              ${generateItems(displayItems)} <!-- Duplikat untuk seamless loop -->
          </div>
      </div>
    `;

    if (hostInRecent) hostInRecent.innerHTML = html;
    if (hostStandalone) hostStandalone.innerHTML = html;
    if (rc) rc.setAttribute('data-has-edu', '1');

    // Inisiasi animasi dengan lifecycle bersih (anti memory/rAF leak & anti layout thrashing)
    setTimeout(() => {
        if (window._eduMarqueeCtrls && window._eduMarqueeCtrls.length) {
            window._eduMarqueeCtrls.forEach(c => {
                c.active = false;
                if (c.rafId) cancelAnimationFrame(c.rafId);
                if (c.observer) c.observer.disconnect();
            });
        }
        window._eduMarqueeCtrls = [];

        const containers = document.querySelectorAll('.edu-marquee-container');
        containers.forEach(container => {
            const track = container.querySelector('.edu-marquee-track');
            if (!track) return;
            
            let scrollY = 0;
            let halfHeight = track.scrollHeight / 2;
            const speed = 0.5;
            let paused = false;

            container.addEventListener('mouseenter', () => paused = true);
            container.addEventListener('mouseleave', () => paused = false);
            container.addEventListener('touchstart', () => paused = true, { passive: true });
            container.addEventListener('touchend', () => paused = false, { passive: true });
            container.addEventListener('touchcancel', () => paused = false, { passive: true });

            // Observer untuk "kembangan" (bloom effect) di tengah
            const observer = new IntersectionObserver((entries) => {
                entries.forEach(entry => {
                    if (entry.isIntersecting) {
                        entry.target.classList.add('bloom');
                    } else {
                        entry.target.classList.remove('bloom');
                    }
                });
            }, {
                root: container,
                rootMargin: "-35% 0px -35% 0px", 
                threshold: 0
            });

            track.querySelectorAll('.marquee-item').forEach(el => observer.observe(el));

            const ctrl = { active: true, rafId: 0, observer };
            window._eduMarqueeCtrls.push(ctrl);

            function animate() {
                if (!ctrl.active) return;
                if (!document.hidden && !paused) {
                    const dash = document.getElementById('route-dashboard');
                    if (!dash || !dash.classList.contains('hidden')) {
                        if (halfHeight <= 0) halfHeight = track.scrollHeight / 2;
                        if (halfHeight > 0) {
                            scrollY += speed;
                            if (scrollY >= halfHeight) {
                                scrollY = 0;
                            }
                            track.style.transform = `translateY(-${scrollY}px)`;
                        }
                    }
                }
                ctrl.rafId = requestAnimationFrame(animate);
            }
            
            ctrl.rafId = requestAnimationFrame(animate);
        });
    }, 100);
  }

  function updateEduPreview() {
    const wrap = $('#eImgWrap'); const img = $('#ePreview');
    if (eduCurrentImg) {
      wrap.classList.remove('hidden'); img.src = eduCurrentImg;
    } else {
      wrap.classList.add('hidden'); img.src = '';
    }
  }

  $('#btnAddEdu')?.addEventListener('click', () => {
    eduEditingId = null; eduCurrentImg = null;
    $('#eduModalTitle').textContent = 'Tambah Education';
    $('#eTitle').value = ''; $('#eBody').value = ''; $('#eImage').value = '';
    updateEduPreview();
    $('#eduModal').showModal();
  });
  $('#btnBackEdu')?.addEventListener('click', (e) => { e.preventDefault(); $('#eduModal').close(); });
  $('#btnCloseEdu')?.addEventListener('click', () => $('#eduModal').close());

  $('#eImage')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try { eduCurrentImg = await compressImage(f, 1200, 1200, 0.82); updateEduPreview(); }
    catch { toast('Gagal memproses gambar.'); }
  });

  $('#btnClearImg')?.addEventListener('click', () => { eduCurrentImg = null; updateEduPreview(); });

  $('#btnSaveNews')?.addEventListener('click', async (e) => {
    e.preventDefault();
    const btn = $('#btnSaveNews');
    const title = $('#nTitle').value.trim();
    const body = $('#nBody').value.trim();
    if (!title) return toast('Judul wajib diisi.');

    const existingIdx = newsEditingId
      ? news.findIndex(x => (x.id && String(x.id) === String(newsEditingId)) || Number(x.ts) === Number(newsEditingId))
      : -1;
    const existingItem = existingIdx >= 0 ? news[existingIdx] : null;

    const item = {
      id: existingItem?.id || (newsEditingId ? String(newsEditingId) : Date.now().toString(36)),
      ts: existingItem?.ts || Date.now(),
      title,
      body,
      link: $('#nLink').value.trim(),
      pending_sync: true // Flag for sync
    };

    if (existingIdx >= 0) {
      news[existingIdx] = item;
    } else {
      news.unshift(item);
    }
    save(LS_NEWS, news); syncGlobals();
    renderLatest(); renderDashboard();

    // Sync
    if (btn) { btn.disabled = true; btn.textContent = 'Syncing...'; }
    try {
      if (sb) {
        await pushNews(item);
        item.pending_sync = false; // Synced!
        save(LS_NEWS, news); // Update local state
        toast('Info berhasil disimpan & disinkronkan.');
      } else {
        toast('Info disimpan lokal (pending sync).');
      }
      $('#newsModal').close();
    } catch (err) {
      alert('Gagal sync info: ' + err.message);
      $('#newsModal').close();
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Simpan'; }
    }
  });

  $('#btnSaveEdu')?.addEventListener('click', async (e) => {
    e.preventDefault();
    const btn = $('#btnSaveEdu');

    // Validate
    const title = ($('#eTitle').value || '').trim();
    const body = ($('#eBody').value || '').trim();
    if (!title) { $('#eTitle').focus(); return; }

    const list = loadEdu();
    const item = { id: eduEditingId || makeId(), ts: Date.now(), title, body, img: eduCurrentImg };

    if (eduEditingId) {
      const i = list.findIndex(x => x.id === eduEditingId);
      if (i > -1) { list[i] = { ...list[i], title, body, img: eduCurrentImg }; item.id = eduEditingId; item.ts = list[i].ts; }
    } else {
      list.push(item);
    }

    try { saveEdu(list); }
    catch { toast('Penyimpanan penuh. Hapus item lama.'); return; }

    // UI Updates
    renderEduTable(); renderHighlights();
    window.dispatchEvent(new CustomEvent('education:changed'));

    // Sync
    if (btn) { btn.disabled = true; btn.textContent = 'Syncing...'; }
    try {
      if (sb) {
        await pushEdu(item);
        toast('Education berhasil disimpan & disinkronkan.');
      } else {
        toast('Disimpan di lokal (Offline).');
      }
      $('#eduModal').close();
    } catch (err) {
      alert('Gagal sync ke Cloud: ' + err.message);
      // Keep modal open so user can retry or cancel?
      // Or just close since it is saved locally? 
      // User style: prefer close but warn.
      $('#eduModal').close();
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Simpan'; }
    }
  });

  renderEduTable(); renderHighlights();
  window.addEventListener('storage', (e) => { if (e.key === LS_EDU) { renderEduTable(); renderHighlights(); } });
  window.addEventListener('education:changed', () => { renderEduTable(); renderHighlights(); });

  // repairAttendanceStats is available via window.repairAttendanceStats for manual admin use
  if (navigator.onLine) pullAll();

  // ===== Global Tooltip (Free Floating) =====
  (function initGlobalTooltip() {
    let tip = document.getElementById('global-tooltip');
    if (!tip) {
      tip = document.createElement('div');
      tip.id = 'global-tooltip';
      document.body.appendChild(tip);
    }

    document.body.addEventListener('mouseover', e => {
      const target = e.target.closest('[data-tooltip]');
      if (!target) {
        tip.classList.remove('visible');
        return;
      }
      const text = target.getAttribute('data-tooltip');
      if (!text) return;

      tip.textContent = text;
      tip.classList.add('visible');

      // Position logic
      const rect = target.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();

      // Default: Top Center
      let left = rect.left + (rect.width / 2) - (tipRect.width / 2);
      let top = rect.top - tipRect.height - 8;

      // Flip if too close to top
      if (top < 10) {
        top = rect.bottom + 8; // Move to bottom
      }
      // Clamp horizontally
      if (left < 10) left = 10;
      if (left + tipRect.width > window.innerWidth - 10) left = window.innerWidth - tipRect.width - 10;

      tip.style.left = left + 'px';
      tip.style.top = top + 'px';
    });

    document.body.addEventListener('mouseout', e => {
      const related = e.relatedTarget;
      if (!related || !related.closest('[data-tooltip]')) {
        tip.classList.remove('visible');
      }
    });

    // Optional: Follow mouse x/y if preferred, but static pos relative to element is cleaner
  })();

  // ===== SHIFT MANAGEMENT =====
  window.openShiftModal = function () {
    const modal = document.getElementById('shiftModal');
    const body = document.getElementById('shiftModalBody');
    if (!modal || !body) return;

    let html = `
      <div style="margin-bottom:16px; color:#64748b; font-size:0.85rem; text-align:center;">
        ${t('shift_modal_desc')}
      </div>
    `;

    // Iterate keys
    Object.keys(shifts).forEach(key => {
      const s = shifts[key];
      if (!s.start || !s.end) return;

      html += `
        <div style="background:#f1f5f9; border-radius:12px; padding:12px; margin-bottom:12px; box-sizing:border-box;">
          <div style="font-weight:700; color:#334155; font-size:1rem; margin-bottom:8px; display:flex; align-items:center; gap:8px;">
             <span style="background:#0f172a; color:white; padding:2px 8px; border-radius:6px; font-size:0.8rem;">SHIFT ${key}</span>
          </div>
          <div style="display:grid; grid-template-columns: 1fr 1fr; gap:12px; box-sizing:border-box;">
            <div style="box-sizing:border-box;">
               <label style="font-size:0.75rem; color:#64748b; font-weight:600; display:block; margin-bottom:4px;">${t('shift_label_in')}</label>
               <input type="time" id="shift_start_${key}" value="${s.start}" 
                style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:8px; background:#ffffff; color:#0f172a; font-family:inherit; outline:none; height:42px; box-sizing:border-box;">
            </div>
            <div style="box-sizing:border-box;">
               <label style="font-size:0.75rem; color:#64748b; font-weight:600; display:block; margin-bottom:4px;">${t('shift_label_out')}</label>
               <input type="time" id="shift_end_${key}" value="${s.end}" 
                style="width:100%; padding:8px; border:1px solid #cbd5e1; border-radius:8px; background:#ffffff; color:#0f172a; font-family:inherit; outline:none; height:42px; box-sizing:border-box;">
            </div>
          </div>
        </div>
      `;
    });

    body.innerHTML = html;
    modal.style.display = 'flex';
  };

  window.closeShiftModal = function () {
    const modal = document.getElementById('shiftModal');
    if (modal) modal.style.display = 'none';
  };

  // window.saveShifts replaced by event listener #btnSaveShift

  // Close modal if clicked outside
  window.onclick = function (event) {
    const modal = document.getElementById('shiftModal');
    if (event.target == modal) {
      closeShiftModal();
    }
  }
  // ===== EXPORT EXCEL =====
  window.exportExcel = async function () {
    if (typeof XLSX === 'undefined' && typeof window.ensureXLSX === 'function') {
      try { await window.ensureXLSX(); } catch (e) { console.error(e); }
    }
    if (typeof XLSX === 'undefined') {
      toast("Library Excel belum dimuat. Periksa koneksi internet.");
      return;
    }

    if (!attendance || attendance.length === 0) {
      toast("Belum ada data absensi untuk diekspor.");
      return;
    }

    // Format data for Excel
    const data = attendance.map(a => {
      const d = new Date(a.ts);
      return {
        "Tanggal": `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
        "Waktu": `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
        "NID": a.nid,
        "Nama": a.name,
        "Perusahaan": a.company || '-',
        "Shift": a.shift || '-',
        "Status": a.status === 'datang' ? 'Masuk' : 'Pulang',
        "Terlambat": a.late ? 'YA' : 'TIDAK',
        "Catatan": a.note || ''
      };
    });

    // Create Worksheet
    const ws = XLSX.utils.json_to_sheet(data);

    // Auto-width columns (basic)
    const wscols = [
      { wch: 12 }, { wch: 10 }, { wch: 15 }, { wch: 25 }, { wch: 20 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 30 }
    ];
    ws['!cols'] = wscols;

    // Create Workbook
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Absensi");

    // Save File
    const dateStr = todayISO();
    XLSX.writeFile(wb, `Laporan_Absensi_${dateStr}.xlsx`);
    toast("Laporan berhasil didownload!");
  };

  // ===== Mobile Sidebar Logic (New Block) =====
  (function initMobileSidebarAndLogout() {
    const btn = document.getElementById('btnMobileNav');
    const overlay = document.getElementById('sidebarOverlay');
    const sidebar = document.querySelector('.sidebar');
    const navLinks = document.querySelectorAll('.navlink');

    function toggleSidebar() {
      if (sidebar) sidebar.classList.toggle('active');
      if (overlay) overlay.classList.toggle('active');
    }

    function closeSidebar() {
      if (sidebar) sidebar.classList.remove('active');
      if (overlay) overlay.classList.remove('active');
    }

    if (btn) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleSidebar();
      });
    }

    if (overlay) {
      overlay.addEventListener('click', closeSidebar);
    }

    // Close sidebar when a nav link is clicked (mobile UX)
    navLinks.forEach(link => {
      link.addEventListener('click', () => {
        if (link.dataset.route && window.appRoute) window.appRoute(link.dataset.route);
        if (window.innerWidth <= 1024) {
          closeSidebar();
        }
      });
    });

    // ===== Logout Logic =====
    const btnLogout = document.getElementById('btnLogout');
    if (btnLogout) {
      btnLogout.addEventListener('click', async () => {
        if (confirm(t('confirm_logout'))) {
          try {
            if (window.sb) {
              await window.sb.auth.signOut();
            }
          } catch (e) {
            console.error('Logout error:', e);
          }
          localStorage.removeItem('SA_SESSION'); // just in case
          window.location.replace('login.html');
        }
      });
    }

    // FORCE RESET DATA LOGIC
    const btnResetData = document.getElementById('btnResetData');
    if (btnResetData) {
      btnResetData.addEventListener('click', () => {
        if (confirm('⚠️ HAPUS SEMUA DATA LOKAL?\n\n1. Data di laptop ini akan dihapus.\n2. Aplikasi akan restart.\n3. Data akan diambil ulang dari Cloud (jika ada).\n\nLanjutkan?')) {
          localStorage.clear();
          window.location.reload();
        }
      });
    }
  })();

  // ===== Laporan Bulanan (Performance Report) =====
  // FIX: Was using 'DOMContentLoaded' but app.js loads AFTER that event fires.
  // Using a self-invoking function that runs immediately instead.
  (function initMonthlyReport() {
    const btn = document.getElementById('btnDownloadMonthlyReport');
    if (!btn) return;

    const pad = n => n < 10 ? '0' + n : n;

    // Isi dropdown perusahaan dari data employees (dinamis)
    function populateCompanyDropdown() {
      const compSel = document.getElementById('reportCompanyFilter');
      if (!compSel || !window.employees || compSel.options.length > 1) return;
      const comps = [...new Set(window.employees.map(e => (e.company || '').trim()).filter(Boolean))].sort();
      comps.forEach(c => {
        const opt = document.createElement('option');
        opt.value = c; opt.textContent = c;
        compSel.appendChild(opt);
      });
    }
    // Coba isi saat init, dan saat data employees tersedia
    populateCompanyDropdown();
    window.addEventListener('employees:loaded', populateCompanyDropdown);
    window.addEventListener('attendance:changed', populateCompanyDropdown);

    btn.onclick = async () => {
      const mInput = document.getElementById('reportMonth');
      const mStr = mInput ? mInput.value : '';

      if (!mStr) {
        if (window.toast) toast('Pilih bulan terlebih dahulu.');
        else alert('Pilih bulan terlebih dahulu.');
        return;
      }

      if (!window.jspdf && typeof window.ensureJsPDF === 'function') {
        try { await window.ensureJsPDF(); } catch (e) { console.error(e); }
      }
      if (!window.jspdf) {
        if (window.toast) toast("Library PDF belum dimuat.");
        return;
      }

      // Baca nilai filter
      const fCompany = (document.getElementById('reportCompanyFilter')?.value || '').trim();
      const fGroup = (document.getElementById('reportGroupFilter')?.value || '').trim();
      const fStatus = (document.getElementById('reportStatusFilter')?.value || '').trim();

      try {
        const [year, month] = mStr.split('-').map(Number);
        const startTs = new Date(year, month - 1, 1).getTime();
        const endTs = new Date(year, month, 1).getTime();

        // 0. Fetch history dari server agar data bulan yang dipilih lengkap
        if (typeof window.ensureHistory === 'function') {
          btn.disabled = true;
          btn.textContent = '⏳ Memuat data...';
          try {
            await window.ensureHistory(startTs, endTs);
          } catch (e) {
            console.warn('ensureHistory gagal (offline?):', e);
          } finally {
            btn.disabled = false;
            btn.textContent = '⬇️ Download Laporan Kinerja (PDF)';
          }
        }

        // 1. Init stats object
        const report = {};
        let atts = window.attendance || [];

        // Filter berdasarkan perusahaan dan group shift (jika dipilih)
        // Gunakan employee master data sebagai fallback jika field di record kosong
        if (fCompany || fGroup) {
          atts = atts.filter(a => {
            const emp = window.employees?.find(e => e.nid === a.nid);
            const recCompany = (a.company || emp?.company || '').trim();
            const recShift = (a.shift || emp?.shift || '').trim();
            if (fCompany && recCompany !== fCompany) return false;
            if (fGroup && recShift !== fGroup) return false;
            return true;
          });
        }

        // 2. Process logs (Build report dynamically from logs)
        atts.forEach(a => {
          const ts = Number(a.ts);
          if (isNaN(ts)) return;
          if (ts < startTs || ts >= endTs) return;

          // Init user in report if not exists
          if (!report[a.nid]) {
            // FIX: Look up latest employee data to fill gaps in historical records
            const emp = window.employees ? window.employees.find(e => e.nid === a.nid) : null;

            report[a.nid] = {
              nid: a.nid,
              name: emp?.name || a.name || '(Unknown)',
              company: emp?.company || a.company || '-',
              shift: emp?.shift || a.shift || '-',
              presentDates: new Set(),
              lateCount: 0,
              overtimeMins: 0
            };
          }
          const stats = report[a.nid];

          const d = new Date(ts);
          const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

          if (a.status === 'datang') {
            stats.presentDates.add(dateStr);
            if (a.late) stats.lateCount++;
          } else if (a.status === 'pulang') {
            // Calculate Overtime
            const shCode = a.shift;
            if (window.shifts && window.shifts[shCode]) {
              const sh = window.shifts[shCode];
              let [eh, em] = sh.end.split(':').map(Number);
              if (eh === 24) eh = 0;

              const sched = new Date(ts);
              sched.setHours(eh, em, 0, 0);

              let diffMs = ts - sched.getTime();
              // Handle cross-midnight adjustments if needed (simple logic)
              if (diffMs > 12 * 3600 * 1000) diffMs -= 24 * 3600 * 1000;
              if (diffMs < -12 * 3600 * 1000) diffMs += 24 * 3600 * 1000;

              if (diffMs > 60000) {
                stats.overtimeMins += Math.floor(diffMs / 60000);
              }
            }
          }
        });

        // 2b. Filter report per karyawan berdasarkan status
        let reportEntries = Object.values(report);
        if (fStatus === 'LATE') reportEntries = reportEntries.filter(r => r.lateCount > 0);
        if (fStatus === 'ONTIME') reportEntries = reportEntries.filter(r => r.lateCount === 0);
        if (fStatus === 'OVERTIME') reportEntries = reportEntries.filter(r => r.overtimeMins > 0);

        if (reportEntries.length === 0) {
          if (window.toast) toast('Tidak ada data yang cocok dengan filter yang dipilih.');
          else alert('Tidak ada data yang cocok dengan filter yang dipilih.');
          return;
        }

        // 3. Prepare PDF
        if (!window.jspdf && typeof window.ensureJsPDF === 'function') {
          await window.ensureJsPDF();
        }
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF('l', 'mm', 'a4'); // Landscape

        // Helper: Load & Compress Image
        const loadAndCompressImage = (src, targetWidth) => {
          return new Promise(resolve => {
            const img = new Image();
            img.crossOrigin = 'Anonymous';
            img.src = src;
            img.onload = () => {
              const canvas = document.createElement('canvas');
              const aspect = img.height / img.width;
              canvas.width = targetWidth;
              canvas.height = targetWidth * aspect;
              const ctx = canvas.getContext('2d');
              ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
              // Use PNG to preserve transparency, but small resolution
              resolve(canvas.toDataURL('image/png'));
            };
            img.onerror = () => resolve(null);
          });
        };

        // Load Logos (Resized to ~150px width -> drastic size reduction)
        const [logoLeft, logoRight] = await Promise.all([
          loadAndCompressImage('assets/AMAN-S-Logo.jpg', 120),
          loadAndCompressImage('assets/LOGO PLN NP SERVICES - FIN.png', 180)
        ]);

        // Header Layout
        let yPos = 15;
        const pageWidth = doc.internal.pageSize.getWidth(); // A4 Landscape ~297mm

        // Left Logo (Aman-S)
        if (logoLeft) {
          doc.addImage(logoLeft, 'PNG', 14, 10, 20, 20); // 20mm width
          doc.setFontSize(18);
          doc.text('Aman-S', 40, 19);
          doc.setFontSize(10);
          doc.text('Aplikasi Manajemen Pengamanan Aset dan Safety', 40, 25);
          yPos = 38;
        } else {
          doc.setFontSize(18);
          doc.text('Aman-S', 14, 18);
          doc.setFontSize(10);
          doc.text('Aplikasi Manajemen Pengamanan Aset dan Safety', 14, 24);
          yPos = 38;
        }

        // Right Logo (PLN)
        if (logoRight) {
          // Position at right side: Width - Margin (14) - ImageWidth (e.g. 40)
          // Adjust width/height as needed typically landscape logos are wider
          const imgW = 35;
          const imgH = 15;
          const xPos = pageWidth - 14 - imgW;
          doc.addImage(logoRight, 'PNG', xPos, 12, imgW, imgH);
        }

        doc.setFontSize(14);
        doc.text('Laporan Efektifitas & Kinerja Bulanan', 14, yPos);
        doc.setFontSize(10);
        doc.text(`Periode: ${mStr}`, 14, yPos + 6);
        // Tampilkan semua filter aktif di subtitle PDF
        const statusLabel = { LATE: 'Ada Keterlambatan', ONTIME: 'Tepat Waktu', OVERTIME: 'Ada Lembur' };
        const filterInfo = [
          fCompany || 'Semua Perusahaan',
          fGroup ? `Group ${fGroup}` : 'Semua Group',
          fStatus ? statusLabel[fStatus] : 'Semua Status'
        ].join(' | ');
        doc.text(`Filter: ${filterInfo}`, 14, yPos + 11);

        // 4. Flatten Data for autoTable (gunakan reportEntries yang sudah difilter)
        const tableData = reportEntries.map((r, i) => {
          const h = Math.floor(r.overtimeMins / 60);
          const m = r.overtimeMins % 60;
          const otStr = r.overtimeMins > 0 ? `${h}h ${m}m` : '0';

          return [
            i + 1,
            r.nid,
            r.name,
            r.company,
            r.shift,
            r.presentDates.size + ' Hari',
            r.lateCount + ' Kali',
            otStr
          ];
        });

        doc.autoTable({
          head: [['No', 'NID', 'Nama', 'Perusahaan', 'Group', 'Total Hadir', 'Terlambat', 'Overtime']],
          body: tableData,
          startY: yPos + 12,
          theme: 'grid',
          styles: { fontSize: 9, cellPadding: 3 },
          headStyles: { fillColor: [41, 75, 125], textColor: [255, 255, 255], fontStyle: 'bold' }
        });

        // 5. Save
        doc.save(`Laporan_Kinerja_${mStr}.pdf`);

        if (window.toast) toast(`Laporan ${mStr} (PDF) berhasil didownload.`);
      } catch (err) {
        console.error(err);
        alert('Gagal membuat laporan: ' + err.message);
      }
    };
  })();



  /* =========================================
     OVERTIME REPORT LOGIC (ACCURATE & PLN NPS UI)
     ========================================= */
  (function initOvertimeReport() {
    const btnGen = document.getElementById('btnGenOtReport');
    const btnPdf = document.getElementById('btnExportOtPdf');
    const btnExcel = document.getElementById('btnExportOtExcel');
    const elComp = document.getElementById('otRepCompany');
    const elName = document.getElementById('otRepName');

    const pad = n => String(n).padStart(2, '0');
    const formatDateISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const formatDateID = (isoStr) => {
      const p = String(isoStr || '').split('-').map(Number);
      if (p.length !== 3) return isoStr;
      const d = new Date(p[0], p[1] - 1, p[2]);
      return d.toLocaleDateString('id-ID', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
    };
    const formatTimeHM = (ts) => {
      if (!ts) return '—';
      const d = new Date(ts);
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };
    const formatDuration = (totalMins) => {
      const mTotal = Math.max(0, Math.floor(totalMins || 0));
      const h = Math.floor(mTotal / 60);
      const m = mTotal % 60;
      return `${h}j ${m}m`;
    };
    const formatDecimalHours = (totalMins) => {
      return (Math.round(((totalMins || 0) / 60) * 10) / 10).toFixed(1).replace('.', ',');
    };
    const isDaytimeGroup = (shiftStr) => {
      let g = String(shiftStr || '').trim().toUpperCase();
      g = g.replace(/^GROUP\s+/, '').replace(/^GRUP\s+/, '').trim();
      return g === 'DAYTIME' || g === 'DAY';
    };

    // Set default date range (First day of current month to Today)
    const today = new Date();
    const firstDay = new Date(today.getFullYear(), today.getMonth(), 1);
    const elStartInput = document.getElementById('otRepStart');
    const elEndInput = document.getElementById('otRepEnd');
    if (elStartInput && !elStartInput.value) elStartInput.value = formatDateISO(firstDay);
    if (elEndInput && !elEndInput.value) elEndInput.value = formatDateISO(today);

    // Populate Company Filter (only companies that have Daytime employees, or all if none)
    function populateCompDropdown() {
      if (!elComp || !window.employees) return;
      const currentVal = elComp.value;
      const daytimeEmps = window.employees.filter(e => isDaytimeGroup(e.shift));
      const source = daytimeEmps.length > 0 ? daytimeEmps : window.employees;
      const comps = [...new Set(source.map(e => (e.company || '').trim()).filter(Boolean))].sort();

      elComp.innerHTML = '<option value="">Semua Perusahaan</option>' +
        comps.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');

      if (currentVal && comps.includes(currentVal)) elComp.value = currentVal;
    }

    // Populate Name Filter (strictly by NID to avoid duplicate-name collisions!)
    function populateNameDropdown() {
      if (!elName || !window.employees) return;
      const currentVal = elName.value;
      const selComp = elComp ? elComp.value : '';

      const users = window.employees.filter(e => {
        if (selComp && (e.company || '').trim() !== selComp) return false;
        return isDaytimeGroup(e.shift);
      }).sort((a, b) => (a.name || '').localeCompare(b.name || ''));

      elName.innerHTML = '<option value="">Semua Karyawan</option>' +
        users.map(e => `<option value="${esc(e.nid)}">${esc(e.name)} (${esc(e.nid)})</option>`).join('');

      if (currentVal && users.some(e => e.nid === currentVal)) {
        elName.value = currentVal;
      }
    }

    populateCompDropdown();
    populateNameDropdown();

    // Keep dropdowns fresh when cloud data arrives
    window.addEventListener('data:synced', () => {
      populateCompDropdown();
      populateNameDropdown();
      const sec = document.getElementById('route-overtime-report');
      if (sec && !sec.classList.contains('hidden')) {
        renderReport(true);
      }
    });

    if (elComp) {
      elComp.addEventListener('focus', populateCompDropdown);
      elComp.addEventListener('change', () => {
        populateNameDropdown();
        if (elName) elName.value = '';
        renderReport(true);
      });
    }
    if (elName) {
      elName.addEventListener('focus', populateNameDropdown);
      elName.addEventListener('change', () => renderReport(true));
    }

    // Fetch missing monthly schedules from Supabase for months within selected period
    async function ensureScheduleMonths(startDateStr, endDateStr) {
      if (!window.sb || !startDateStr || !endDateStr) return;
      const [sy, sm] = startDateStr.split('-').map(Number);
      const [ey, em] = endDateStr.split('-').map(Number);
      if (!sy || !sm || !ey || !em) return;

      const months = [];
      let y = sy, m = sm;
      let guard = 0;
      while ((y < ey || (y === ey && m <= em)) && guard < 24) {
        const key = `${y}-${pad(m)}`;
        if (!window.sched || !window.sched[key]) months.push(key);
        m++;
        if (m > 12) { m = 1; y++; }
        guard++;
      }
      if (months.length === 0) return;

      try {
        const { data: rows } = await window.sb.from('shift_monthly').select('month, data').in('month', months);
        if (rows && rows.length > 0) {
          window.sched = window.sched || {};
          rows.forEach(r => { if (r.month && r.data) window.sched[r.month] = r.data; });
          save(LS_SCHED, window.sched);
        }
      } catch (e) {
        console.warn('Gagal mengambil jadwal bulanan untuk periode overtime:', e);
      }
    }

    function getOtReportData() {
      const elStart = document.getElementById('otRepStart')?.value || '';
      const elEnd = document.getElementById('otRepEnd')?.value || '';
      if (!elStart || !elEnd) return [];

      const [sy, sm, sd] = elStart.split('-').map(Number);
      const [ey, em, ed] = elEnd.split('-').map(Number);
      const startMs = new Date(sy, sm - 1, sd, 0, 0, 0, 0).getTime();
      const endMs = new Date(ey, em - 1, ed, 23, 59, 59, 999).getTime();
      // Include 6 hours after endMs to catch cross-midnight checkouts (00:00 - 06:00 next day)
      const fetchEndMs = endMs + (6 * 3600 * 1000);

      const fComp = document.getElementById('otRepCompany')?.value || '';
      const fNid = document.getElementById('otRepName')?.value || '';

      // O(1) employee map by NID
      const empMap = new Map();
      (window.employees || []).forEach(e => {
        if (e.nid) empMap.set(String(e.nid).trim(), e);
      });

      // Collect all datang/pulang logs per NID sorted chronologically
      const logsByNid = new Map();
      (window.attendance || []).forEach(a => {
        const ts = Number(a.ts);
        if (isNaN(ts) || ts < startMs || ts > fetchEndMs) return;
        if (a.status !== 'datang' && a.status !== 'pulang') return;
        const nidKey = String(a.nid || '').trim();
        if (!nidKey) return;
        if (!logsByNid.has(nidKey)) logsByNid.set(nidKey, []);
        logsByNid.get(nidKey).push({ ts, status: a.status });
      });

      const results = [];
      const dayShiftCfg = (window.shifts && window.shifts.DAYTIME) ? window.shifts.DAYTIME : { start: '07:30', end: '16:00' };

      logsByNid.forEach((logs, nidKey) => {
        const e = empMap.get(nidKey);
        if (!e) return;

        // Filter strictly Daytime employees
        if (!isDaytimeGroup(e.shift)) return;

        // Filter Company & Employee (by exact NID, fallback name for legacy test compatibility)
        if (fComp && (e.company || '').trim() !== fComp) return;
        if (fNid && e.nid !== fNid && e.name !== fNid) return;

        logs.sort((a, b) => a.ts - b.ts);

        // Group scans by local calendar date YYYY-MM-DD
        const byDate = new Map();
        logs.forEach(l => {
          const d = new Date(l.ts);
          const dateStr = formatDateISO(d);
          if (!byDate.has(dateStr)) byDate.set(dateStr, { datang: [], pulang: [] });
          byDate.get(dateStr)[l.status].push(l.ts);
        });

        // Track cross-midnight pulang timestamps consumed by previous day
        const consumedPulang = new Set();
        const sortedDates = Array.from(byDate.keys()).sort();

        sortedDates.forEach(dateStr => {
          // Only evaluate dates strictly within [elStart, elEnd]
          if (dateStr < elStart || dateStr > elEnd) return;

          const dayBucket = byDate.get(dateStr);
          const datangList = dayBucket.datang;
          const pulangList = dayBucket.pulang.filter(ts => !consumedPulang.has(ts));

          const firstDatang = datangList.length > 0 ? datangList[0] : null;
          // Prefer pulang occurring after firstDatang (when firstDatang exists)
          const validPulangList = firstDatang ? pulangList.filter(ts => ts > firstDatang) : pulangList;
          let actualOutTs = validPulangList.length > 0 ? validPulangList[validPulangList.length - 1] : null;
          let isCrossMidnight = false;
          let isSingleScan = false;

          // Resolve effective shift for this date
          const [ry, rm, rd] = dateStr.split('-').map(Number);
          const noonDate = new Date(ry, rm - 1, rd, 12, 0, 0);
          let effCode = window.effectiveShiftFor ? window.effectiveShiftFor(e, noonDate) : 'DAYTIME';
          const isScheduledOff = effCode === 'OFF';
          if (!effCode || effCode === 'OFF' || !window.shifts?.[effCode]) {
            effCode = 'DAYTIME';
          }

          const s = (window.shifts && window.shifts[effCode]) ? window.shifts[effCode] : dayShiftCfg;
          if (!s || !s.end) return;

          const [sh, sm] = String(s.start || '07:30').split(':').map(Number);
          const [ehRaw, emRaw] = String(s.end).split(':').map(Number);
          const eh = isNaN(ehRaw) ? 16 : ehRaw;
          const em = isNaN(emRaw) ? 0 : emRaw;

          let schedEnd = new Date(ry, rm - 1, rd, eh === 24 ? 0 : eh, em, 0, 0);
          if (eh === 24 || (eh === 0 && em === 0) || eh < sh) {
            schedEnd.setDate(schedEnd.getDate() + 1);
          }
          const schedEndMs = schedEnd.getTime();

          // Cross-midnight Daytime overtime detection:
          // If employee scanned datang on dateStr, has NO pulang on dateStr,
          // check next day's early-morning pulang (00:00 - 06:00) before next day's datang.
          if (!actualOutTs && firstDatang) {
            const nextDayDate = new Date(ry, rm - 1, rd + 1);
            const nextDateStr = formatDateISO(nextDayDate);
            const nextBucket = byDate.get(nextDateStr);
            if (nextBucket && nextBucket.pulang.length > 0) {
              const nextFirstDatang = nextBucket.datang.length > 0 ? nextBucket.datang[0] : Infinity;
              const cutoff6am = new Date(ry, rm - 1, rd + 1, 6, 0, 0, 0).getTime();
              const earlyPulang = nextBucket.pulang.find(ts => !consumedPulang.has(ts) && ts <= cutoff6am && ts < nextFirstDatang);
              if (earlyPulang && earlyPulang > schedEndMs) {
                actualOutTs = earlyPulang;
                consumedPulang.add(earlyPulang);
                isCrossMidnight = true;
              }
            }
          }

          // Smart Detection (Lupa Scan Pagi): only 1x scan 'datang' occurring AFTER shift end
          if (!actualOutTs && firstDatang && firstDatang > schedEndMs) {
            actualOutTs = firstDatang;
            isSingleScan = true;
          }

          if (!actualOutTs || actualOutTs <= schedEndMs) return;

          const diffMs = actualOutTs - schedEndMs;
          const durationMins = Math.floor(diffMs / 60000);
          // Threshold: min 1 minute, max 12 hours (720 mins) sanity cap
          if (durationMins < 1 || durationMins > 720) return;

          let noteLabel = 'Lembur Harian';
          let noteType = 'normal';
          if (isCrossMidnight) {
            noteLabel = 'Lintas Hari (+1)';
            noteType = 'overnight';
          } else if (isSingleScan) {
            noteLabel = '1x Scan (Lupa Masuk)';
            noteType = 'single';
          } else if (isScheduledOff) {
            noteLabel = 'Jadwal Libur';
            noteType = 'holiday';
          }

          const endDisp = `${pad(eh === 24 ? 0 : eh)}:${pad(em)}`;
          results.push({
            date: dateStr,
            dateDisplay: formatDateID(dateStr),
            nid: e.nid,
            name: e.name,
            title: e.title || '-',
            company: (e.company || 'Lainnya').trim(),
            shiftCode: effCode,
            shiftEnd: endDisp,
            actualIn: isSingleScan ? '—' : formatTimeHM(firstDatang),
            actualOut: formatTimeHM(actualOutTs) + (isCrossMidnight ? ' (+1)' : ''),
            durationMins: durationMins,
            durationMs: durationMins * 60000, // Synced to exact minutes so totals always match row sum
            desc: formatDuration(durationMins),
            decimalHours: formatDecimalHours(durationMins),
            noteLabel: noteLabel,
            noteType: noteType
          });
        });
      });

      // Sort by Date Desc, then Duration Desc, then Name Asc
      results.sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        if (b.durationMins !== a.durationMins) return b.durationMins - a.durationMins;
        return a.name.localeCompare(b.name);
      });

      return results;
    }

    async function renderReport(skipFetch = false) {
      const btn = document.getElementById('btnGenOtReport');
      const originalText = btn ? btn.innerHTML : '🔍 Tampilkan Laporan';

      populateCompDropdown();
      populateNameDropdown();

      // Update shift end reference badge in rule hint
      const shiftEndInfo = document.getElementById('otShiftEndInfo');
      if (shiftEndInfo && window.shifts?.DAYTIME?.end) {
        shiftEndInfo.textContent = String(window.shifts.DAYTIME.end).substring(0, 5);
      }

      const startDateStr = document.getElementById('otRepStart')?.value || '';
      const endDateStr = document.getElementById('otRepEnd')?.value || '';

      if (startDateStr && endDateStr && startDateStr > endDateStr) {
        if (window.toast) toast('Tanggal mulai tidak boleh melebihi tanggal akhir.');
        return;
      }

      const periodLbl = document.getElementById('otPeriodLabel');
      if (periodLbl && startDateStr && endDateStr) {
        periodLbl.textContent = `Periode: ${formatDateID(startDateStr)} s.d. ${formatDateID(endDateStr)}`;
      }

      const tbody = document.querySelector('#tableOtReport tbody');

      if (!skipFetch) {
        if (btn) {
          btn.disabled = true;
          btn.innerHTML = '⏳ Memuat...';
        }
        if (tbody) {
          tbody.innerHTML = '<tr><td colspan="8" class="ot-empty-cell">⏳ Mengambil & menghitung data lembur dari server...</td></tr>';
        }

        try {
          if (startDateStr && endDateStr) {
            const [sy, sm, sd] = startDateStr.split('-').map(Number);
            const [ey, em, ed] = endDateStr.split('-').map(Number);
            const startMs = new Date(sy, sm - 1, sd, 0, 0, 0, 0).getTime();
            // +6h buffer to capture cross-midnight checkouts on endDate
            const endMs = new Date(ey, em - 1, ed, 23, 59, 59, 999).getTime() + (6 * 3600 * 1000);

            await Promise.all([
              typeof window.ensureHistory === 'function' ? window.ensureHistory(startMs, endMs) : Promise.resolve(),
              ensureScheduleMonths(startDateStr, endDateStr)
            ]);
          }
        } catch (e) {
          console.warn('Gagal mengambil histori overtime:', e);
        }
      }

      try {
        const list = getOtReportData();
        if (!tbody) return;

        // Build per-employee accumulation map (exact sum of durationMins)
        const empSummaryMap = new Map();
        let totalMins = 0;

        list.forEach(r => {
          totalMins += r.durationMins;
          if (!empSummaryMap.has(r.nid)) {
            empSummaryMap.set(r.nid, { nid: r.nid, name: r.name, company: r.company, count: 0, totalMins: 0 });
          }
          const sItem = empSummaryMap.get(r.nid);
          sItem.count += 1;
          sItem.totalMins += r.durationMins;
        });

        // Update KPI Header Counters (guaranteed exact match with table sum!)
        const elTotEmp = document.getElementById('otRepTotalEmp');
        const elTotEv = document.getElementById('otRepTotalEvents');
        const elTotHrs = document.getElementById('otRepTotalHours');
        const elRowBadge = document.getElementById('otRowCountBadge');
        if (elTotEmp) elTotEmp.textContent = `${empSummaryMap.size} Org`;
        if (elTotEv) elTotEv.textContent = `${list.length} Kali`;
        if (elTotHrs) elTotHrs.textContent = `${formatDuration(totalMins)} (${formatDecimalHours(totalMins)} Jam)`;
        if (elRowBadge) elRowBadge.textContent = `${list.length} Data`;

        // Render Per-Employee Accumulation Summary Cards
        const summaryCard = document.getElementById('otSummaryCard');
        const summaryGrid = document.getElementById('otSummaryGrid');
        const summaryBadge = document.getElementById('otSummaryBadge');
        if (summaryCard && summaryGrid) {
          const sortedEmp = Array.from(empSummaryMap.values()).sort((a, b) => b.totalMins - a.totalMins);
          if (sortedEmp.length > 0) {
            summaryCard.classList.remove('hidden');
            if (summaryBadge) summaryBadge.textContent = `${sortedEmp.length} Karyawan`;
            const activeNid = elName ? elName.value : '';
            summaryGrid.innerHTML = sortedEmp.map(s => `
              <button type="button" class="ot-emp-chip ${activeNid === s.nid ? 'active' : ''}" data-ot-nid="${esc(s.nid)}" title="Klik untuk filter ${esc(s.name)}">
                <div class="ot-chip-left">
                  <div class="ot-chip-name">${esc(s.name)}</div>
                  <div class="ot-chip-sub">${esc(s.company)} • ${s.count}x lembur</div>
                </div>
                <div class="ot-chip-right">
                  <div class="ot-chip-dur">${formatDuration(s.totalMins)}</div>
                  <div class="ot-chip-dec">${formatDecimalHours(s.totalMins)} Jam</div>
                </div>
              </button>
            `).join('');
          } else {
            summaryCard.classList.add('hidden');
            summaryGrid.innerHTML = '';
          }
        }

        // Render Detailed Table Rows
        if (list.length === 0) {
          tbody.innerHTML = '<tr><td colspan="8" class="ot-empty-cell">Tidak ada data lembur pada periode & filter ini.</td></tr>';
        } else {
          tbody.innerHTML = list.map(r => {
            const durCls = r.durationMins >= 180 ? 'ot-dur-high' : (r.durationMins >= 60 ? 'ot-dur-med' : 'ot-dur-low');
            return `
              <tr>
                <td data-label="Tanggal"><span class="ot-date-val">${esc(r.dateDisplay)}</span></td>
                <td data-label="Nama">
                  <div class="ot-name-strong">${esc(r.name)}</div>
                  <div class="ot-nid-sub">${esc(r.nid)}</div>
                </td>
                <td data-label="Perusahaan"><span class="ot-comp-val">${esc(r.company)}</span></td>
                <td data-label="Shift">
                  <span class="ot-shift-pill">${esc(r.shiftCode)}</span>
                  <span class="ot-shift-end">s/d ${esc(r.shiftEnd)}</span>
                </td>
                <td data-label="Jam Masuk"><span class="ot-mono">${esc(r.actualIn)}</span></td>
                <td data-label="Jam Pulang"><span class="ot-mono ot-out-strong">${esc(r.actualOut)}</span></td>
                <td data-label="Durasi">
                  <span class="ot-dur-pill ${durCls}">${esc(r.desc)}</span>
                  <span class="ot-dec-sub">${esc(r.decimalHours)} jam</span>
                </td>
                <td data-label="Keterangan"><span class="ot-note-pill ot-note-${r.noteType}">${esc(r.noteLabel)}</span></td>
              </tr>
            `;
          }).join('');
        }
      } catch (error) {
        console.error(error);
        if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="ot-empty-cell" style="color:#dc2626;">Gagal memuat: ${esc(error.message)}</td></tr>`;
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = originalText;
        }
      }
    }

    // Click handler on Summary Employee Chips (toggle quick filter by exact NID)
    document.getElementById('otSummaryGrid')?.addEventListener('click', (e) => {
      const chip = e.target.closest('.ot-emp-chip');
      if (!chip || !elName) return;
      const nid = chip.dataset.otNid || '';
      populateNameDropdown();
      elName.value = (elName.value === nid) ? '' : nid;
      renderReport(true);
    });

    async function exportExcelOt() {
      const btn = btnExcel;
      const originalText = btn ? btn.innerHTML : '⬇️ Export Excel';
      if (btn) { btn.disabled = true; btn.innerHTML = '⏳ Menyiapkan...'; }

      try {
        const startDateStr = document.getElementById('otRepStart')?.value || '';
        const endDateStr = document.getElementById('otRepEnd')?.value || '';
        if (startDateStr && endDateStr) {
          const [sy, sm, sd] = startDateStr.split('-').map(Number);
          const [ey, em, ed] = endDateStr.split('-').map(Number);
          const startMs = new Date(sy, sm - 1, sd, 0, 0, 0, 0).getTime();
          const endMs = new Date(ey, em - 1, ed, 23, 59, 59, 999).getTime() + (6 * 3600 * 1000);
          await Promise.all([
            typeof window.ensureHistory === 'function' ? window.ensureHistory(startMs, endMs) : Promise.resolve(),
            ensureScheduleMonths(startDateStr, endDateStr)
          ]);
        }

        const list = getOtReportData();
        if (list.length === 0) {
          alert('Tidak ada data lembur untuk diexport!');
          return;
        }

        if (typeof XLSX === 'undefined' && typeof window.ensureXLSX === 'function') {
          await window.ensureXLSX();
        }
        if (typeof XLSX === 'undefined') { alert('Library Excel gagal dimuat.'); return; }

        // Sheet 1: Rincian Harian
        const detailRows = list.map((r, i) => ({
          'No': i + 1,
          'Tanggal': r.date,
          'NID': r.nid,
          'Nama': r.name,
          'Jabatan': r.title,
          'Perusahaan': r.company,
          'Shift': r.shiftCode,
          'Jadwal Pulang': r.shiftEnd,
          'Jam Masuk': r.actualIn,
          'Jam Pulang': r.actualOut,
          'Durasi': r.desc,
          'Durasi (Menit)': r.durationMins,
          'Durasi (Jam)': Number((r.durationMins / 60).toFixed(2)),
          'Keterangan': r.noteLabel
        }));

        // Sheet 2: Rekap Akumulasi per Karyawan
        const empAgg = new Map();
        list.forEach(r => {
          if (!empAgg.has(r.nid)) empAgg.set(r.nid, { nid: r.nid, name: r.name, company: r.company, count: 0, mins: 0 });
          const x = empAgg.get(r.nid);
          x.count++;
          x.mins += r.durationMins;
        });
        const summaryRows = Array.from(empAgg.values())
          .sort((a, b) => b.mins - a.mins)
          .map((s, i) => ({
            'No': i + 1,
            'NID': s.nid,
            'Nama': s.name,
            'Perusahaan': s.company,
            'Jumlah Hari Lembur': s.count,
            'Total Durasi': formatDuration(s.mins),
            'Total Menit': s.mins,
            'Total Jam (Desimal)': Number((s.mins / 60).toFixed(2))
          }));

        const wb = XLSX.utils.book_new();
        const ws1 = XLSX.utils.json_to_sheet(detailRows);
        ws1['!cols'] = [{ wch: 5 }, { wch: 12 }, { wch: 14 }, { wch: 24 }, { wch: 18 }, { wch: 22 }, { wch: 10 }, { wch: 13 }, { wch: 11 }, { wch: 13 }, { wch: 12 }, { wch: 14 }, { wch: 13 }, { wch: 24 }];
        XLSX.utils.book_append_sheet(wb, ws1, 'Rincian Lembur');

        const ws2 = XLSX.utils.json_to_sheet(summaryRows);
        ws2['!cols'] = [{ wch: 5 }, { wch: 14 }, { wch: 24 }, { wch: 22 }, { wch: 18 }, { wch: 14 }, { wch: 12 }, { wch: 18 }];
        XLSX.utils.book_append_sheet(wb, ws2, 'Rekap Per Karyawan');

        XLSX.writeFile(wb, `Laporan_Overtime_${startDateStr}_sd_${endDateStr}.xlsx`);
        if (window.toast) toast('Laporan Overtime (Excel) berhasil diunduh.');
      } catch (err) {
        console.error('Gagal export Excel overtime:', err);
        alert('Gagal membuat Excel: ' + err.message);
      } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = originalText; }
      }
    }

    async function exportPDF() {
      const btn = btnPdf;
      const originalText = btn ? btn.innerHTML : '📄 Export PDF';
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = '⏳ Menyiapkan...';
      }

      try {
        const startDateStr = document.getElementById('otRepStart')?.value || '';
        const endDateStr = document.getElementById('otRepEnd')?.value || '';
        if (startDateStr && endDateStr) {
          const [sy, sm, sd] = startDateStr.split('-').map(Number);
          const [ey, em, ed] = endDateStr.split('-').map(Number);
          const startMs = new Date(sy, sm - 1, sd, 0, 0, 0, 0).getTime();
          const endMs = new Date(ey, em - 1, ed, 23, 59, 59, 999).getTime() + (6 * 3600 * 1000);
          await Promise.all([
            typeof window.ensureHistory === 'function' ? window.ensureHistory(startMs, endMs) : Promise.resolve(),
            ensureScheduleMonths(startDateStr, endDateStr)
          ]);
        }

        const list = getOtReportData();
        if (list.length === 0) {
          alert("Tidak ada data untuk diexport!");
          return;
        }

        if (!window.jspdf && typeof window.ensureJsPDF === 'function') {
          await window.ensureJsPDF();
        }
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF('l', 'mm', 'a4');
        const pageWidth = doc.internal.pageSize.getWidth();

        // PLN NPS Corporate Header Band
        doc.setFillColor(0, 58, 107); // PLN Navy
        doc.rect(0, 0, pageWidth, 10, 'F');
        doc.setFillColor(255, 209, 0); // PLN Gold
        doc.rect(0, 10, pageWidth, 1.5, 'F');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(15);
        doc.setTextColor(0, 58, 107);
        doc.text('LAPORAN OVERTIME KARYAWAN (DAYTIME)', 14, 21);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9.5);
        doc.setTextColor(71, 85, 105);
        const selComp = elComp?.value || 'Semua Perusahaan';
        const selEmpText = elName?.value ? (elName.options[elName.selectedIndex]?.text || elName.value) : 'Semua Karyawan';
        const totalMins = list.reduce((sum, r) => sum + r.durationMins, 0);
        const uniqEmp = new Set(list.map(r => r.nid)).size;

        doc.text(`PT PLN Nusantara Power Services • Unit PLTU Ampana`, 14, 27);
        doc.text(`Periode: ${startDateStr} s.d. ${endDateStr}   |   Perusahaan: ${selComp}   |   Karyawan: ${selEmpText}`, 14, 32.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(0, 91, 150);
        doc.text(`Ringkasan: ${uniqEmp} Karyawan  •  ${list.length} Kejadian  •  Total Lembur: ${formatDuration(totalMins)} (${formatDecimalHours(totalMins)} Jam)`, 14, 38.5);

        const data = list.map((r, i) => [
          i + 1,
          r.date,
          r.nid,
          r.name,
          r.company,
          `${r.shiftCode} (${r.shiftEnd})`,
          r.actualIn,
          r.actualOut,
          `${r.desc} (${r.decimalHours}j)`,
          r.noteLabel
        ]);

        doc.autoTable({
          head: [['No', 'Tanggal', 'NID', 'Nama', 'Perusahaan', 'Shift', 'Masuk', 'Pulang', 'Durasi', 'Keterangan']],
          body: data,
          startY: 43,
          theme: 'grid',
          styles: { fontSize: 8.5, cellPadding: 2.5 },
          headStyles: { fillColor: [0, 58, 107], textColor: [255, 255, 255], fontStyle: 'bold' },
          alternateRowStyles: { fillColor: [244, 249, 254] }
        });

        doc.save(`Laporan_Overtime_${startDateStr}_sd_${endDateStr}.pdf`);
        if (window.toast) toast('Laporan Overtime (PDF) berhasil diunduh.');
      } catch (error) {
        console.error("Gagal export PDF:", error);
        alert("Terjadi kesalahan saat membuat PDF.");
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = originalText;
        }
      }
    }

    if (btnGen) btnGen.onclick = () => renderReport(false);
    if (btnPdf) btnPdf.onclick = exportPDF;
    if (btnExcel) btnExcel.onclick = exportExcelOt;

    // Expose globally
    window.renderOvertimeReport = () => renderReport(false);
    window.getOtReportData = getOtReportData;
  })();



  /* =========================================
     ATTENDANCE REPORT (24H) & ABSENTEEISM LOGIC
     ========================================= */
  (function () {
    const btnFilter = document.getElementById('btnFilterAtt');
    const btnExport = document.getElementById('btnExportAtt');
    const tableBody = document.querySelector('#tableAtt tbody');

    // Helper: Format Time
    const fmtTime = (ts) => {
      if (!ts) return '-';
      const d = new Date(ts);
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    };
    const pad = n => String(n).padStart(2, '0');

    // Helper: Generate Date Range Array
    const getDates = (start, end) => {
      const dates = [];
      let cur = new Date(start);
      cur.setHours(0, 0, 0, 0);
      const last = new Date(end);
      last.setHours(0, 0, 0, 0);

      while (cur <= last) {
        dates.push(new Date(cur));
        cur.setDate(cur.getDate() + 1);
      }
      return dates;
    };

    // Helper: Paginated Supabase fetch (eliminates silent 1,000-row PostgREST truncation!)
    async function fetchAllRange(table, startMs, endMs) {
      const PAGE_SIZE = 1000;
      const MAX_PAGES = 25; // up to 25,000 rows safely
      const all = [];
      for (let page = 0; page < MAX_PAGES; page++) {
        const from = page * PAGE_SIZE;
        const to = from + PAGE_SIZE - 1;
        const { data, error } = await window.sb
          .from(table)
          .select('*')
          .gte('ts', startMs)
          .lte('ts', endMs)
          .order('ts', { ascending: true })
          .range(from, to);
        if (error) {
          console.warn(`fetchAllRange(${table}) page ${page} error:`, error);
          break;
        }
        if (!data || data.length === 0) break;
        all.push(...data);
        if (data.length < PAGE_SIZE) break;
      }
      return all;
    }

    const parseHistTs = (v) => {
      if (typeof v === 'number') return v;
      if (typeof v === 'string') {
        if (/^\d+$/.test(v)) return parseInt(v, 10);
        if (v.includes('T') && !v.endsWith('Z') && !v.includes('+')) return new Date(v + 'Z').getTime();
        return new Date(v).getTime();
      }
      return NaN;
    };

    // Helper: Fetch History if Needed (paginated & safe dedupe by ts+nid+status)
    async function ensureHistory(startMs, endMs) {
      if (!window.sb) return;

      const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
      if (startMs >= todayStart.getTime()) return; // Today's data is already auto-synced

      const attSec = document.getElementById('route-attendance');
      const btn = (attSec && !attSec.classList.contains('hidden')) ? document.getElementById('btnFilterAtt') : null;
      const origBtnHtml = btn ? btn.innerHTML : null;
      if (btn) { btn.disabled = true; btn.innerHTML = '⏳ Memuat...'; }

      try {
        console.log(`Fetch History (paginated): ${new Date(startMs).toLocaleDateString()} - ${new Date(endMs).toLocaleDateString()}`);

        const [atts, brks] = await Promise.all([
          fetchAllRange('attendance', startMs, endMs),
          fetchAllRange('breaks', startMs, endMs)
        ]);

        if (atts.length || brks.length) {
          const newItems = [];

          atts.forEach(x => {
            const tsVal = parseHistTs(x.ts);
            if (isNaN(tsVal)) return;
            newItems.push({
              ts: tsVal,
              status: x.status, nid: x.nid, name: x.name,
              title: x.title, company: x.company, shift: x.shift,
              note: x.note, late: x.late, okShift: x.ok_shift
            });
          });

          brks.forEach(x => {
            const tsVal = parseHistTs(x.ts);
            if (isNaN(tsVal)) return;
            newItems.push({
              ts: tsVal,
              status: x.status, nid: x.nid, name: x.name,
              title: '', company: x.company, shift: '',
              note: (x.status === 'break_out' ? 'Izin Keluar / Istirahat' : 'Kembali Masuk'),
              late: false, okShift: true
            });
          });

          // Dedupe by composite key (ts|nid|status) so concurrent scans never overwrite each other
          const merged = new Map();
          const makeKey = (a) => `${a.ts}|${a.nid || ''}|${a.status || ''}`;
          (window.attendance || []).forEach(a => merged.set(makeKey(a), a));
          newItems.forEach(a => merged.set(makeKey(a), a));

          window.attendance = Array.from(merged.values()).sort((a, b) => a.ts - b.ts);
        }
      } catch (e) {
        console.error("History fetch error:", e);
      } finally {
        if (btn && origBtnHtml !== null) { btn.disabled = false; btn.innerHTML = origBtnHtml; }
      }
    }

    // EXPORT to window so Overtime Report can use it too
    window.ensureHistory = ensureHistory;

    window.renderAttReport = async function () { // Exposed globally
      if (!tableBody) return;
      tableBody.innerHTML = '<tr><td colspan="9" style="text-align:center">Memuat data...</td></tr>';

      // 1. Get Filter Values
      const fFrom = document.getElementById('attFrom')?.value || todayISO();
      const fTo = document.getElementById('attTo')?.value || todayISO();
      const fGroup = document.getElementById('attGroupFilter')?.value || '';
      const fCompany = document.getElementById('attCompanyFilter')?.value || '';
      const fStatus = document.getElementById('attStatusFilter')?.value || '';
      const fSearch = document.getElementById('attSearch')?.value?.toLowerCase() || '';

      // Isi dropdown perusahaan jika masih kosong
      const compSel = document.getElementById('attCompanyFilter');
      if (compSel && compSel.options.length <= 1 && window.employees?.length) {
        const comps = [...new Set(window.employees.map(e => (e.company || '').trim()).filter(Boolean))].sort();
        comps.forEach(c => {
          const opt = document.createElement('option');
          opt.value = c; opt.textContent = c;
          compSel.appendChild(opt);
        });
        // Kembalikan nilai yang dipilih setelah repopulate
        if (fCompany) compSel.value = fCompany;
      }

      // 2. FETCH HISTORY IF NEEDED
      const startMs = new Date(fFrom + 'T00:00:00').getTime();
      const endMs = new Date(fTo + 'T23:59:59').getTime();

      await ensureHistory(startMs, endMs);

      // 3. Prepare Data Source
      let allRecords = [];

      // --- A. GET ACTUAL ATTENDANCE ---
      // Filter by Date Range
      const scanRecords = attendance.filter(a => a.ts >= startMs && a.ts <= endMs);

      // --- B. GENERATE ABSENTEE (GHOST) RECORDS ---
      // Only if filter is ALL or UNKNOWN
      if (fStatus === '' || fStatus === 'UNKNOWN') {
        const dates = getDates(fFrom, fTo);
        // Filter employees untuk ghost records sesuai filter company & group
        let emps = employees;
        if (fCompany) emps = emps.filter(e => (e.company || '').trim() === fCompany);
        if (fGroup) emps = emps.filter(e => (e.shift || '').trim() === fGroup);

        dates.forEach(dObj => {
          const dateStr = `${dObj.getFullYear()}-${pad(dObj.getMonth() + 1)}-${pad(dObj.getDate())}`; // YYYY-MM-DD
          const nextDayStr = new Date(dObj.getTime() + 86400000).toISOString().split('T')[0];

          emps.forEach(emp => {
            // Check Schedule
            let shiftCode = 'OFF';
            if (window.effectiveShiftFor) {
              shiftCode = window.effectiveShiftFor(emp, dObj.getTime());
            } else {
              shiftCode = emp.shift || 'OFF';
            }

            if (!shiftCode || shiftCode === 'OFF') return; // Scheduled Off

            // Check if Scanned
            // Logic checks if any record exists for this NID on this Date
            const hasScan = scanRecords.some(r => {
              if (r.nid !== emp.nid) return false;
              const rDate = new Date(r.ts);
              const rDateStr = `${rDate.getFullYear()}-${pad(rDate.getMonth() + 1)}-${pad(rDate.getDate())}`;
              return rDateStr === dateStr;
            });

            if (!hasScan) {
              // Create Ghost Record
              allRecords.push({
                isGhost: true,
                ts: dObj.getTime(), // Sortable
                dateStr: dateStr,
                timeStr: '-',
                status: 'UNKNOWN',
                nid: emp.nid,
                name: emp.name,
                title: emp.title,
                company: emp.company,
                shift: shiftCode,
                note: `Tidak Hadir (Jadwal: ${shiftCode})`,
                late: false
              });
            }
          });
        });
      }

      // --- C. MERGE & FILTER STATUS ---
      // Add real scans if allowed
      if (fStatus !== 'UNKNOWN') {
        const mappedScans = scanRecords.map(r => ({
          ...r,
          isGhost: false,
          dateStr: fmtTs(r.ts).split(' ')[0],
          timeStr: fmtTime(r.ts)
        }));
        allRecords = [...allRecords, ...mappedScans];
      }




      // --- D. APPLY FILTERS ---
      let filtered = allRecords.filter(r => {
        // Status Filter
        if (fStatus) {
          if (fStatus === 'LATE') {
            // Hanya tampilkan record MASUK yang benar-benar terlambat (late === true)
            if (!r.late || r.status !== 'datang') return false;
          }
          if (fStatus === 'ONTIME' && (r.late || r.status !== 'datang')) return false;
          if (fStatus === 'UNKNOWN' && r.status !== 'UNKNOWN') return false;
          if (fStatus === 'OVERTIME') {
            // Hanya record PULANG yang melewati jam akhir shift > 30 menit
            if (r.status !== 'pulang') return false;

            // Helper: normalisasi shift key ke key yang dipakai di window.shifts (P/S/M/DAYTIME)
            const resolveShiftConfig = (shiftVal) => {
              if (!shiftVal) return null;
              const s = shiftVal.toString().toUpperCase().trim();
              if (window.shifts?.[s]) return window.shifts[s];
              const groupMap = { A: 'P', B: 'S', C: 'M', D: 'P' };
              if (groupMap[s]) return window.shifts?.[groupMap[s]] || null;
              if (s.includes('DAYTIME')) return window.shifts?.['DAYTIME'] || null;
              if (s.includes('PAGI')) return window.shifts?.['P'] || null;
              if (s.includes('SORE')) return window.shifts?.['S'] || null;
              if (s.includes('MALAM')) return window.shifts?.['M'] || null;
              return null;
            };

            const sh = resolveShiftConfig(r.shift);
            if (!sh) {
              // Fallback: jika okShift=false → di luar jam shift → lolos overtime check
              // Jika tidak bisa ditentukan → exclude
              if (r.okShift !== false && r.okShift !== 0) return false;
              // okShift false: lolos, lanjut ke filter company/group di bawah
            } else {
              let [h, m] = sh.end.split(':').map(Number);
              if (h === 24) h = 0;
              const sEnd = new Date(r.ts);
              sEnd.setHours(h, m, 0, 0);
              // Tangani shift malam yang melewati tengah malam
              if (sh.end <= sh.start) sEnd.setTime(sEnd.getTime() + 86400000);
              // Jika pulang sebelum/sama dengan jam akhir + 30 menit → bukan overtime → exclude
              if (r.ts <= sEnd.getTime() + (30 * 60000)) return false;
              // Lolos → lanjut ke filter company/group di bawah
            }
          }
        }

        // Company Filter — gunakan fallback ke employee master jika field di record kosong
        if (fCompany) {
          const empMaster = window.employees?.find(e => e.nid === r.nid);
          const recCompany = (r.company || empMaster?.company || '').trim();
          if (recCompany !== fCompany) return false;
        }

        // Group Filter — gunakan fallback ke employee master jika field di record kosong
        if (fGroup && fGroup !== '') {
          const empMaster = window.employees?.find(e => e.nid === r.nid);
          const recShift = (r.shift || empMaster?.shift || '').trim();
          if (recShift !== fGroup) return false;
        }

        // Search Filter
        if (fSearch) {
          const raw = `${r.name} ${r.nid} ${r.company} ${r.note}`.toLowerCase();
          if (!raw.includes(fSearch)) return false;
        }

        return true;
      });

      // --- E. SORT ---
      // Sort by TS descending
      filtered.sort((a, b) => b.ts - a.ts);

      // --- F. RENDER ---
      updateAttKpis(filtered);

      if (filtered.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="10" class="att-empty-cell">Tidak ada data ditemukan.</td></tr>';
        window.lastReportData = [];
        return;
      }

      // Build O(1) employee map by NID
      const empByNid = new Map();
      (window.employees || []).forEach(e => { if (e.nid) empByNid.set(e.nid, e); });

      const icoEdit = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>`;
      const icoDel = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`;

      tableBody.innerHTML = filtered.map(r => {
        const rowClass = r.isGhost ? 'class="att-row-absent"' : '';
        const statusBadge = buildAttStatusBadge(r);
        const empMaster = empByNid.get(r.nid);
        const sNid = esc(r.nid || '-');
        const sName = esc(empMaster?.name || r.name || '-');
        const sTitle = esc(empMaster?.title || r.title || '—');
        const sComp = esc(empMaster?.company || r.company || '—');
        const rawShift = empMaster?.shift || r.shift || '-';
        const sShift = rawShift !== '-' ? `<span class="att-shift-pill">${esc(CODE_TO_LABEL[rawShift] || rawShift)}</span>` : '<span class="att-dash">—</span>';
        const sNote = esc(r.note || '—');

        const checkboxTd = r.isGhost
          ? `<td class="td-cb"></td>`
          : `<td class="td-cb"><input type="checkbox" class="cb-att-row" data-ts="${r.ts}"></td>`;

        const actHtml = r.isGhost ? '' : `
          <div class="att-row-actions">
            <button type="button" class="btn small att-act-btn act-edit" data-act="edit-att" title="Edit Data">${icoEdit}</button>
            <button type="button" class="btn small att-act-btn act-del" onclick="deleteAttendance(${r.ts})" title="Hapus Data">${icoDel}</button>
          </div>`;

        return `
        <tr ${rowClass} data-ts="${r.ts}">
           ${checkboxTd}
           <td data-label="Waktu"><span class="att-mono">${fmtTs(r.ts)}</span></td>
           <td data-label="Status">${statusBadge}</td>
           <td data-label="NID"><span class="att-mono">${sNid}</span></td>
           <td data-label="Nama"><span class="att-name-strong">${sName}</span></td>
           <td data-label="Jabatan"><span class="att-muted-val">${sTitle}</span></td>
           <td data-label="Perusahaan"><span class="att-comp-val">${sComp}</span></td>
           <td data-label="Shift">${sShift}</td>
           <td data-label="Keterangan"><span class="att-note-val">${sNote}</span></td>
           <td data-label="Aksi" class="td-act">${actHtml}</td>
        </tr>
      `;
      }).join('');

      // Save for Export reference
      window.lastReportData = filtered;
    }

    // Bind Listener
    if (btnFilter) {
      const newBtn = btnFilter.cloneNode(true);
      btnFilter.parentNode.replaceChild(newBtn, btnFilter);
      newBtn.addEventListener('click', renderAttReport);
    }

    // Override Export
    window.exportExcel = async function () {
      const data = window.lastReportData || attendance; // Fallback to all if no search done
      if (!data || data.length === 0) { toast('Tidak ada data untuk diexport.'); return; }

      if (typeof XLSX === 'undefined' && typeof window.ensureXLSX === 'function') {
        try { await window.ensureXLSX(); } catch (e) { console.error(e); }
      }
      if (typeof XLSX === 'undefined') { toast('Library Excel belum siap.'); return; }

      const curTime = new Date().toISOString().replace(/[:.]/g, '-');

      const rows = data.map(r => ({
        "Waktu": fmtTs(r.ts),
        "Status": r.status === 'UNKNOWN' ? 'TANPA KETERANGAN' : (r.status === 'datang' ? 'MASUK' : 'PULANG'),
        "NID": r.nid,
        "Nama": r.name,
        "Jabatan": r.title,
        "Perusahaan": r.company,
        "Shift": r.shift,
        "Keterangan": r.note + (r.late ? ' (Terlambat)' : '')
      }));

      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Laporan Absensi");
      XLSX.writeFile(wb, `SmartAttend_Report_${curTime}.xlsx`);
    };

    if (btnExport) {
      const newBtn = btnExport.cloneNode(true);
      btnExport.parentNode.replaceChild(newBtn, btnExport);
      newBtn.addEventListener('click', window.exportExcel);
    }

  })();


  /* =========================================
     INVENTORY (KELUAR MASUK BARANG) LOGIC
     ========================================= */
  // FIX: Changed let → var to avoid "Identifier already declared" SyntaxError
  // (var is re-declarable in the same scope, let is not)
  var inventoryData = getLocal('SA_INVENTORY', []);
  var tempUploadedPhotos = [];

  function compressImage(file, maxWidth = 800, maxHeight = 800, quality = 0.6) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = (e) => {
        const img = new Image();
        img.src = e.target.result;
        img.onload = () => {
          const canvas = document.createElement('canvas');
          let width = img.width;
          let height = img.height;
          if (width > height) {
            if (width > maxWidth) {
              height = Math.round((height * maxWidth) / width);
              width = maxWidth;
            }
          } else {
            if (height > maxHeight) {
              width = Math.round((width * maxHeight) / height);
              height = maxHeight;
            }
          }
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          resolve(dataUrl);
        };
        img.onerror = (err) => reject(err);
      };
      reader.onerror = (err) => reject(err);
    });
  }

  window.handleInventoryPhotosSelect = async function (event) {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    if (tempUploadedPhotos.length + files.length > 2) {
      alert("Maksimal hanya diperbolehkan 2 foto.");
      event.target.value = "";
      return;
    }

    for (let i = 0; i < files.length; i++) {
      try {
        const compressed = await compressImage(files[i]);
        tempUploadedPhotos.push(compressed);
      } catch (err) {
        console.error("Gagal mengompresi gambar:", err);
        alert("Gagal memproses gambar: " + files[i].name);
      }
    }

    renderTempPhotosPreview();
    event.target.value = ""; // clear input
  };

  window.removeTempPhoto = function (index) {
    tempUploadedPhotos.splice(index, 1);
    renderTempPhotosPreview();
  };

  function renderTempPhotosPreview() {
    const previewContainer = document.getElementById('iPhotosPreview');
    if (!previewContainer) return;

    previewContainer.innerHTML = tempUploadedPhotos.map((photo, idx) => {
      return `
        <div style="position:relative; width:80px; height:80px; border-radius:8px; overflow:hidden; border:1px solid #ddd;">
          <img src="${photo}" style="width:100%; height:100%; object-fit:cover;">
          <button type="button" onclick="window.removeTempPhoto(${idx})" style="position:absolute; top:2px; right:2px; background:rgba(239,68,68,0.8); color:white; border:none; border-radius:50%; width:18px; height:18px; display:flex; items-align:center; justify-content:center; font-size:10px; cursor:pointer; padding:0; line-height:16px;">×</button>
        </div>
      `;
    }).join('');
  }

  window.showInventoryPhotoDetail = function (id, idx) {
    const item = inventoryData.find(x => x.id === id);
    if (!item || !item.photos || !item.photos[idx]) return;

    const modal = document.getElementById('invPhotoModal');
    const img = document.getElementById('invPhotoLarge');
    if (!modal || !img) return;

    img.src = item.photos[idx];
    modal.showModal();
  };

  window.viewInventoryDetail = function (id) {
    const item = inventoryData.find(x => x.id === id);
    if (!item) return;

    const modal = document.getElementById('invDetailModal');
    if (!modal) return;

    const fmt = (ts) => {
      if (!ts) return '-';
      return new Date(ts).toLocaleString('id-ID', { 
        day: '2-digit', 
        month: '2-digit', 
        year: 'numeric', 
        hour: '2-digit', 
        minute: '2-digit' 
      });
    };

    const elType = document.getElementById('dInvType');
    const elTime = document.getElementById('dInvTime');
    const elCarrier = document.getElementById('dInvCarrier');
    const elCompany = document.getElementById('dInvCompany');
    const elItem = document.getElementById('dInvItem');
    const elDest = document.getElementById('dInvDest');
    const elOfficer = document.getElementById('dInvOfficer');
    const elPhotos = document.getElementById('dInvPhotos');

    if (elType) {
      if (item.type === 'IN') {
        elType.innerHTML = '<span class="badge success" style="background:#e6fffa; color:#047857; padding:4px 10px; border-radius:12px; font-size:12px; font-weight:bold;">MASUK (IN)</span>';
      } else {
        elType.innerHTML = '<span class="badge danger" style="background:#fef2f2; color:#b91c1c; padding:4px 10px; border-radius:12px; font-size:12px; font-weight:bold;">KELUAR (OUT)</span>';
      }
    }

    if (elTime) elTime.textContent = fmt(item.timeIn || item.time || item.timeOut);
    if (elCarrier) elCarrier.textContent = item.carrier || '-';
    if (elCompany) elCompany.textContent = item.company || '-';
    if (elItem) elItem.textContent = item.item || '-';
    if (elDest) elDest.textContent = item.dest || '-';
    if (elOfficer) elOfficer.textContent = item.officer || 'Security';

    if (elPhotos) {
      if (item.photos && Array.isArray(item.photos) && item.photos.length > 0) {
        elPhotos.innerHTML = item.photos.map((photo, idx) => `
          <div style="position:relative; width:120px; height:120px; border-radius:8px; overflow:hidden; border:1px solid var(--line); cursor:pointer;" onclick="window.showInventoryPhotoDetail('${item.id}', ${idx})">
            <img src="${photo}" style="width:100%; height:100%; object-fit:cover;" alt="Foto ${idx + 1}">
          </div>
        `).join('');
      } else {
        elPhotos.innerHTML = '<span class="muted" style="font-size:13px;">Tidak ada foto terlampir</span>';
      }
    }

    modal.showModal();
  };

  function getLocal(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch { return fallback; }
  }

  function saveInventory() {
    localStorage.setItem('SA_INVENTORY', JSON.stringify(inventoryData));
    renderInventory();
  }

  // Action: Checkout (Barang Keluar)
  window.checkoutInventory = async function (id) {
    const item = inventoryData.find(x => x.id === id);
    if (!item) return;

    if (confirm('Apakah barang ini akan check-out (Keluar) sekarang?')) {
      const now = new Date();
      // Use standard UTC ISO. The render function handles locale conversion.
      item.timeOut = now.toISOString();

      // Optimistic Update
      saveInventory();

      // Sync
      try {
        await pushInventory(item);
        alert(`Barang atas nama ${item.carrier} telah berhasil keluar.`);
      } catch (e) {
        console.error(e);
        // pushInventory handles alerts
      }
    }
  };

  function parseInvLocalDate(ymd, isEnd) {
    if (!ymd) return null;
    const parts = String(ymd).split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return null;
    return isEnd
      ? new Date(parts[0], parts[1] - 1, parts[2], 23, 59, 59, 999)
      : new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
  }

  function toLocalDatetimeInputValue(val) {
    const d = val ? new Date(val) : new Date();
    if (isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function getInventoryPrimaryTime(item) {
    const raw = item.timeIn || item.time || item.timeOut;
    if (!raw) return null;
    const d = new Date(raw);
    return isNaN(d.getTime()) ? null : d;
  }

  function getFilteredInventoryList() {
    const dStartStr = document.getElementById('invDateStart')?.value || '';
    const dEndStr = document.getElementById('invDateEnd')?.value || '';
    const statusFilter = document.getElementById('invStatusFilter')?.value || '';
    const searchQ = (document.getElementById('invSearch')?.value || '').trim().toLowerCase();

    let startObj = parseInvLocalDate(dStartStr, false);
    let endObj = parseInvLocalDate(dEndStr, true);
    if (startObj && endObj && startObj > endObj) {
      const tmp = startObj;
      startObj = new Date(endObj.getFullYear(), endObj.getMonth(), endObj.getDate(), 0, 0, 0, 0);
      endObj = new Date(tmp.getFullYear(), tmp.getMonth(), tmp.getDate(), 23, 59, 59, 999);
    }

    let filtered = [...inventoryData];
    if (startObj || endObj || statusFilter || searchQ) {
      filtered = filtered.filter(item => {
        const refDate = getInventoryPrimaryTime(item);
        if ((startObj || endObj) && !refDate) return false;
        if (startObj && refDate.getTime() < startObj.getTime()) return false;
        if (endObj && refDate.getTime() > endObj.getTime()) return false;

        if (statusFilter) {
          const isDirectOut = item.type === 'OUT' && !item.timeIn;
          const isCheckedOut = Boolean(item.timeOut);
          if (statusFilter === 'onsite' && (isDirectOut || isCheckedOut)) return false;
          if (statusFilter === 'checked_out' && (!isCheckedOut || isDirectOut)) return false;
          if (statusFilter === 'direct_out' && !isDirectOut) return false;
        }

        if (searchQ) {
          const raw = [item.carrier, item.company, item.item, item.dest, item.officer].join(' ').toLowerCase();
          if (!raw.includes(searchQ)) return false;
        }
        return true;
      });
    }

    return filtered.sort((a, b) => {
      const ta = getInventoryPrimaryTime(a)?.getTime() || 0;
      const tb = getInventoryPrimaryTime(b)?.getTime() || 0;
      return tb - ta;
    });
  }

  function renderInventory() {
    const tbody = document.querySelector('#route-inventory tbody');
    if (!tbody) return;

    const sorted = getFilteredInventoryList();
    const hasFilter = Boolean(
      document.getElementById('invDateStart')?.value ||
      document.getElementById('invDateEnd')?.value ||
      document.getElementById('invStatusFilter')?.value ||
      document.getElementById('invSearch')?.value?.trim()
    );

    // Accurate Inventory Summary:
    // - Barang Masuk (IN): entries with an inbound arrival (type === 'IN' or timeIn present)
    // - Barang Keluar (OUT): entries already checked out (timeOut present) OR direct outbound (type === 'OUT')
    // - Masih Di Lokasi: inbound entries without timeOut yet
    let countIn = 0;
    let countCheckedOut = 0;
    let countDirectOut = 0;
    let countOnSite = 0;

    sorted.forEach(item => {
      const isDirectOut = item.type === 'OUT' && !item.timeIn;
      if (isDirectOut) {
        countDirectOut++;
      } else {
        countIn++;
        if (item.timeOut) countCheckedOut++;
        else countOnSite++;
      }
    });
    const countOutTotal = countCheckedOut + countDirectOut;

    const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setTxt('invSummaryIn', String(countIn));
    setTxt('invSummaryInSub', `${countOnSite} masih di lokasi • ${countCheckedOut} sudah keluar`);
    setTxt('invSummaryOut', String(countOutTotal));
    setTxt('invSummaryOutSub', `${countCheckedOut} check-out • ${countDirectOut} langsung keluar`);
    setTxt('invSummaryTotal', String(sorted.length));
    setTxt('invSummaryTotalSub', hasFilter ? `Dari total ${inventoryData.length} log tersimpan` : 'Seluruh riwayat keluar masuk barang');

    // Header Banner Pills & Table Counter
    setTxt('invHdrOnSite', String(countOnSite));
    setTxt('invHdrOut', String(countOutTotal));
    setTxt('invHdrTotal', String(sorted.length));
    setTxt('invCountPill', `${sorted.length} Transaksi`);

    if (sorted.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="11" class="inv-empty-cell">
            <div class="inv-empty-title">${hasFilter ? 'Data log barang tidak ditemukan untuk filter ini' : 'Belum ada data keluar masuk barang'}</div>
            <div class="inv-empty-sub">${hasFilter ? 'Coba ubah rentang tanggal, status, atau kata kunci pencarian.' : 'Klik tombol "+ Buat Laporan" untuk mencatat barang masuk atau keluar.'}</div>
          </td>
        </tr>`;
      return;
    }

    const fmtDate = (d) => d ? d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }) : '-';
    const fmtHM = (d) => d ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : '-';

    tbody.innerHTML = sorted.map((item, idx) => {
      const isDirectOut = item.type === 'OUT' && !item.timeIn;
      const dRef = getInventoryPrimaryTime(item);
      const dIn = (!isDirectOut && (item.timeIn || item.time)) ? new Date(item.timeIn || item.time) : null;
      const dOut = item.timeOut ? new Date(item.timeOut) : (isDirectOut ? dRef : null);

      const dateStr = fmtDate(dRef);
      const timeInStr = (dIn && !isNaN(dIn.getTime())) ? fmtHM(dIn) : '—';
      let timeOutStr = '—';
      if (dOut && !isNaN(dOut.getTime())) {
        const sameDay = dIn && !isNaN(dIn.getTime()) &&
          dIn.getFullYear() === dOut.getFullYear() &&
          dIn.getMonth() === dOut.getMonth() &&
          dIn.getDate() === dOut.getDate();
        timeOutStr = fmtHM(dOut) + (dIn && !sameDay ? `<span class="inv-cross-day">${fmtDate(dOut)}</span>` : '');
      }

      let statusBadge = '<span class="inv-badge inv-badge-onsite">Di Lokasi</span>';
      if (isDirectOut) statusBadge = '<span class="inv-badge inv-badge-direct">Keluar</span>';
      else if (item.timeOut) statusBadge = '<span class="inv-badge inv-badge-done">Selesai</span>';

      const safeId = esc(item.id).replace(/'/g, "\\'");
      const checkoutBtn = (!isDirectOut && !item.timeOut)
        ? `<button type="button" class="inv-act-btn act-out" onclick="checkoutInventory('${safeId}')" title="Check-out / Barang Keluar">
             <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline><line x1="21" y1="12" x2="9" y2="12"></line></svg>
           </button>`
        : '';

      const actionBtn = `
        <div class="inv-row-actions">
          <button type="button" class="inv-act-btn act-view" onclick="viewInventoryDetail('${safeId}')" title="Lihat Detail">
            <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
          </button>
          ${checkoutBtn}
          <button type="button" class="inv-act-btn act-edit" onclick="editInventory('${safeId}')" title="Edit Data">
            <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
          </button>
          <button type="button" class="inv-act-btn act-del" onclick="deleteInventory('${safeId}')" title="Hapus Data">
            <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
          </button>
        </div>`;

      let photosHtml = '<span class="inv-muted-dash">—</span>';
      if (item.photos && Array.isArray(item.photos) && item.photos.length > 0) {
        photosHtml = `
          <div class="inv-photos-wrap">
            ${item.photos.slice(0, 2).map((photo, pIdx) => `
              <img src="${photo}" onclick="window.showInventoryPhotoDetail('${safeId}', ${pIdx})"
                   class="inv-thumb-hover" alt="Foto ${pIdx + 1}" title="Klik untuk memperbesar">
            `).join('')}
            ${item.photos.length > 2 ? `<span class="inv-photo-more">+${item.photos.length - 2}</span>` : ''}
          </div>`;
      }

      return `
        <tr>
          <td class="td-center inv-num">${sorted.length - idx}</td>
          <td class="inv-date">${dateStr}</td>
          <td class="td-center inv-mono">${timeInStr}</td>
          <td class="td-center inv-mono">${timeOutStr}</td>
          <td>
            <div class="inv-carrier">${esc(item.carrier || '-')}</div>
            ${statusBadge}
          </td>
          <td class="inv-comp">${esc(item.company || '-')}</td>
          <td class="inv-item-cell">${esc(item.item || '-')}</td>
          <td class="td-center">${photosHtml}</td>
          <td class="inv-dest">${esc(item.dest || '-')}</td>
          <td class="inv-officer">${esc(item.officer || 'Security')}</td>
          <td class="td-right">${actionBtn}</td>
        </tr>`;
    }).join('');
  }

  // Action: Edit Inventory (fixes UTC -8h bug & stops live clock overwrite!)
  window.editInventory = function (id) {
    const item = inventoryData.find(x => x.id === id);
    if (!item) return;

    window.openInvModal();
    // Stop auto-updating clock immediately so edited record's original timestamp is NEVER overwritten!
    if (typeof invTimeInterval !== 'undefined' && invTimeInterval) {
      clearInterval(invTimeInterval);
      invTimeInterval = null;
    }

    const elId = document.getElementById('iId');
    const elTime = document.getElementById('iTime');
    const elType = document.getElementById('iType');
    const elCarrier = document.getElementById('iCarrier');
    const elCompany = document.getElementById('iCompany');
    const elItem = document.getElementById('iItem');
    const elDest = document.getElementById('iDest');
    const elOfficer = document.getElementById('iOfficer');

    if (elId) elId.value = item.id;
    const tVal = (item.type === 'OUT' && !item.timeIn) ? (item.timeOut || item.time) : (item.timeIn || item.time || item.timeOut);
    if (elTime) elTime.value = toLocalDatetimeInputValue(tVal);

    if (elType) elType.value = item.type || 'IN';
    if (elCarrier) elCarrier.value = item.carrier || '';
    if (elCompany) elCompany.value = item.company || '';
    if (elItem) elItem.value = item.item || '';
    if (elDest) elDest.value = item.dest || '';
    if (elOfficer) elOfficer.value = item.officer || '';

    tempUploadedPhotos = [...(item.photos || [])];
    renderTempPhotosPreview();

    const title = document.getElementById('invModalTitle');
    if (title) title.textContent = 'Edit Data Barang';
  };

  // Action: Delete Inventory
  // Action: Delete Inventory
  // Action: Excel Template Download
  window.downloadInventoryTemplate = async function () {
    if (typeof XLSX === 'undefined' && typeof window.ensureXLSX === 'function') {
      try { await window.ensureXLSX(); } catch (e) { console.error(e); }
    }
    if (typeof XLSX === 'undefined') { alert('Library Excel belum dimuat.'); return; }

    // 1. Define Headers & Example
    const headers = ['TANGGAL (YYYY-MM-DD)', 'JAM_MASUK (HH:MM)', 'JAM_KELUAR (HH:MM)', 'PEMBAWA', 'PERUSAHAAN', 'BARANG', 'TUJUAN', 'PETUGAS', 'STATUS (IN/OUT)'];
    const example = ['2026-01-20', '08:00', '17:00', 'Budi Santoso', 'PT ABC Logistics', 'Laptop Dell Latitude', 'Divisi IT', 'Security A', 'IN'];

    // 2. Create Sheet
    const ws = XLSX.utils.aoa_to_sheet([headers, example]);

    // Adjust column width
    ws['!cols'] = [{ wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 20 }, { wch: 20 }, { wch: 30 }, { wch: 15 }, { wch: 15 }, { wch: 10 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Template_Logistik");

    // 3. Download
    XLSX.writeFile(wb, "Template_Logistik_AmanS.xlsx");
  };

  // Action: Import Excel
  window.importInventoryExcel = async function (input) {
    if (!input.files || input.files.length === 0) return;
    if (typeof XLSX === 'undefined' && typeof window.ensureXLSX === 'function') {
      try { await window.ensureXLSX(); } catch (e) { console.error(e); }
    }
    if (typeof XLSX === 'undefined') { alert('Library Excel belum dimuat.'); return; }

    const file = input.files[0];
    const reader = new FileReader();

    reader.onload = async function (e) {
      try {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });

        const sheetName = workbook.SheetNames[0];
        const sheet = workbook.Sheets[sheetName];
        const jsonData = XLSX.utils.sheet_to_json(sheet, { header: 1 }); // Array of Arrays

        if (jsonData.length < 2) { alert("File kosong atau format salah."); return; }

        // Skip Header (row 0), process row 1..n
        let successCount = 0;
        let skippedCount = 0;

        for (let i = 1; i < jsonData.length; i++) {
          const row = jsonData[i];
          if (!row || row.length === 0) continue;

          // Map Cols (0..8)
          // ['TANGGAL', 'JAM_MASUK', 'JAM_KELUAR', 'PEMBAWA', 'PERUSAHAAN', 'BARANG', 'TUJUAN', 'PETUGAS', 'STATUS']

          const dateStr = row[0]; // expecting YYYY-MM-DD or Excel Date Code
          const timeInStr = row[1]; // HH:MM
          const timeOutStr = row[2]; // HH:MM
          const carrier = row[3];
          const company = row[4];
          const item = row[5];
          const dest = row[6];
          const officer = row[7];
          const type = (row[8] || 'IN').toUpperCase();

          if (!carrier || !item) { skippedCount++; continue; }

          // Time Parsing (Basic)
          // Helper to combine Date + Time
          const parseDateTime = (dStr, tStr) => {
            if (!dStr || !tStr) return null;
            let baseDate;
            // Check if dStr is Excel serial number (number type)
            if (typeof dStr === 'number') {
              // Excel date epoch: 1900-01-01 generally, minus 1 day bug usually handled by libs, 
              // but typically logic: new Date(Math.round((n - 25569)*86400*1000)) ? 
              // Simplest: use string format in template instructions to avoid timezone hell.
              // Verify if XLSX.utils.sheet_to_json({raw:false}) solves this, but we used header:1 (raw).
              // Let's assume user inputs TEXT YYYY-MM-DD
              baseDate = new Date((dStr - (25567 + 2)) * 86400 * 1000); // Rough approximation if number
            } else {
              baseDate = new Date(dStr);
            }

            if (isNaN(baseDate.getTime())) return null; // Invalid date

            // Parse Time HH:MM
            const [hh, mm] = String(tStr).split(':').map(Number);
            baseDate.setHours(hh || 0, mm || 0, 0, 0);
            return baseDate.toISOString();
          };

          const tInISO = parseDateTime(dateStr, timeInStr);
          let tOutISO = null;

          if (type === 'OUT' || type === 'IN') {
            // If OUT provided
            tOutISO = parseDateTime(dateStr, timeOutStr);
          }

          // Create Object
          const newRec = {
            id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
            carrier: String(carrier),
            company: String(company || ''),
            item: String(item),
            dest: String(dest || ''),
            officer: String(officer || ''),
            type: (type === 'OUT' || type === 'KELUAR') ? 'OUT' : 'IN',
            timeIn: tInISO || new Date().toISOString(), // Fallback now
            timeOut: tOutISO
          };

          inventoryData.push(newRec);
          // Explicitly sync individually? No, batch sync is better but existing func `forceSyncInventory` handles ALL.
          // We will just save locally then autosync implicitly later or user clicks sync.
          // Or we can try to pushInventory(item) one by one?
          // Let's just push to local array first.
          successCount++;

          // Background sync attempt (fire & forget to avoid UI freeze on loop?)
          // Better: let user click "Sync Cloud" after import or auto-trigger once.
          pushInventory(newRec);
        }

        saveInventory();
        alert(`Import Selesai!\nSukses: ${successCount}\nSkipped: ${skippedCount}\nData telah disimpan lokal & background sync dimulai.`);
        input.value = ''; // Reset

      } catch (e) {
        console.error(e);
        alert('Gagal memproses file: ' + e.message);
      }
    };
    reader.readAsArrayBuffer(file);
  };

  window.deleteInventory = async function (id) {
    if (!confirm('⚠️ YAKIN INGIN MENGHAPUS DATA INI?\nData yang dihapus akan hilang permanen dari server juga.')) return;

    // Remove Local First (Optimistic Update)
    inventoryData = inventoryData.filter(x => x.id !== id);
    saveInventory(); // Updates UI

    // Sync to Cloud (with offline queueing via db.js)
    if (window.delInventory) {
      await window.delInventory(id);
      if (window.toast) toast('Data berhasil dihapus.');
    }
  };


  // Action: Export Inventory PDF (100% matching UI filter & PLN NPS Corporate Style)
  window.exportInventoryPDF = async function () {
    if (!window.jspdf && typeof window.ensureJsPDF === 'function') {
      try { await window.ensureJsPDF(); } catch (e) { console.error(e); }
    }
    if (!window.jspdf) { alert('Library PDF belum dimuat.'); return; }

    const filtered = getFilteredInventoryList();
    if (filtered.length === 0) {
      alert('Tidak ada data untuk diexport!');
      return;
    }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF('l', 'mm', 'a4'); // Landscape A4

    const fmtDate = (d) => d ? `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}` : '-';
    const fmtHM = (d) => d ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : '-';

    // PLN NPS Corporate Navy Header + Gold Stripe
    doc.setFillColor(0, 58, 107);
    doc.rect(0, 0, 297, 22, 'F');
    doc.setFillColor(255, 209, 0);
    doc.rect(0, 22, 297, 2, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(255, 255, 255);
    doc.text('LAPORAN KELUAR MASUK BARANG (LOGISTIK)', 14, 10.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(210, 235, 252);
    const dStartStr = document.getElementById('invDateStart')?.value || '';
    const dEndStr = document.getElementById('invDateEnd')?.value || '';
    const periodTxt = (dStartStr || dEndStr) ? `${dStartStr || '...'} s/d ${dEndStr || '...'}` : 'Semua Periode';
    doc.text(`PT PLN Nusantara Power Services  |  Periode: ${periodTxt}  |  Total: ${filtered.length} Transaksi  |  Dicetak: ${new Date().toLocaleString('id-ID')}`, 14, 17.5);

    const rows = filtered.map((item, i) => {
      const isDirectOut = item.type === 'OUT' && !item.timeIn;
      const dRef = getInventoryPrimaryTime(item);
      const dIn = (!isDirectOut && (item.timeIn || item.time)) ? new Date(item.timeIn || item.time) : null;
      const dOut = item.timeOut ? new Date(item.timeOut) : (isDirectOut ? dRef : null);
      const statusTxt = isDirectOut ? 'Keluar' : (item.timeOut ? 'Selesai' : 'Di Lokasi');

      return [
        i + 1,
        fmtDate(dRef),
        (dIn && !isNaN(dIn.getTime())) ? fmtHM(dIn) : '-',
        (dOut && !isNaN(dOut.getTime())) ? fmtHM(dOut) : '-',
        statusTxt,
        item.carrier || '-',
        item.company || '-',
        item.item || '-',
        item.dest || '-',
        item.officer || '-'
      ];
    });

    doc.autoTable({
      head: [['No', 'Tanggal', 'Masuk', 'Keluar', 'Status', 'Pembawa', 'Perusahaan', 'Jenis Barang & Jumlah', 'Tujuan', 'Petugas']],
      body: rows,
      startY: 28,
      theme: 'striped',
      styles: { fontSize: 8, cellPadding: 2, textColor: [15, 41, 66] },
      headStyles: { fillColor: [0, 58, 107], textColor: [255, 255, 255], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [246, 250, 254] },
      columnStyles: {
        0: { halign: 'center', cellWidth: 10 },
        1: { halign: 'center', cellWidth: 22 },
        2: { halign: 'center', cellWidth: 16 },
        3: { halign: 'center', cellWidth: 16 },
        4: { halign: 'center', cellWidth: 20 }
      }
    });

    doc.save(`Laporan_Logistik_${todayISO()}.pdf`);
  };

  // Bind Buttons
  (() => {
    const dStart = document.getElementById('invDateStart');
    const dEnd = document.getElementById('invDateEnd');
    const invStatus = document.getElementById('invStatusFilter');
    const invSearch = document.getElementById('invSearch');
    const btnPDF = document.getElementById('btnExportInvPDF');

    const btnOpenInv = document.getElementById('btnOpenInv');
    const invModal = document.getElementById('invModal');
    const btnBackInv = document.getElementById('btnBackInv');
    const btnSaveInv = document.getElementById('btnSaveInv');

    if (dStart) dStart.addEventListener('change', renderInventory);
    if (dEnd) dEnd.addEventListener('change', renderInventory);
    if (invStatus) invStatus.addEventListener('change', renderInventory);
    if (invSearch) invSearch.addEventListener('input', renderInventory);
    if (btnPDF) btnPDF.addEventListener('click', window.exportInventoryPDF);

    // NEW: Manual Sync Button (Delegated)
    // NEW: Manual Sync Button (Global Exposure - Fix unresponsive click)
    // NEW: Manual Sync Button (Global Exposure - Fix unresponsive click)
    // NEW: Manual Sync Button (Diagnostic Mode)
    window.forceSyncInventory = async function () {
      const btnSync = document.getElementById('btnSyncInv');
      if (btnSync && btnSync.disabled) return;

      // Attempt lazy init if not yet ready
      if (!window.sb) { if (window.initSupabase) window.initSupabase(); }
      if (!window.sb) { alert('❌ Mode Offline. Pastikan URL & Key Supabase sudah diisi di index.html'); return; }

      // 1. Production Mode Start
      // const count = inventoryData.length;
      // if (!confirm(...)) return;

      if (btnSync) {
        btnSync.textContent = '⏳ Syncing...';
        btnSync.disabled = true;
      }

      try {
        let success = 0, fail = 0;
        let lastError = null;

        // 1. Push all local items to server

        for (const item of inventoryData) {
          // Fix Timestamp Format (ensure ISO with Timezone)
          const tIn = item.timeIn ? new Date(item.timeIn).toISOString() : null;
          const tOut = item.timeOut ? new Date(item.timeOut).toISOString() : null;

          const { error } = await window.sb.from('inventory').upsert({
            id: item.id, carrier: item.carrier, company: item.company,
            item: item.item, dest: item.dest, officer: item.officer, type: item.type,
            time_in: tIn, time_out: tOut,
            photos: item.photos || []
          }, { onConflict: 'id' });

          if (!error) success++;
          else { fail++; lastError = error; }
        }

        // 4. Pull (paginated to prevent Supabase 1,000-row silent truncation)
        const invs = [];
        let invOffset = 0;
        while (invOffset < 20000) {
          const { data: page, error: pullErr } = await window.sb
            .from('inventory')
            .select('*')
            .range(invOffset, invOffset + 999);
          if (pullErr || !page || page.length === 0) break;
          invs.push(...page);
          if (page.length < 1000) break;
          invOffset += 1000;
        }
        if (invs.length > 0) {
          const localMap = new Map(inventoryData.map(x => [x.id, x]));
          invs.forEach(x => {
            if (x.item === 'CONNECTION_TEST') return;
            localMap.set(x.id, {
              id: x.id, carrier: x.carrier, company: x.company, item: x.item,
              dest: x.dest, officer: x.officer, type: x.type, timeIn: x.time_in, timeOut: x.time_out,
              photos: x.photos || []
            });
          });
          inventoryData = Array.from(localMap.values()).sort((a, b) => (getInventoryPrimaryTime(b)?.getTime() || 0) - (getInventoryPrimaryTime(a)?.getTime() || 0));
          saveInventory();
        }

        if (fail > 0) {
          alert(`⚠️ Sync Selesai dengan beberapa gagal.\nSukses: ${success}\nGagal: ${fail}\nPesan: ${lastError?.message}`);
        } else {
          alert(`✅ Sync Selesai!\nData Lokal & Cloud sudah sinkron.`);
        }

      } catch (err) {
        alert('❌ Error Sync: ' + err.message);
        console.error(err);
      } finally {
        if (btnSync) {
          btnSync.innerHTML = '🔄 Sync'; // Reset text
          btnSync.disabled = false;
        }
      }
    };

    // NEW: Backup to CSV (Manual Fallback)
    window.backupInventoryCSV = function () {
      if (!inventoryData || inventoryData.length === 0) {
        alert('Belum ada data untuk dibackup.');
        return;
      }

      // CSV Header (Must match Supabase columns for easy import)
      const headers = ['id', 'carrier', 'company', 'item', 'dest', 'officer', 'type', 'time_in', 'time_out'];
      const rows = inventoryData.map(item => {
        // Escape for CSV
        const escape = (val) => `"${(val || '').toString().replace(/"/g, '""')}"`;

        const tIn = item.timeIn ? new Date(item.timeIn).toISOString() : '';
        const tOut = item.timeOut ? new Date(item.timeOut).toISOString() : '';

        return [
          escape(item.id),
          escape(item.carrier),
          escape(item.company),
          escape(item.item),
          escape(item.dest),
          escape(item.officer),
          escape(item.type),
          escape(tIn),
          escape(tOut)
        ].join(',');
      });

      const csvContent = [headers.join(','), ...rows].join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);

      // Trigger Download
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', 'inventory_backup_' + new Date().toISOString().slice(0, 10) + '.csv');
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    };

    // Ensure status dropdown is visible
    const elType = document.getElementById('iType');
    if (elType && elType.closest('label')) {
      elType.closest('label').style.display = 'block';
    }

    window.openInvModal = function () {
      try {
        const invModal = document.getElementById('invModal');
        if (!invModal) { alert('ERROR: Elemen Jendela Modal (invModal) tidak ditemukan di HTML!'); return; }

        const updateTime = () => {
          const now = new Date();
          now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
          const elTime = document.getElementById('iTime');
          if (elTime) elTime.value = now.toISOString().slice(0, 16);
        };

        // Reset Title & ID when opening fresh
        const elId = document.getElementById('iId');
        const title = document.getElementById('invModalTitle');
        if (elId) elId.value = '';
        if (title) title.textContent = 'Input Barang Masuk / Keluar';

        // Initial set
        updateTime();

        // Clear existing interval if any
        if (typeof invTimeInterval !== 'undefined' && invTimeInterval) clearInterval(invTimeInterval);

        // Update every second (1000ms)
        invTimeInterval = setInterval(updateTime, 1000);

        // Stop auto-update if user manually changes time
        const elTime = document.getElementById('iTime');
        if (elTime) {
          elTime.addEventListener('input', () => {
            clearInterval(invTimeInterval);
          }, { once: true });
        }

        const elCarrier = document.getElementById('iCarrier');
        const elCompany = document.getElementById('iCompany');
        const elItem = document.getElementById('iItem');
        const elDest = document.getElementById('iDest');
        const elOfficer = document.getElementById('iOfficer');

        if (elCarrier) elCarrier.value = '';
        if (elCompany) elCompany.value = '';
        if (elItem) elItem.value = '';
        if (elDest) elDest.value = '';
        if (elOfficer) elOfficer.value = 'Admin/Security'; // Default but editable

        // Reset photos
        tempUploadedPhotos = [];
        const previewContainer = document.getElementById('iPhotosPreview');
        if (previewContainer) previewContainer.innerHTML = '';
        const fileInput = document.getElementById('iPhotosInput');
        if (fileInput) fileInput.value = '';

        // Reset Dropdown to IN
        const t = document.getElementById('iType');
        if (t) t.value = 'IN';

        invModal.showModal();
      } catch (err) {
        alert("Gagal membuka Form: " + err.message);
        console.error("Open Modal Error:", err);
      }
    };


    // The click listener for btnOpenInv has been removed here. 
    // It is handled exclusively by inline onclick in index.html.


    window.saveInventoryItem = async (e) => {
      e.preventDefault();
      const btnSaveInv = document.getElementById('btnSaveInv');
      try {
        const idVal = document.getElementById('iId')?.value; // Check hidden ID
        const type = document.getElementById('iType').value;
        const timeVal = document.getElementById('iTime').value;
        const isoTime = (timeVal && !isNaN(new Date(timeVal).getTime())) ? new Date(timeVal).toISOString() : new Date().toISOString();
        const carrier = document.getElementById('iCarrier').value;
        const company = document.getElementById('iCompany').value;
        const item = document.getElementById('iItem').value;
        const dest = document.getElementById('iDest').value;
        const officer = document.getElementById('iOfficer').value;

        if (!carrier || !item) {
          alert('Mohon isi Nama Pembawa dan Jenis Barang.');
          return;
        }

        // Disable button to prevent double submit
        if (btnSaveInv) {
          btnSaveInv.disabled = true;
          btnSaveInv.textContent = 'Menyimpan...';
        }

        let rec;

        // EDIT MODE
        if (idVal) {
          rec = inventoryData.find(x => x.id === idVal);
          if (rec) {
            rec.carrier = carrier;
            rec.company = company;
            rec.item = item;
            rec.dest = dest;
            rec.officer = officer;
            rec.type = type;
            rec.photos = tempUploadedPhotos; // Save photos

            // Update Time logic (unambiguous ISO so Supabase timestamptz never shifts ±8h)
            if (type === 'IN') {
              rec.timeIn = isoTime;
              // Keep timeOut if exists (don't erase checkout time if only editing name)
            } else {
              rec.timeIn = null;
              rec.timeOut = isoTime;
            }
          }
        }
        // CREATE MODE
        else {
          rec = {
            id: Date.now().toString(36),
            carrier, company, item, dest, officer, type,
            photos: tempUploadedPhotos // Save photos
          };
          if (type === 'IN') {
            rec.timeIn = isoTime;
            rec.timeOut = null;
          } else {
            rec.timeIn = null;
            rec.timeOut = isoTime;
          }
          inventoryData.push(rec);
        }

        saveInventory();

        // Sync to Supabase
        if (btnSaveInv) btnSaveInv.textContent = 'Syncing Cloud...';
        if (window.pushInventory) {
           await window.pushInventory(rec);
        }

        const invModal = document.getElementById('invModal');
        if (invModal) invModal.close();
        // alert('Data berhasil disimpan!'); // Removed annoying success alert since ui updates
      } catch (err) {
        console.error(err);
        alert('Gagal menyimpan: ' + err.message);
      } finally {
        if (btnSaveInv) {
          btnSaveInv.disabled = false;
          btnSaveInv.textContent = 'Simpan';
        }
      }
    };
  })();

  // Initial Render if on inventory route
  window.renderInventory = renderInventory;


  // ===== MOBILE INTERACTIVITY (Scrollable Modal) =====
  window.showMobileList = function (title, items) {
    // 1. Remove existing if any
    const old = document.getElementById('mobListOverlay');
    if (old) old.remove();

    // 2. Create Overlay
    const ov = document.createElement('div');
    ov.id = 'mobListOverlay';
    Object.assign(ov.style, {
      position: 'fixed', inset: 0, zIndex: 9999,
      background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px'
    });

    // 3. Create Card
    const card = document.createElement('div');
    Object.assign(card.style, {
      background: '#fff', width: '100%', maxWidth: '400px', maxHeight: '80vh',
      borderRadius: '16px', display: 'flex', flexDirection: 'column',
      boxShadow: '0 10px 25px rgba(0,0,0,0.2)', overflow: 'hidden'
    });

    // 4. Header
    const head = document.createElement('div');
    Object.assign(head.style, {
      padding: '16px', borderBottom: '1px solid #eee', display: 'flex',
      justifyContent: 'space-between', alignItems: 'center', background: '#f8fafc'
    });
    head.innerHTML = `<h3 style="margin:0; font-size:1.1rem; color:#334155">${title}</h3>
    <button id="btnCloseMobList" style="border:none; background:none; font-size:1.5rem; cursor:pointer; color:#64748b;">&times;</button>`;

    // 5. List Container
    const list = document.createElement('div');
    Object.assign(list.style, {
      padding: '0', overflowY: 'auto', flex: 1
    });

    if (items.length === 0) {
      list.innerHTML = `<div style="padding:20px; text-align:center; color:#94a3b8;">Tidak ada data.</div>`;
    } else {
      items.forEach((it, i) => {
        const row = document.createElement('div');
        Object.assign(row.style, {
          padding: '12px 16px', borderBottom: '1px solid #f1f5f9', fontSize: '0.9rem', color: '#0f172a'
        });
        // Alternate bg
        if (i % 2 === 0) row.style.background = '#fff';
        else row.style.background = '#f8fafc';

        row.textContent = `${i + 1}. ${it}`;
        list.appendChild(row);
      });
    }

    // 6. Assemble
    card.appendChild(head);
    card.appendChild(list);
    ov.appendChild(card);
    document.body.appendChild(ov);

    // 7. Close Logic
    const close = () => ov.remove();
    ov.onclick = (e) => { if (e.target === ov) close(); };
    head.querySelector('#btnCloseMobList').onclick = close;
  };

  function setupMobileListeners() {
    const elLate = document.getElementById('mobStatLate');
    const elPres = document.getElementById('mobStatPresent');
    const elTot = document.getElementById('mobStatTotal');

    const getTodayAtts = () => {
      // FIXED: Use explicit T00:00:00 to force Local Time (matches render logic)
      const y = new Date().getFullYear();
      const m = String(new Date().getMonth() + 1).padStart(2, '0');
      const d = String(new Date().getDate()).padStart(2, '0');
      const sod = new Date(`${y}-${m}-${d}T00:00:00`).getTime();
      return (window.attendance || []).filter(a => a.ts >= sod);
    };

    if (elLate) {
      const card = elLate.closest('.mob-stat-card');
      if (card) {
        card.style.cursor = 'pointer';
        card.onclick = () => {
          const today = getTodayAtts();
          const lates = today.filter(a => {
            if (a.status !== 'datang') return false;
            const emp = employees.find(e => e.nid === a.nid);
            const eff = emp ? (effectiveShiftFor(emp, new Date(a.ts)) || emp.shift) : a.shift;
            return calculateLateStatus(emp, a.ts, eff);
          });
          const names = lates.map(a => {
            const emp = employees.find(e => e.nid === a.nid);
            const groupLabel = emp ? ` (Grup ${emp.shift})` : '';
            return `${a.name}${groupLabel}`;
          });
          showMobileList(`📋 Terlambat (${lates.length})`, names);
        };
      }
    }

    if (elPres) {
      const card = elPres.closest('.mob-stat-card');
      if (card) {
        card.style.cursor = 'pointer';
        card.onclick = () => {
          const today = getTodayAtts();
          const presents = today.filter(a => a.status === 'datang');
          const names = presents.map(a => {
            const emp = employees.find(e => e.nid === a.nid);
            const eff = emp ? (effectiveShiftFor(emp, new Date(a.ts)) || emp.shift) : a.shift;
            const isLate = calculateLateStatus(emp, a.ts, eff);
            const groupLabel = emp ? ` (Grup ${emp.shift})` : '';
            return `${a.name} (${isLate ? 'Terlambat' : 'On-time'})${groupLabel}`;
          });
          showMobileList(`📋 Hadir (${presents.length})`, names);
        };
      }
    }

    if (elTot) {
      const card = elTot.closest('.mob-stat-card');
      if (card) {
        card.style.cursor = 'pointer';
        card.onclick = () => {
          document.querySelector('.navlink[data-route="employees"]')?.click();
        };
      }
    }
  }

  // Init safely
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupMobileListeners);
  } else {
    setupMobileListeners();
  }

  // ==========================================
  // VIEW EMPLOYEE (READ ONLY)
  // ==========================================
  function showEmployeeDetail(emp) {
    if (!emp) return;
    const modal = document.getElementById('viewEmpModal');
    if (!modal) return;

    // 1. Populate Photo
    const imgEl = document.getElementById('vPhoto');
    const phEl = document.getElementById('vPhotoPlaceholder');
    if (emp.photo && emp.photo.trim() !== '') {
      imgEl.src = emp.photo;
      imgEl.style.display = 'block';
      phEl.style.display = 'none';
    } else {
      imgEl.src = '';
      imgEl.style.display = 'none';
      phEl.style.display = 'block';
    }

    // 2. Populate Text
    document.getElementById('vName').textContent = emp.name || '-';
    document.getElementById('vNid').textContent = emp.nid || '-';
    document.getElementById('vTitle').textContent = emp.title || '-';

    // Safe Group Label (emp.shift stores group code)
    let sLabel = emp.shift;
    const groupLabelMap = { A: 'Grup A', B: 'Grup B', C: 'Grup C', D: 'Grup D', DAYTIME: 'Grup Daytime' };
    sLabel = groupLabelMap[emp.shift] || emp.shift || '-';
    document.getElementById('vShift').textContent = sLabel;

    document.getElementById('vCompany').textContent = emp.company || '-';

    // 3. Show
    modal.showModal();
  }
  window.showEmployeeDetail = showEmployeeDetail;

  // === NEW: Mobile Dashboard Renderer (Unified 100% Accuracy with Desktop!) ===
  window.renderMobileDashboard = function (isRetry = false) {
    if (window.innerWidth > 768) return;

    if (!window.attendance || window.attendance.length === 0) {
      if (!isRetry) setTimeout(() => window.renderMobileDashboard(true), 1500);
    }

    const stats = computeDashboardLiveStats();
    const activeCount = stats.activeSiteList.length;

    const elCount = document.getElementById('heroActiveCount_v2');
    if (elCount) {
      if (elCount.textContent !== String(activeCount)) {
        elCount.textContent = activeCount;
        elCount.classList.remove('bump');
        void elCount.offsetWidth;
        elCount.classList.add('bump');
      }
    }

    const elCount2 = document.getElementById('mobStatActive');
    if (elCount2) elCount2.textContent = activeCount;

    const elGreet = document.getElementById('mobUserGreetName');
    if (elGreet) {
      try {
        const sess = JSON.parse(localStorage.getItem('SA_SESSION') || '{}');
        let name = sess.user?.name || sess.username || 'Petugas';
        if (name.length > 15) name = name.split(' ')[0];
        elGreet.textContent = name.replace(/\b\w/g, c => c.toUpperCase());
      } catch (e) { elGreet.textContent = 'Petugas'; }
    }

    const lbLate = document.getElementById('mobStatLate_v2');
    const lbOntime = document.getElementById('mobStatOntime_v2');
    const lbPct = document.getElementById('mobChartPercent_v2');
    const lbTot = document.getElementById('mobChartTotal_v2');
    const cvs = document.getElementById('mobDailyChart_v2');

    if (lbLate && lbOntime && cvs) {
      const cntLate = stats.lateList.length;
      const cntOntime = stats.ontimeList.length;
      const total = cntLate + cntOntime;
      const rate = total ? Math.round((cntOntime / total) * 100) : 0;

      lbLate.textContent = cntLate;
      lbOntime.textContent = cntOntime;
      if (lbPct) lbPct.textContent = rate + '%';
      if (lbTot) lbTot.textContent = total;

      if (window.Chart) {
        const existingChart = Chart.getChart(cvs) || window.mobChartInstance;
        if (existingChart && existingChart.canvas === cvs) {
          existingChart.data.datasets[0].data = total > 0 ? [cntOntime, cntLate] : [1, 0];
          existingChart.data.datasets[0].backgroundColor = total > 0 ? ['#10b981', '#ef4444'] : ['#e2e8f0', '#e2e8f0'];
          existingChart.update('none');
          window.mobChartInstance = existingChart;
        } else {
          if (existingChart) { try { existingChart.destroy(); } catch (e) { } }
          window.mobChartInstance = new Chart(cvs, {
            type: 'doughnut',
            data: {
              labels: ['Hadir (Ontime)', 'Terlambat'],
              datasets: [{
                data: total > 0 ? [cntOntime, cntLate] : [1, 0],
                backgroundColor: total > 0 ? ['#10b981', '#ef4444'] : ['#e2e8f0', '#e2e8f0'],
                borderWidth: 0,
              }]
            },
            options: {
              responsive: true,
              cutout: '75%',
              plugins: { legend: { display: false }, tooltip: { enabled: false } },
              maintainAspectRatio: false,
              animation: { duration: 600 }
            }
          });
        }
      }
    }

    // 4. Update Live Presence Grid (Footer)
    if (window.renderCompanyPresenceMobile) window.renderCompanyPresenceMobile();
  };



  // === NEW: Render Company Presence (Mobile) ===
  window.renderCompanyPresenceMobile = function () {
    const grid = document.getElementById('companyPresenceGridMobile');
    if (!grid || window.innerWidth > 768) return;

    // 1. Calculate Active Per Company (O(1) map lookup)
    const rollingStart = Date.now() - (24 * 60 * 60 * 1000);
    const activeMap = new Map(); // NID -> Status

    attendance.filter(a => a.ts >= rollingStart)
      .sort((a, b) => a.ts - b.ts)
      .forEach(r => activeMap.set(r.nid, r.status));

    const empByNid = new Map();
    employees.forEach(e => { if (e.nid) empByNid.set(e.nid, e); });

    const companyCounts = {};
    activeMap.forEach((status, nid) => {
      if (status === 'datang' || status === 'break_in') {
        const emp = empByNid.get(nid);
        if (emp) {
          const comp = emp.company || 'Lainnya';
          companyCounts[comp] = (companyCounts[comp] || 0) + 1;
        }
      }
    });

    // 2. Render Cards
    const companies = Object.keys(companyCounts).sort();
    let html = '';

    // Defined colors for companies (optional, can be random or fixed)
    const compColors = {
      'PT MKP': 'blue',
      'PT LINMAS': 'orange',
      'PT NPN': 'green',
      'CV NUANSA NUSANTARA': 'purple',
      'Lainnya': 'gray'
    };

    companies.forEach(comp => {
      const count = companyCounts[comp];
      const color = compColors[comp] || 'blue'; // Default blue

      // Map color names to CSS var-like classes or inline styles
      // We'll use simple classes: mob-comp-card + color modifier

      html += `
        <div class="mob-comp-card" onclick="viewCompanyAttendance('${comp}')">
            <div class="mob-comp-name">${comp}</div>
            <div class="mob-comp-countBadge ${color}">${count}</div>
        </div>
        `;
    });

    if (companies.length === 0) {
      html = `<div style="grid-column:1/-1; text-align:center; opacity:0.6; font-size:0.8rem; padding:10px;">Belum ada data kehadiran</div>`;
    }

    grid.innerHTML = html;
  };

  // Detail Modal Trigger
  window.showCompanyDetail = function (compName) {
    // Re-use existing logic or create new simple modal content
    // For now, let's just use the existing 'showStatDetail' logic but filtered by company
    // Or simpler: Just alert for now, or implement a modal if requested.
    // The user requested "munculkan semua data", so display is priority.
    // We can reuse the "Active Personnel" modal if available.

    if (window.renderActivePersonnelModal) {
      window.renderActivePersonnelModal(compName);
    }
  };

  // === NEW: Render Active Personnel Modal (Detail) ===
  window.renderActivePersonnelModal = function (filterCompany) {
    const modal = document.getElementById('activePersonnelModal');
    const list = document.getElementById('activePersonnelList');
    if (!modal || !list) return;

    // 1. Get Active Data
    const rollingStart = Date.now() - (24 * 60 * 60 * 1000);
    const activeMap = new Map();
    const activeRecs = [];

    // Filter & Sort
    attendance.filter(a => a.ts >= rollingStart)
      .sort((a, b) => a.ts - b.ts) // Ascending to get last status
      .forEach(r => {
        activeMap.set(r.nid, r);
      });

    // Collect active only
    activeMap.forEach((r, nid) => {
      if (r.status === 'datang' || r.status === 'break_in') {
        activeRecs.push(r);
      }
    });

    // 2. Filter by Company (if specific)
    let filtered = activeRecs;
    let title = 'Personil Aktif (Live)';

    if (filterCompany && filterCompany !== 'active_site') {
      filtered = activeRecs.filter(r => {
        const emp = employees.find(e => e.nid === r.nid);
        return emp && (emp.company === filterCompany || (!emp.company && filterCompany === 'Lainnya'));
      });
      title = `Personil Aktif: ${filterCompany}`;
    }

    // Update Title
    const h3 = modal.querySelector('h3');
    if (h3 && h3.childNodes[0]) h3.childNodes[0].nodeValue = title + ' ';

    // 3. Render List
    if (filtered.length === 0) {
      list.innerHTML = `<div style="text-align:center; padding:20px; color:#999;">Tidak ada personil aktif saat ini.</div>`;
    } else {
      list.innerHTML = filtered.map(r => {
        const emp = employees.find(e => e.nid === r.nid);
        const name = emp ? emp.name : r.name;
        const job = emp ? emp.job : '-';
        const company = emp ? emp.company : '-';
        const time = new Date(r.ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });

        return `
            <div style="padding:12px; border-bottom:1px solid #f1f5f9; display:flex; justify-content:space-between; align-items:center;">
                <div>
                    <div style="font-weight:700; color:#334155; font-size:0.95rem;">${name}</div>
                    <div style="font-size:0.75rem; color:#64748b;">${job} • ${company}</div>
                </div>
                <div style="text-align:right;">
                    <div style="font-weight:700; color:#0f172a; font-size:0.9rem;">${time}</div>
                    <div style="font-size:0.7rem; color:#22c55e; background:#dcfce7; padding:2px 6px; border-radius:4px; display:inline-block;">Hadir</div>
                </div>
            </div>
            `;
      }).join('');
    }

    // 4. Show
    modal.showModal();
  };
});

  // ==========================================
  // GLOBAL DELETE ATTENDANCE (FIX HAPUS INLINE)
  // ==========================================
  window.deleteAttendance = async function(ts) {
    if (!confirm('Hapus baris kehadiran ini? Data akan terhapus dari server.')) return;
    
    // Hapus dari cloud
    try {
      await delAttendance(ts);
    } catch(err) {
      return; // Berhenti jika gagal di cloud (misal karena RLS)
    }

    // Jika sukses di cloud, baru hapus di memori lokal
    const idx = attendance.findIndex(a => a.ts === ts);
    if (idx >= 0) {
      attendance.splice(idx, 1);
      save(LS_ATT, attendance); 
      syncGlobals(); 
      if (typeof filterAttendance === 'function') filterAttendance();
      toast('Data berhasil dihapus selamanya.');
    }
  };


  // Sidebar Minimizer
  const btnMin = document.getElementById('btnMinimizeSidebar');
  if(btnMin) {
      btnMin.addEventListener('click', () => {
          document.documentElement.classList.toggle('sidebar-mini');
          const isMin = document.documentElement.classList.contains('sidebar-mini');
          localStorage.setItem('sidebar_minimized', isMin);
      });
  }

  // === FITUR BARU: DOWNLOAD REPORT ABSENSI HARI INI (UNTUK SECURITY) ===
  window.downloadTodayScanReport = async function() {
    if (typeof XLSX === 'undefined' && typeof window.ensureXLSX === 'function') {
      try { await window.ensureXLSX(); } catch (e) { console.error(e); }
    }
    if (typeof XLSX === 'undefined') {
      if (typeof Swal !== 'undefined') {
        Swal.fire({ title: 'Error', text: 'Library Excel belum siap.', icon: 'error' });
      } else {
        alert('Library Excel belum siap.');
      }
      return;
    }

    const today = new Date();
    const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    const endOfToday = startOfToday + (24 * 3600 * 1000) - 1;

    // 1. Ambil data absensi hari ini
    const allAtt = window.attendance || [];
    const todayLogs = allAtt.filter(a => a.ts >= startOfToday && a.ts <= endOfToday);

    // 2. Ambil data keluar masuk barang hari ini
    let allInv = window.inventoryData;
    if (!allInv || allInv.length === 0) {
      try {
        const cachedInv = localStorage.getItem('SA_INVENTORY');
        if (cachedInv) {
          allInv = JSON.parse(cachedInv);
        }
      } catch (e) {
        console.error(e);
      }
    }
    if (!allInv) allInv = [];

    const todayInv = allInv.filter(x => {
      const timeMs = x.timeIn ? new Date(x.timeIn).getTime() : 0;
      return timeMs >= startOfToday && timeMs <= endOfToday;
    });

    if (todayLogs.length === 0 && todayInv.length === 0) {
      if (typeof Swal !== 'undefined') {
        Swal.fire({ title: 'Info', text: 'Tidak ada data absensi maupun keluar masuk barang untuk hari ini.', icon: 'info' });
      } else {
        alert('Tidak ada data absensi maupun keluar masuk barang untuk hari ini.');
      }
      return;
    }

    // --- SHEET 1: DATA ABSENSI HARI INI ---
    const sortedLogs = [...todayLogs].sort((a, b) => a.ts - b.ts);
    const attRows = sortedLogs.map(a => {
      const timeStr = new Date(a.ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const dateStr = new Date(a.ts).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });

      let statusText = '';
      if (a.status === 'datang') statusText = 'Masuk (Tepat Waktu)';
      else if (a.status === 'late') statusText = 'Masuk (Terlambat)';
      else if (a.status === 'pulang') statusText = 'Pulang';
      else if (a.status === 'break_out') statusText = 'Izin Keluar / Istirahat';
      else if (a.status === 'break_in') statusText = 'Kembali Masuk';
      else statusText = a.status;

      return {
        'Tanggal': dateStr,
        'Jam': timeStr,
        'NID': a.nid || '-',
        'Nama': a.name || '-',
        'Jabatan': a.title || '-',
        'Perusahaan': a.company || '-',
        'Shift': a.shift || '-',
        'Status': statusText,
        'Keterangan': a.note || '-'
      };
    });

    // --- SHEET 2: KELUAR MASUK BARANG HARI INI ---
    const sortedInv = [...todayInv].sort((a, b) => new Date(a.timeIn || 0) - new Date(b.timeIn || 0));
    const invRows = sortedInv.map(x => {
      const timeInStr = x.timeIn ? new Date(x.timeIn).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '-';
      const timeOutStr = x.timeOut ? new Date(x.timeOut).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '-';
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

    // Buat Workbook & Append Sheet
    const wb = XLSX.utils.book_new();

    // Setup Sheet 1
    const ws1 = XLSX.utils.json_to_sheet(attRows);
    ws1['!cols'] = [
      { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 25 }, { wch: 20 }, { wch: 25 }, { wch: 12 }, { wch: 25 }, { wch: 30 }
    ];
    XLSX.utils.book_append_sheet(wb, ws1, "Absensi Hari Ini");

    // Setup Sheet 2
    const ws2 = XLSX.utils.json_to_sheet(invRows);
    ws2['!cols'] = [
      { wch: 18 }, { wch: 10 }, { wch: 15 }, { wch: 15 }, { wch: 25 }, { wch: 25 }, { wch: 30 }, { wch: 25 }, { wch: 20 }
    ];
    XLSX.utils.book_append_sheet(wb, ws2, "Keluar Masuk Barang");

    // Download berkas Excel
    const dateStr = today.toISOString().split('T')[0];
    XLSX.writeFile(wb, `Laporan_Absensi_Security_${dateStr}.xlsx`);

    if (typeof Swal !== 'undefined') {
      Swal.fire({
        title: 'Sukses',
        text: 'Laporan absensi dan logistik hari ini berhasil diunduh!',
        icon: 'success',
        timer: 2000,
        showConfirmButton: false
      });
    } else {
      toast('Laporan berhasil didownload!');
    }
  };
