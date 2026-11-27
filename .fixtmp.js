const fs = require('fs');
const p = 'apps-script/Code.gs';
let src = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const lama = `function sbKonfig_() {
  var props = PropertiesService.getScriptProperties();
  var url = String(props.getProperty(SB_URL_PROP) || '').trim();
  url = url.replace(/\/+$/, '').replace(/\/rest\/v1$/, '').replace(/\/+$/, '');
  var kunci = String(props.getProperty(SB_KEY_PROP) || props.getProperty('SUPABASE_SERVICE_KEY') || '').trim();
  if (!url) throw new Error('SUPABASE_URL belum diisi di Script Properties.');
  if (!kunci) throw new Error('SUPABASE_SERVICE_ROLE_KEY belum diisi di Script Properties.');
  if (!/^https:\/\/[^\/]+$/.test(url)) throw new Error('SUPABASE_URL harus berbentuk https://xxxx.supabase.co (tanpa /rest/v1).');
  return { dasar: url + '/rest/v1', kunci: kunci };
}`;

const baru = `function sbKonfig_() {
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

// Terima bentuk yang biasa ditempel orang, kembalikan asal https://<proyek>.supabase.co.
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
}`;

if (!src.includes(lama)) { console.error('BLOK LAMA TIDAK DITEMUKAN'); process.exit(1); }
src = src.replace(lama, baru);
fs.writeFileSync(p, src.replace(/\n/g, '\r\n'), 'utf8');
console.log('ok');
