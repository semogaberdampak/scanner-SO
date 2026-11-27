/**
 * System Scan & Stock - Backend API (Google Apps Script)
 *
 * Dipasang sebagai Web App:
 *   Execute as : Me
 *   Who has access : Anyone
 *
 * Script ini HARUS dibuat dari dalam Google Spreadsheet (Extensions > Apps Script)
 * karena memakai SpreadsheetApp.getActiveSpreadsheet().
 *
 * Frontend (Netlify) memanggil dengan POST, Content-Type: text/plain
 * (supaya tidak memicu preflight CORS, yang tidak didukung Apps Script).
 */

// ===== PENGATURAN =====
// Default PIN values (fallback if Script Properties not set).
// Disarankan: isi Script Properties APP_PIN, APP_PIN_ADMIN, APP_PIN_VERIFIKATOR agar PIN tidak ada di kode.
var PIN_DEFAULT = '';
var PIN_ADMIN_DEFAULT = '';
var PIN_VERIFIKATOR_DEFAULT = '';
var SESSION_SECONDS = 6 * 60 * 60;   // 6 jam (batas maksimum CacheService)
var CABANG_VALID = ['kranggan', 'katedral', 'santamaria', 'athanasius', 'antonius', 'paulus'];
var ROLE_VALID = ['KASIR', 'VERIFIKATOR'];

// Format sheet tiap cabang: SATU BARIS PER PRODUK (kolom A-G) + kolom H "keterangan" (jejak audit)
var HEADER = ['kode_produk', 'nama_produk', 'harga', 'input_kasir', 'timestamp_kasir', 'input_verifikator', 'timestamp_verifikator', 'keterangan', 'kategori'];
var HEADER_KET = 'keterangan';
var HEADER_KAT = 'kategori';
var COL_KASIR = 4;        // D (timestamp di E)
var COL_VERIFIKATOR = 6;  // F (timestamp di G)
var COL_KET = 8;          // H
var COL_KAT = 9;          // I
var FORMAT_WAKTU = 'dd/MM/yyyy HH:mm:ss';
var WARNA_AWAL = '#FCE4D6';   // baris input awal yang selisih (oranye muda)
var WARNA_REKON = '#E2EFDA';  // baris rekonsiliasi (hijau muda)
var NOTIF_CACHE_DETIK = 60;
var SHEET_UJI = 'tes_input';        // sheet khusus uji coba admin (semua fitur, tanpa jadwal)
var TZ_AKSES = 'Asia/Jakarta';     // "hari ini" untuk jadwal input mengikuti WIB
var MAKS_TANGGAL = 400;            // batas jumlah tanggal per cabang
var SHEET_CENTANG = 'snd_centang';  // tanda centang Input SnD, disimpan per cabang agar tidak hilang antar hari/perangkat
var HEADER_CENTANG = ['cabang', 'kode_produk', 'waktu', 'oleh'];
var MAKS_CENTANG_SEKALI = 200;     // batas kode per permintaan simpan

// true = judul sudah ada; false = sheet kosong (judul akan dibuat); lempar error jika isinya format lain
function cekFormatSheet_(sheet) {
  if (sheet.getLastRow() === 0) return false;
  var a1 = String(sheet.getRange(1, 1).getValue()).trim().toLowerCase();
  if (a1 === HEADER[0]) return true;
  throw new Error('Format sheet "' + sheet.getName() + '" tidak sesuai. Baris 1 harus berisi judul: ' +
                  HEADER.join(', ') + '. Kosongkan data uji lama di sheet itu lalu coba lagi.');
}

// Ambil sheet cabang; buat judul jika kosong; pastikan kolom H "keterangan" ada.
// Pemeriksaan judul di-cache sebentar: dulu setiap simpan menambah 3-4 panggilan Spreadsheet.
function siapkanSheet_(ss, nama) {
  var sheet = ss.getSheetByName(nama);
  if (!sheet) {
    sheet = ss.insertSheet(nama);
    sheet.appendRow(HEADER);
    return sheet;
  }
  var cache = CacheService.getScriptCache();
  var kunci = 'siap|' + nama;
  if (cache.get(kunci)) return sheet;
  if (!cekFormatSheet_(sheet)) {
    sheet.appendRow(HEADER);
  } else {
    // Pastikan kolom H keterangan dan kolom I kategori ada
    var h = String(sheet.getRange(1, COL_KET).getValue()).trim();
    if (!h) sheet.getRange(1, COL_KET).setValue(HEADER_KET);
    var kat = String(sheet.getRange(1, COL_KAT).getValue()).trim();
    if (!kat) sheet.getRange(1, COL_KAT).setValue(HEADER_KAT);
  }
  try { cache.put(kunci, '1', 6 * 60 * 60); } catch (e) {}
  return sheet;
}

// Baris "aktif" sebuah produk = baris TERAKHIR yang memuat kode itu (baris di atasnya = riwayat)
function barisAktif_(sheet, kode) {
  var hits = sheet.getRange('A:A').createTextFinder(kode).matchEntireCell(true).findAll();
  var last = 0;
  for (var i = 0; i < hits.length; i++) {
    var r = hits[i].getRow();
    if (r > 1 && r > last) last = r;
  }
  return last;
}

function waktu_(v) {
  if (v instanceof Date) return v.getTime();
  if (v === '' || v === null || v === undefined) return 0;
  var t = new Date(v).getTime();
  return isNaN(t) ? 0 : t;
}

// ===== JADWAL INPUT PER CABANG (Time-Based Access Control) =====
// Disimpan di Script Properties: "jadwal|cabang" -> { d:["yyyy-MM-dd",...], oleh, t }
// Aturan: cabang HANYA boleh input (simpan & rekonsiliasi) pada tanggal yang tercantum. Tanpa tanggal = ditutup.
function hariIni_() { return Utilities.formatDate(new Date(), TZ_AKSES, 'yyyy-MM-dd'); }
function tglIndo_(s) { var p = String(s).split('-'); return p[2] + '/' + p[1] + '/' + p[0]; }

function tanggalValid_(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  var p = s.split('-'), y = Number(p[0]), m = Number(p[1]), d = Number(p[2]);
  var dt = new Date(Date.UTC(y, m - 1, d));
  return y >= 2020 && y <= 2100 && dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function bacaJadwal_(cabang) {
  var raw = PropertiesService.getScriptProperties().getProperty('jadwal|' + cabang);
  if (!raw) return { d: [], oleh: '', t: 0 };
  try { var o = JSON.parse(raw); o.d = o.d || []; return o; } catch (e) { return { d: [], oleh: '', t: 0 }; }
}

function aksesCabang_(cabang) {
  var h = hariIni_();
  if (cabang === SHEET_UJI) return { terbuka: true, uji: true, hari_ini: h, jadwal: [] };
  var j = bacaJadwal_(cabang);
  return { terbuka: j.d.indexOf(h) >= 0, uji: false, hari_ini: h, jadwal: j.d };
}

// null = boleh; selain itu = objek error siap dikirim
function wajibTerbuka_(user) {
  var a = aksesCabang_(user.cabang);
  if (a.terbuka) return null;
  var berikut = a.jadwal.filter(function (x) { return x > a.hari_ini; })[0];
  return { ok: false, code: 'TUTUP',
    error: 'Input cabang ' + user.cabang.toUpperCase() + ' ditutup hari ini (' + tglIndo_(a.hari_ini) + '). ' +
           (berikut ? 'Jadwal input berikutnya: ' + tglIndo_(berikut) + '.' : 'Belum ada jadwal input. Hubungi admin.') };
}

// Admin tidak menyentuh data cabang: semua operasinya diarahkan ke sheet tes_input.
// Dengan "peran_uji" admin dapat berperan sebagai KASIR atau VERIFIKATOR (untuk menguji alur dua pihak).
function efektif_(sesi, b) {
  if (sesi.role !== 'ADMIN') return sesi;
  var peran = String((b && b.peran_uji) || '').toUpperCase();
  if (ROLE_VALID.indexOf(peran) >= 0) return { username: 'admin_' + peran.toLowerCase(), role: peran, cabang: SHEET_UJI, uji: true };
  return { username: 'admin', role: 'ADMIN', cabang: SHEET_UJI, uji: true };
}

function jadwalGet_(sesi) {
  if (sesi.role !== 'ADMIN') return { ok: false, error: 'Hanya admin yang dapat mengatur jadwal.' };
  var out = {};
  CABANG_VALID.forEach(function (c) { var j = bacaJadwal_(c); out[c] = { tanggal: j.d, oleh: j.oleh, t: j.t }; });
  return { ok: true, jadwal: out, hari_ini: hariIni_(), cabang: CABANG_VALID };
}

function jadwalSet_(sesi, b) {
  if (sesi.role !== 'ADMIN') return { ok: false, error: 'Hanya admin yang dapat mengatur jadwal.' };
  var masuk = b.jadwal;
  if (!masuk || typeof masuk !== 'object') return { ok: false, error: 'Data jadwal tidak valid.' };

  var baru = {};
  var cabangList = Object.keys(masuk);
  for (var i = 0; i < cabangList.length; i++) {
    var c = cabangList[i], arr = masuk[c];
    if (CABANG_VALID.indexOf(c) < 0) return { ok: false, error: 'Cabang tidak valid: ' + c };
    if (!Array.isArray(arr)) return { ok: false, error: 'Daftar tanggal ' + c + ' tidak valid.' };
    if (arr.length > MAKS_TANGGAL) return { ok: false, error: 'Maksimal ' + MAKS_TANGGAL + ' tanggal per cabang.' };
    var uniq = {};
    for (var k = 0; k < arr.length; k++) {
      if (!tanggalValid_(arr[k])) return { ok: false, error: 'Tanggal tidak valid pada ' + c + ': ' + arr[k] };
      uniq[arr[k]] = true;
    }
    baru[c] = Object.keys(uniq).sort();
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var props = PropertiesService.getScriptProperties();
    Object.keys(baru).forEach(function (c) {
      var lama = bacaJadwal_(c).d;
      if (JSON.stringify(lama) !== JSON.stringify(baru[c]))     // hanya cabang yang berubah yang dicatat
        props.setProperty('jadwal|' + c, JSON.stringify({ d: baru[c], oleh: sesi.username, t: new Date().getTime() }));
    });
  } finally {
    lock.releaseLock();
  }
  return jadwalGet_(sesi);
}

// ===== Pengajuan rekonsiliasi sementara (BELUM ditulis ke sheet) =====
// Disimpan di Script Properties: kunci "rk|cabang|kode" -> { KASIR:{nilai,oleh,t}, VERIFIKATOR:{...}, tidakCocok:ms }
function kunciRekon_(cabang, kode) { return 'rk|' + cabang + '|' + kode; }
function hapusRekon_(cabang, kode) { PropertiesService.getScriptProperties().deleteProperty(kunciRekon_(cabang, kode)); }
function jam_(ms) { return Utilities.formatDate(new Date(ms), Session.getScriptTimeZone(), 'dd/MM HH:mm'); }

function hapusCache_(cabang) { CacheService.getScriptCache().remove('notif_' + cabang); }

// ===== ENTRY POINT =====
function doGet() {
  return json_({ ok: true, service: 'System Scan & Stock API' });
}

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    switch (body.action) {
      case 'login':  return json_(login_(body));
      case 'master': return json_(master_(efektif_(requireSession_(body), body)));
      case 'master_versi': return json_(versiMaster_(requireSession_(body)));
      case 'simpan': return json_(simpan_(efektif_(requireSession_(body), body), body));
      case 'rekap':  return json_(rekap_(efektif_(requireSession_(body), body), body));
      case 'notif':  return json_(notif_(efektif_(requireSession_(body), body)));
      case 'snd':    return json_(snd_(efektif_(requireSession_(body), body), body));
      case 'rekonsiliasi': return json_(rekonsiliasi_(efektif_(requireSession_(body), body), body));
      case 'jadwal_get': return json_(jadwalGet_(requireSession_(body)));
      case 'jadwal_set': return json_(jadwalSet_(requireSession_(body), body));
      case 'toggle_verif_get': return json_(toggleVerifGet_(requireSession_(body)));
      case 'toggle_verif_set': return json_(toggleVerifSet_(requireSession_(body), body));
      case 'tambah_produk':     return json_(tambahProduk_(efektif_(requireSession_(body), body), body));
      case 'snd_centang_get':   return json_(sndCentangGet_(efektif_(requireSession_(body), body)));
      case 'snd_centang_set':   return json_(sndCentangSet_(efektif_(requireSession_(body), body), body));
      case 'snd_centang_reset': return json_(sndCentangReset_(efektif_(requireSession_(body), body)));
      case 'diagnostik_master': return json_(diagnostikMaster_(requireSession_(body), body));

      default:       return json_({ ok: false, error: 'Aksi tidak dikenal.' });
    }
  } catch (err) {
    if (err && err.code === 'AUTH') return json_({ ok: false, code: 'AUTH', error: err.message });
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ===== LOGIN & SESI =====
function login_(b) {
  var pin = String(b.pin || '').trim();
  var cabang = String(b.cabang || '').toLowerCase().trim();

  var props = PropertiesService.getScriptProperties();
  var role = String(b.role || '').toUpperCase();

  // Admin: PIN admin tersendiri
  if (cabang === 'admin') {
    var benarAdmin = String(props.getProperty('APP_PIN_ADMIN') || PIN_ADMIN_DEFAULT);
    if (!benarAdmin) return { ok: false, error: 'PIN Admin belum diatur di Script Properties (APP_PIN_ADMIN).' };
    if (pin !== benarAdmin) { Utilities.sleep(800); return { ok: false, error: 'PIN salah.' }; };
    var user = { username: 'admin', role: 'ADMIN', cabang: 'admin' };
    var token = Utilities.getUuid() + Utilities.getUuid();
    CacheService.getScriptCache().put('ses_' + token, JSON.stringify(user), SESSION_SECONDS);
    return { ok: true, token: token, user: user };
  }

  // Cabang: Kasir dan Verifikator
  if (CABANG_VALID.indexOf(cabang) < 0) return { ok: false, error: 'Cabang tidak valid.' };
  if (ROLE_VALID.indexOf(role) < 0) return { ok: false, error: 'Role tidak valid.' };

  // Blokir login Verifikator saat mode OFF
  if (role === 'VERIFIKATOR') {
    var valVerif = props.getProperty('TOGGLE_VERIFIKATOR');
    if (valVerif === '0') {
      return { ok: false, error: 'Login Verifikator sementara dinonaktifkan oleh admin (mode verifikator OFF).' };
    }
    var benarVerif = String(props.getProperty('APP_PIN_VERIFIKATOR') || PIN_VERIFIKATOR_DEFAULT);
    if (!benarVerif) return { ok: false, error: 'PIN Verifikator belum diatur di Script Properties (APP_PIN_VERIFIKATOR).' };
    if (pin !== benarVerif) { Utilities.sleep(800); return { ok: false, error: 'PIN Verifikator salah.' }; }
    // Verifikator login sukses
    var user = { username: 'verifikator_' + cabang, role: 'VERIFIKATOR', cabang: cabang };
    var token = Utilities.getUuid() + Utilities.getUuid();
    CacheService.getScriptCache().put('ses_' + token, JSON.stringify(user), SESSION_SECONDS);
    return { ok: true, token: token, user: user };
  } else {
    // Kasir pakai PIN cabang biasa
    var benarKasir = String(props.getProperty('APP_PIN') || PIN_DEFAULT);
    if (!benarKasir) return { ok: false, error: 'PIN Kasir belum diatur di Script Properties (APP_PIN).' };
    if (pin !== benarKasir) { Utilities.sleep(800); return { ok: false, error: 'PIN salah.' }; }
    // Kasir login sukses
    var user = { username: 'kasir_' + cabang, role: 'KASIR', cabang: cabang };
    var token = Utilities.getUuid() + Utilities.getUuid();
    CacheService.getScriptCache().put('ses_' + token, JSON.stringify(user), SESSION_SECONDS);
    return { ok: true, token: token, user: user };
  }
}

// ===== SESI =====
function requireSession_(b) {
  var token = String(b.token || '').trim();
  if (!token) throw { code: 'AUTH', message: 'Token tidak ditemukan. Silakan login ulang.' };
  var raw = CacheService.getScriptCache().get('ses_' + token);
  if (!raw) throw { code: 'AUTH', message: 'Sesi habis atau tidak valid. Silakan login ulang.' };
  var user = JSON.parse(raw);
  CacheService.getScriptCache().put('ses_' + token, JSON.stringify(user), SESSION_SECONDS); // perpanjang
  return user;
}

// ===== SUMBER MASTER PRODUK: SUPABASE (fase 3) =====
// Master HANYA dibaca dari tabel public.products lewat REST Supabase, memakai view read-only
// v_pos_catalog (code, name, price, isbn). Sengaja TIDAK pernah memilih kolom attributes:
// kolom itu berisi ±24 MB untuk 29.400 produk aktif (rata-rata 853 byte/produk).
// Sheet 'Master' sudah pensiun sebagai arsip: tidak ada lagi jalur baca/tulis produk ke sheet itu.
// Data cabang (input kasir/verifikator, rekonsiliasi, rekap, centang SnD) TETAP di Google Sheets.
//
// Script Properties yang dipakai:
//   SUPABASE_URL               = https://xxxx.supabase.co   (boleh berakhiran /rest/v1: dipangkas)
//   SUPABASE_SERVICE_ROLE_KEY  = service_role key           (jangan pakai anon key)
//   MASTER_CACHE_MENIT         = opsional, umur daftar master di cache (5-360, default 240)
var SB_URL_PROP = 'SUPABASE_URL';
var SB_KEY_PROP = 'SUPABASE_SERVICE_ROLE_KEY';
var SB_BARIS = 1000;                  // batas baris per permintaan PostgREST
var SB_PRODUK_CACHE_DETIK = 600;      // cache harga per produk saat simpan (10 menit)
var MASTER_CACHE_MENIT_DEFAULT = 240; // umur daftar master di cache kalau Script Property kosong
var MASTER_CACHE_BAGIAN = 90000;      // ukuran tiap potongan cache (batas CacheService 100 KB/kunci)
var MASTER_VERSI_CACHE_DETIK = 30;    // umur cek versi master (jumlah produk aktif + updated_at terakhir)

function sbKonfig_() {
  var props = PropertiesService.getScriptProperties();
  var urlMentah = sbBersihTempel_(props.getProperty(SB_URL_PROP));
  var kunci = sbBersihTempel_(props.getProperty(SB_KEY_PROP) || props.getProperty('SUPABASE_SERVICE_KEY'));
  if (!urlMentah) throw new Error('SUPABASE_URL belum diisi di Script Properties.');
  if (!kunci) throw new Error('SUPABASE_SERVICE_ROLE_KEY belum diisi di Script Properties.');
  var asal = sbUrlBersih_(urlMentah);
  if (!asal) {
    throw new Error('SUPABASE_URL tidak dikenali: "' + urlMentah.slice(0, 80) + '". Isi dengan Project URL ' +
      'dari Supabase (Project Settings > API): https://xxxx.supabase.co');
  }
  return { dasar: asal + '/rest/v1', kunci: kunci };
}

// Buang spasi, tanda kutip, dan titik koma yang sering ikut tersalin dari dokumentasi.
function sbBersihTempel_(nilai) {
  return String(nilai == null ? '' : nilai).trim().replace(/^["'\s]+|["';\s]+$/g, '');
}

// Terima bentuk URL yang biasa ditempel, kembalikan asal https://<proyek>.supabase.co.
// '' = tidak dikenali. Path apa pun (/rest/v1, /rest/v1/products, ...) dibuang, jadi nilai
// yang salah tempel tidak lagi mematikan seluruh aplikasi.
function sbUrlBersih_(nilai) {
  var teks = String(nilai || '').trim();
  if (!teks) return '';
  var dasbor = /supabase\.com\/dashboard\/project\/([a-z0-9-]+)/i.exec(teks);
  if (dasbor) return 'https://' + dasbor[1].toLowerCase() + '.supabase.co';
  var ref = /^[a-z0-9]{16,24}$/i.exec(teks);
  if (ref) return 'https://' + ref[0].toLowerCase() + '.supabase.co';
  var cocok = /^(?:https?:\/\/)?([^\/?#\s]+)/i.exec(teks);
  if (!cocok) return '';
  var host = cocok[1].toLowerCase().replace(/:\d+$/, '');
  if (host === 'supabase.com' || host === 'app.supabase.com' || host === 'supabase.co') return '';
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return '';
  return 'https://' + host;
}

// Jalankan fungsi ini SEKALI dari editor Apps Script (pilih namanya, tekan Run) setiap kali izin
// UrlFetchApp berubah. Tujuannya memunculkan layar persetujuan izin
// script.external_request; tanpa itu Web App menolak semua panggilan Supabase dengan
// "Anda tidak memiliki izin untuk memanggil UrlFetchApp.fetch". Hanya membaca 1 baris view.
function ujiIzinSupabase() {
  var hasil = sbMinta_('/v_pos_catalog?select=code&limit=1');
  var kode = hasil.getResponseCode();
  Logger.log('Status Supabase: ' + kode + ' — ' + String(hasil.getContentText()).slice(0, 160));
  if (kode < 200 || kode >= 300) throw sbGalat_(hasil, 'uji izin Supabase');
  return kode;
}

// Satu permintaan ke PostgREST. 429/5xx dicoba ulang; kode lain dikembalikan apa adanya.
function sbMinta_(jalur, opsi) {
  opsi = opsi || {};
  var cfg = sbKonfig_();
  var params = {
    method: opsi.method || 'get',
    muteHttpExceptions: true,
    headers: {
      apikey: cfg.kunci,
      Authorization: 'Bearer ' + cfg.kunci,
      Accept: 'application/json'
    }
  };
  if (opsi.headers) {
    Object.keys(opsi.headers).forEach(function (h) { params.headers[h] = opsi.headers[h]; });
  }
  if (opsi.body !== undefined) {
    params.contentType = 'application/json';
    params.payload = JSON.stringify(opsi.body);
  }
  var hasil = null;
  for (var coba = 0; coba < 3; coba++) {
    hasil = UrlFetchApp.fetch(cfg.dasar + jalur, params);
    var kode = hasil.getResponseCode();
    if (kode !== 429 && kode < 500) break;
    Utilities.sleep(400 * (coba + 1));
  }
  return hasil;
}

function sbGalat_(hasil, konteks) {
  var pesan = hasil.getContentText();
  try {
    var j = JSON.parse(pesan);
    if (j && j.message) pesan = j.message + (j.details ? ' (' + j.details + ')' : '');
  } catch (e) {}
  return new Error('Supabase ' + konteks + ' gagal (' + hasil.getResponseCode() + '): ' + String(pesan).slice(0, 200));
}

// Ambil JSON; lempar error yang bisa dibaca kalau status bukan 2xx.
function sbAmbil_(jalur, konteks) {
  var hasil = sbMinta_(jalur);
  if (hasil.getResponseCode() < 200 || hasil.getResponseCode() >= 300) throw sbGalat_(hasil, konteks);
  try { return JSON.parse(hasil.getContentText()); }
  catch (e) { throw new Error('Jawaban Supabase tidak valid: ' + String(hasil.getContentText()).slice(0, 120)); }
}

// Kontrak data master untuk frontend TIDAK berubah: produk_id, isbn, nama_produk, harga.
function produkDariBaris_(r) {
  return {
    produk_id: String(r.code == null ? '' : r.code).trim(),
    isbn: String(r.isbn == null ? '' : r.isbn).trim(),
    nama_produk: String(r.name == null ? '' : r.name),
    harga: Number(r.price) || 0
  };
}

function masterCacheDetik_() {
  var p = Number(PropertiesService.getScriptProperties().getProperty('MASTER_CACHE_MENIT'));
  var menit = (isFinite(p) && p >= 5 && p <= 360) ? p : MASTER_CACHE_MENIT_DEFAULT;
  return Math.round(menit * 60);
}

// Versi master = jumlah produk aktif + updated_at terakhir di view (±200 byte). Dicek murah tiap
// kali daftar master dipakai; kalau versi berubah, cache lama tidak dipakai lagi.
function masterVersi_() {
  var cache = CacheService.getScriptCache();
  var hit = null;
  try { hit = JSON.parse(cache.get('mst|versi') || 'null'); } catch (e) {}
  if (hit && hit.v) return hit;

  var hasil = sbMinta_('/v_pos_catalog?select=updated_at&order=updated_at.desc&limit=1',
                       { headers: { Prefer: 'count=exact' } });
  if (hasil.getResponseCode() < 200 || hasil.getResponseCode() >= 300) throw sbGalat_(hasil, 'cek versi master');
  var baris = [];
  try { baris = JSON.parse(hasil.getContentText()) || []; } catch (e) {}
  var ubah = (baris[0] && baris[0].updated_at) ? String(baris[0].updated_at) : '';
  var kepala = hasil.getHeaders() || {};
  var rentang = String(kepala['Content-Range'] || kepala['content-range'] || '');
  var cocok = /\/(\d+)\s*$/.exec(rentang);
  var jumlah = cocok ? Number(cocok[1]) : -1;

  var out = { v: jumlah + '|' + ubah, baris: jumlah, ubah: ubah };
  try { cache.put('mst|versi', JSON.stringify(out), MASTER_VERSI_CACHE_DETIK); } catch (e) {}
  return out;
}

// Cache daftar master: JSON → gzip → base64 → potongan 90 KB. Satu muat 29.400 produk
// ±2,5 MB, jadi tanpa gzip butuh ±30 kunci cache; dengan gzip cukup ±6.
function masterCacheBaca_() {
  var cache = CacheService.getScriptCache();
  var meta = null;
  try { meta = JSON.parse(cache.get('mst|meta') || 'null'); } catch (e) { return null; }
  if (!meta || !meta.n) return null;
  var kunci = [];
  for (var i = 0; i < meta.n; i++) kunci.push('mst|' + i);
  var bagian = cache.getAll(kunci);
  var gabung = '';
  for (var k = 0; k < kunci.length; k++) {
    if (!bagian[kunci[k]]) return null;   // satu potongan hilang: anggap cache kosong
    gabung += bagian[kunci[k]];
  }
  try {
    var teks = Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(gabung), 'application/octet-stream')).getDataAsString();
    var data = JSON.parse(teks);
    return (data && data.length) ? { data: data, meta: meta } : null;
  } catch (e) { return null; }
}

function masterCacheSimpan_(data, versi) {
  if (!data || !data.length) return;
  try {
    var gz = Utilities.gzip(Utilities.newBlob(JSON.stringify(data), 'application/json', 'master.json'));
    var b64 = Utilities.base64Encode(gz.getBytes());
    var n = Math.ceil(b64.length / MASTER_CACHE_BAGIAN);
    if (n > 90) return;                    // terlalu besar: jangan penuhi cache, HP ambil langsung
    var isi = {};
    for (var i = 0; i < n; i++) isi['mst|' + i] = b64.substr(i * MASTER_CACHE_BAGIAN, MASTER_CACHE_BAGIAN);
    isi['mst|meta'] = JSON.stringify({ n: n, t: new Date().getTime(), baris: data.length, v: versi || '' });
    CacheService.getScriptCache().putAll(isi, masterCacheDetik_());
  } catch (e) {}
}

function masterDariSupabase_() {
  // Versi master diperiksa lebih dulu: cache HANYA dipakai kalau isinya masih sama dengan Supabase
  // (jumlah baris + updated_at terakhir). Jadi harga yang diubah aplikasi lain langsung terpakai,
  // tidak menunggu 240 menit. Kalau cek versi gagal (jaringan/Supabase), cache tetap dipakai
  // seperti perilaku lama supaya input tetap jalan.
  var versi = '';
  try { versi = masterVersi_().v || ''; } catch (e) { versi = ''; }

  var tersimpan = masterCacheBaca_();
  if (tersimpan && (!versi || String(tersimpan.meta.v || '') === versi))
    return { ok: true, data: tersimpan.data, sumber: 'cache', versi: tersimpan.meta.v || versi };
  if (tersimpan) masterCacheHapus_();    // isi cache sudah tidak berlaku: buang, jangan biarkan memakan kuota

  var data = [];
  var offset = 0;
  for (var putaran = 0; putaran < 60; putaran++) {   // pengaman: maksimal 60.000 produk
    var bagian = sbAmbil_('/v_pos_catalog?select=code,name,price,isbn&order=code.asc&limit=' +
                          SB_BARIS + '&offset=' + offset, 'baca katalog');
    if (!bagian || !bagian.length) break;
    for (var i = 0; i < bagian.length; i++) {
      if (bagian[i] && bagian[i].code) data.push(produkDariBaris_(bagian[i]));
    }
    if (bagian.length < SB_BARIS) break;
    offset += SB_BARIS;
  }
  masterCacheSimpan_(data, versi);
  return { ok: true, data: data, sumber: 'supabase', versi: versi };
}

function master_(user) {
  return masterDariSupabase_();
}

// Cek versi murah (±200 byte): dipakai HP sebelum memakai cache-nya sendiri, supaya dua perangkat
// tidak lagi menampilkan harga berbeda untuk produk yang sama.
function versiMaster_(user) {
  var v = masterVersi_();
  return { ok: true, versi: v.v, baris: v.baris, ubah: v.ubah };
}

// Cari satu produk per kode: cocok persis dulu, baru tanpa beda huruf besar/kecil.
// Sengaja TANPA filter is_active agar produk nonaktif dijawab jelas, bukan dianggap produk baru.
function sbCariProduk_(kode) {
  var pilih = '/products?select=code,name,price,is_active&limit=2&code=';
  var cocok = sbAmbil_(pilih + 'eq.' + encodeURIComponent(kode), 'cari produk');
  if (!cocok || !cocok.length) cocok = sbAmbil_(pilih + 'ilike.' + encodeURIComponent(kode), 'cari produk');
  if (!cocok || !cocok.length) return null;
  var r = cocok[0];
  return {
    kode: String(r.code).trim(),
    nama: String(r.name == null ? '' : r.name),
    harga: Number(r.price) || 0,
    aktif: r.is_active !== false
  };
}

function masterProduk_(kode) {
  var kodeStr = String(kode == null ? '' : kode).trim().toUpperCase();
  if (!kodeStr) return null;
  var cache = CacheService.getScriptCache();
  // Kunci cache ikut versi master: begitu ada harga/nama yang berubah di Supabase, cache per kode
  // otomatis tidak terpakai lagi (dulu 10 menit penuh masih memakai harga lama).
  var versi = '';
  try { versi = masterVersi_().v || ''; } catch (e) {}
  var kunci = 'mp|' + versi + '|' + kodeStr;
  var raw = cache.get(kunci);
  if (raw === 'null') return null;
  if (raw) { try { return JSON.parse(raw); } catch (e) {} }
  var hasil = sbCariProduk_(kodeStr);
  try { cache.put(kunci, JSON.stringify(hasil), SB_PRODUK_CACHE_DETIK); } catch (e) {}
  return hasil;
}

function tambahProdukSupabase_(kode, nama, harga, kategori) {
  // Constraint products_active_price_chk: produk aktif wajib price > 0
  if (harga < 1) return { ok: false, error: 'Harga harus lebih dari 0 Rupiah untuk produk aktif.' };

  var ada = sbCariProduk_(kode);
  if (ada) return tambahSudahAda_(ada, kategori);

  var hasil = sbMinta_('/products', {
    method: 'post',
    headers: { Prefer: 'return=representation' },
    body: { code: kode, name: nama, price: harga, is_active: true }
  });

  // Kode sudah dipakai (unique products_code_key) — bisa jadi perangkat lain menang balapan
  var teks = hasil.getContentText();
  if (hasil.getResponseCode() === 409 || teks.indexOf('23505') >= 0) {
    var ulang = sbCariProduk_(kode);
    if (ulang) return tambahSudahAda_(ulang, kategori);
    return { ok: false, error: 'Kode produk ini baru saja ditambahkan perangkat lain. Scan ulang produk.' };
  }
  if (hasil.getResponseCode() < 200 || hasil.getResponseCode() >= 300) throw sbGalat_(hasil, 'tambah produk');

  var baris = [];
  try { baris = JSON.parse(teks) || []; } catch (e) {}
  var p = baris[0] || {};
  return { ok: true, sudah_ada: false, kategori: kategori,
           produk: { produk_id: kode, isbn: '',
                     nama_produk: String(p.name || nama), harga: Number(p.price) || harga } };
}

function tambahSudahAda_(ada, kategori) {
  return { ok: true, sudah_ada: true, kategori: kategori,
           produk: { produk_id: ada.kode, isbn: '', nama_produk: ada.nama, harga: ada.harga } };
}

// ===== DIAGNOSTIK MASTER (pemantauan setelah fase 3) =====
// Hanya ADMIN dan hanya BACA: tidak menulis ke sheet maupun ke tabel products. Dipakai untuk
// memastikan view, izin, jumlah baris, dan waktu muat benar. Opsi `banding` hanya membandingkan
// kode dengan sheet Master yang kini menjadi arsip; hasilnya tidak memengaruhi jalur aplikasi.
function masterCacheHapus_() {
  var cache = CacheService.getScriptCache();
  var meta = null;
  try { meta = JSON.parse(cache.get('mst|meta') || 'null'); } catch (e) {}
  if (meta && meta.n) {
    var kunci = [];
    for (var i = 0; i < meta.n; i++) kunci.push('mst|' + i);
    cache.removeAll(kunci);
  }
  cache.remove('mst|meta');
  cache.remove('mst|versi');   // cek versi berikutnya benar-benar menanyakan Supabase
}

// Peran di dalam JWT kunci Supabase (service_role / anon), tanpa membocorkan kuncinya.
function sbPeranKunci_(kunci) {
  var bagian = String(kunci || '').split('.');
  if (bagian.length < 2) return '';
  try {
    var b64 = bagian[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    var isi = JSON.parse(Utilities.newBlob(Utilities.base64Decode(b64)).getDataAsString());
    return String((isi && isi.role) || '');
  } catch (e) { return ''; }
}

function diagnostikMaster_(sesi, b) {
  if (sesi.role !== 'ADMIN') return { ok: false, error: 'Diagnostik hanya untuk admin.' };
  b = b || {};
  var props = PropertiesService.getScriptProperties();
  var kunci = String(props.getProperty(SB_KEY_PROP) || props.getProperty('SUPABASE_SERVICE_KEY') || '');
  var url = String(props.getProperty(SB_URL_PROP) || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '').replace(/\/+$/, '');

  var out = {
    ok: true,
    sumber: 'supabase',
    cache_menit: Math.round(masterCacheDetik_() / 60),
    url: url || '(belum diisi)',
    kunci_ada: !!kunci,
    kunci_peran: kunci ? (sbPeranKunci_(kunci) || '(tidak terbaca)') : '',
    kunci_panjang: kunci.length
  };

  // Versi master yang sedang berlaku (dipakai GAS dan HP untuk memutuskan cache masih sah).
  try {
    var v = masterVersi_();
    out.versi = { nilai: v.v, baris: v.baris, ubah: v.ubah };
  } catch (e) {
    out.versi = { galat: String(e && e.message ? e.message : e) };
  }

  var meta = null;
  try { meta = JSON.parse(CacheService.getScriptCache().get('mst|meta') || 'null'); } catch (e) {}
  out.cache = meta ? { baris: Number(meta.baris) || 0, potongan: Number(meta.n) || 0,
                       umur_menit: Math.round((new Date().getTime() - Number(meta.t || 0)) / 60000) }
                   : { baris: 0, potongan: 0, umur_menit: null };

  // View katalog: satu baris + jumlah total, tanpa menarik 29 ribu baris.
  try {
    var t0 = new Date().getTime();
    var hasil = sbMinta_('/v_pos_catalog?select=code,name,price,isbn&limit=1', {
      headers: { Prefer: 'count=exact', Range: '0-0' }
    });
    var kode = hasil.getResponseCode();
    out.view = { status: kode, ms: new Date().getTime() - t0 };
    if (kode >= 200 && kode < 300) {
      var isi = [];
      try { isi = JSON.parse(hasil.getContentText()) || []; } catch (e) { isi = []; }
      out.view.contoh = isi[0] || null;
      var cr = '';
      var h = hasil.getHeaders() || {};
      Object.keys(h).forEach(function (n) { if (String(n).toLowerCase() === 'content-range') cr = String(h[n]); });
      var total = String(cr).split('/')[1];
      out.view.jumlah = (total && total !== '*') ? Number(total) : null;
    } else {
      out.view.galat = String(hasil.getContentText()).slice(0, 300);
      out.view.petunjuk = 'Jalankan supabase/v_pos_catalog.sql lebih dulu, lalu pastikan view memakai security_invoker dan boleh dibaca service_role.';
    }
  } catch (e) {
    out.view = { galat: String(e && e.message ? e.message : e) };
  }

  // Tabel products: cek izin baca kolom yang dipakai simpan dan tambah produk.
  try {
    var t1 = new Date().getTime();
    var p = sbMinta_('/products?select=code,name,price,is_active&limit=1', {});
    out.products = { status: p.getResponseCode(), ms: new Date().getTime() - t1 };
    if (p.getResponseCode() >= 300) out.products.galat = String(p.getContentText()).slice(0, 300);
  } catch (e) {
    out.products = { galat: String(e && e.message ? e.message : e) };
  }

  // Cari satu kode persis seperti saat scan (eq dulu, ilike cadangan).
  if (b.kode) {
    var kodeUji = String(b.kode).trim().toUpperCase();   // sama seperti masterProduk_ saat scan
    var t2 = new Date().getTime();
    try {
      var ada = sbCariProduk_(kodeUji);
      out.cari = { kode: kodeUji, ms: new Date().getTime() - t2, ketemu: !!ada, produk: ada };
    } catch (e) {
      out.cari = { kode: kodeUji, ms: new Date().getTime() - t2,
                   galat: String(e && e.message ? e.message : e) };
    }
  }

  // Muat penuh daftar master: pakai cache bila ada, paksa=true menghapus cache lebih dulu.
  if (b.muat) {
    if (b.paksa) masterCacheHapus_();
    var t3 = new Date().getTime();
    try {
      var muat = masterDariSupabase_();
      var data = muat.data || [];
      out.muat = { sumber: muat.sumber, versi: muat.versi, baris: data.length, ms: new Date().getTime() - t3,
                   ukuran_kb: Math.round(JSON.stringify(data).length / 1024),
                   contoh: data.slice(0, 2) };
    } catch (e) {
      out.muat = { ms: new Date().getTime() - t3, galat: String(e && e.message ? e.message : e) };
    }
  }

  // Bandingkan kode arsip sheet Master vs katalog (lambat: membaca seluruh sheet dan view).
  if (b.banding) {
    try {
      var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Master');
      var rows = sh ? sh.getDataRange().getValues() : [];
      var kodeSheet = {}, nSheet = 0;
      for (var i = 1; i < rows.length; i++) {
        if (!rows[i][0]) continue;
        kodeSheet[String(rows[i][0]).trim().toUpperCase()] = true;
        nSheet++;
      }
      var kodeSb = {}, nSb = 0, off = 0;
      for (var putaran = 0; putaran < 60; putaran++) {
        var bg = sbAmbil_('/v_pos_catalog?select=code&order=code.asc&limit=' + SB_BARIS + '&offset=' + off, 'banding katalog');
        if (!bg || !bg.length) break;
        for (var j = 0; j < bg.length; j++) {
          var c2 = String(bg[j].code == null ? '' : bg[j].code).trim().toUpperCase();
          if (c2 && !kodeSb[c2]) { kodeSb[c2] = true; nSb++; }
        }
        if (bg.length < SB_BARIS) break;
        off += SB_BARIS;
      }
      var hanyaSheet = [], hanyaSb = [];
      Object.keys(kodeSheet).forEach(function (k) { if (!kodeSb[k]) hanyaSheet.push(k); });
      Object.keys(kodeSb).forEach(function (k) { if (!kodeSheet[k]) hanyaSb.push(k); });
      out.banding = {
        baris_sheet: nSheet,
        baris_supabase: nSb,
        hanya_di_sheet: hanyaSheet.length,
        hanya_di_supabase: hanyaSb.length,
        contoh_hanya_sheet: hanyaSheet.slice(0, 20),
        contoh_hanya_supabase: hanyaSb.slice(0, 20)
      };
    } catch (e) {
      out.banding = { galat: String(e && e.message ? e.message : e) };
    }
  }

  return out;
}

// ===== DATA =====
// Catatan fase 3: data cabang TIDAK dipindahkan ke Supabase. simpan_, rekap_, snd_, notif_,
// dan rekonsiliasi_ tetap menulis/membaca tab sheet bernama cabang di spreadsheet ini.

// ===== TAMBAH PRODUK MANUAL (produk baru selalu masuk tabel products) =====
var KATEGORI_VALID = ['KANISIUS', 'NON_KANISIUS', 'EKSTERNAL'];

function tambahProduk_(user, b) {
  if (user.role !== 'KASIR' && user.role !== 'VERIFIKATOR')
    return { ok: false, error: 'Pilih peran uji (Kasir atau Verifikator) terlebih dulu.' };
  var tutup = wajibTerbuka_(user);          // mengikuti jadwal input cabang (admin/tes_input dikecualikan)
  if (tutup) return tutup;

  var kode = String(b.produk_id == null ? '' : b.produk_id).trim().toUpperCase();
  var nama = String(b.nama_produk == null ? '' : b.nama_produk).replace(/\s+/g, ' ').trim();
  var harga = Number(b.harga);
  var kategori = String(b.kategori || '').trim().toUpperCase();

  if (!/^[A-Z0-9]{3,30}$/.test(kode)) return { ok: false, error: 'Kode produk harus 3-30 huruf/angka, tanpa spasi atau tanda baca.' };
  if (nama.length < 2 || nama.length > 120) return { ok: false, error: 'Nama produk harus 2-120 karakter.' };
  if (!isFinite(harga) || harga < 0 || harga > 1000000000 || Math.floor(harga) !== harga)
    return { ok: false, error: 'Harga harus berupa angka bulat (Rupiah), 0 sampai 1.000.000.000.' };
  if (KATEGORI_VALID.indexOf(kategori) < 0) return { ok: false, error: 'Pilih kategori produk.' };

  // Tidak butuh LockService: keunikan kode dijaga constraint products_code_key.
  // Balapan antar perangkat ditangani di tambahProdukSupabase_ (409/23505 -> baca ulang).
  return tambahProdukSupabase_(kode, nama, harga, kategori);
}

function simpan_(user, b) {
  if (user.role !== 'KASIR' && user.role !== 'VERIFIKATOR')
    return { ok: false, error: 'Pilih peran uji (Kasir atau Verifikator) terlebih dulu.' };
  var tutup = wajibTerbuka_(user);          // jadwal input per cabang (admin/tes_input dikecualikan)
  if (tutup) return tutup;

  var qty = parseInt(b.qty, 10);
  if (!(qty >= 1 && qty <= 100000)) return { ok: false, error: 'Jumlah tidak valid.' };

  // Nama & harga diambil dari master (bukan dari klien). Dibaca SEBELUM kunci supaya
  // panggilan jaringan ke Supabase tidak menahan kasir lain yang sedang menyimpan.
  var m = masterProduk_(b.produk_id);
  if (!m) return { ok: false, error: 'Produk tidak ditemukan di master produk.' };
  if (m.aktif === false) return { ok: false, error: 'Produk ini nonaktif di master produk.' };

  // Kunci: kasir & verifikator yang menyimpan bersamaan diproses bergantian, tidak saling menimpa
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = siapkanSheet_(ss, user.cabang);
    var kolom = user.role === 'KASIR' ? COL_KASIR : COL_VERIFIKATOR;
    var now = new Date();
    var kode = m.kode;
    var total;
    var kategori = String(b.kategori || '').trim().toUpperCase();

    var row = barisAktif_(sheet, kode);
    if (row) {
      // Satu kali baca untuk seluruh baris aktif (tidak lagi 1 panggilan per sel)
      var cur = sheet.getRange(row, 1, 1, COL_KAT).getValues()[0];
      // Jika baris aktif adalah hasil rekonsiliasi, JANGAN diubah (jejak audit). Buat baris "LANJUTAN" di bawahnya.
      if (String(cur[COL_KET - 1]).indexOf('REKONSILIASI') === 0) {
        sheet.insertRowAfter(row);
        row = row + 1;
        cur = cur.slice();
        cur[COL_KET - 1] = 'LANJUTAN';
        sheet.getRange(row, 1, 1, COL_KAT).setBackground(null);
        sheet.getRange(row, 1).setNumberFormat('@');
      }
      total = (Number(cur[kolom - 1]) || 0) + qty;
      cur[kolom - 1] = total;
      cur[kolom] = now;
      cur[2] = m.harga;                 // harga selalu mengikuti master terbaru, bukan harga saat baris dibuat
      if (kategori) cur[COL_KAT - 1] = kategori;
      sheet.getRange(row, 1, 1, COL_KAT).setValues([cur]);
      sheet.getRange(row, kolom + 1).setNumberFormat(FORMAT_WAKTU);
    } else {
      var baru = sheet.getLastRow() + 1;
      var data = [kode, m.nama, m.harga, '', '', '', '', '', kategori];
      data[kolom - 1] = qty;
      data[kolom] = now;
      sheet.getRange(baru, 1, 1, HEADER.length).setValues([data]);
      // Format kode sebagai teks + format waktu, dalam satu panggilan
      var fmt = [];
      for (var fi = 0; fi < HEADER.length; fi++) fmt.push('general');
      fmt[0] = '@';
      fmt[kolom] = FORMAT_WAKTU;
      sheet.getRange(baru, 1, 1, HEADER.length).setNumberFormats([fmt]);
      total = qty;
    }

    hapusRekon_(user.cabang, kode);   // nilai berubah: pengajuan rekonsiliasi lama tidak berlaku lagi
    hapusCache_(user.cabang);
    return { ok: true, total: total, sheet: user.cabang, produk_id: kode, harga: m.harga,
             message: 'Tersimpan di sheet ' + user.cabang + ' (' + user.role + ')' };
  } finally {
    lock.releaseLock();
  }
}

// Ambil satu baris aktif per produk dari seluruh isi sheet (baris terakhir menang)
function barisAktifSemua_(rows) {
  var urutan = [], aktif = {};
  for (var i = 1; i < rows.length; i++) {
    var kode = String(rows[i][0]).trim();
    if (!kode) continue;
    if (!(kode in aktif)) urutan.push(kode);
    aktif[kode] = rows[i];
  }
  return { urutan: urutan, aktif: aktif };
}

// Tanggal (WIB, yyyy-MM-dd) dan teks waktu dari sel timestamp
function tglWib_(v) { var t = waktu_(v); return t ? Utilities.formatDate(new Date(t), TZ_AKSES, 'yyyy-MM-dd') : ''; }
function teksWaktu_(v) { var t = waktu_(v); return t ? Utilities.formatDate(new Date(t), TZ_AKSES, FORMAT_WAKTU) : ''; }

// Rekap satu baris per produk (nilai terakhir). Filter tanggal opsional b.dari / b.sampai (yyyy-MM-dd, inklusif)
// memakai tanggal input TERAKHIR produk itu (yang lebih baru antara waktu kasir dan waktu verifikator).
// Admin (mode uji) boleh memilih sheet cabang atau tes_input (hanya baca); peran lain hanya cabangnya sendiri.
function rekap_(user, b) {
  b = b || {};
  var target = user.cabang;
  if (user.uji) {
    var pilih = String(b.cabang || '').trim().toLowerCase();
    target = (pilih === SHEET_UJI || CABANG_VALID.indexOf(pilih) >= 0) ? pilih : SHEET_UJI;
  }
  if (target !== SHEET_UJI && CABANG_VALID.indexOf(target) < 0) return { ok: false, error: 'Cabang tidak valid.' };

  var dari = b.dari ? String(b.dari) : '', sampai = b.sampai ? String(b.sampai) : '';
  if (dari && !tanggalValid_(dari)) return { ok: false, error: 'Tanggal "Dari" tidak valid.' };
  if (sampai && !tanggalValid_(sampai)) return { ok: false, error: 'Tanggal "Sampai" tidak valid.' };
  if (dari && sampai && dari > sampai) return { ok: false, error: 'Tanggal "Dari" tidak boleh setelah "Sampai".' };
  var disaring = !!(dari || sampai);

  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(target);
  if (!sheet || !cekFormatSheet_(sheet)) return { ok: true, data: [], cabang: target, disaring: disaring };

  // Satu baris per produk: baris terakhir (nilai setelah rekonsiliasi). Baris riwayat tidak ikut dihitung.
  var p = barisAktifSemua_(sheet.getDataRange().getValues());
  var out = [];
  p.urutan.forEach(function (kode) {
    var r = p.aktif[kode];
    var tk = tglWib_(r[4]), tv = tglWib_(r[6]);
    var terakhir = tk > tv ? tk : tv;
    if (disaring) {
      if (!terakhir) return;                       // belum punya waktu input: tidak bisa ditempatkan pada rentang
      if (dari && terakhir < dari) return;
      if (sampai && terakhir > sampai) return;
    }
    out.push({
      produk_id: kode, nama_produk: r[1], harga: r[2],
      qty_kasir: Number(r[3]) || 0, qty_verifikator: Number(r[5]) || 0,
      kategori: String(r[8] || '').trim(),
      tanggal: terakhir,
      waktu_kasir: teksWaktu_(r[4]), waktu_verifikator: teksWaktu_(r[6]),
      keterangan: String(r[7] || '').trim()
    });
  });
  return { ok: true, data: out, cabang: target, disaring: disaring };
}

// ===== INPUT SnD: filter produk per supplier (HANYA BACA, tidak menyimpan apa pun) =====
// Kode supplier = karakter ke-5 dan ke-6 dari kode produk (mis. 1123LB0001 -> "LB").
// Hanya produk yang jumlahnya sudah VALID: kedua peran sudah input dan nilainya sama
// (hasil pencocokan, atau memang sama sejak awal). Khusus Kasir.
function snd_(user, b) {
  if (user.role !== 'KASIR') return { ok: false, error: 'Fitur Input SnD hanya untuk Kasir.' };
  var kode2 = String(b.kode2 || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{2}$/.test(kode2)) return { ok: false, error: 'Isi tepat 2 karakter (huruf atau angka).' };
  // Jika pencocokan verifikator dimatikan, cukup kasir sudah input dan qty valid.
  var verifOff = b.verifOff === true;

  var kosong = { ok: true, kode2: kode2, items: [], belum: 0, total_pcs: 0 };
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(user.cabang);
  if (!sheet || !cekFormatSheet_(sheet)) return kosong;

  var p = barisAktifSemua_(sheet.getDataRange().getValues());
  var items = [], belum = 0, total = 0;
  p.urutan.forEach(function (kode) {
    if (kode.length < 6 || kode.substr(4, 2).toUpperCase() !== kode2) return;
    var r = p.aktif[kode];
    var k = Number(r[3]) || 0, v = Number(r[5]) || 0;
    if (verifOff ? (waktu_(r[4]) && k > 0) : (waktu_(r[4]) && waktu_(r[6]) && k === v)) {
      items.push({
        produk_id: kode, nama_produk: r[1], harga: r[2], jumlah: k,
        status: String(r[7] || '').indexOf('REKONSILIASI') === 0 ? 'REKONSILIASI' : 'COCOK',
        kategori: String(r[8] || '').trim()
      });
      total += k;
    } else {
      belum++;     // masih selisih atau baru satu pihak: belum FIX/VALID
    }
  });
  items.sort(function (a, b) { return a.produk_id < b.produk_id ? -1 : a.produk_id > b.produk_id ? 1 : 0; });
  return { ok: true, kode2: kode2, items: items, belum: belum, total_pcs: total };
}

// ===== TANDA CENTANG INPUT SnD =====
// Satu sheet "snd_centang" berisi: cabang | kode_produk | waktu | oleh. Admin (mode uji) memakai cabang "tes_input".
// Menghapus baris di sheet ini = menghapus centang produk tersebut.
function sheetCentang_(ss) {
  var sheet = ss.getSheetByName(SHEET_CENTANG);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_CENTANG);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADER_CENTANG);
    sheet.setFrozenRows(1);
    // Kolom kode produk sebagai teks agar angka 0 di depan tidak hilang
    sheet.getRange(1, 2, sheet.getMaxRows(), 1).setNumberFormat('@');
  } else if (String(sheet.getRange(1, 1).getValue()).trim().toLowerCase() !== HEADER_CENTANG[0]) {
    throw new Error('Format sheet "' + SHEET_CENTANG + '" tidak sesuai. Baris 1 harus berisi judul: ' + HEADER_CENTANG.join(', ') + '.');
  }
  return sheet;
}

function sndCentangWajibKasir_(user) {
  if (user.role !== 'KASIR') return { ok: false, error: 'Fitur Input SnD hanya untuk Kasir.' };
  return null;
}

function sndCentangGet_(user) {
  var salah = sndCentangWajibKasir_(user); if (salah) return salah;
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CENTANG);
  if (!sheet || sheet.getLastRow() < 2) return { ok: true, kode: [] };
  var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues();
  var kode = [];
  rows.forEach(function (r) {
    if (String(r[0]).trim() === user.cabang) kode.push(String(r[1]).trim());
  });
  return { ok: true, kode: kode };
}

function sndCentangSet_(user, b) {
  var salah = sndCentangWajibKasir_(user); if (salah) return salah;
  var daftar = Array.isArray(b.kode_list) ? b.kode_list : [b.kode];
  var bersih = [], lihat = {};
  daftar.forEach(function (k) {
    k = String(k == null ? '' : k).trim();
    if (/^[A-Za-z0-9._-]{1,30}$/.test(k) && !lihat[k]) { lihat[k] = true; bersih.push(k); }
  });
  if (!bersih.length) return { ok: false, error: 'Kode produk tidak valid.' };
  if (bersih.length > MAKS_CENTANG_SEKALI) return { ok: false, error: 'Terlalu banyak kode dalam satu permintaan.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = sheetCentang_(SpreadsheetApp.getActiveSpreadsheet());
    var sudah = {};
    if (sheet.getLastRow() >= 2) {
      sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues().forEach(function (r) {
        if (String(r[0]).trim() === user.cabang) sudah[String(r[1]).trim()] = true;
      });
    }
    var waktuSkrg = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), FORMAT_WAKTU);
    var baru = [];
    bersih.forEach(function (k) {
      if (!sudah[k]) baru.push([user.cabang, k, waktuSkrg, user.username]);
    });
    if (baru.length) {
      sheet.getRange(sheet.getLastRow() + 1, 1, baru.length, 4).setValues(baru);
    }
    return { ok: true, ditambah: baru.length };
  } finally {
    lock.releaseLock();
  }
}

function sndCentangReset_(user) {
  var salah = sndCentangWajibKasir_(user); if (salah) return salah;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CENTANG);
    if (!sheet || sheet.getLastRow() < 2) return { ok: true, dihapus: 0 };
    var n = sheet.getLastRow() - 1;
    var rows = sheet.getRange(2, 1, n, 4).getValues();
    var sisa = rows.filter(function (r) { return String(r[0]).trim() !== user.cabang; });
    var dihapus = rows.length - sisa.length;
    if (dihapus > 0) {
      sheet.getRange(2, 1, n, 4).clearContent();
      if (sisa.length) sheet.getRange(2, 1, sisa.length, 4).setValues(sisa);
    }
    return { ok: true, dihapus: dihapus };
  } finally {
    lock.releaseLock();
  }
}

// ===== NOTIFIKASI SELISIH =====
// Selisih = kedua peran sudah menginput produk itu DAN nilainya berbeda.
// "sejak" = waktu input TERAKHIR dari kedua peran (saat pasangan terakhir menginput).
function hitungSelisih_(cabang) {
  var kosong = { ok: true, count: 0, items: [], menunggu: 0 };
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(cabang);
  if (!sheet || sheet.getLastRow() < 2) return kosong;
  if (String(sheet.getRange(1, 1).getValue()).trim().toLowerCase() !== HEADER[0]) return kosong;

  var p = barisAktifSemua_(sheet.getDataRange().getValues());
  var semua = PropertiesService.getScriptProperties().getProperties();
  var items = [], menunggu = 0;
  p.urutan.forEach(function (kode) {
    var r = p.aktif[kode];
    var tk = waktu_(r[4]), tv = waktu_(r[6]);
    var k = Number(r[3]) || 0, v = Number(r[5]) || 0;
    if (tk && tv) {
      if (k !== v) {
        var rec = semua[kunciRekon_(cabang, kode)];
        var pj = rec ? JSON.parse(rec) : {};
        items.push({
          produk_id: kode, nama_produk: r[1], harga: r[2], qty_kasir: k, qty_verifikator: v, sejak: Math.max(tk, tv),
          ajukan: { KASIR: !!pj.KASIR, VERIFIKATOR: !!pj.VERIFIKATOR },   // hanya ADA/TIDAK, bukan nilainya
          tidak_cocok: pj.tidakCocok || 0
        });
      }
    } else if (tk || tv) {
      menunggu++;   // baru diinput satu pihak: belum dihitung sebagai selisih
    }
  });
  items.sort(function (a, b) { return a.sejak - b.sejak; });   // selisih tertua lebih dulu
  return { ok: true, count: items.length, items: items, menunggu: menunggu };
}

function notif_(user) {
  var cache = CacheService.getScriptCache();
  var key = 'notif_' + user.cabang;
  var hit = cache.get(key);
  var hasil;
  if (hit) {
    hasil = JSON.parse(hit);
  } else {
    hasil = hitungSelisih_(user.cabang);
    try { cache.put(key, JSON.stringify(hasil), NOTIF_CACHE_DETIK); } catch (e) { /* terlalu besar: lewati cache */ }
  }
  hasil.akses = aksesCabang_(user.cabang);    // status jadwal selalu dihitung segar (tidak ikut cache)
  return hasil;
}

// ===== PENCOCOKAN (REKONSILIASI) =====
// Kasir DAN Verifikator masing-masing mengajukan nilai yang disepakati. Selama baru satu pihak, sheet TIDAK berubah.
// Jika kedua nilai sama -> baris awal diberi warna (nilai tidak diubah) + satu baris REKONSILIASI disisipkan di bawahnya.
// Jika berbeda -> kedua pengajuan dibatalkan, sheet tidak berubah.
function rekonsiliasi_(user, b) {
  if (user.role !== 'KASIR' && user.role !== 'VERIFIKATOR')
    return { ok: false, error: 'Pilih peran uji (Kasir atau Verifikator) terlebih dulu.' };
  var tutup = wajibTerbuka_(user);
  if (tutup) return tutup;

  var nilai = parseInt(b.nilai, 10);
  if (!(nilai >= 0 && nilai <= 100000)) return { ok: false, error: 'Nilai tidak valid.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(user.cabang);
    if (!sheet || !cekFormatSheet_(sheet)) return { ok: false, error: 'Sheet cabang belum berisi data.' };
    sheet = siapkanSheet_(ss, user.cabang);

    var kode = String(b.produk_id).trim();
    var row = barisAktif_(sheet, kode);
    if (!row) return { ok: false, code: 'STALE', error: 'Produk tidak ditemukan di sheet cabang.' };

    var cur = sheet.getRange(row, 1, 1, 9).getValues()[0];
    var k = Number(cur[3]) || 0, v = Number(cur[5]) || 0;
    if (!waktu_(cur[4]) || !waktu_(cur[6]) || k === v) {
      hapusRekon_(user.cabang, kode);
      hapusCache_(user.cabang);
      return { ok: false, code: 'STALE', error: 'Produk ini sudah tidak selisih. Daftar notifikasi akan diperbarui.' };
    }
    // Pengaman: nilai yang dilihat petugas harus sama dengan nilai di sheet saat ini
    if (k !== Number(b.lihat_kasir) || v !== Number(b.lihat_verifikator)) {
      hapusCache_(user.cabang);
      return { ok: false, code: 'STALE', error: 'Nilai produk ini baru saja berubah (kasir ' + k + ', verifikator ' + v + '). Buka ulang dari daftar notifikasi.' };
    }

    var props = PropertiesService.getScriptProperties();
    var key = kunciRekon_(user.cabang, kode);
    var raw = props.getProperty(key);
    var rec = raw ? JSON.parse(raw) : {};
    var now = new Date();
    var lain = user.role === 'KASIR' ? 'VERIFIKATOR' : 'KASIR';

    delete rec.tidakCocok;                                   // putaran baru
    rec[user.role] = { nilai: nilai, oleh: user.username, t: now.getTime() };

    // (a) Pihak lain belum mengajukan: simpan sementara, sheet tidak berubah
    if (!rec[lain]) {
      props.setProperty(key, JSON.stringify(rec));
      hapusCache_(user.cabang);
      return { ok: true, status: 'menunggu', menunggu: lain, nilai: nilai };
    }

    // (b) Kedua pihak sudah mengajukan tetapi nilainya berbeda: batalkan keduanya, sheet tidak berubah
    if (Number(rec[lain].nilai) !== nilai) {
      props.setProperty(key, JSON.stringify({ tidakCocok: now.getTime() }));
      hapusCache_(user.cabang);
      return { ok: true, status: 'beda', menunggu: lain };
    }

    // (c) Nilai sama: baru sekarang ditulis ke sheet
    var ket = 'REKONSILIASI | disepakati kasir (' + rec.KASIR.oleh + ', ' + jam_(rec.KASIR.t) + ') & verifikator (' +
              rec.VERIFIKATOR.oleh + ', ' + jam_(rec.VERIFIKATOR.t) + ') | awal: kasir ' + k + ', verifikator ' + v +
              ' | nilai valid ' + nilai;

    sheet.insertRowAfter(row);
    var baru = row + 1;
    var rg = sheet.getRange(baru, 1, 1, COL_KAT);
    rg.setValues([[cur[0], cur[1], cur[2], nilai, now, nilai, now, ket, cur[8] || '']]);
    rg.setBackground(WARNA_REKON);
    sheet.getRange(baru, 1).setNumberFormat('@');
    sheet.getRange(baru, 5).setNumberFormat(FORMAT_WAKTU);
    sheet.getRange(baru, 7).setNumberFormat(FORMAT_WAKTU);

    sheet.getRange(row, 1, 1, COL_KET).setBackground(WARNA_AWAL);
    var ketLama = String(sheet.getRange(row, COL_KET).getValue()).trim();
    sheet.getRange(row, COL_KET).setValue((ketLama ? ketLama + ' | ' : '') + 'SELISIH (diganti baris rekonsiliasi di bawahnya)');

    props.deleteProperty(key);
    hapusCache_(user.cabang);
    return { ok: true, status: 'selesai', nilai: nilai };
  } finally {
    lock.releaseLock();
  }
}

// ===== TOGGLE VERIFIKATOR (server-side, semua cabang) =====
function toggleVerifGet_(user) {
  var props = PropertiesService.getScriptProperties();
  var val = props.getProperty('TOGGLE_VERIFIKATOR');
  return { ok: true, aktif: val !== '0' }; // default true
}

function toggleVerifSet_(user, b) {
  if (user.role !== 'ADMIN') return { ok: false, error: 'Hanya admin yang boleh mengubah mode ini.' };
  var aktif = b.aktif === true;
  var props = PropertiesService.getScriptProperties();
  props.setProperty('TOGGLE_VERIFIKATOR', aktif ? '1' : '0');
  return { ok: true, aktif: aktif };
}
