# System Scan & Stock (PWA)

Aplikasi scan barcode dan input stok per cabang, dengan tiga peran: **Kasir**, **Verifikator**, dan **Admin**.

- **Frontend**: folder `public/` — HTML/JS statis, di-host di **Netlify**
- **Backend**: folder `apps-script/` — **Google Apps Script** sebagai API JSON. Master produk ada di **Supabase**;
  data input dan laporan tiap cabang tetap tersimpan di **Google Sheets**

```
public/                 -> di-deploy ke Netlify (output directory)
  index.html            tampilan + logika
  config.js             URL Web App Apps Script (WAJIB diisi)
  manifest.webmanifest  agar bisa di-install sebagai aplikasi
  sw.js                 service worker (cache cangkang aplikasi)
  _headers              header Netlify (izin kamera, dll.)
  icons/  vendor/       ikon & library scanner (html5-qrcode 2.3.8, di-host sendiri)
apps-script/Code.gs     -> disalin ke editor Apps Script
```

File pengembangan berikut **bukan bagian aplikasi** dan tidak perlu di-deploy:
`findings.json`, `patch1.txt`, `temp_end_check.txt`, `test-validation.js`, `verify_4.js`.
(`findings.json` dan `test-validation.js` merujuk versi `Code.gs` yang lebih lama, jadi isinya sudah tidak mewakili kode sekarang.)

> **Saran:** pindahkan file aplikasi (`index.html`, `config.js`, `manifest.webmanifest`, `sw.js`, `_headers`, `icons/`, `vendor/`)
> ke folder `public/` dan jadikan itu *publish directory* di Netlify. Dengan begitu `apps-script/` dan file
> pengembangan di atas tidak ikut terpublikasi.

## 1. Pasang backend (Apps Script)

1. Buka Google Spreadsheet yang akan menyimpan data cabang (sheet `Master` lama boleh dibiarkan sebagai arsip;
   sejak fase 3 sheet itu tidak dibaca/ditulis lagi oleh aplikasi).
2. **Extensions → Apps Script**. Hapus isi lama, tempel isi `apps-script/Code.gs`, simpan.
3. **Project Settings → Script Properties → Add** (WAJIB, ketiganya):

   | Nama | Dipakai untuk |
   |---|---|
   | `APP_PIN` | PIN **Kasir** (satu PIN untuk semua cabang) |
   | `APP_PIN_VERIFIKATOR` | PIN **Verifikator** (satu PIN untuk semua cabang) |
   | `APP_PIN_ADMIN` | PIN **Admin** (Super User) |

   Nilai bawaan di kode (`PIN_DEFAULT`, `PIN_ADMIN_DEFAULT`, `PIN_VERIFIKATOR_DEFAULT`) sengaja kosong.
   Jika sebuah properti belum diisi, login untuk peran itu ditolak dengan pesan yang menyebut properti mana yang kurang.
4. **Deploy → New deployment → Web app**
   - Execute as: **Me**
   - Who has access: **Anyone**
5. Salin **Web app URL** (berakhiran `/exec`). Setiap mengubah `Code.gs`, buat versi baru:
   **Deploy → Manage deployments → Edit → Version: New version → Deploy**.

Sheet per cabang (`kranggan`, `katedral`, `santamaria`, `athanasius`, `antonius`, `paulus`) dan sheet uji `tes_input`
dibuat otomatis saat pertama dipakai, dengan kolom: `kode_produk`, `nama_produk`, `harga`, `input_kasir`,
`timestamp_kasir`, `input_verifikator`, `timestamp_verifikator`, `keterangan`, `kategori`.
Jika sheet dengan nama itu sudah ada dan baris 1-nya bukan format di atas, aplikasi menolak menulis ke sheet tersebut.

## 2. Isi alamat API

Edit `config.js`:

```js
window.APP_CONFIG = {
  API_URL: "https://script.google.com/macros/s/XXXX/exec",   // URL Web App tadi
  POLL_SECONDS: 60                                           // lihat bagian Notifikasi
};
```

`API_URL` harus diawali `https://script.google.com/`. Jika `config.js` gagal dimuat, aplikasi memakai nilai cadangan
`window.APP_DEFAULTS` di bagian atas `index.html`; **ubah juga URL di sana** bila Web App di-deploy ulang dengan URL baru.

## 3. Buat repo GitHub

```bash
git init
git add .
git commit -m "Versi awal: Scan & Stock PWA"
git branch -M main
git remote add origin https://github.com/<username>/<nama-repo>.git
git push -u origin main
```

(Buat repo kosong dulu di github.com → New repository, tanpa README/.gitignore bawaan.)

## 4. Deploy ke Netlify

1. Dashboard Netlify → **Add new site → Import an existing project**, pilih repo tadi.
2. Pengaturan build:
   - Build command: *(kosongkan)*
   - Publish directory: **`public`**
3. **Deploy site**. Hasilnya `https://<nama-proyek>.netlify.app` (HTTPS, jadi kamera bisa dipakai).

Setiap `git push` ke `main` otomatis men-deploy ulang.

## 5. Uji di HP

1. Buka alamat `.netlify.app` di Chrome → login → **Buka Kamera** → izinkan kamera.
2. Menu Chrome (⋮) → **Install app / Add to Home screen**.

## Peran dan login

- Login memilih **cabang** (atau **Super User (Admin)**) lalu **peran** Kasir / Verifikator, dan memasukkan PIN peran tersebut.
- Sesi berlaku **6 jam sejak aktivitas terakhir** (diperpanjang setiap permintaan ke server), lalu diminta login lagi.
- Cabang, role, nama, dan harga ditentukan **server** dari sesi dan tabel `products` (Supabase), bukan dari browser.
- Salah PIN ditunda ±0,8 detik sebelum dijawab.
- **Menambah cabang**: ubah `CABANG_VALID` di `Code.gs`, lalu tambahkan `<option>` di **dua** tempat pada `index.html`
  (daftar cabang di form login dan daftar sheet di panel unduh rekap admin).

## Jadwal input per cabang (Admin)

- Admin mengatur tanggal-tanggal yang diizinkan untuk tiap cabang. **Tanpa tanggal = cabang ditutup.**
- Pada hari yang tidak terdaftar (zona waktu WIB), **simpan stok dan pencocokan ditolak** dengan pesan jadwal berikutnya.
- Unduh rekap tetap bisa dilakukan kapan saja. Maksimal 400 tanggal per cabang.
- Sheet uji `tes_input` tidak terkena jadwal.

## Mode uji Admin

- Admin **tidak menyentuh data cabang**. Semua aksi admin diarahkan ke sheet `tes_input`.
- Admin dapat memilih **peran uji** (Kasir atau Verifikator) untuk menguji alur dua pihak.
- Ekspor rekap oleh admin bisa memilih `tes_input` atau cabang (hanya baca).

## Notifikasi selisih & pencocokan

- Lonceng di pojok kanan atas (sebelah tombol tema) hanya untuk Kasir dan Verifikator. Badge = jumlah produk yang
  sudah diinput KEDUA peran tetapi nilainya berbeda. Urutan daftar: selisih terlama lebih dulu
  ("sejak" = waktu input terakhir dari kedua peran).
- Aplikasi mengecek server tiap `POLL_SECONDS` detik (`config.js`; bawaan kode 60, minimum 5), hanya saat tab terlihat.
  Server men-cache hasil hitungan selisih selama 60 detik (cache dihapus otomatis saat ada simpan/pencocokan).
  Pada `config.js` yang disertakan nilainya masih **10 (untuk uji coba)**; naikkan ke 60 untuk pemakaian harian.
- **Pencocokan butuh persetujuan dua pihak.** Kasir dan Verifikator masing-masing mengajukan nilai yang valid
  (klik baris → isi nilai → "Sudah yakin?"):
  1. Baru satu pihak mengajukan → pengajuan disimpan sementara, **sheet tidak berubah**.
  2. Kedua pihak mengajukan nilai **sama** → sheet ditulis: baris awal diwarnai oranye (nilai tidak diubah, kolom H
     ditandai `SELISIH`), satu baris `REKONSILIASI` hijau disisipkan tepat di bawahnya (kolom H mencatat siapa,
     kapan, nilai awal, dan nilai valid).
  3. Kedua pihak mengajukan nilai **berbeda** → kedua pengajuan dibatalkan, sheet tidak berubah, ulangi dari awal.
- Jika nilai produk berubah (ada input baru) saat pengajuan berjalan, pengajuan lama dibatalkan.
- Rekap, notifikasi, dan Input SnD selalu membaca baris TERAKHIR tiap produk.
- Input susulan setelah rekonsiliasi dicatat di baris baru berlabel `LANJUTAN` (baris rekonsiliasi tidak pernah diubah).

## Toggle Pencocokan Verifikator (Admin)

- Hanya role **ADMIN** yang melihat tombol toggle di panel admin. Muncul konfirmasi saat mematikan maupun mengaktifkan.
- Status **disimpan di server** (Script Property `TOGGLE_VERIFIKATOR`) dan berlaku untuk **semua cabang**.
  `localStorage` hanya salinan lokal; nilai dari server yang dipakai saat aplikasi dimuat.
- Badge **Verif: AKTIF / NONAKTIF** tampil untuk semua pengguna.
- Tombol berubah teks sesuai status:
  - `Matikan Pencocokan Verifikator` → pencocokan Kasir ↔ Verifikator **AKTIF** (default).
  - `Aktifkan Pencocokan Verifikator` → pencocokan **MATI**.
- Saat MATI:
  - **Login Verifikator ditolak** oleh server dan pilihan peran Verifikator dinonaktifkan di form login.
  - Modal Pencocokan Selisih tidak dapat dibuka dan lonceng notifikasi disembunyikan.
  - Aksi pencocokan diblokir di frontend.
  - Input SnD hanya mensyaratkan Kasir sudah input (tanpa menunggu Verifikator).
- Fitur input stok Kasir tetap bekerja normal baik toggle ON maupun OFF.

## Sumber data Master produk (Supabase)

Sejak fase 3, **satu-satunya** sumber produk adalah tabel `public.products` (Supabase) yang dipakai
bersama dua aplikasi lain, lewat view read-only `public.v_pos_catalog` (SQL: `supabase/v_pos_catalog.sql`).
Sheet `Master` **tidak lagi dibaca atau ditulis**: isinya hanya arsip. Perubahan dan penambahan produk
dilakukan hanya di Supabase.

- `master` → GAS membaca `v_pos_catalog` (`code`, `name`, `price`, `isbn`), 1.000 baris per permintaan,
lalu menyimpannya di CacheService (JSON → gzip → base64, potongan 90 KB). Satu muat penuh ±2,5 MB
untuk 29.400 produk aktif; muat berikutnya dilayani dari cache.
- `master_versi` → cek versi murah (±200 byte): jumlah produk aktif + `updated_at` terakhir di view.
GAS memakai versi ini untuk memutuskan cache daftar masih sah atau tidak, jadi perubahan harga dari
aplikasi lain langsung terpakai tanpa menunggu `MASTER_CACHE_MENIT`. Versi juga dikirim di jawaban
`master` (`versi`) supaya HP bisa membandingkan cache-nya sendiri.
- `simpan` → nama dan harga diambil per kode langsung dari `products` (cache 10 menit, kuncinya ikut
versi master sehingga harga baru tidak tertahan), bukan dari HP. Harga pada baris aktif di sheet ikut
diperbarui ke harga master terbaru; baris `REKONSILIASI` tetap tidak diubah (jejak audit).
Jawaban `simpan` memuat `produk_id` dan `harga` yang dipakai, dan aplikasi menyegarkan harga di layar
dengan nilai itu. Produk nonaktif (`is_active = false`) ditolak dengan pesan jelas.
- `tambah_produk` → INSERT ke `products` (`code`, `name`, `price`, `is_active = true`); `attributes`
dibiarkan `'[]'` sehingga tidak menimpa data dua aplikasi lain. Kode yang sudah ada tidak diduplikasi;
balapan antar perangkat ditangani unique `products_code_key`.
- Tidak ada lagi Script Property `SUMBER_MASTER` dan tidak ada rollback master ke sheet. Kode lama
`masterSheet_` / `masterProdukSheet_` sudah dihapus, jadi tidak mungkin lagi diam-diam membaca sheet.

Script Properties tambahan:

| Nama | Isi |
|---|---|
| `SUPABASE_URL` | `https://xxxx.supabase.co` — Project URL (Project Settings → API); akhiran `/rest/v1` dibuang otomatis |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role key (bukan anon key) |
| `MASTER_CACHE_MENIT` | opsional 5–360, umur daftar master di cache (bawaan 240) |

Deploy fase 3: jalankan `supabase/v_pos_catalog.sql` (sekali) → isi `SUPABASE_URL` dan
`SUPABASE_SERVICE_ROLE_KEY` → deploy versi baru `Code.gs`. Setelah itu master produk langsung
dilayani Supabase; properti `SUMBER_MASTER` (bila masih ada) diabaikan dan boleh dihapus.

Bila status aplikasi menulis `Gagal memuat data master: SUPABASE_URL ...`, penyebabnya **isi properti**
itu, bukan data produk — cache HP tidak perlu dibersihkan. Nilai yang diterima: `https://xxxx.supabase.co`,
dengan/tanpa akhiran `/rest/v1`, dengan/tanpa tanda kutip, alamat dasbor
`https://supabase.com/dashboard/project/xxxx`, atau project ref saja. Pesan
`SUPABASE_URL tidak dikenali: "..."` menampilkan nilai yang sedang terpasang, jadi bisa langsung dikoreksi.
Jangan pakai URL dasbor `https://supabase.com` tanpa bagian `/project/...` dan jangan pakai anon key.

Bila status menulis `Anda tidak memiliki izin untuk memanggil UrlFetchApp.fetch`, penyebabnya izin
`script.external_request` belum pernah disetujui akun pemilik deploy (aplikasi baru mulai memanggil
Supabase di fase 3). Perbaikan:

1. Buka editor Apps Script → pilih fungsi `ujiIzinSupabase` → **Run** → **Review permissions** →
   **Allow**. Fungsi ini hanya membaca satu baris `v_pos_catalog` dan mencatat status HTTP-nya.
2. **Deploy → Manage deployments → ✏️ → New version → Deploy**; pastikan *Execute as* = **Me**.
3. Opsional tapi disarankan: tempel isi `apps-script/appsscript.json` ke manifest editor
   (Project Settings → centang *Show "appsscript.json" manifest file*). Manifest itu menyebut izin
   secara eksplisit (`spreadsheets` + `script.external_request`), jadi izin baru tidak lagi
   "terlewat" saat kode berubah.

Izin hanya perlu disetujui sekali per akun pemilik deploy; setelah itu `master`, `master_versi`,
`simpan`, dan `tambah_produk` bisa memanggil Supabase.

Uji dan pantau:

- Aksi `diagnostik_master` (khusus admin, **hanya baca**) melaporkan URL dan peran kunci
(`service_role`), jumlah baris view, waktu tanggap, umur cache, dan opsional hasil cari satu kode.
Opsi `banding` membandingkan kode dengan sheet `Master` **arsip**; berguna untuk audit terakhir,
tapi hasilnya tidak memengaruhi aplikasi. Tidak menulis ke sheet maupun ke tabel.
- Buka `tools/uji-supabase.html` di browser (file bantu lokal, tidak ikut di-deploy), isi Web app URL
dan PIN Admin, lalu tekan tombol 1–4. Tombol 2 mengosongkan cache dulu supaya waktu muat penuh terukur.
- Setelah deploy, lakukan satu `simpan` dan satu `tambah_produk` dari HP, lalu pastikan baris masuk ke
tab sheet cabang dan produk baru muncul di `products`.
- Uji harga basi: ubah `price` satu produk di Supabase (atau lewat aplikasi lain), lalu buka aplikasi di
HP yang masih memegang cache. Status harus berpindah ke `· server HH:MM` (bukan `· versi cocok`) dan
kartu produk menampilkan harga baru; `diagnostik_master` menampilkan `versi.nilai` yang berlaku.

Catatan:

- **Egress** Supabase gratis 5 GB/bulan. Satu muat penuh ±2,5 MB, jadi 20 HP × 1×/hari ≈ 1,5 GB/bulan.
Naikkan `MASTER_CACHE_MENIT` bila mendekati batas, turunkan bila perubahan harga harus cepat terlihat.
Umur cache hanya memengaruhi **tampilan**; harga yang dicatat saat simpan selalu dibaca ulang dari tabel.
- Jangan memilih kolom `attributes` dari `products`: ±24 MB untuk 29.400 produk aktif.
- Sheet `Master` tidak perlu dihapus; simpan sebagai arsip (sebaiknya dijadikan read-only) dan jangan
diisi lagi karena perubahan di sana tidak akan terbaca aplikasi.

## Cache produk di HP (IndexedDB)

Supaya kasir tidak menunggu unduhan ±2,5 MB setiap membuka aplikasi, hasil `master` disimpan di
IndexedDB HP: database `scanstock`, satu record `daftar` berisi `{ waktu, jumlah, data }`.

- Saat halaman dibuka / login, aplikasi langsung memakai isi cache HP; status menjadi
`✅ Database Siap (N Produk Loaded) · cache HP HH:MM`.
- Kalau umur cache masih di bawah `MASTER_LOKAL_MENIT` (240 menit, di `index.html`) **dan** versinya
sama dengan server (`master_versi`), daftar tidak diunduh ulang — cukup satu panggilan ±200 byte.
Status menjadi `… · cache HP HH:MM · versi cocok`. Kalau versinya berbeda, daftar tetap diunduh ulang
walau umurnya masih muda, sehingga harga di HP tidak bisa tertinggal dari Supabase.
- Cache HP lama yang belum menyimpan versi diunduh ulang sekali setelah pembaruan ini.
- Kalau cache sudah lebih tua, atau pengguna menarik layar untuk refresh (`masterPaksa`), data HP tetap
ditampilkan lebih dulu lalu versi terbaru diminta di latar belakang; status berubah jadi `· server HH:MM`.
- Jaringan gagal: data HP tetap dipakai, status diberi akhiran `· gagal memperbarui: …`, sehingga scan,
pencarian, dan tampilan produk tetap jalan tanpa internet (hanya simpan yang butuh koneksi).
- Jawaban server yang kosong tidak menghapus data yang ada (hanya ditandai `· server mengirim daftar kosong`).
- Produk baru hasil `tambah_produk` langsung ikut ditulis ke cache HP, jadi tetap ada setelah aplikasi ditutup.
- Logout tidak menghapus cache (isinya katalog yang sama untuk semua cabang), jadi login berikutnya tetap instan.
- Mode privat / kuota penuh: penulisan cache gagal diam-diam dan aplikasi kembali ke perilaku lama, tanpa
pesan error ke kasir.

Catatan: 240 menit sengaja disamakan dengan `MASTER_CACHE_MENIT` di Apps Script. Angka itu kini hanya
batas pemakaian cache tanpa bertanya ke server; perubahan harga tetap terdeteksi lewat `master_versi`.
Harga yang dicatat saat `simpan` dibaca ulang di server, bukan dari cache HP.

`index.html` dan `public/index.html` adalah salinan identik — ubah keduanya bersamaan.

## Data cabang & laporan tetap di Google Sheets

Fase 3 hanya memindahkan **master produk**. Data operasional tiap cabang tetap ditulis dan dibaca
dari Google Spreadsheet yang sama seperti sebelumnya:

- `simpan` menulis qty + timestamp Kasir/Verifikator ke tab bernama cabang (`kranggan`, `katedral`,
  `santamaria`, `athanasius`, `antonius`, `paulus`; admin memakai `tes_input`). Satu tab per cabang,
  dalam satu spreadsheet. Tidak ada data cabang yang dikirim ke Supabase.
- `rekonsiliasi` menyisipkan baris `REKONSILIASI` di tab cabang; `notif`, `rekap`, dan `snd` membaca
  tab cabang yang sama. `snd_centang` tetap satu tab terpisah berisi kolom `cabang`.
- **Ekspor rekap** (tombol unduh) memanggil `rekap`, lalu membuat file `.xlsx` di HP dari data tab
  cabang. File itu tidak ditulis ke Google Drive; sumber laporannya tetap sheet cabang.
- Admin dapat membaca tab cabang mana pun lewat Ekspor Rekap, tetapi tidak pernah menulis ke tab
  cabang (semua aksi admin memakai `tes_input`).

Jadi tidak perlu memindahkan atau menyalin laporan: selama `Code.gs` versi fase 3 dipakai, tab
cabang dan `snd_centang` bekerja persis seperti sebelumnya. Yang berubah hanya asal daftar produk.

## Tambah produk manual (produk tidak ada di database)

- Jika scan atau pencarian ketik tidak menemukan produk, langsung muncul **pop-up "Produk Tidak Ditemukan"** di tengah
  layar (tidak perlu scroll halaman); **Batal** menutupnya. Setelah Batal, scanner mengabaikan kode yang sama selama
  ±4 detik agar pop-up tidak muncul berulang. Formulirnya berisi **Kode produk** (kode yang dicari terisi otomatis), **Nama produk**,
  **Harga**, dan dropdown **Kategori** (Buku Kanisius, Buku Non Kanisius, Eksternal; kode alfanumerik 10 karakter
  otomatis Eksternal).
- Saat **Simpan**, server melakukan INSERT ke tabel `products` (Supabase): `code`, `name`, `price`,
  `is_active = true`. Kolom `attributes` dibiarkan `'[]'` agar data dua aplikasi lain tidak tertimpa.
  Sheet `Master` tidak lagi disentuh.
- Validasi (server): kode 3-30 huruf/angka tanpa spasi atau tanda baca (disimpan huruf besar), nama 2-120 karakter, harga
  bilangan bulat 0 sampai 1.000.000.000, kategori wajib. Harga **wajib ≥ 1 Rupiah** untuk produk aktif
  (constraint `products_active_price_chk`). Kode yang sudah ada tidak diduplikasi; data yang ada dipakai.
- Setelah tersimpan, produk langsung bisa dicari dan di-scan, lalu modal input jumlah terbuka dengan kategori sudah terpilih;
  kategori itu ikut tercatat di kolom `kategori` tab sheet cabang saat jumlah disimpan.
- Hanya Kasir dan Verifikator (admin lewat peran uji), mengikuti jadwal input cabang. Perlu internet (tidak masuk antrean offline).
  Pelaku penambahan tidak dicatat di tabel karena skema `products` dipakai bersama dan tidak boleh diubah.

## Modal input produk

- Setelah produk ditemukan (scan kamera, foto, ketik kode, atau pilih dari daftar), muncul **modal di tengah layar**
  berisi ID, nama, harga, kolom Jumlah (bawaan 1), dan pilihan kategori.
- Produk berkode alfanumerik 10 karakter (mis. `1123LB0001`) otomatis berkategori Eksternal.
- **Simpan** menutup modal lalu menampilkan pesan hasil; **Batal** menutup modal dan kamera lanjut memindai.
- Kamera berhenti sementara selama modal terbuka. Jika jadwal input cabang sedang tutup, tombol Simpan dinonaktifkan.

## Input SnD (khusus Kasir)

- Menampilkan produk per **kode supplier** = karakter ke-5 dan ke-6 kode produk (mis. `1123LB0001` → `LB`). Isi tepat 2 karakter.
- Hanya produk yang jumlahnya **sudah valid** yang tampil: kedua peran sudah input dan nilainya sama
  (hasil pencocokan atau memang sama sejak awal). Produk yang belum valid dihitung sebagai "belum".
  Saat toggle pencocokan MATI, cukup Kasir yang sudah input.
- Tanda centang (✓) muncul pada produk yang QR-nya sudah dibuka. Centang **disimpan di server** pada sheet
  `snd_centang` (kolom `cabang`, `kode_produk`, `waktu`, `oleh`; dibuat otomatis), per cabang (admin: `tes_input`), sehingga
  tidak hilang saat aplikasi ditutup, besok hari, atau berganti perangkat. Centang dimuat tiap kali Input SnD dibuka.
  Jika koneksi putus, centang tertahan dan dikirim ulang pada centang berikutnya atau saat SnD dibuka lagi.
  Untuk memulai siklus baru: tombol **Hapus semua centang** di layar pilihan kategori (menghapus untuk cabang itu saja),
  atau hapus barisnya langsung di sheet. Setelah QR ditutup, tampilan **tetap di daftar produk**
  selama masih ada produk yang belum bercentang di daftar itu (mis. supplier `JR`); jika halaman yang tampil sudah
  tercentang semua, tampilan pindah ke halaman yang masih punya produk belum bercentang. Kembali ke pilihan kategori
  hanya jika semua produk sudah bercentang, atau daftar hanya berisi satu produk.
- Fitur ini hanya membaca, tidak menyimpan apa pun ke sheet.

## QR Code dengan perintah "Enter"

- Tombol tampilkan QR di layar SnD membuat QR berformat `KODE` atau `KODE|JUMLAH`, diakhiri karakter
  **Carriage Return (`\r`)**.
- Saat QR discan scanner barcode (mode keyboard wedge), scanner mengetik isi QR lalu menekan **Enter** otomatis,
  sehingga kursor pindah ke kolom/baris berikutnya. Contoh isi: `ITEM001|5` + Enter (dikirim sebagai `ITEM001|5\r`).
- Perilaku ini bergantung pada konfigurasi scanner handheld. Beberapa scanner memfilter karakter kontrol;
  pastikan scanner diatur mengirim suffix Enter setelah scan.

## Pencarian produk (ketik)

- Tidak peka huruf besar/kecil (`1123lb0001` = `1123LB0001`). Spasi dan tanda minus diabaikan.
- Urutan: kode persis (produk_id atau ISBN) → kode yang BERAKHIRAN dengan yang diketik (`23lb0001`, `lb0001`)
  → kode yang memuat yang diketik. **Minimal 3 karakter** untuk pencarian sebagian.
- Jika cocok dengan lebih dari satu produk, muncul daftar pilihan (maksimal 50 baris, bagian yang diketik disorot).
- Scanner kamera/foto tetap memakai kode persis (tidak sebagian), supaya hasil scan tidak salah produk.

## Rekap (unduh Excel)

- Tombol unduh di bar bawah membuka modal **Ekspor Rekap** untuk semua peran. File `.xlsx` berisi perbandingan Kasir vs
  Verifikator, satu baris per produk (nilai terakhir, setelah rekonsiliasi).
- **Sheet**: Kasir/Verifikator selalu cabangnya sendiri. Admin memilih `tes_input` atau salah satu cabang (hanya baca,
  tidak mengubah data).
- **Rentang tanggal (opsional)**: kosongkan untuk semua data. Filter memakai **tanggal input terakhir** tiap produk
  (yang lebih baru antara waktu Kasir dan waktu Verifikator, zona WIB, batas awal dan akhir ikut). Produk yang belum punya
  waktu input tidak ikut saat filter dipakai. Format salah atau "Dari" setelah "Sampai" ditolak server.
- Kolom: `produk_id`, `nama_produk`, `harga`, `qty_kasir`, `qty_verifikator`, `selisih` (rumus D−E), `Kategori`,
  `waktu_kasir`, `waktu_verifikator`, `keterangan`. Baris yang selisihnya tidak nol diberi latar abu-abu muda;
  judul dibekukan dan ada filter otomatis.
- Nama file: `Rekap_Perbandingan_<SHEET>_<tanggal>.xlsx`, dengan akhiran `_<dari>_sd_<sampai>`, `_sejak_<dari>`,
  atau `_sampai_<sampai>` sesuai filter.
- Pustaka `exceljs` dimuat hanya saat tombol Ekspor dipakai.
- Ekspor hanya membaca tab sheet cabang; tidak ada laporan yang dipindahkan ke Supabase atau ditulis ke Drive.

## Warna

Palet: `#000000`, `#DFDEDC`, `#464545`, `#00ACAC` (teal), `#A6A7A2`. Semua warna ada di blok `:root` (terang) dan
`[data-theme="dark"]` (gelap) di `index.html`. Teal dipakai sebagai latar tombol dengan teks hitam; untuk teks/garis
di mode terang dipakai `--accent-text` (teal lebih gelap) agar kontras minimal 4.5:1. Warna merah (selisih/peringatan)
sengaja di luar palet karena bermakna peringatan.

## Catatan

- Setelah mengubah file aplikasi (`index.html`, dll.), naikkan nomor `CACHE` di `sw.js` (saat ini `scanstock-v13`,
  jadi berikutnya `v14`) agar HP mengambil versi terbaru.
- Setelah mengubah `Code.gs`, selalu buat versi deployment baru (Deploy > Manage deployments > Edit > New version).
- Aplikasi memerlukan internet. Jika penyimpanan stok gagal karena koneksi, input masuk antrean offline di browser
  (badge offline tampil) dan dikirim otomatis saat koneksi kembali atau aplikasi dibuka lagi.
