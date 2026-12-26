// Utility Functions Extracted from app.js
window.$ = (s, r = document) => r.querySelector(s);
window.$$ = (s, r = document) => [...r.querySelectorAll(s)];
window.now = () => new Date();
window.pad = n => String(n).padStart(2, '0');
window.fmtTs = ts => { const d = new Date(ts); return `${d.getFullYear()}-${window.pad(d.getMonth() + 1)}-${window.pad(d.getDate())} ${window.pad(d.getHours())}:${window.pad(d.getMinutes())}:${window.pad(d.getSeconds())}`; }
window.todayISO = () => { const d = window.now(); return `${d.getFullYear()}-${window.pad(d.getMonth() + 1)}-${window.pad(d.getDate())}`; }
window.capStatus = s => { if (s === 'datang') return 'Masuk'; if (s === 'break_out') return 'Izin'; if (s === 'break_in') return 'Kembali'; if (s === 'alpha') return 'Tanpa Ket.'; return 'Keluar'; };
window.load = (k, f) => { try { return JSON.parse(localStorage.getItem(k)) ?? f; } catch { return f; } };
window.save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
window.loadEdu = () => { try { return JSON.parse(localStorage.getItem('SA_EDUCATION') || '[]'); } catch { return []; } };
window.saveEdu = (arr) => localStorage.setItem('SA_EDUCATION', JSON.stringify(arr));
window.esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
window.toast = function(m) { const t = document.createElement('div'); t.textContent = m; t.style.position = 'fixed'; t.style.right = '18px'; t.style.bottom = '18px'; t.style.background = 'rgba(12,18,32,.95)'; t.style.border = '1px solid #1f2636'; t.style.padding = '10px 14px'; t.style.borderRadius = '12px'; t.style.color = '#e8edf3'; t.style.zIndex = 999999; document.body.appendChild(t); setTimeout(() => t.remove(), 2200); }

// On-demand CDN script loader (keeps initial page load lightweight)
window._loadedScripts = window._loadedScripts || {};
window.loadScriptOnce = function (src) {
  if (window._loadedScripts[src]) return window._loadedScripts[src];
  window._loadedScripts[src] = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing && existing.dataset.loaded === '1') { resolve(); return; }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => { s.dataset.loaded = '1'; resolve(); };
    s.onerror = () => { delete window._loadedScripts[src]; reject(new Error('Gagal memuat library: ' + src)); };
    document.head.appendChild(s);
  });
  return window._loadedScripts[src];
};

window.ensureXLSX = async function () {
  if (typeof window.XLSX !== 'undefined') return window.XLSX;
  await window.loadScriptOnce('https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js');
  return window.XLSX;
};

window.ensureJsPDF = async function () {
  if (!window.jspdf) {
    await window.loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
  }
  const hasAutoTable = window.jspdf && window.jspdf.jsPDF && window.jspdf.jsPDF.API && window.jspdf.jsPDF.API.autoTable;
  if (!hasAutoTable) {
    await window.loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.5.31/jspdf.plugin.autotable.min.js');
  }
  return window.jspdf;
};

window.ensureQRCode = async function () {
  if (typeof window.QRCode !== 'undefined') return window.QRCode;
  await window.loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js');
  return window.QRCode;
};

window.ensureHtml5Qrcode = async function () {
  if (typeof window.Html5Qrcode !== 'undefined') return window.Html5Qrcode;
  await window.loadScriptOnce('https://unpkg.com/html5-qrcode');
  return window.Html5Qrcode;
};
