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
        if (typeof renderLatest === 'function' && isVisible('route-latest')) renderLatest();
        if (typeof renderEduTable === 'function' && isVisible('route-education')) renderEduTable();
        if (typeof initMonthlyScheduler === 'function' && isVisible('route-shifts')) initMonthlyScheduler();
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
    if (!sb) return;
    await sb.from('employees').delete().eq('nid', nid);
  }

  async function pushAttendance(r) {
    if (!sb) return;
    // Check status to decide table
    if (r.status === 'break_out' || r.status === 'break_in') {
      const { error } = await sb.from('breaks').insert({
        ts: r.ts, status: r.status, nid: r.nid, name: r.name,
        company: r.company, created_at: new Date(r.ts).toISOString()
      });
      if (error) console.error('Push break error:', error);
    } else {
      const { error } = await sb.from('attendance').insert({
        ts: r.ts, status: r.status, nid: r.nid, name: r.name,
        title: r.title, company: r.company, shift: r.shift,
        note: r.note, late: r.late, ok_shift: r.okShift,
        created_at: new Date(r.ts).toISOString()
      });
      if (error) console.error('Push att error:', error);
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
      now.setHours(0, 0, 0, 0);
      const since = now.getTime() - (3 * 24 * 3600 * 1000);
      const m = monthKey(new Date());

      // Tarik seluruh tabel secara PARALEL (1 round-trip, bukan 8 berurutan)
      console.log('>> pullAll: Fetching all tables in parallel...');
      const [
        empRes, attRes, brkRes, newsRes, eduRes, invRes, shRes, scRes
      ] = await Promise.allSettled([
        safeBrowse(sb.from('employees').select('nid, name, title, company, shift, photo, status'), 'Employees', 8000),
        sb.from('attendance').select('*').gte('ts', since),
        sb.from('breaks').select('*').gte('ts', since),
        sb.from('news').select('*'),
        sb.from('education').select('*'),
        sb.from('inventory').select('*'),
        sb.from('shifts').select('*'),
        sb.from('shift_monthly').select('*').eq('month', m).single()
      ]);

      // Employees
      const { data: emps, error: errEmp } = empRes.status === 'fulfilled' ? empRes.value : { data: null, error: empRes.reason };
      if (errEmp) console.error('Error Employees:', errEmp);
      console.log('>> pullAll: Employees Done. Count:', emps?.length);

      if (emps && emps.length > 0) {
        employees = emps.map(x => ({
          nid: x.nid, name: x.name, title: x.title, company: x.company,
          shift: x.shift,
          photo: x.photo || '',
          status: x.status || 'Aktif'
        }));
        save(LS_EMP, employees);
      }

      // Attendance & Breaks
      const { data: atts, error: errAtt } = attRes.status === 'fulfilled' ? attRes.value : { data: null, error: attRes.reason };
      if (errAtt) console.error('Error Attendance:', errAtt);

      const { data: brks, error: errBrk } = brkRes.status === 'fulfilled' ? brkRes.value : { data: null, error: brkRes.reason };
      if (errBrk) console.error('Error Breaks:', errBrk);

      console.log('>> pullAll: Attendance/Breaks Done.');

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
        const old = attendance.filter(a => a.ts < since);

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

        const serverTsSet = new Set([...newAtts, ...newBreaks].map(r => r.ts));
        const filteredOld = old.filter(r => !serverTsSet.has(r.ts));

        attendance = [...filteredOld, ...newAtts, ...newBreaks].sort((a, b) => a.ts - b.ts);
        save(LS_ATT, attendance);
      }

      // News (Bi-directional Sync)
      const nws = newsRes.status === 'fulfilled' ? newsRes.value?.data : null;
      if (nws) {
        const serverMap = new Map(nws.map(x => [x.ts, x]));
        const localMap = new Map((news || []).map(x => [x.ts, x]));

        nws.forEach(x => {
          localMap.set(x.ts, { ts: x.ts, title: x.title, body: x.body, link: x.link });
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

      // Inventory (Bi-directional Sync)
      const invs = invRes.status === 'fulfilled' ? invRes.value?.data : null;
      if (invs) {
        const serverMap = new Map(invs.map(x => [x.id, x]));
        const localMap = new Map(inventoryData.map(x => [x.id, x]));

        invs.forEach(x => {
          localMap.set(x.id, {
            id: x.id, carrier: x.carrier, company: x.company, item: x.item,
            dest: x.dest, officer: x.officer, type: x.type,
            timeIn: x.time_in, timeOut: x.time_out,
            photos: x.photos || []
          });
        });

        for (const [id, val] of localMap.entries()) {
          if (!serverMap.has(id)) {
            await pushInventory(val);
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

      // Schedule (current month)
      const sc = scRes.status === 'fulfilled' ? scRes.value?.data : null;
      if (sc && sc.data) {
        sched[m] = sc.data;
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
        if (route === 'scan') { renderScanPage(); $('#scanInput')?.focus(); }
        if (route === 'latest') renderLatest();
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
    const emptyMsg = `<div class="muted" style="font-size:0.9rem">Tidak ada shift berjalan saat ini.</div>`;

    const CODE_FULL = {
      P: 'Pagi (P)',
      S: 'Sore (S)',
      M: 'Malam (M)',
      DAYTIME: 'Daytime (DAY)'
    };

    const content = rows.length === 0 ? emptyMsg : rows.map(r => {
      const time = `${shifts[r.code].start}–${shifts[r.code].end}`;
      const chips = r.groups.map(g => `<span class="chip-sm">Grup ${g}</span>`).join(' ');
      // Use card-light style for consistency on scan page
      return `
      <div class="card-light" style="flex:0 1 auto; min-width:140px; padding:8px 12px; border:1px solid var(--gray-200);">
        <div style="display:flex; align-items:center; gap:8px; margin-bottom:4px;" data-tooltip="Moda operasional aktif: ${CODE_FULL[r.code]} (${time})">
            <span style="font-weight:700; color:var(--primary-700)">${CODE_FULL[r.code] || r.code}</span>
            <span class="muted">(${time})</span>
        </div>
        <div>${chips}</div>
      </div>`;
    }).join('');

    hosts.forEach(h => { if (h) h.innerHTML = content; });
  }

  // Refactored Overtime Logic: "Daytime" Only + Today's Total (Active + Finished)
  // Threshold: e.g. 1 minute (to avoid noise, can be adjusted)
  const OT_THRESHOLD_MINUTES = 1;

  function getOvertimeData(forceActiveOnly = false) {
    const t = now(); // Current time for "Active" calculation
    const todayStr = todayISO();
    const sod = new Date(todayStr + 'T00:00:00').getTime();

    // 1. Get all attendance for TODAY
    const todays = attendance.filter(a => a.ts >= sod);

    // Group by NID (taking the latest status)
    // But for "Finished Overtime", we need the PAIR (In -> Out).
    // Simplest approach: Check employees who have "Datang" today.
    // If they are "Pulang", check if Pulang Time > Shift End.
    // If they are still "Datang", check if Now > Shift End.

    const results = [];

    employees.forEach(e => {
      // Filter 1: Strictly DAYTIME shift only.
      // Overtime only applies to Daytime employees.
      // emp.shift stores GROUP code (A/B/C/D/DAYTIME), not shift code
      let isDaytime = (e.shift === 'DAYTIME') || (e.shift && e.shift.toLowerCase().includes('day'));

      const effCode = effectiveShiftFor(e, t);

      // FIX: If effectiveShiftFor returns OFF/null (missing schedule) but employee IS Daytime, force generic Daytime.
      if ((!effCode || effCode === 'OFF') && isDaytime) {
        // Keep isDaytime = true
      } else if (effCode !== 'DAYTIME') {
        // If explicitly scheduled for something else (P, S, M), then reject.
        isDaytime = false;
      }

      if (!isDaytime) return;

      // Get Employee's Today Status
      // Find 'datang' record
      const came = todays.find(a => a.nid === e.nid && a.status === 'datang');
      if (!came) return; // Not present today

      // Find specific shift times
      const s = shifts['DAYTIME'];
      if (!s) return; // No rule

      // Parse Shift End Time
      const baseDateStr = todayStr;
      let sEnd = toDateFromHM(baseDateStr, s.end);
      // Handle cross-day if needed (Daytime usually doesn't, but safety first)
      let sStart = toDateFromHM(baseDateStr, s.start);
      if (sEnd < sStart) sEnd = new Date(sEnd.getTime() + 24 * 3600 * 1000);

      // Check 'Pulang' record
      // We pick the LATEST 'pulang' after 'datang'
      const left = todays.find(a => a.nid === e.nid && a.status === 'pulang' && a.ts > came.ts);

      const isStillHere = !left;
      let otDurationMs = 0;

      if (isStillHere) {
        // Live Overtime
        // Active & Now > End??
        if (t.getTime() > sEnd.getTime()) {
          otDurationMs = t.getTime() - sEnd.getTime();
        }
      } else {
        // Finished Overtime
        // Left Time > End??
        if (left.ts > sEnd.getTime()) {
          otDurationMs = left.ts - sEnd.getTime();
        }
      }

      if (otDurationMs > OT_THRESHOLD_MINUTES * 60 * 1000) {
        const h = Math.floor(otDurationMs / 3600000);
        const m = Math.floor((otDurationMs % 3600000) / 60000);

        results.push({
          nid: e.nid,
          name: e.name,
          status: isStillHere ? 'Aktif' : 'Pulang',
          shiftEnd: s.end,
          actualOut: isStillHere ? '-' : fmtTs(left.ts).split(' ')[1],
          durationMs: otDurationMs,
          desc: `${h}j ${m}m`,
          isLive: isStillHere
        });
      }
    });

    return results.sort((a, b) => b.durationMs - a.durationMs);
  }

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
    const t = new Date();
    const since24 = t.getTime() - 24 * 3600 * 1000;
    const sod = new Date(todayISO() + 'T00:00:00').getTime();
    let list = [], title = '';

    if (type === 'active_site') {
      title = 'Personil Aktif Di Lokasi (Live)';
      // 1. Get Rolling 24h Data to match dashboard panel
      const todayData = attendance.filter(a => a.ts >= since24);
      // 2. Map Status by NID
      const statusMap = new Map(); // nid -> { lastStatus, record }
      // Process chronologically to find LAST status
      todayData.sort((a, b) => a.ts - b.ts).forEach(r => {
        statusMap.set(r.nid, { status: r.status, rec: r });
      });
      // 3. Filter who is still 'datang'
      list = [];
      for (const [nid, val] of statusMap.entries()) {
        if (val.status === 'datang' || val.status === 'break_in') {
          list.push(val.rec);
        }
      }
      // Sort newest first
      list.sort((a, b) => b.ts - a.ts);

    } else if (type === 'ontime') {
      title = 'Karyawan Tepat Waktu (Hari Ini)';
      list = attendance.filter(a => {
        if (a.ts < sod || a.status !== 'datang') return false;
        const emp = employees.find(e => e.nid === a.nid);
        const eff = emp ? (effectiveShiftFor(emp, new Date(a.ts)) || emp.shift) : a.shift;
        return !calculateLateStatus(emp, a.ts, eff);
      }).sort((a, b) => b.ts - a.ts);
    } else if (type === 'late') {
      title = 'Karyawan Terlambat (Hari Ini)';
      list = attendance.filter(a => {
        if (a.ts < sod || a.status !== 'datang') return false;
        const emp = employees.find(e => e.nid === a.nid);
        const eff = emp ? (effectiveShiftFor(emp, new Date(a.ts)) || emp.shift) : a.shift;
        return calculateLateStatus(emp, a.ts, eff);
      }).sort((a, b) => b.ts - a.ts);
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


  // ===== Company Presence today (map) =====
  function presentMapToday() {
    const rollingStart = Date.now() - (24 * 60 * 60 * 1000);
    const todays = attendance.filter(a => a.ts >= rollingStart).sort((a, b) => a.ts - b.ts);

    const lastByNid = new Map();
    // Keep only the latest record for status checking
    todays.forEach(r => lastByNid.set(r.nid, r));

    const presentNids = [];
    lastByNid.forEach((rec, nid) => { if (rec.status === 'datang' || rec.status === 'break_in') presentNids.push(nid); });

    const totals = {};
    employees.forEach(e => {
      const c = (e.company || '—').trim(); totals[c] = (totals[c] || 0) + 1;
    });

    const counts = {};
    const detailsByComp = {}; // Richer objects for modal
    const namesByComp = {}; // Keep for legacy/debug

    presentNids.forEach(nid => {
      const emp = employees.find(e => e.nid === nid);
      const last = lastByNid.get(nid);
      const comp = (emp?.company || last?.company || '—').trim();
      counts[comp] = (counts[comp] || 0) + 1;

      const compKey = comp;
      if (!detailsByComp[compKey]) detailsByComp[compKey] = [];
      if (!namesByComp[compKey]) namesByComp[compKey] = [];

      const name = emp ? emp.name : (last?.name || nid);
      namesByComp[compKey].push(name);

      detailsByComp[compKey].push({
        name: name,
        company: comp,
        title: emp?.title || 'Employee', // fallback title
        ts: last.ts,
        // formatted time
        timeStr: new Date(last.ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }).replace('.', ':')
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
    const { counts, totals, namesByComp } = presentMapToday();
    const companies = Object.keys(totals);

    companies.sort((a, b) => (counts[b] || 0) - (counts[a] || 0));

    const html = companies.map((c) => {
      const hadir = counts[c] || 0;
      const total = totals[c] || 0;
      // CSS handles colors via nth-child, or we can force specific classes if needed
      // Logic: if hadir > 0, give it a 'live' class for pulse effect
      const isLive = hadir > 0 ? 'live' : (total === 0 ? 'empty' : '');

      // Removed tooltip logic as requested (user relies on click modal now)

      return `
      <div class="company-card ${isLive}" data-company="${esc(c)}"
           onclick="viewCompanyAttendance('${esc(c)}');">
        <div>
          <div class="name">${esc(c)}</div>
          <div class="sub">${total} Employee(s)</div>
        </div>
        <div class="badge">${hadir}</div>
      </div>`;
    }).join('');

    ['#companyPresenceGrid', '#companyPresenceGridScan', '#companyPresenceGridMobile'].forEach(sel => {
      const grid = $(sel);
      if (grid) {
        if (companies.length === 0) grid.innerHTML = '<div class="muted">Belum ada data karyawan.</div>';
        else grid.innerHTML = html;
      }
    });

    renderLiveCompanyStats();
    window.dispatchEvent(new Event('attendance:update'));
  }

  // ===== Dashboard render =====
  function renderDashboard() {
    const activeEmps = employees.filter(e => e.status !== 'Non-Aktif');
    setTextAndBump('#statTotalEmp', activeEmps.length);
    setTextAndBump('#statTotalEmpScan', activeEmps.length);

    const byGroup = activeEmps.reduce((a, e) => (a[e.shift] = (a[e.shift] || 0) + 1, a), {});
    const breakdown = Object.entries(byGroup).map(([k, v]) => `Grup ${k}:${v}`).join(' • ') || '—';
    $('#statShiftBreakdown') && ($('#statShiftBreakdown').textContent = breakdown);

    const since = Date.now() - 24 * 3600 * 1000; const last24 = attendance.filter(a => a.ts >= since);

    // === NEW LOGIC: Active On-Site (Realtime Estimate) ===
    // UPDATED: Rolling Window 24 Hours (to include Night Shifts from yesterday)
    const rollingStart = Date.now() - (24 * 60 * 60 * 1000);
    const attToday = attendance.filter(a => a.ts >= rollingStart);

    const activeMap = new Map();
    attToday.sort((a, b) => a.ts - b.ts).forEach(r => {
      activeMap.set(r.nid, r.status);
    });

    let activeOnSite = 0;
    activeMap.forEach(status => {
      if (status === 'datang' || status === 'break_in') activeOnSite++;
    });

    setTextAndBump('#statScan24h', activeOnSite);
    setTextAndBump('#statScan24hScan', activeOnSite);

    setTextAndBump('#statIn24h', last24.filter(a => a.status === 'datang').length);
    setTextAndBump('#statOut24h', last24.filter(a => a.status === 'pulang').length);

    const empByNid = new Map();
    employees.forEach(e => { if (e.nid) empByNid.set(e.nid, e); });

    const sod = new Date(todayISO() + 'T00:00:00').getTime();
    const today = attendance.filter(a => a.ts >= sod);
    let ontime = 0, late = 0;
    today.forEach(a => {
      if (a.status === 'datang') {
        const emp = empByNid.get(a.nid);
        const eff = emp ? (effectiveShiftFor(emp, new Date(a.ts)) || emp.shift) : a.shift;
        if (calculateLateStatus(emp, a.ts, eff)) late++;
        else ontime++;
      }
    });
    setTextAndBump('#statOnTime', ontime);
    setTextAndBump('#statOnTimeScan', ontime);
    setTextAndBump('#statLate', late);
    setTextAndBump('#statLateScan', late);
    const pct = (ontime + late ? (ontime / (ontime + late)) * 100 : 0);
    const bar = $('#onTimeBar'); if (bar) bar.style.width = pct + '%';

    const tbs = document.querySelectorAll('#tableRecent tbody');
    tbs.forEach(tb => {
      tb.innerHTML = '';
      const data = today.sort((a, b) => b.ts - a.ts).slice(0, 10);
      
      let rowsHtml = '';
      data.forEach(r => {
        const emp = empByNid.get(r.nid);
        const groupLabel = emp ? `(Grup ${emp.shift})` : '';
        
        const statusLower = r.status.toLowerCase();
        const isMasuk = statusLower.includes('datang') || statusLower.includes('masuk');
        const isKeluar = statusLower.includes('pulang') || statusLower.includes('keluar');
        
        let colorStyle = '';
        if (isMasuk) colorStyle = 'color: #2563eb; font-weight: 600;';
        else if (isKeluar) colorStyle = 'color: #dc2626; font-weight: 600;';

        rowsHtml += `<tr>
                      <td>${fmtTs(r.ts)}</td>
                      <td style="${colorStyle}">${capStatus(r.status)}</td>
                      <td>${r.nid}</td>
                      <td style="${colorStyle}">${r.name}</td>
                      <td>${CODE_TO_LABEL[r.shift] || r.shift || '-'} ${groupLabel}</td>
                    </tr>`;
      });

      if (data.length > 0) {
          // Duplikasi untuk animasi gulir
          tb.innerHTML = rowsHtml + rowsHtml;
          
          const wrap = tb.closest('.table-wrap');
          const thead = tb.parentElement.querySelector('thead');
          if (wrap && thead) {
              thead.style.position = 'sticky';
              thead.style.top = '0';
              thead.style.zIndex = '10';
              thead.style.backgroundColor = 'var(--surface, #ffffff)';
              
              wrap.style.overflow = 'hidden';
              wrap.style.maxHeight = '250px';
              
              // Stop any previous animation cleanly (no listener leaks, no layout thrashing)
              if (wrap._scrollCtrl) {
                  wrap._scrollCtrl.active = false;
                  cancelAnimationFrame(wrap._scrollCtrl.rafId);
              }
              if (!wrap._scrollPauseState) {
                  wrap._scrollPauseState = { paused: false };
                  wrap.addEventListener('mouseenter', () => wrap._scrollPauseState.paused = true);
                  wrap.addEventListener('mouseleave', () => wrap._scrollPauseState.paused = false);
                  wrap.addEventListener('touchstart', () => wrap._scrollPauseState.paused = true, { passive: true });
                  wrap.addEventListener('touchend', () => wrap._scrollPauseState.paused = false, { passive: true });
                  wrap.addEventListener('touchcancel', () => wrap._scrollPauseState.paused = false, { passive: true });
              }

              const ctrl = { active: true, rafId: 0 };
              wrap._scrollCtrl = ctrl;
              let scrollY = 0;
              let halfHeight = tb.scrollHeight / 2;
              const speed = 0.3;

              function animateTable() {
                  if (!ctrl.active) return;
                  if (!document.hidden && !wrap._scrollPauseState.paused) {
                      const dash = document.getElementById('route-dashboard');
                      if (!dash || !dash.classList.contains('hidden')) {
                          if (halfHeight <= 0) halfHeight = tb.scrollHeight / 2;
                          if (halfHeight > 0) {
                              scrollY += speed;
                              if (scrollY >= halfHeight) scrollY = 0;
                              wrap.scrollTop = scrollY;
                          }
                      }
                  }
                  ctrl.rafId = requestAnimationFrame(animateTable);
              }
              ctrl.rafId = requestAnimationFrame(animateTable);
          }
      } else {
          if (tb.closest('.table-wrap')?._scrollCtrl) {
              tb.closest('.table-wrap')._scrollCtrl.active = false;
              cancelAnimationFrame(tb.closest('.table-wrap')._scrollCtrl.rafId);
          }
          tb.innerHTML = '<tr><td colspan="5" style="text-align:center;">Tidak ada aktivitas</td></tr>';
      }
    });

    // Update label "(3 terakhir hari ini)" menjadi "(10 terakhir hari ini)"
    const countLabels = document.querySelectorAll('#recentCount');
    countLabels.forEach(lbl => lbl.textContent = '(10 terakhir hari ini)');
    renderCurrentShiftPanel();
    // Use standardized Global Overtime Renderer
    if (window.renderOvertimePanel) window.renderOvertimePanel();
    renderNewsWidgets();
    renderCompanyPresence();
    renderLiveCompanyStats();
    if (window.renderMobileDashboard) window.renderMobileDashboard();
    if (window.renderDashTopLateChart) window.renderDashTopLateChart();
  }

  let _topLateCache = { ts: 0, data: null };
  let _topLateFetching = false;

  window.renderDashTopLateChart = async function() {
    const ctx = document.getElementById('chartDashTopLate')?.getContext('2d');
    if (!ctx) return;
    if (typeof Chart === 'undefined') return; // Ensure Chart is loaded
    if (window.innerWidth <= 768) return; // Desktop-only chart (hidden on mobile)
    if (_topLateFetching) return;

    // Ambil timestamp awal bulan ini
    const now = new Date();
    const startOfMonthTs = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    
    // Cache query 15 detik agar tidak mengirim 3x request identik saat startup/sync
    let dataRange = [];
    if (_topLateCache.data && (Date.now() - _topLateCache.ts) < 15000) {
        dataRange = _topLateCache.data;
    } else if (window.sb) {
        _topLateFetching = true;
        try {
            const { data, error } = await window.sb.from('attendance')
                .select('name, nid, late, ts, status')
                .gte('ts', startOfMonthTs)
                .in('status', ['datang', 'late'])
                .eq('late', true);
                
            if (!error && data) {
                dataRange = data;
                _topLateCache = { ts: Date.now(), data };
            } else {
                dataRange = attendance.filter(a => a.ts >= startOfMonthTs && (a.status === 'datang' || a.status === 'late') && a.late);
            }
        } catch(e) {
            dataRange = attendance.filter(a => a.ts >= startOfMonthTs && (a.status === 'datang' || a.status === 'late') && a.late);
        } finally {
            _topLateFetching = false;
        }
    } else {
        // Fallback offline
        dataRange = attendance.filter(a => a.ts >= startOfMonthTs && (a.status === 'datang' || a.status === 'late') && a.late);
    }
    
    const lateMap = {};
    const countedDays = new Set(); // Mencegah double-counting dalam hari yang sama

    dataRange.forEach(a => {
        const key = a.nid || a.name;
        
        // Ambil tanggal (tanpa jam) untuk memastikan 1 late per orang per hari
        const date = new Date(a.ts);
        const dateKey = `${key}_${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
        
        if (!countedDays.has(dateKey)) {
            countedDays.add(dateKey);
            
            if (!lateMap[key]) {
                lateMap[key] = { name: a.name || a.nid, count: 0 };
            }
            lateMap[key].count++;
        }
    });

    const sorted = Object.values(lateMap).sort((a, b) => b.count - a.count).slice(0, 10);
    const labels = sorted.map(x => x.name);
    const vals = sorted.map(x => x.count);

    // Update in-place if chart already exists to avoid destroy/recreate flicker
    if (window.dashTopLateChart && window.dashTopLateChart.canvas === ctx.canvas) {
        window.dashTopLateChart.data.labels = labels;
        window.dashTopLateChart.data.datasets[0].data = vals;
        window.dashTopLateChart.update('none');
    } else {
        if (window.dashTopLateChart) window.dashTopLateChart.destroy();
        window.dashTopLateChart = new Chart(ctx, {
            type: 'line', // User asked for "hidup bergerak"
            data: {
                labels: labels,
                datasets: [{
                    label: 'Total Terlambat',
                    data: vals,
                    borderColor: '#dc2626',
                    backgroundColor: 'rgba(220, 38, 38, 0.1)',
                    borderWidth: 3,
                    borderDash: [10, 10], // Added dashed line for moving effect
                    fill: true,
                    tension: 0.4, // Smooth curve
                    pointBackgroundColor: '#dc2626',
                    pointRadius: 4,
                    pointHoverRadius: 6
                }]
            },
            options: { 
                responsive: true, 
                maintainAspectRatio: false, 
                animation: {
                    duration: 800,
                    easing: 'easeOutQuart'
                },
                scales: { 
                    x: { display: true, ticks: { maxRotation: 45, minRotation: 0, font: { size: 10 } } },
                    y: { beginAtZero: true, ticks: { stepSize: 1, display: false }, grid: { display: false } }
                },
                plugins: {
                    legend: { display: false }
                }
            }
        });
    }

    // Animate the line only when dashboard is active and visible
    if (!window._dashTopLateAnimInterval) {
        window._dashTopLateAnimInterval = setInterval(() => {
            if (document.hidden || window.innerWidth <= 768) return;
            const dashRoute = document.getElementById('route-dashboard');
            if (dashRoute && dashRoute.classList.contains('hidden')) return;
            if (window.dashTopLateChart && window.dashTopLateChart.data && window.dashTopLateChart.data.datasets && window.dashTopLateChart.data.datasets[0]) {
                let offset = window.dashTopLateChart.data.datasets[0].borderDashOffset || 0;
                window.dashTopLateChart.data.datasets[0].borderDashOffset = offset - 1;
                window.dashTopLateChart.update('none'); // Update without triggering full animation
            } else {
                clearInterval(window._dashTopLateAnimInterval);
                window._dashTopLateAnimInterval = null;
            }
        }, 120); // lightweight flowing effect when visible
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

  // == NEW REPORT: Analisis Izin/Istirahat (Full Page) ==
  function renderAnalysisPage() {
    // Default month to current if empty
    const mPicker = $('#filterAnalysisMonth');
    if (mPicker && !mPicker.value) mPicker.value = todayISO().slice(0, 7);

    // Populate Company Filter
    const cSel = $('#filterAnalysisCompany');
    if (cSel) {
      const currentVal = cSel.value;
      const companies = [...new Set(employees.map(e => (e.company || '').trim()).filter(Boolean))].sort();
      cSel.innerHTML = '<option value="">Semua Perusahaan</option>' +
        companies.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
      cSel.value = currentVal;
    }
  }

  // NEW: Helper for human readable duration
  function formatDuration(mins) {
    if (mins < 60) return mins + 'm';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h}j ${m}m` : `${h}j`;
  }

  window.renderBreakAnalysis = async function () {
    const m = $('#filterAnalysisMonth')?.value;
    const c = $('#filterAnalysisCompany')?.value || '';
    const tbody = $('#tableAnalysis tbody');
    if (!tbody) return;

    if (!m) { toast('Pilih bulan terlebih dahulu.'); return; }

    // Show loading state
    const originalContent = tbody.innerHTML;
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:20px;">Mengambil data...</td></tr>';

    // Hide summary cards during loading
    const elCards = document.getElementById('analysisSummaryCards');
    if (elCards) elCards.style.display = 'none';

    try {
      const start = new Date(m + '-01T00:00:00').getTime();
      const year = parseInt(m.split('-')[0]), month = parseInt(m.split('-')[1]);
      const end = new Date(year, month, 0, 23, 59, 59).getTime();

      // Fetch history for the selected month (include 1 day before for cross-boundary breaks)
      if (typeof window.ensureHistory === 'function') {
        await window.ensureHistory(start - 86400000, end);
      }

      // Filter Data (include 1 day before)
      let rawBreaks = attendance.filter(a => a.ts >= (start - 86400000) && a.ts <= end && (a.status === 'break_out' || a.status === 'break_in'));

      // Filter Company if selected
      if (c) {
        rawBreaks = rawBreaks.filter(b => (b.company || '').trim() === c);
      }

      // Group by NID and pairwise logic
      const grouped = {};
      rawBreaks.sort((a, b) => a.ts - b.ts); // Ensure time order for pairing

      rawBreaks.forEach(r => {
        if (!grouped[r.nid]) grouped[r.nid] = { name: r.name, company: r.company, sessions: [], lastOut: null };

        if (r.status === 'break_out') {
          grouped[r.nid].lastOut = r.ts;
          // Push partial session
          grouped[r.nid].sessions.push({ out: r.ts, in: null });
        } else if (r.status === 'break_in') {
          // Find last open session
          const sessions = grouped[r.nid].sessions;
          const last = sessions[sessions.length - 1];
          if (last && last.out && !last.in) {
            last.in = r.ts;
          } else {
            // Orphan break_in? Ignore or log?
          }
        }
      });

      // Convert to array, filter out sessions outside selected month, and sum valid sessions
      const sorted = [];
      for (const [nid, val] of Object.entries(grouped)) {
        // Only keep sessions that touch the current month
        const validSessions = val.sessions.filter(s => {
           const sOut = s.out || 0;
           const sIn = s.in || end; // if not back yet, assume it reaches end
           return sOut <= end && sIn >= start;
        });

        if (validSessions.length > 0) {
           sorted.push({ nid, ...val, sessions: validSessions, count: validSessions.length });
        }
      }
      sorted.sort((a, b) => b.count - a.count);

      // Render
      if (sorted.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:20px;">Tidak ada data izin keluar pada bulan ${m} ${c ? 'untuk ' + c : ''}.</td></tr>`;
        if (elCards) elCards.style.display = 'none';
        return;
      }

      // Hitung ringkasan statistik
      let totalSessionsCount = 0;
      let totalDurationMins = 0;
      let completedSessionsCount = 0;

      sorted.forEach(row => {
        totalSessionsCount += row.sessions.length;
        row.sessions.forEach(s => {
          if (s.out && s.in) {
            const mins = Math.round((s.in - s.out) / 60000);
            totalDurationMins += mins;
            completedSessionsCount++;
          }
        });
      });

      const avgDurationMins = completedSessionsCount > 0 ? Math.round(totalDurationMins / completedSessionsCount) : 0;
      const formattedAvg = avgDurationMins > 0 ? formatDuration(avgDurationMins) : '—';

      const elTotalEmp = document.getElementById('analysisSummaryTotalEmp');
      const elTotalFreq = document.getElementById('analysisSummaryTotalFreq');
      const elAvgDuration = document.getElementById('analysisSummaryAvgDuration');

      if (elTotalEmp) elTotalEmp.textContent = sorted.length;
      if (elTotalFreq) elTotalFreq.textContent = totalSessionsCount;
      if (elAvgDuration) elAvgDuration.textContent = formattedAvg;

      if (elCards) elCards.style.display = 'grid';

      const hm = (ts) => ts ? new Date(ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '...';
      const dt = (ts) => ts ? new Date(ts).toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit' }) : '';

      // Toggles extra breaks visibility
      window.toggleExtraBreaks = function(nid, btn, count) {
        const extras = document.querySelectorAll(`.extra-${nid}`);
        if (extras.length === 0) return;
        const isHidden = extras[0].style.display === 'none';
        extras.forEach(el => el.style.display = isHidden ? 'inline-flex' : 'none');
        if (isHidden) {
          btn.innerHTML = `Sembunyikan`;
          btn.style.background = '#f3f4f6';
          btn.style.color = '#4b5563';
          btn.style.borderColor = '#d1d5db';
        } else {
          btn.innerHTML = `+${count} Sesi Lainnya`;
          btn.style.background = 'var(--primary-100)';
          btn.style.color = 'var(--primary-700)';
          btn.style.borderColor = 'var(--primary-200)';
        }
      };

      tbody.innerHTML = sorted.map((row, i) => {
        const rank = i + 1;
        // Format sessions as premium chips
        const sessionHtmls = row.sessions.map((s, idx) => {
          const tDate = dt(s.out);
          const tOut = hm(s.out);
          const tIn = hm(s.in);
          const isPending = !s.in;

          let durHtml = '';
          if (s.out && s.in) {
            const mins = Math.round((s.in - s.out) / 60000);
            const isLong = mins > 60;
            const durColor = isLong ? '#b91c1c' : '#4b5563';
            const fontWeight = isLong ? '700' : '500';
            durHtml = `<span style="color:${durColor}; font-weight:${fontWeight}; margin-left:4px; font-size:0.7rem;">(${formatDuration(mins)})</span>`;
          } else {
            durHtml = `<span style="color:#ef4444; font-weight:700; margin-left:4px; font-size:0.7rem;">(Belum Kembali)</span>`;
          }

          const chipBg = isPending ? '#fef2f2' : 'var(--primary-50)';
          const chipBorder = isPending ? '1px solid #fecaca' : '1px solid var(--primary-200)';
          const chipColor = isPending ? '#991b1b' : 'var(--primary-700)';
          const dateColor = isPending ? '#b91c1c' : 'var(--primary-600)';

          const displayStyle = idx < 3 ? 'inline-flex' : 'none';
          const extraClass = idx >= 3 ? `extra-${row.nid}` : '';

          return `<div class="${extraClass}" style="display: ${displayStyle}; align-items: center; background: ${chipBg}; border: ${chipBorder}; color: ${chipColor}; padding: 4px 10px; border-radius: 6px; font-size: 0.75rem; font-weight: 500; gap: 2px; transition: all 0.2s; box-shadow: 0 1px 2px rgba(0,0,0,0.02); height: 26px; box-sizing: border-box;">
                 <span style="color:${dateColor}; font-weight:700; margin-right:4px;">${tDate}</span>
                 <span>${tOut} - ${tIn}</span>
                 ${durHtml}
                 <button onclick="deleteBreakSession(${s.out}, ${s.in || 'null'})" title="Hapus Sesi" style="background:none; border:none; color:#ef4444; cursor:pointer; margin-left:6px; font-size:1.2em; line-height:1; display:inline-flex; align-items:center; justify-content:center; width:16px; height:16px; border-radius:50%; transition:all 0.2s; padding:0;" onmouseover="this.style.background='rgba(239,68,68,0.15)'; this.style.color='#b91c1c';" onmouseout="this.style.background='none'; this.style.color='#ef4444';">&times;</button>
            </div>`;
        });

        // Add toggle button if there are more than 3 sessions
        let toggleBtnHtml = '';
        if (row.sessions.length > 3) {
          const extraCount = row.sessions.length - 3;
          toggleBtnHtml = `<button onclick="toggleExtraBreaks('${row.nid}', this, ${extraCount})" style="background: var(--primary-100); border: 1px solid var(--primary-200); color: var(--primary-700); border-radius: 6px; padding: 4px 10px; font-size: 0.7rem; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; height: 26px; transition: all 0.2s; box-sizing: border-box;" onmouseover="this.style.background='var(--primary-200)'" onmouseout="this.style.background='var(--primary-100)'">+${extraCount} Sesi Lainnya</button>`;
        }

        const detailsContainer = `<div style="display:flex; flex-wrap:wrap; gap:6px; align-items:center;">
          ${sessionHtmls.join('')}
          ${toggleBtnHtml}
        </div>`;

        return `<tr>
                  <td style="text-align:center; font-weight:bold;">${rank}</td>
                  <td><code style="font-family: monospace; font-size: 0.9rem; font-weight: 600; color: #374151;">${row.nid}</code></td>
                  <td style="font-weight: 600; color: #1f2937;">${row.name}</td>
                  <td style="color: #4b5563;">${row.company || '-'}</td>
                  <td style="text-align:center; font-weight:bold; font-size:1.15rem; color:var(--orange-600)">${row.count}</td>
                  <td>${detailsContainer}</td>
              </tr>`;
      }).join('');

    } catch (error) {
      console.error("Gagal menganalisis izin:", error);
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:20px; color:red;">Gagal memuat data: ${error.message}</td></tr>`;
    }
  };

  window.deleteBreakSession = async function (tsOut, tsIn) {
    if (!confirm('Apakah Anda yakin ingin menghapus data izin/istirahat ini?')) return;

    // Hapus dari array lokal (filter keluar tsOut dan tsIn)
    attendance = attendance.filter(a => a.ts !== tsOut && a.ts !== tsIn);
    save(LS_ATT, attendance);
    syncGlobals();

    // Tampilkan ulang
    window.renderBreakAnalysis();
    renderDashboard();

    // Hapus dari server
    try {
      await delAttendance(tsOut);
      if (tsIn) await delAttendance(tsIn);
      toast('Data berhasil dihapus dari server.');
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
    if (!jsPDF) { alert("Library jsPDF belum dimuat."); return; }

    const m = $('#filterAnalysisMonth')?.value;
    const c = $('#filterAnalysisCompany')?.value || '';
    if (!m) { toast('Pilih bulan terlebih dahulu.'); return; }

    const start = new Date(m + '-01T00:00:00').getTime();
    const year = parseInt(m.split('-')[0]), month = parseInt(m.split('-')[1]);
    const end = new Date(year, month, 0, 23, 59, 59).getTime();

    // Pull with 1 day lookback
    let rawBreaks = attendance.filter(a => a.ts >= (start - 86400000) && a.ts <= end && (a.status === 'break_out' || a.status === 'break_in'));
    if (c) rawBreaks = rawBreaks.filter(b => (b.company || '').trim() === c);

    rawBreaks.sort((a, b) => a.ts - b.ts);
    const grouped = {};
    rawBreaks.forEach(r => {
      if (!grouped[r.nid]) grouped[r.nid] = { name: r.name, company: r.company, sessions: [] };
      if (r.status === 'break_out') {
        grouped[r.nid].sessions.push({ out: r.ts, in: null });
      } else if (r.status === 'break_in') {
        const last = grouped[r.nid].sessions[grouped[r.nid].sessions.length - 1];
        if (last && last.out && !last.in) last.in = r.ts;
      }
    });

    const sorted = [];
    for (const [nid, val] of Object.entries(grouped)) {
      const validSessions = val.sessions.filter(s => {
         const sOut = s.out || 0;
         const sIn = s.in || end;
         return sOut <= end && sIn >= start;
      });
      if (validSessions.length > 0) {
         sorted.push({ nid, ...val, sessions: validSessions, count: validSessions.length });
      }
    }
    sorted.sort((a, b) => b.count - a.count);

    if (sorted.length === 0) { alert('Tidak ada data untuk diekspor.'); return; }

    const doc = new jsPDF();

    // Header
    doc.setFontSize(14);
    doc.text("Laporan Detil Izin Keluar & Istirahat", 14, 15);
    doc.setFontSize(10);
    doc.text(`Periode: ${m} | Filter: ${c || 'Semua Perusahaan'}`, 14, 22);
    doc.text(`Dicetak: ${new Date().toLocaleString()}`, 14, 27);

    // Table
    const headers = [["Rank", "Nama", "Total", "Detail Waktu (Keluar - Masuk)"]];

    const fullData = [];
    const hm = (ts) => ts ? new Date(ts).toLocaleString('id-ID', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '...';

    sorted.forEach((row, i) => {
      const detailStr = row.sessions.map(s => {
        const strOut = hm(s.out);
        const strIn = s.in ? hm(s.in) : '...';
        
        let durStr = '';
        if (s.out && s.in) {
          const mins = Math.round((s.in - s.out) / 60000);
          durStr = ` (${formatDuration(mins)})`;
        } else {
          durStr = ` (Belum Kembali)`;
        }
        
        return `${strOut} s/d ${strIn}${durStr}`;
      }).join('\n');

      fullData.push([
        i + 1,
        row.name + `\n(${row.company || '-'})`,
        row.count + 'x',
        detailStr
      ]);
    });

    doc.autoTable({
      head: headers,
      body: fullData,
      startY: 32,
      theme: 'grid',
      headStyles: { fillColor: [220, 53, 69] },
      styles: { fontSize: 9 },
      columnStyles: {
        0: { halign: 'center', cellWidth: 15 },
        2: { halign: 'center', cellWidth: 15 },
        3: { cellWidth: 80 }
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
    if (emp.status === 'Non-Aktif') {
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
        const matchStatus = showInactive ? true : e.status !== 'Non-Aktif';

        return matchText && matchGroup && matchStatus;
      });
      currentFilteredEmp.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    }

    // Update KPI Header Summary
    const totalActiveCount = employees.filter(e => e.status !== 'Non-Aktif').length;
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

    // Total count per company across all filtered records (for accurate badge)
    const totalByComp = {};
    currentFilteredEmp.forEach(e => {
      const company = (e.company || 'Tanpa Perusahaan').trim() || 'Tanpa Perusahaan';
      totalByComp[company] = (totalByComp[company] || 0) + 1;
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
      const countText = list.length < totalInComp ? `${list.length} dari ${totalInComp} Karyawan` : `${list.length} Karyawan`;

      let tableHtml = `
      <div class="card emp-company-card ${isHidden ? 'is-collapsed' : ''}" data-comp-key="${key}">
        <div class="emp-company-header" onclick="window.toggleEmpCompanyCard(this, '${key}')">
          <div class="emp-company-left">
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
              <col class="col-photo">
              <col class="col-nid">
              <col class="col-name">
              <col class="col-job">
              <col class="col-shift">
              <col class="col-action">
            </colgroup>
            <thead>
              <tr>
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
        const isInactive = e.status === 'Non-Aktif';
        const rowClass = isInactive ? 'emp-row-inactive' : '';
        const groupLabel = getEmpGroupBadgeHtml(e);
        const safeNid = esc(e.nid || '-');
        const safeName = esc(e.name || '-');
        const safeTitle = (e.title && String(e.title).trim()) ? esc(e.title) : '<span class="emp-muted-dash">—</span>';
        const avatarHtml = e.photo
          ? `<div class="emp-avatar has-photo" style="background-image:url('${esc(e.photo)}')"></div>`
          : `<div class="emp-avatar emp-avatar-initials">${esc(getEmpInitials(e.name))}</div>`;

        tableHtml += `
          <tr class="${rowClass}">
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

  // === Event Delegation for Employee List Actions ===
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
  function closeEmp() { $('#empModal')?.close(); }
  $('#btnCloseEmp')?.addEventListener('click', closeEmp);
  $('#btnExitEmp')?.addEventListener('click', closeEmp);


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

    if (editIdx >= 0) { employees[editIdx] = emp; }
    else {
      if (employees.some(e => e.nid == emp.nid)) {
        alert('Data Gagal Disimpan!\n\nNID "' + emp.nid + '" sudah terdaftar.\n\nJika Anda bermaksud memperbarui foto atau data karyawan ini, silakan tutup kotak ini (x), lalu cari namanya di tabel, dan klik tombol EDIT (ikon pensil ✏️) di baris tersebut.');
        return;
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
    const to = new Date(), from = new Date(to.getTime() - 24 * 3600 * 1000);
    $('#attFrom').value = from.toISOString().slice(0, 10); $('#attTo').value = to.toISOString().slice(0, 10);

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
    const tb = $('#tableNews tbody'); if (!tb) return; tb.innerHTML = '';
    const sorted = [...news].sort((a, b) => b.ts - a.ts);
    sorted.forEach(n => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${fmtTs(n.ts)}</td>
        <td style="font-weight:600">${esc(n.title)}</td>
        <td>${esc(n.body || '')}${n.link ? ` • <a href="${esc(n.link)}" target="_blank">Link</a>` : ''}</td>
        <td>
          <div style="display:flex; justify-content:flex-end; align-items:center; gap:4px">
            <button class="btn-icon-soft-blue" data-act="edit-news" data-ts="${n.ts}" title="Edit">
              <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
            </button>
            <button class="btn-icon-soft-red" data-act="del-news" data-ts="${n.ts}" title="Hapus">
               <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
            </button>
          </div>
        </td>`;
      tb.appendChild(tr);
    });
  }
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
    // Fix: Ensure we parse the timestamp correctly
    const ts = Number(b.dataset.ts || '0');
    if (!ts) return;

    const idx = news.findIndex(n => n.ts === ts);
    if (idx < 0) return;

    if (b.dataset.act === 'edit-news') openNews(news[idx], ts);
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
  $('#btnSchedReset')?.addEventListener('click', () => {
    const id = $('#schedMonth').value; if (!id) return;
    if (confirm('Kosongkan jadwal untuk bulan ini?')) { sched[id] = {}; save(LS_SCHED, sched); syncGlobals(); renderSchedTable(); toast('Bulan dikosongkan.'); renderCurrentShiftPanel(); }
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

    const rows = list.sort((a, b) => b.ts - a.ts);
    tbody.innerHTML = rows.map(r =>
      `<tr data-id="${r.id}">
        <td>${fmtTs(r.ts)}</td>
        <td style="font-weight:600">${esc(r.title)}</td>
        <td>${esc(r.body).replace(/\n/g, '<br>')}</td>
        <td>${r.img ? `<img src="${r.img}" alt="img" class="edu-thumb" onclick="window.open(this.src,'_blank')" style="width:48px;height:48px;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0">` : '—'}</td>
        <td>
          <div style="display:flex; gap:6px; align-items:center;">
             <button class="btn small ghost btn-edu-edit" style="padding:4px 10px; font-size:0.85rem">Edit</button>
             <button class="btn small danger btn-edu-del" style="padding:4px 10px; font-size:0.85rem">Hapus</button>
          </div>
        </td>
      </tr>`
    ).join('');

    // Listeners dipindah ke event delegation (lihat bawah)
  }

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

    const item = {
      id: newsEditingId || Date.now().toString(36),
      ts: newsEditingId ? (news.find(x => x.id === newsEditingId)?.ts || Date.now()) : Date.now(),
      title,
      body,
      link: $('#nLink').value.trim(),
      pending_sync: true // Flag for sync
    };

    if (newsEditingId) {
      const i = news.findIndex(x => x.id === newsEditingId);
      if (i >= 0) news[i] = item;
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
     OVERTIME REPORT LOGIC
     ========================================= */
  // FIX: Was using 'DOMContentLoaded' but app.js loads AFTER that event fires.
  // Using a self-invoking function that runs immediately instead.
  (function initOvertimeReport() {
    const btnGen = document.getElementById('btnGenOtReport');
    const btnPdf = document.getElementById('btnExportOtPdf');

    // Set default date range (First day of month to Now)
    const today = new Date();
    const firstDay = new Date(today.getFullYear(), today.getMonth(), 1);
    const pad = n => String(n).padStart(2, '0');

    if (document.getElementById('otRepStart')) {
      document.getElementById('otRepStart').value = `${firstDay.getFullYear()}-${pad(firstDay.getMonth() + 1)}-${pad(firstDay.getDate())}`;
      document.getElementById('otRepEnd').value = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    }

    // Populate Company Filter (Robust: On Focus & Initial)
    const elComp = document.getElementById('otRepCompany');

    function populateCompDropdown() {
      if (!elComp || !window.employees) return;
      if (elComp.options.length > 1) return; // Already populated

      const comps = [...new Set(window.employees.map(e => (e.company || '').trim()).filter(Boolean))].sort();
      comps.forEach(c => {
        const opt = document.createElement('option');
        opt.value = c;
        opt.textContent = c;
        elComp.appendChild(opt);
      });
    }

    // Try populate immediately if possible
    populateCompDropdown();

    // Also bind to focus/click in case data came late
    if (elComp) {
      elComp.addEventListener('focus', populateCompDropdown);
      elComp.addEventListener('mousedown', populateCompDropdown);
    }

    // --- NEW: Populate Name Filter (Daytime Only + Sync with Company) ---
    const elName = document.getElementById('otRepName');

    function populateNameDropdown() {
      if (!elName || !window.employees) return;

      // Save current selection to restore if possible
      const currentVal = elName.value;

      // Clear existing options (keep default)
      elName.innerHTML = '<option value="">Semua Karyawan</option>';

      // Get selected company
      const selComp = elComp ? elComp.value : '';

      // Filter: All Users (Company match if selected, and ONLY DAYTIME)
      const users = window.employees.filter(e => {
        if (selComp && (e.company || '').trim() !== selComp) return false;

        // Strictly Daytime Only
        let empGroup = (e.shift || '').toUpperCase();
        if (empGroup.startsWith('GROUP ')) empGroup = empGroup.replace('GROUP ', '');
        if (empGroup.startsWith('GRUP ')) empGroup = empGroup.replace('GRUP ', '');
        if (empGroup !== 'DAYTIME') return false;

        return true;
      }).sort((a, b) => (a.name || '').localeCompare(b.name || ''));

      users.forEach(e => {
        const opt = document.createElement('option');
        opt.value = e.name;
        opt.textContent = `${e.name} (${e.nid})`;
        elName.appendChild(opt);
      });

      // Restore selection if it still exists in the new list
      // Otherwise, it naturally falls back to "" (Semua)
      if (currentVal && Array.from(elName.options).some(o => o.value === currentVal)) {
        elName.value = currentVal;
      }
    }

    // Initial Populate
    populateNameDropdown();

    if (elName) {
      elName.addEventListener('focus', populateNameDropdown);
      // elName.addEventListener('mousedown', populateNameDropdown); // Remove mousedown to avoid flicker
    }

    // SYNC: When Company changes, update Name list
    if (elComp) {
      elComp.addEventListener('change', () => {
        populateNameDropdown();
        // Reset name selection to 'All' when company changes (UX best practice)
        elName.value = '';
      });
    }


    function getOtReportData() {
      const elStart = document.getElementById('otRepStart').value;
      const elEnd = document.getElementById('otRepEnd').value;
      let dStart = new Date(0);
      let dEnd = new Date(0);

      // Robust local timezone parsing
      if (elStart) {
        const parts1 = elStart.split('-');
        dStart = new Date(parts1[0], parts1[1] - 1, parts1[2], 0, 0, 0);
      }
      if (elEnd) {
        const parts2 = elEnd.split('-');
        dEnd = new Date(parts2[0], parts2[1] - 1, parts2[2], 23, 59, 59);
      }
      const fComp = document.getElementById('otRepCompany')?.value || '';
      const fName = document.getElementById('otRepName')?.value || '';

      // Cache employees
      const empMap = new Map((window.employees || []).map(e => [e.nid, e]));

      // Group attendance by Date + NID
      // structure: { "YYYY-MM-DD|NID": { datang: ts, pulang: ts, nid: ... } }
      const records = {};

      (window.attendance || []).forEach(a => {
        const d = new Date(a.ts);
        if (d < dStart || d > dEnd) return;

        const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        const key = `${dateStr}|${a.nid}`;

        if (!records[key]) records[key] = { date: dateStr, nid: a.nid, datang: null, pulang: null };

        if (a.status === 'datang') {
          // Take earliest datang
          if (!records[key].datang || a.ts < records[key].datang) records[key].datang = a.ts;
        } else if (a.status === 'pulang') {
          // Take latest pulang
          if (!records[key].pulang || a.ts > records[key].pulang) records[key].pulang = a.ts;
        }
      });

      const results = [];

      Object.values(records).forEach(rec => {
        // FIX: Allow partial records. We check for valid Out time later (Smart Logic)
        // if (!rec.pulang) return;

        const e = empMap.get(rec.nid);
        if (!e) return;

        // Filter Company
        if (fComp && (e.company || '').trim() !== fComp) return;

        // Filter Name (New)
        if (fName && e.name !== fName) return;

        // --- FILTER HANYA DAYTIME (Sesuai Aturan: Grup A,B,C,D tidak dihitung lembur) ---
        let empGroup = (e.shift || '').toUpperCase();
        if (empGroup.startsWith('GROUP ')) empGroup = empGroup.replace('GROUP ', '');
        if (empGroup.startsWith('GRUP ')) empGroup = empGroup.replace('GRUP ', '');
        if (empGroup !== 'DAYTIME') return;

        // --- DYNAMIC SHIFT FILTER ---
        // Use noon to avoid timezone issues when resolving shift for the day
        const tDate = new Date(rec.date + 'T12:00:00');
        let effCode = window.effectiveShiftFor ? window.effectiveShiftFor(e, tDate) : null;

        // Handle Fallback
        if (!effCode || effCode === 'OFF') {
          if (e.shift && e.shift !== 'OFF') {
            effCode = e.shift.toUpperCase(); // Ensure it maps to the shift keys properly (P, S, M, DAYTIME)
            if (effCode.startsWith('GROUP ')) effCode = effCode.replace('GROUP ', ''); // Quick group normalizer
          }
        }

        if (!effCode || effCode === 'OFF') return; // Cannot calc without a valid work shift
        // ---------------------------------------------

        // Calculate Overtime
        const s = (window.shifts && window.shifts[effCode]) ? window.shifts[effCode] : null;
        if (!s || !s.end) return;

        const [eh, em] = s.end.split(':').map(Number);
        const [sh, sm] = s.start ? s.start.split(':').map(Number) : [8, 0]; // Usually start exists

        // Calculate the base Date of the Shift End
        let schedEnd = new Date(`${rec.date}T${s.end.substring(0, 5)}:00`);

        // IF shift is overnight (e.g. Malam 24:00 - 07:00 or 23:00 to 07:00), the End Date is mathematically on the NEXT day.
        if (eh < sh && schedEnd.getHours() === eh) {
          schedEnd.setDate(schedEnd.getDate() + 1);
        } else if (eh === 0 || s.end === "24:00" || s.end === "00:00") {
          // Handle midnight special case
          schedEnd = new Date(`${rec.date}T00:00:00`);
          schedEnd.setDate(schedEnd.getDate() + 1);
        }

        // Handle next-day ending shifts (e.g. Malam ends at 07:00 next day if they started before mid-night)
        // For simplicity, if actualOutTs is 12+ hours later from shift start day, we add 1 day
        // But our system groups records on the day they occur.
        // Let's rely on standard calculation:
        let actualOutTs = rec.pulang;
        let noteSuffix = '';

        // PHASE 1.5: Smart Detection (Lupa Scan Pagi)
        // If no Pulang, check if Datang is actually a late Pulang (after Shift End)
        if (!actualOutTs && rec.datang && rec.datang > schedEnd.getTime()) {
          actualOutTs = rec.datang;
          noteSuffix = ' (Hanya 1x Scan)';
        }

        if (!actualOutTs) return;

        if (actualOutTs > schedEnd.getTime()) {
          const diffMs = actualOutTs - schedEnd.getTime();
          // Threshold check (e.g. 1 min / 60000 ms)
          if (diffMs > 60000) {

            // Limit overtime to max 12 hours (43200000 ms) to prevent crazy bugs if missed scan
            if (diffMs > 43200000) return;

            const hours = Math.floor(diffMs / 3600000);
            const mins = Math.floor((diffMs % 3600000) / 60000);

            results.push({
              date: rec.date,
              nid: rec.nid,
              name: e.name,
              shiftCode: effCode,
              shiftEnd: s.end.substring(0, 5),
              actualOut: new Date(actualOutTs).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }),
              durationMs: diffMs,
              desc: `${hours}h ${mins}m${noteSuffix}`
            });
          }
        }
      });

      // Sort by Date Desc, then Duration Desc
      results.sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        return b.durationMs - a.durationMs;
      });

      return results;
    }

    async function renderReport() {
      const btn = document.getElementById('btnGenOtReport');
      const originalText = btn ? btn.innerHTML : 'Tampilkan Laporan';

      // Show Loading
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = '⏳ Memuat...';
      }
      const tbody = document.querySelector('#tableOtReport tbody');
      if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:20px;">Memproses data...</td></tr>';

      // Fetch history first
      try {
        if (typeof ensureHistory === 'function') {
          const startDateStr = document.getElementById('otRepStart')?.value || '';
          const endDateStr = document.getElementById('otRepEnd')?.value || '';
          if (startDateStr && endDateStr) {
            const startParts = startDateStr.split('-');
            const endParts = endDateStr.split('-');
            const startMs = new Date(startParts[0], startParts[1] - 1, startParts[2], 0, 0, 0).getTime();
            const endMs = new Date(endParts[0], endParts[1] - 1, endParts[2], 23, 59, 59).getTime();

            await ensureHistory(startMs, endMs);
          }
        }
      } catch (e) {
        console.warn("Gagal mengambil histori overtime:", e);
      }

      // Delay to allow UI render
      setTimeout(() => {
        try {
          const list = getOtReportData();
          if (!tbody) return;

          tbody.innerHTML = '';

          let totalEmp = new Set();
          let totalMs = 0;

          list.forEach(r => {
            totalEmp.add(r.nid);
            totalMs += r.durationMs;

            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td>${r.date}</td>
                <td><b style="color:var(--primary-700)">${r.name}</b><br><small class="muted">${r.nid}</small></td>
                <td><span class="badgess">${r.shiftCode}</span> (${r.shiftEnd})</td>
                <td>${r.actualOut}</td>
                <td><span class="badgess green">${r.desc}</span></td>
                <td>Lembur Harian</td>
            `;
            tbody.appendChild(tr);
          });

          // Summary
          document.getElementById('otRepTotalEmp').textContent = totalEmp.size + ' Org';
          const h = Math.floor(totalMs / 3600000);
          const m = Math.floor((totalMs % 3600000) / 60000);
          document.getElementById('otRepTotalHours').textContent = `${h}h ${m}m`;

          if (list.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:20px;">Tidak ada data lembur pada periode ini.</td></tr>';
          }
        } catch (error) {
          console.error(error);
          if (tbody) tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:red;">Gagal memuat: ${error.message}</td></tr>`;
        } finally {
          // Restore Button
          if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalText;
          }
        }
      }, 100);
    }

    async function exportPDF() {
      // Show Loading state on button if possible
      const btn = document.getElementById('btnExportOtPdf');
      const originalText = btn ? btn.innerHTML : 'Export PDF';
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = '⏳ Menyiapkan...';
      }

      try {
        // Fetch history first
        if (typeof ensureHistory === 'function') {
          const startDateStr = document.getElementById('otRepStart')?.value || '';
          const endDateStr = document.getElementById('otRepEnd')?.value || '';
          if (startDateStr && endDateStr) {
            const startParts = startDateStr.split('-');
            const endParts = endDateStr.split('-');
            const startMs = new Date(startParts[0], startParts[1] - 1, startParts[2], 0, 0, 0).getTime();
            const endMs = new Date(endParts[0], endParts[1] - 1, endParts[2], 23, 59, 59).getTime();

            await ensureHistory(startMs, endMs);
          }
        }

        const list = getOtReportData();
        if (list.length === 0) {
          alert("Tidak ada data untuk diexport!");
          if (btn) { btn.disabled = false; btn.innerHTML = originalText; }
          return;
        }

        if (!window.jspdf && typeof window.ensureJsPDF === 'function') {
          await window.ensureJsPDF();
        }
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF('l', 'mm', 'a4');

        // Simple Header
        doc.setFontSize(16);
        doc.text('Laporan Overtime', 14, 15);
        doc.setFontSize(10);
        doc.text(`Periode: ${document.getElementById('otRepStart').value} s.d ${document.getElementById('otRepEnd').value}`, 14, 22);

        const data = list.map((r, i) => [
          i + 1, r.date, r.name, r.nid, r.shiftCode, r.actualOut, r.desc
        ]);

        doc.autoTable({
          head: [['No', 'Tanggal', 'Nama', 'NID', 'Shift', 'Jam Pulang', 'Durasi']],
          body: data,
          startY: 30,
          theme: 'grid',
          headStyles: { fillColor: [220, 38, 38] } // Red header for overtime
        });

        doc.save('Laporan_Overtime.pdf');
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

    if (btnGen) btnGen.onclick = renderReport;
    if (btnPdf) btnPdf.onclick = exportPDF;

    // Expose for debugging if needed
    window.renderOvertimeReport = renderReport;
    window.getOtReportData = getOtReportData; // Expose for Console Test Script
  })(); // IIFE - runs immediately when app.js is parsed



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

    // Helper: Fetch History if Needed
    async function ensureHistory(startMs, endMs) {
      if (!window.sb) return;

      // Check if we have data covering this range. 
      // Simplified heuristic: If looking for past data (before Today), 
      // and we haven't fetched it yet, then fetch.
      // Better: Keep track of fetched ranges?
      // SIMPLEST: Just fetch. Supabase is fast. Overlap is handled by uniqueness check.

      const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
      if (startMs >= todayStart.getTime()) return; // Today's data is already auto-synced

      const btn = document.getElementById('btnFilterAtt');
      if (btn) { btn.disabled = true; btn.textContent = 'loading...'; }

      try {
        console.log(`Fetch History: ${new Date(startMs).toLocaleDateString()} - ${new Date(endMs).toLocaleDateString()}`);

        // Fetch Attendance & Breaks in parallel
        const [{ data: atts }, { data: brks }] = await Promise.all([
          window.sb.from('attendance').select('*').gte('ts', startMs).lte('ts', endMs),
          window.sb.from('breaks').select('*').gte('ts', startMs).lte('ts', endMs)
        ]);

        // Merge to window.attendance
        if (atts || brks) {
          const newItems = [];

          if (atts) atts.forEach(x => {
            newItems.push({
              ts: Number(x.ts),
              status: x.status, nid: x.nid, name: x.name,
              title: x.title, company: x.company, shift: x.shift,
              note: x.note, late: x.late, okShift: x.ok_shift
            });
          });

          if (brks) brks.forEach(x => {
            newItems.push({
              ts: Number(x.ts),
              status: x.status, nid: x.nid, name: x.name,
              title: '', company: x.company, shift: '',
              note: (x.status === 'break_out' ? 'Izin Keluar / Istirahat' : 'Kembali Masuk'),
              late: false, okShift: true
            });
          });

          // Merge avoiding duplicates (by TS)
          // Use Map for O(N)
          const merged = new Map();
          window.attendance.forEach(a => merged.set(a.ts, a));
          newItems.forEach(a => merged.set(a.ts, a));

          window.attendance = Array.from(merged.values()).sort((a, b) => a.ts - b.ts);
        }
      } catch (e) {
        console.error("History fetch error:", e);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Tampilkan'; }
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

  function getInventoryFilterDates() {
    const dStart = document.getElementById('invDateStart')?.value;
    const dEnd = document.getElementById('invDateEnd')?.value;
    return {
      start: dStart ? new Date(dStart) : null,
      end: dEnd ? new Date(dEnd) : null
    };
  }

  function renderInventory() {
    const tbody = document.querySelector('#route-inventory tbody');
    if (!tbody) return;

    const { start, end } = getInventoryFilterDates();
    const searchQ = document.getElementById('invSearch')?.value?.toLowerCase() || '';

    // Filter logic
    let filtered = [...inventoryData];
    if (start || end || searchQ) {
      filtered = filtered.filter(item => {
        // Date Logic
        const t = item.timeIn || item.time || item.timeOut;
        if (!t) return false;
        const d = new Date(t);
        d.setHours(0, 0, 0, 0); // Normalize

        if (start) {
          const s = new Date(start); s.setHours(0, 0, 0, 0);
          if (d < s) return false;
        }
        if (end) {
          const e = new Date(end); e.setHours(0, 0, 0, 0);
          if (d > e) return false;
        }

        // Search Logic
        if (searchQ) {
          const raw = [
            item.carrier, item.company, item.item, item.dest, item.officer
          ].join(' ').toLowerCase();
          if (!raw.includes(searchQ)) return false;
        }

        return true;
      });
    }

    // Sort by timeIn desc
    const sorted = filtered.sort((a, b) => new Date(b.timeIn || b.time || 0) - new Date(a.timeIn || a.time || 0));

    // Hitung ringkasan (summary) data barang masuk/keluar
    let totalIn = 0;
    let totalOut = 0;
    sorted.forEach(item => {
      if (item.type === 'IN') {
        totalIn++;
      } else if (item.type === 'OUT') {
        totalOut++;
      }
    });

    const elIn = document.getElementById('invSummaryIn');
    const elOut = document.getElementById('invSummaryOut');
    const elTotal = document.getElementById('invSummaryTotal');
    if (elIn) elIn.textContent = totalIn;
    if (elOut) elOut.textContent = totalOut;
    if (elTotal) elTotal.textContent = sorted.length;

    if (sorted.length === 0) {
      if (start || end || searchQ) tbody.innerHTML = '<tr><td colspan="11" class="muted" style="text-align:center; padding: 20px;">Data tidak ditemukan untuk filter ini.</td></tr>';
      else tbody.innerHTML = '<tr><td colspan="11" class="muted" style="text-align:center; padding: 20px;">Belum ada data log barang.</td></tr>';
      return;
    }

    tbody.innerHTML = sorted.map((item, idx) => {
      // Migration fallback
      const tIn = item.timeIn || item.time;

      const dIn = tIn ? new Date(tIn) : null;
      const dateStr = dIn ? dIn.toLocaleDateString('id-ID') : '-';
      const timeInStr = dIn ? dIn.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '-';

      let timeOutStr = '-';
      let actionBtn = `
      <div style="display:flex; gap:4px; justify-content:center;">
        <button class="btn small" onclick="viewInventoryDetail('${item.id}')" title="Lihat Detail" style="padding:2px 6px; font-size:12px; background:#3b82f6; border-color:#3b82f6; color:white;">👁️</button>
        <button class="btn small primary" onclick="checkoutInventory('${item.id}')" title="Barang Keluar" style="padding:2px 6px; font-size:12px;">📤</button>
        <button class="btn small" onclick="editInventory('${item.id}')" title="Edit Data" style="padding:2px 6px; font-size:12px; background:#f59e0b; border-color:#f59e0b; color:white;">✏️</button>
        <button class="btn small danger" onclick="deleteInventory('${item.id}')" title="Hapus Data" style="padding:2px 6px; font-size:12px;">🗑️</button>
      </div>
    `;

      if (item.timeOut) {
        const dOut = new Date(item.timeOut);
        timeOutStr = dOut.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
        actionBtn = `
        <div style="display:flex; gap:4px; justify-content:center;">
          <button class="btn small" onclick="viewInventoryDetail('${item.id}')" title="Lihat Detail" style="padding:2px 6px; font-size:12px; background:#3b82f6; border-color:#3b82f6; color:white;">👁️</button>
          <span class="badge success" style="background:#e6fffa; color:#047857; padding:2px 6px; border-radius:12px; font-size:11px; font-weight:bold;">Selesai</span>
          <button class="btn small" onclick="editInventory('${item.id}')" title="Edit Data" style="padding:2px 6px; font-size:12px; background:#f59e0b; border-color:#f59e0b; color:white;">✏️</button>
          <button class="btn small danger" onclick="deleteInventory('${item.id}')" title="Hapus Data" style="padding:2px 6px; font-size:12px;">🗑️</button>
        </div>
      `;
      }
      // Fallback for old data with type='OUT'
      else if (item.type === 'OUT') {
        timeOutStr = timeInStr;
        actionBtn = `
        <div style="display:flex; gap:4px; justify-content:center; align-items:center;">
          <button class="btn small" onclick="viewInventoryDetail('${item.id}')" title="Lihat Detail" style="padding:2px 6px; font-size:12px; background:#3b82f6; border-color:#3b82f6; color:white;">👁️</button>
          <span class="badge" style="opacity:0.6; font-size:11px;">Legacy Log</span>
        </div>
      `;
      }

      // Render Photo Thumbnails
      let photosHtml = '<span class="muted">-</span>';
      if (item.photos && Array.isArray(item.photos) && item.photos.length > 0) {
        photosHtml = `
          <div style="display:flex; gap:4px; justify-content:center;">
            ${item.photos.map((photo, pIdx) => `
              <img src="${photo}" onclick="window.showInventoryPhotoDetail('${item.id}', ${pIdx})" 
                   style="width:32px; height:32px; object-fit:cover; border-radius:4px; cursor:pointer; border:1px solid #ddd; transition: transform 0.2s;"
                   class="inv-thumb-hover"
                   alt="Foto ${pIdx + 1}">
            `).join('')}
          </div>
        `;
      }

      return `
          <tr>
            <td data-label="No">${sorted.length - idx}</td>
            <td data-label="Tanggal">${dateStr}</td>
            <td data-label="Masuk">${timeInStr}</td>
            <td data-label="Keluar">${timeOutStr}</td>
            <td data-label="Pembawa">${item.carrier || '-'}</td>
            <td data-label="Perusahaan">${item.company || '-'}</td>
            <td data-label="Barang">${item.item || '-'}</td>
            <td data-label="Foto">${photosHtml}</td>
            <td data-label="Tujuan">${item.dest || '-'}</td>
            <td data-label="Petugas" style="font-family:cursive; opacity:0.7">${item.officer || 'Security'}</td>
            <td data-label="Aksi" style="text-align:center">${actionBtn}</td>
          </tr>
        `;
    }).join('');
  }

  // Action: Edit Inventory
  window.editInventory = function (id) {
    const item = inventoryData.find(x => x.id === id);
    if (!item) return;

    // Open Modal
    window.openInvModal();

    // Populate Fields
    const elId = document.getElementById('iId');
    const elTime = document.getElementById('iTime');
    const elType = document.getElementById('iType'); // Select
    const elCarrier = document.getElementById('iCarrier');
    const elCompany = document.getElementById('iCompany');
    const elItem = document.getElementById('iItem');
    const elDest = document.getElementById('iDest');
    const elOfficer = document.getElementById('iOfficer');

    if (elId) elId.value = item.id;

    // Restore Time (IN or OUT based on type)
    // For simplicity, we load 'timeIn' if IN, 'timeOut' if OUT (direct out)
    const tVal = item.timeIn || item.timeOut || new Date().toISOString();
    if (elTime) elTime.value = new Date(tVal).toISOString().slice(0, 16); // Local datetime-local format approx

    if (elType) elType.value = item.type;
    if (elCarrier) elCarrier.value = item.carrier || '';
    if (elCompany) elCompany.value = item.company || '';
    if (elItem) elItem.value = item.item || '';
    if (elDest) elDest.value = item.dest || '';
    if (elOfficer) elOfficer.value = item.officer || '';

    // Restore photos
    tempUploadedPhotos = [...(item.photos || [])];
    renderTempPhotosPreview();

    // Update Title
    const title = document.getElementById('invModalTitle');
    if (title) title.textContent = 'Edit Data Barang';
  }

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


  // Action: Export Inventory PDF
  window.exportInventoryPDF = async function () {
    if (!window.jspdf && typeof window.ensureJsPDF === 'function') {
      try { await window.ensureJsPDF(); } catch (e) { console.error(e); }
    }
    if (!window.jspdf) { alert('Library PDF belum dimuat.'); return; }
    const data = inventoryData; // Uses global filtered/active data if possible, or just all
    // Note: ideally we should respect the current filter. 
    // Let's re-run filter logic or assumes inventoryData is valid.
    // But wait, renderInventory uses specific filter.
    // Let's replicate strict filter logic for PDF to match visuals.

    const { start, end } = getInventoryFilterDates();
    const searchQ = document.getElementById('invSearch')?.value?.toLowerCase() || '';

    let filtered = [...inventoryData];
    if (start || end || searchQ) {
      filtered = filtered.filter(item => {
        const t = item.timeIn || item.time || item.timeOut;
        if (!t) return false;
        const d = new Date(t);
        d.setHours(0, 0, 0, 0);

        if (start) {
          const s = new Date(start); s.setHours(0, 0, 0, 0);
          if (d < s) return false;
        }
        if (end) {
          const e = new Date(end); e.setHours(0, 0, 0, 0);
          if (d > e) return false;
        }
        if (searchQ) {
          const raw = [item.carrier, item.company, item.item, item.dest, item.officer].join(' ').toLowerCase();
          if (!raw.includes(searchQ)) return false;
        }
        return true;
      });
    }

    // Sort
    filtered.sort((a, b) => new Date(b.timeIn || 0) - new Date(a.timeIn || 0));

    if (filtered.length === 0) {
      alert("Tidak ada data untuk diexport!");
      return;
    }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF('l', 'mm', 'a4'); // Landscape

    // Helper
    const fmt = (ts) => {
      if (!ts) return '-';
      return new Date(ts).toLocaleString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    };

    // Header
    doc.setFontSize(14);
    doc.text('Laporan Keluar Masuk Barang', 14, 15);
    doc.setFontSize(10);
    doc.text(`Dicetak pada: ${new Date().toLocaleString('id-ID')}`, 14, 22);

    // Table
    const rows = filtered.map((item, i) => [
      i + 1,
      fmt(item.timeIn || item.time).split(' ')[0], // Tanggal
      fmt(item.timeIn || item.time).split(' ')[1] || '-', // Jam Masuk
      item.timeOut ? fmt(item.timeOut).split(' ')[1] : '-', // Jam Keluar
      item.carrier || '-',
      item.company || '-',
      item.item || '-',
      item.dest || '-',
      item.officer || '-'
    ]);

    doc.autoTable({
      head: [['No', 'Tanggal', 'Masuk', 'Keluar', 'Pembawa', 'Perusahaan', 'Barang', 'Tujuan', 'Petugas']],
      body: rows,
      startY: 28,
      theme: 'grid',
      styles: { fontSize: 8 },
      headStyles: { fillColor: [22, 163, 74] } // Green header
    });

    doc.save(`Laporan_Logistik_${new Date().toISOString().slice(0, 10)}.pdf`);
  };

  // ... (PDF logic remains) ...

  // Bind Buttons
  (() => {
    // ...
    const dStart = document.getElementById('invDateStart');
    const dEnd = document.getElementById('invDateEnd');
    const invSearch = document.getElementById('invSearch'); // NEW
    const btnPDF = document.getElementById('btnExportInvPDF');

    // EXPLICITLY DECLARE INVENTORY MODAL ELEMENTS
    const btnOpenInv = document.getElementById('btnOpenInv');
    const invModal = document.getElementById('invModal');
    const btnBackInv = document.getElementById('btnBackInv');
    const btnSaveInv = document.getElementById('btnSaveInv');

    if (dStart) dStart.addEventListener('change', renderInventory);
    if (dEnd) dEnd.addEventListener('change', renderInventory);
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

        // 4. Pull
        const { data: invs } = await window.sb.from('inventory').select('*');
        if (invs) {
          const serverMap = new Map(invs.map(x => [x.id, x]));
          const localMap = new Map(inventoryData.map(x => [x.id, x]));
          invs.forEach(x => {
            if (x.item === 'CONNECTION_TEST') return; // Skip test item if stuck
            localMap.set(x.id, {
              id: x.id, carrier: x.carrier, company: x.company, item: x.item,
              dest: x.dest, officer: x.officer, type: x.type, timeIn: x.time_in, timeOut: x.time_out,
              photos: x.photos || []
            });
          });
          inventoryData = Array.from(localMap.values()).sort((a, b) => new Date(b.timeIn || 0) - new Date(a.timeIn || 0));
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

            // Update Time logic
            if (type === 'IN') {
              rec.timeIn = timeVal;
              // Keep timeOut if exists (don't erase checkout time if only editing name)
            } else {
              rec.timeIn = null;
              rec.timeOut = timeVal;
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
            rec.timeIn = timeVal;
            rec.timeOut = null;
          } else {
            rec.timeIn = null;
            rec.timeOut = timeVal;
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

  // === NEW: Mobile Dashboard Renderer (Gen 2 UI) ===
  window.renderMobileDashboard = function (isRetry = false) {
    // Skip mobile dashboard rendering on desktop viewport (hidden via CSS >768px)
    if (window.innerWidth > 768) return;

    // 1. Update Active On-Site Count (Realtime Estimate)
    if (!window.attendance || window.attendance.length === 0) {
      if (!isRetry) setTimeout(() => window.renderMobileDashboard(true), 1500);
      return;
    }

    const rollingStart = Date.now() - (24 * 60 * 60 * 1000); // 24 Hours
    const activeMap = new Map();
    const attToday = attendance.filter(a => a.ts >= rollingStart);

    attToday.sort((a, b) => a.ts - b.ts).forEach(r => {
      activeMap.set(r.nid, r.status);
    });

    let activeCount = 0;
    activeMap.forEach(status => {
      if (status === 'datang' || status === 'break_in') activeCount++;
    });

    const elCount = document.getElementById('heroActiveCount_v2');
    if (elCount) {
      if (elCount.textContent !== String(activeCount)) {
        elCount.textContent = activeCount;
        elCount.classList.remove('bump');
        void elCount.offsetWidth;
        elCount.classList.add('bump');
      }
    }

    // Sync to small stat card
    const elCount2 = document.getElementById('mobStatActive');
    if (elCount2) elCount2.textContent = activeCount;

    // 2. Update Greeting
    const elGreet = document.getElementById('mobUserGreetName');
    if (elGreet) {
      try {
        const sess = JSON.parse(localStorage.getItem('SA_SESSION') || '{}');
        let name = sess.user?.name || sess.username || 'Petugas';
        if (name.length > 15) name = name.split(' ')[0];
        elGreet.textContent = name.replace(/\b\w/g, c => c.toUpperCase());
      } catch (e) { elGreet.textContent = 'Petugas'; }
    }

    // 3. Daily Stats (Chart & Counts)
    const lbLate = document.getElementById('mobStatLate_v2');
    const lbOntime = document.getElementById('mobStatOntime_v2');
    const lbPct = document.getElementById('mobChartPercent_v2');
    const lbTot = document.getElementById('mobChartTotal_v2');
    const cvs = document.getElementById('mobDailyChart_v2');

    if (lbLate && lbOntime && cvs) {
      const sod = new Date(); sod.setHours(0, 0, 0, 0);
      const todayRecs = attendance.filter(a => a.ts >= sod.getTime() && a.status === 'datang');

      let cntLate = 0;
      let cntOntime = 0;
      const unique = new Set();

      todayRecs.sort((a, b) => b.ts - a.ts);
      todayRecs.forEach(r => {
        if (!unique.has(r.nid)) {
          unique.add(r.nid);
          if (r.late) cntLate++; else cntOntime++;
        }
      });

      const total = cntLate + cntOntime;
      const rate = total ? Math.round((cntOntime / total) * 100) : 0;

      lbLate.textContent = cntLate;
      lbOntime.textContent = cntOntime;
      if (lbPct) lbPct.textContent = rate + '%';
      if (lbTot) lbTot.textContent = total;

      // Update Chart in-place (avoid destroy/recreate flicker & overhead)
      if (window.Chart) {
        const existingChart = Chart.getChart(cvs) || window.mobChartInstance;
        if (existingChart && existingChart.canvas === cvs) {
          existingChart.data.datasets[0].data = [cntOntime, cntLate];
          existingChart.update('none');
          window.mobChartInstance = existingChart;
        } else {
          if (existingChart) { try { existingChart.destroy(); } catch (e) { } }
          window.mobChartInstance = new Chart(cvs, {
            type: 'doughnut',
            data: {
              labels: ['Hadir (Ontime)', 'Terlambat'],
              datasets: [{
                data: [cntOntime, cntLate],
                backgroundColor: ['#22c55e', '#ef4444'],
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
