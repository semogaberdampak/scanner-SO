-- ============================================================================
-- ScanStock - view read-only untuk sumber Master Produk (fase 1)
--
-- Jalankan SEKALI di Supabase > SQL Editor pada project yang dipakai bersama
-- aplikasi lain. Aman: hanya menambah view, tidak mengubah tabel `products`.
--
-- Kenapa perlu view:
--   Kolom `products.attributes` berisi 24 MB untuk 29.400 produk aktif
--   (rata-rata 853 byte/produk), sedangkan ScanStock hanya butuh ISBN
--   (key "prod ISBN"). Tanpa view, satu muat master = 24 MB egress.
-- ============================================================================

create or replace view public.v_pos_catalog
with (security_invoker = true) as
select
  p.code,
  p.name,
  p.price,
  nullif(
    coalesce(
      (select a ->> 'v'
         from jsonb_array_elements(p.attributes) a
        where a ->> 'k' = 'prod ISBN'
        limit 1),
      '-'
    ),
    ''
  ) as isbn,
  p.updated_at
from public.products p
where p.is_active;

-- View baru di schema public otomatis dapat grant untuk anon/authenticated
-- (default privilege Supabase). ScanStock memakai service_role yang bypass RLS,
-- jadi akses publik ditutup agar katalog tidak bisa ditarik dengan anon key.
revoke all on public.v_pos_catalog from anon, authenticated;

-- Supaya view langsung dikenali REST (tanpa ini bisa muncul 404 PGRST205
-- sampai PostgREST reload schema sendiri).
notify pgrst, 'reload schema';

-- ============================================================================
-- PEMERIKSAAN SETELAH MEMBUAT VIEW
-- ============================================================================

-- 1. Jumlah baris harus 29.400 (produk aktif per 27 Nov 2026)
select count(*) as baris_view from public.v_pos_catalog;

-- 2. Perkiraan berat payload satu muat penuh (tanpa attributes) - target < 4 MB
select
  pg_size_pretty(sum(
    length(code) + length(name) + coalesce(length(isbn), 0) + 24
  )::bigint) as perkiraan_payload,
  count(*) filter (where isbn is not null) as punya_isbn
from public.v_pos_catalog;

-- 3. service_role harus bisa membaca view (taruh key di luar repo saat menjalankan)
--    curl -s -H "apikey: <SERVICE_ROLE_KEY>" -H "Authorization: Bearer <SERVICE_ROLE_KEY>" \
--      "https://<project>.supabase.co/rest/v1/v_pos_catalog?select=code,name,price,isbn&limit=2"

-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- drop view if exists public.v_pos_catalog;
