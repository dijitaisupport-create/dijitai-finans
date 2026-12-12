-- Dijitai Finans — üretim veritabanı ve rolleri (yalnız bu ürün için).
-- Sunucuda postgres süper kullanıcısıyla, migration'lardan ÖNCE bir kez çalıştırılır:
--   install-app.sh parolaları psql'e standart girdiden \set ile verir (komut satırında görünmez).
-- Parolalar komut satırında değil, gizli dosyadan okunmalı (DEPLOYMENT.md §4).
-- Diğer Dijitai ürünlerinin veritabanı ve rollerine dokunmaz.

CREATE ROLE finans_owner LOGIN PASSWORD :'owner_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 5;
CREATE ROLE finans_app   LOGIN PASSWORD :'app_pw'   NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 40;
-- Yedek rolü: pg_dump RLS'li tabloları tam okuyabilmek için BYPASSRLS ister; yalnız SELECT hakkı vardır.
-- CREATEDB yalnız geri yükleme testinin geçici veritabanı içindir. Giriş yalnız yerel peer kimliğiyle (pg_hba).
CREATE ROLE finans_backup LOGIN NOSUPERUSER CREATEDB NOCREATEROLE BYPASSRLS CONNECTION LIMIT 3;

CREATE DATABASE finans_prod OWNER finans_owner ENCODING 'UTF8' LC_COLLATE 'C.UTF-8' LC_CTYPE 'C.UTF-8' TEMPLATE template0;
REVOKE ALL ON DATABASE finans_prod FROM PUBLIC;
GRANT CONNECT ON DATABASE finans_prod TO finans_app, finans_backup;
ALTER DATABASE finans_prod SET timezone TO 'UTC';
ALTER ROLE finans_app SET statement_timeout = '30s';
ALTER ROLE finans_app SET idle_in_transaction_session_timeout = '60s';

\connect finans_prod
CREATE EXTENSION IF NOT EXISTS btree_gist;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
-- Sonraki migration'larda eklenen tablolar için varsayılan haklar; kısıtlamalar migration'larda yeniden uygulanır.
ALTER DEFAULT PRIVILEGES FOR ROLE finans_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO finans_app;
ALTER DEFAULT PRIVILEGES FOR ROLE finans_owner IN SCHEMA public GRANT SELECT ON TABLES TO finans_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE finans_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO finans_app;
GRANT USAGE ON SCHEMA public TO finans_backup;
