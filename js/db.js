/* ============================================================================
   DB.JS  –  Online-Only Mode
   Semua operasi langsung ke Supabase. Tidak ada cache lokal atau antrian offline.
   Jika tidak ada koneksi internet, operasi akan gagal dan tampilkan pesan error.
   ========================================================================== */

let sb = null;

// Bersihkan antrian offline lama yang mungkin tersisa dari versi sebelumnya
localStorage.removeItem('SA_OFFLINE_QUEUE');

// Notifikasi koneksi
window.addEventListener('online', () => {
    console.log('🌐 Koneksi internet tersambung.');
    window.dispatchEvent(new Event('network:online'));
    // Refresh data dari server saat kembali online
    if (window.pullAll) window.pullAll();
});

window.addEventListener('offline', () => {
    console.warn('🔌 Koneksi internet terputus.');
    window.dispatchEvent(new Event('network:offline'));
});

// === INISIALISASI SUPABASE ===
async function checkConn() {
    try {
        const { createClient } = window.supabase;
        const url = window.SA_SUPABASE_URL || window.SUPABASE_URL;
        const key = window.SA_SUPABASE_ANON || window.SUPABASE_KEY;

        if (!url || !key) {
            console.warn('Supabase creds missing in config.local.js');
            return false;
        }
        if (window.sb) {
            sb = window.sb;
        } else {
            sb = createClient(url, key, { auth: { storage: window.sessionStorage } });
            window.sb = sb;
        }

        const { error } = await (window.sb || sb).from('attendance').select('count', { count: 'exact', head: true });
        if (error) throw error;
        console.log('✅ Supabase Connected.');
        return true;
    } catch (err) {
        console.error('Supabase connection fail:', err);
        return false;
    }
}

// === HELPER: Cek koneksi dan sb ===
function requireOnline(fnName) {
    if (!navigator.onLine) {
        throw new Error(`Tidak ada koneksi internet. Fungsi "${fnName}" membutuhkan internet.`);
    }
    if (!(window.sb || sb)) {
        throw new Error(`Koneksi ke database belum siap. Coba refresh halaman.`);
    }
}

// === EMPLOYEES ===
async function pushEmployee(e) {
    try {
        requireOnline('pushEmployee');
        const { error } = await (window.sb || sb).from('employees').upsert({
            nid: e.nid, name: e.name, title: e.title, company: e.company,
            shift: e.shift, photo: e.photo, status: e.status || 'Aktif',
            updated_at: new Date().toISOString()
        }, { onConflict: 'nid' });
        if (error) throw error;
        return true;
    } catch (err) {
        console.error('pushEmployee error:', err);
        alert('Gagal menyimpan data karyawan ke server:\n' + err.message);
        return false;
    }
}

async function delEmployee(nid) {
    try {
        requireOnline('delEmployee');
        const { error } = await (window.sb || sb).from('employees').delete().eq('nid', nid);
        if (error) throw error;
    } catch (err) {
        console.error('delEmployee error:', err);
        alert('Gagal menghapus karyawan dari server:\n' + err.message);
    }
}

// === ATTENDANCE ===
async function pushAttendance(r) {
    try {
        requireOnline('pushAttendance');
        if (r.status === 'break_out' || r.status === 'break_in') {
            const { error } = await (window.sb || sb).from('breaks').insert({
                ts: r.ts, status: r.status, nid: r.nid, name: r.name,
                company: r.company, created_at: new Date(r.ts).toISOString()
            });
            if (error) throw error;
        } else {
            const { error } = await (window.sb || sb).from('attendance').insert({
                ts: r.ts, status: r.status, nid: r.nid, name: r.name,
                title: r.title, company: r.company, shift: r.shift,
                note: r.note, late: r.late, ok_shift: r.okShift,
                created_at: new Date(r.ts).toISOString()
            });
            if (error) throw error;
        }
    } catch (err) {
        console.error('pushAttendance error:', err);
        alert('Gagal menyimpan data absensi ke server:\n' + err.message);
        throw err; // Lempar kembali agar pemanggil tahu
    }
}

async function delAttendance(ts) {
    try {
        requireOnline('delAttendance');
        // Hapus dari tabel attendance
        const { data, error: err1 } = await (window.sb || sb).from('attendance').delete().eq('ts', ts).select();
        if (err1) throw err1;

        // Cek apakah data benar-benar terhapus
        if (data && data.length === 0) {
            // Mungkin ada di tabel breaks, coba hapus dari sana juga
            const { error: err2 } = await (window.sb || sb).from('breaks').delete().eq('ts', ts);
            if (err2) throw err2;
        } else {
            // Hapus juga dari breaks jika ada (breaks terkait)
            await (window.sb || sb).from('breaks').delete().eq('ts', ts);
        }

        console.log('✅ Berhasil dihapus dari server. ts:', ts);
    } catch (err) {
        console.error('delAttendance error:', err);
        alert('Gagal menghapus data dari server:\n' + err.message);
        throw err; // Lempar kembali agar UI tahu gagal
    }
}

// Update/edit data absensi
async function updateAttendance(oldTs, updatedRecord) {
    try {
        requireOnline('updateAttendance');
        const { error } = await (window.sb || sb).from('attendance').update({
            ts: updatedRecord.ts,
            status: updatedRecord.status,
            note: updatedRecord.note,
            late: updatedRecord.late,
            ok_shift: updatedRecord.okShift,
            shift: updatedRecord.shift
        }).eq('ts', oldTs);
        if (error) throw error;
        console.log('✅ Berhasil update data di server. ts:', oldTs);
    } catch (err) {
        console.error('updateAttendance error:', err);
        alert('Gagal mengubah data di server:\n' + err.message);
        throw err;
    }
}

// === NEWS ===
async function pushNews(n) {
    try {
        requireOnline('pushNews');
        const { error } = await (window.sb || sb).from('news').upsert({
            ts: n.ts, title: n.title, body: n.body, link: n.link
        }, { onConflict: 'ts' });
        if (error) throw error;
    } catch (err) {
        console.error('pushNews error:', err);
        alert('Gagal menyimpan info ke server:\n' + err.message);
    }
}

async function delNews(ts) {
    try {
        requireOnline('delNews');
        const { error } = await (window.sb || sb).from('news').delete().eq('ts', ts);
        if (error) throw error;
    } catch (err) {
        console.error('delNews error:', err);
        alert('Gagal menghapus info dari server:\n' + err.message);
    }
}

// === EDUCATION ===
async function pushEdu(e) {
    try {
        requireOnline('pushEdu');
        const { error } = await (window.sb || sb).from('education').upsert({
            id: e.id, ts: e.ts, title: e.title, body: e.body, img: e.img
        }, { onConflict: 'id' });
        if (error) throw error;
    } catch (err) {
        console.error('pushEdu error:', err);
        throw err;
    }
}

async function delEdu(id) {
    try {
        requireOnline('delEdu');
        const { error } = await (window.sb || sb).from('education').delete().eq('id', id);
        if (error) throw error;
    } catch (err) {
        console.error('delEdu error:', err);
        alert('Gagal menghapus education dari server:\n' + err.message);
    }
}

// === INVENTORY ===
async function pushInventory(inv) {
    try {
        requireOnline('pushInventory');
        const payload = {
            id: inv.id, carrier: inv.carrier, company: inv.company,
            item: inv.item, dest: inv.dest, officer: inv.officer, type: inv.type,
            time_in: inv.timeIn, time_out: inv.timeOut,
            photos: inv.photos || []
        };
        const { error } = await (window.sb || sb).from('inventory').upsert(payload, { onConflict: 'id' });
        if (error) throw error;
    } catch (err) {
        console.error('pushInventory error:', err);
        alert('Gagal menyimpan inventori ke server:\n' + err.message);
        throw err;
    }
}

async function delInventory(id) {
    try {
        requireOnline('delInventory');
        const { error } = await (window.sb || sb).from('inventory').delete().eq('id', id);
        if (error) throw error;
    } catch (err) {
        console.error('delInventory error:', err);
        alert('Gagal menghapus inventori dari server:\n' + err.message);
    }
}

// === SHIFTS & SCHEDULE ===
async function pushShifts() {
    requireOnline('pushShifts');
    const client = window.sb || sb;
    const shiftMap = window.shifts || {};
    const rows = Object.entries(shiftMap)
        .filter(([code, def]) => code && def && def.start && def.end)
        .map(([code, def]) => ({
            code: String(code).trim(),
            start_time: String(def.start).trim(),
            end_time: String(def.end).trim()
        }));

    if (rows.length > 0) {
        const { error } = await client.from('shifts').upsert(rows, { onConflict: 'code' });
        if (error) {
            console.error('pushShifts (shifts table) error:', error);
            throw error;
        }
    }

    // Best-effort legacy backup to settings table (non-fatal if table/RLS differs)
    try {
        await client.from('settings').upsert({ key: 'shifts', value: shiftMap }, { onConflict: 'key' });
    } catch (e) {
        console.warn('Legacy settings shift backup skipped:', e?.message || e);
    }
}

async function pushSched(monthId) {
    try {
        requireOnline('pushSched');
        if (!monthId) return;
        const { error } = await (window.sb || sb).from('shift_monthly').upsert(
            { month: monthId, data: (window.sched && window.sched[monthId]) ? window.sched[monthId] : {} },
            { onConflict: 'month' }
        );
        if (error) throw error;
    } catch (err) {
        console.error('pushSched error:', err);
        throw err;
    }
}

// === PAGINATED QUERY HELPER (BYPASSES SUPABASE 1,000-ROW LIMIT) ===
async function fetchAllTablePages(client, table, selectCols, buildQuery) {
    const PAGE = 1000;
    let all = [];
    let from = 0;
    while (true) {
        let q = client.from(table).select(selectCols || '*');
        if (typeof buildQuery === 'function') q = buildQuery(q);
        const { data, error } = await q.range(from, from + PAGE - 1);
        if (error) throw error;
        if (!data || data.length === 0) break;
        all = all.concat(data);
        if (data.length < PAGE) break;
        from += PAGE;
        if (from >= 25000) break; // safety guard
    }
    return all;
}
window.fetchAllTablePages = fetchAllTablePages;

function parseDbTs(v) {
    if (typeof v === 'number') return v;
    if (typeof v === 'string') {
        if (/^\d+$/.test(v)) return parseInt(v, 10);
        if (v.includes('T') && !v.endsWith('Z') && !v.includes('+')) return new Date(v + 'Z').getTime();
        const parsed = new Date(v).getTime();
        return isNaN(parsed) ? Date.now() : parsed;
    }
    return Date.now();
}

function getLocalMonthKey(dt) {
    const d = dt instanceof Date ? dt : new Date(dt);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// === PULL ALL (Server sebagai sumber kebenaran — Parallel + Paginated untuk akurasi 100%) ===
async function pullAll() {
    const client = window.sb || sb;
    if (!client) return;

    const now = new Date();
    const since = Date.now() - (3 * 24 * 3600 * 1000);
    const curMonth = typeof monthKey !== 'undefined' ? monthKey(now) : getLocalMonthKey(now);
    const prevDay = new Date(now.getTime() - 24 * 3600 * 1000);
    const prevMonth = typeof monthKey !== 'undefined' ? monthKey(prevDay) : getLocalMonthKey(prevDay);
    const monthsNeeded = prevMonth !== curMonth ? [curMonth, prevMonth] : [curMonth];

    // Tarik seluruh tabel secara paralel dengan paginasi penuh (bebas limit 1.000 baris)
    const [emps, atts, brks, newsRes, eduRes, invs, shRes, scRes] = await Promise.all([
        fetchAllTablePages(client, 'employees', 'nid, name, title, company, shift, photo, status', q => q.order('nid', { ascending: true })).catch(e => { console.error('pullAll employees:', e); return null; }),
        fetchAllTablePages(client, 'attendance', '*', q => q.gte('ts', since).order('ts', { ascending: true })).catch(e => { console.error('pullAll attendance:', e); return null; }),
        fetchAllTablePages(client, 'breaks', '*', q => q.gte('ts', since).order('ts', { ascending: true })).catch(e => { console.error('pullAll breaks:', e); return null; }),
        client.from('news').select('*').order('ts', { ascending: false }),
        client.from('education').select('*').order('ts', { ascending: false }),
        fetchAllTablePages(client, 'inventory', '*', q => q.order('time_in', { ascending: false })).catch(e => { console.error('pullAll inventory:', e); return null; }),
        client.from('shifts').select('*'),
        client.from('shift_monthly').select('*').in('month', monthsNeeded)
    ]);

    // Employees
    if (Array.isArray(emps) && emps.length > 0) {
        window.employees = emps.map(x => ({
            nid: x.nid, name: x.name, title: x.title, company: x.company,
            shift: x.shift, photo: x.photo || '', status: x.status || 'Aktif'
        }));
        localStorage.setItem('SA_EMPLOYEES', JSON.stringify(window.employees));
    } else if (Array.isArray(emps) && emps.length === 0) {
        console.warn('pullAll: Data karyawan dari server kosong atau terfilter RLS.');
        const localEmps = JSON.parse(localStorage.getItem('SA_EMPLOYEES') || '[]');
        if (localEmps.length === 0) {
            window.employees = [];
            localStorage.setItem('SA_EMPLOYEES', JSON.stringify([]));
        }
    }

    // Attendance & Breaks (3 hari terakhir penuh) - SERVER adalah sumber kebenaran
    if (atts || brks) {
        const oldLocal = (window.attendance || []).filter(a => Number(a.ts) < since);

        const newAtts = (atts || []).map(x => ({
            ts: parseDbTs(x.ts), status: x.status, nid: x.nid, name: x.name,
            title: x.title, company: x.company, shift: x.shift,
            note: x.note, late: x.late, okShift: x.ok_shift
        }));

        const newBreaks = (brks || []).map(x => ({
            ts: parseDbTs(x.ts), status: x.status, nid: x.nid, name: x.name,
            title: '', company: x.company, shift: '',
            note: (x.status === 'break_out' ? 'Izin Keluar / Istirahat' : 'Kembali Masuk'),
            late: false, okShift: true
        }));

        const serverKeySet = new Set([...newAtts, ...newBreaks].map(r => `${r.nid}_${r.ts}`));
        const filteredOld = oldLocal.filter(r => !serverKeySet.has(`${r.nid}_${r.ts}`));
        window.attendance = [...filteredOld, ...newAtts, ...newBreaks].sort((a, b) => a.ts - b.ts);
        localStorage.setItem('SA_ATTENDANCE', JSON.stringify(window.attendance));
    }

    // News - server sebagai sumber kebenaran
    const nws = newsRes?.data;
    if (nws) {
        window.news = nws.map(x => ({ ts: parseDbTs(x.ts), title: x.title, body: x.body, link: x.link }))
                        .sort((a, b) => b.ts - a.ts);
        localStorage.setItem('SA_NEWS', JSON.stringify(window.news));
    }

    // Education - server sebagai sumber kebenaran
    const edus = eduRes?.data;
    if (edus) {
        const eduList = edus.map(x => ({ id: x.id, ts: parseDbTs(x.ts), title: x.title, body: x.body, img: x.img }))
                            .sort((a, b) => b.ts - a.ts);
        window.eduData = eduList;
        localStorage.setItem('SA_EDUCATION', JSON.stringify(eduList));
    }

    // Inventory - server sebagai sumber kebenaran
    if (Array.isArray(invs)) {
        window.inventoryData = invs.map(x => ({
            id: x.id, carrier: x.carrier, company: x.company, item: x.item,
            dest: x.dest, officer: x.officer, type: x.type,
            timeIn: x.time_in, timeOut: x.time_out,
            photos: x.photos || []
        })).sort((a, b) => new Date(b.timeIn || 0) - new Date(a.timeIn || 0));
        localStorage.setItem('SA_INVENTORY', JSON.stringify(window.inventoryData));
    }

    // Shifts - Fetch from dedicated table
    const shRows = shRes?.data;
    const shErr = shRes?.error;
    if (shErr) {
        console.error('Error fetching shifts:', shErr);
    } else if (shRows && shRows.length > 0) {
        const localSh = JSON.parse(localStorage.getItem('SA_SHIFTS')) || {
            P: { start: '07:30', end: '15:30' },
            S: { start: '15:30', end: '23:30' },
            M: { start: '23:30', end: '07:30' },
            DAYTIME: { start: '07:30', end: '16:00' }
        };
        const newShifts = { ...localSh };
        const DB_KEY_MIGRATE = { A: 'P', B: 'S', C: 'M', D: 'P' };
        shRows.forEach(row => {
            const migratedKey = DB_KEY_MIGRATE[row.code] || row.code;
            newShifts[migratedKey] = { start: row.start_time, end: row.end_time };
        });
        ['A', 'B', 'C', 'D'].forEach(k => delete newShifts[k]);
        window.shifts = newShifts;
        localStorage.setItem('SA_SHIFTS', JSON.stringify(window.shifts));
    }

    // Schedule (bulan berjalan + bulan sebelumnya saat tanggal 1 untuk kontinuitas Shift Malam)
    const scRows = scRes?.data;
    if (Array.isArray(scRows) && scRows.length > 0) {
        window.sched = window.sched || {};
        scRows.forEach(sc => {
            if (sc && sc.month && sc.data) window.sched[sc.month] = sc.data;
        });
        localStorage.setItem('SA_SHIFT_MONTHLY', JSON.stringify(window.sched));
    }

    // Dispatch event agar UI di-refresh
    window.dispatchEvent(new Event('data:synced'));
}

// === REALTIME SUBSCRIPTION (SELURUH TABEL UTAMA) ===
let rtSubscription = null;

function subscribeToRealtime() {
    const client = sb || window.sb;
    if (!client || rtSubscription) return;

    console.log('📡 Memulai Realtime Subscription (Full Sync)...');

    rtSubscription = client.channel('public-db-changes')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance' },
            (payload) => handleRealtimeEvent(payload, 'attendance'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'breaks' },
            (payload) => handleRealtimeEvent(payload, 'breaks'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory' },
            (payload) => handleRealtimeEvent(payload, 'inventory'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'employees' },
            (payload) => handleRealtimeEvent(payload, 'employees'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'news' },
            (payload) => handleRealtimeEvent(payload, 'news'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'education' },
            (payload) => handleRealtimeEvent(payload, 'education'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'shifts' },
            (payload) => handleRealtimeEvent(payload, 'shifts'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'shift_monthly' },
            (payload) => handleRealtimeEvent(payload, 'shift_monthly'))
        .subscribe((status) => {
            console.log('Realtime Status:', status);
        });
}

function handleRealtimeEvent(payload, tableName) {
    console.log(`⚡ Realtime [${payload.eventType}] on ${tableName}:`, payload);
    if (payload.eventType === 'INSERT') handleRealtimeInsert(payload.new, tableName);
    else if (payload.eventType === 'UPDATE') handleRealtimeUpdate(payload.new, tableName);
    else if (payload.eventType === 'DELETE') handleRealtimeDelete(payload.old, tableName);
}

function normalizeRecord(row, tableName) {
    if (!row) return null;
    if (tableName === 'attendance') {
        return {
            ts: parseDbTs(row.ts), status: row.status, nid: row.nid, name: row.name,
            title: row.title, company: row.company, shift: row.shift,
            note: row.note, late: row.late, okShift: row.ok_shift
        };
    } else if (tableName === 'breaks') {
        return {
            ts: parseDbTs(row.ts), status: row.status, nid: row.nid, name: row.name,
            title: '', company: row.company, shift: '',
            note: (row.status === 'break_out' ? 'Izin Keluar / Istirahat' : 'Kembali Masuk'),
            late: false, okShift: true
        };
    } else if (tableName === 'inventory') {
        return {
            id: row.id, carrier: row.carrier, company: row.company, item: row.item,
            dest: row.dest, officer: row.officer, type: row.type,
            timeIn: row.time_in, timeOut: row.time_out,
            photos: row.photos || []
        };
    } else if (tableName === 'employees') {
        return {
            nid: row.nid, name: row.name, title: row.title, company: row.company,
            shift: row.shift, photo: row.photo || '', status: row.status || 'Aktif'
        };
    } else if (tableName === 'news') {
        return { ts: parseDbTs(row.ts), title: row.title, body: row.body, link: row.link };
    } else if (tableName === 'education') {
        return { id: row.id, ts: parseDbTs(row.ts), title: row.title, body: row.body, img: row.img };
    }
    return null;
}

function handleRealtimeInsert(newRow, tableName) {
    if (!newRow) return;

    if (tableName === 'employees') {
        if (!Array.isArray(window.employees)) window.employees = [];
        const rec = normalizeRecord(newRow, 'employees');
        if (!rec || !rec.nid) return;
        const idx = window.employees.findIndex(e => String(e.nid) === String(rec.nid));
        if (idx !== -1) window.employees[idx] = rec;
        else window.employees.push(rec);
        localStorage.setItem('SA_EMPLOYEES', JSON.stringify(window.employees));
        window.dispatchEvent(new Event('data:synced'));
        return;
    }

    if (tableName === 'news') {
        if (!Array.isArray(window.news)) window.news = [];
        const rec = normalizeRecord(newRow, 'news');
        if (!rec) return;
        const idx = window.news.findIndex(n => Number(n.ts) === Number(rec.ts));
        if (idx !== -1) window.news[idx] = rec;
        else window.news.push(rec);
        window.news.sort((a, b) => Number(b.ts) - Number(a.ts));
        localStorage.setItem('SA_NEWS', JSON.stringify(window.news));
        window.dispatchEvent(new Event('data:synced'));
        return;
    }

    if (tableName === 'education') {
        if (!Array.isArray(window.eduData)) window.eduData = [];
        const rec = normalizeRecord(newRow, 'education');
        if (!rec) return;
        const idx = window.eduData.findIndex(e => String(e.id) === String(rec.id));
        if (idx !== -1) window.eduData[idx] = rec;
        else window.eduData.push(rec);
        window.eduData.sort((a, b) => Number(b.ts) - Number(a.ts));
        localStorage.setItem('SA_EDUCATION', JSON.stringify(window.eduData));
        window.dispatchEvent(new Event('data:synced'));
        return;
    }

    if (tableName === 'shifts') {
        if (!newRow.code) return;
        const DB_KEY_MIGRATE = { A: 'P', B: 'S', C: 'M', D: 'P' };
        const key = DB_KEY_MIGRATE[newRow.code] || newRow.code;
        window.shifts = window.shifts || {};
        window.shifts[key] = { start: newRow.start_time, end: newRow.end_time };
        localStorage.setItem('SA_SHIFTS', JSON.stringify(window.shifts));
        window.dispatchEvent(new Event('data:synced'));
        return;
    }

    if (tableName === 'shift_monthly') {
        if (!newRow.month || !newRow.data) return;
        window.sched = window.sched || {};
        window.sched[newRow.month] = newRow.data;
        localStorage.setItem('SA_SHIFT_MONTHLY', JSON.stringify(window.sched));
        window.dispatchEvent(new Event('data:synced'));
        return;
    }

    if (tableName === 'inventory') {
        if (!window.inventoryData) window.inventoryData = [];
        const rec = normalizeRecord(newRow, tableName);
        if (!rec) return;
        const idx = window.inventoryData.findIndex(a => a.id === rec.id);
        if (idx !== -1) window.inventoryData[idx] = rec;
        else window.inventoryData.push(rec);
        window.inventoryData.sort((a, b) => new Date(b.timeIn || 0) - new Date(a.timeIn || 0));
        localStorage.setItem('SA_INVENTORY', JSON.stringify(window.inventoryData));
        window.dispatchEvent(new Event('data:synced'));
        return;
    }

    if (!window.attendance) return;
    const rec = normalizeRecord(newRow, tableName);
    if (!rec) return;
    const exists = window.attendance.some(a => a.nid === rec.nid && Math.abs(a.ts - rec.ts) < 2000);
    if (exists) return;
    window.attendance.push(rec);
    window.attendance.sort((a, b) => a.ts - b.ts);
    localStorage.setItem('SA_ATTENDANCE', JSON.stringify(window.attendance));
    window.dispatchEvent(new Event('data:synced'));
    if (window.triggerMobileUpdate) window.triggerMobileUpdate(rec);
}

function handleRealtimeUpdate(newRow, tableName) {
    if (!newRow) return;
    if (['employees', 'news', 'education', 'shifts', 'shift_monthly', 'inventory'].includes(tableName)) {
        handleRealtimeInsert(newRow, tableName);
        return;
    }

    if (!window.attendance) return;
    const rec = normalizeRecord(newRow, tableName);
    if (!rec) return;
    const index = window.attendance.findIndex(a => a.ts === rec.ts);
    if (index !== -1) {
        window.attendance[index] = rec;
        window.attendance.sort((a, b) => a.ts - b.ts);
        localStorage.setItem('SA_ATTENDANCE', JSON.stringify(window.attendance));
        window.dispatchEvent(new Event('data:synced'));
    } else {
        handleRealtimeInsert(newRow, tableName);
    }
}

function handleRealtimeDelete(oldRow, tableName) {
    if (!oldRow) return;

    if (tableName === 'employees') {
        if (!Array.isArray(window.employees) || !oldRow.nid) return;
        const idx = window.employees.findIndex(e => String(e.nid) === String(oldRow.nid));
        if (idx !== -1) {
            window.employees.splice(idx, 1);
            localStorage.setItem('SA_EMPLOYEES', JSON.stringify(window.employees));
            window.dispatchEvent(new Event('data:synced'));
        }
        return;
    }

    if (tableName === 'news') {
        if (!Array.isArray(window.news)) return;
        const t = parseDbTs(oldRow.ts);
        const idx = window.news.findIndex(n => Number(n.ts) === t);
        if (idx !== -1) {
            window.news.splice(idx, 1);
            localStorage.setItem('SA_NEWS', JSON.stringify(window.news));
            window.dispatchEvent(new Event('data:synced'));
        }
        return;
    }

    if (tableName === 'education') {
        if (!Array.isArray(window.eduData) || !oldRow.id) return;
        const idx = window.eduData.findIndex(e => String(e.id) === String(oldRow.id));
        if (idx !== -1) {
            window.eduData.splice(idx, 1);
            localStorage.setItem('SA_EDUCATION', JSON.stringify(window.eduData));
            window.dispatchEvent(new Event('data:synced'));
        }
        return;
    }

    if (tableName === 'inventory') {
        if (!window.inventoryData) return;
        const index = window.inventoryData.findIndex(a => a.id === oldRow.id);
        if (index !== -1) {
            window.inventoryData.splice(index, 1);
            localStorage.setItem('SA_INVENTORY', JSON.stringify(window.inventoryData));
            window.dispatchEvent(new Event('data:synced'));
        }
        return;
    }

    if (!window.attendance) return;
    const targetTs = parseDbTs(oldRow.ts);
    if (!targetTs) return;
    const index = window.attendance.findIndex(a => Math.abs(a.ts - targetTs) < 100);
    if (index !== -1) {
        window.attendance.splice(index, 1);
        localStorage.setItem('SA_ATTENDANCE', JSON.stringify(window.attendance));
        window.dispatchEvent(new Event('data:synced'));
    }
}

// === GLOBAL EXPORT ===
if (!window.sb && sb) window.sb = sb;
window.checkConn = checkConn;
window.pushEmployee = pushEmployee;
window.delEmployee = delEmployee;
window.pushAttendance = pushAttendance;
window.delAttendance = delAttendance;
window.updateAttendance = updateAttendance;
window.pushNews = pushNews;
window.delNews = delNews;
window.pushEdu = pushEdu;
window.delEdu = delEdu;
window.pushInventory = pushInventory;
window.delInventory = delInventory;
window.pushShifts = pushShifts;
window.pushSched = pushSched;
window.pullAll = pullAll;
window.subscribeToRealtime = subscribeToRealtime;
