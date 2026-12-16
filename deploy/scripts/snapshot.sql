-- Dijitai Finans — salt okunur veri özeti (yayın öncesi/sonrası karşılaştırma). Yazma yapmaz.
-- Çıktı tutar toplamları ve özet karmaları içerir; yalnız sunucuda, root erişimli dizinde saklanır.
\pset format unaligned
\pset tuples_only on
\pset fieldsep '|'
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT 'count', table_name,
  (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I', table_name), false, true, '')))[1]::text
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'
ORDER BY 2;
SELECT 'acc', "moneyAccountId", SUM(amount) FROM journal_line WHERE "moneyAccountId" IS NOT NULL GROUP BY 2 ORDER BY 2;
SELECT 'kind', "tenantId", kind, SUM(amount) FROM journal_line GROUP BY 2,3 ORDER BY 2,3;
SELECT 'cp', "counterpartyId", "businessId", kind, SUM(amount) FROM journal_line WHERE "counterpartyId" IS NOT NULL GROUP BY 2,3,4 ORDER BY 2,3,4;
SELECT 'md5_lines', md5(coalesce(string_agg(id::text||amount::text||kind::text||"businessId"::text||date::text, ',' ORDER BY id), '')) FROM journal_line;
SELECT 'md5_journal', md5(coalesce(string_agg(id::text||type||date::text||coalesce("reversedById"::text,''), ',' ORDER BY id), '')) FROM journal;
SELECT 'md5_cp', md5(coalesce(string_agg(id::text||name||kind::text, ',' ORDER BY id), '')) FROM counterparty;
SELECT 'md5_emp', md5(coalesce(string_agg(e.id::text||e."fullName"||coalesce(e."monthlySalary"::text,'')||e."businessId"::text, ',' ORDER BY e.id), '')) FROM employee e;
SELECT 'md5_acc', md5(coalesce(string_agg(a.id::text||a.name||a.kind::text||a."businessId"::text||a.active::text, ',' ORDER BY a.id), '')) FROM money_account a;
SELECT 'unbalanced', count(*) FROM (SELECT "journalId", "businessId" FROM journal_line GROUP BY 1,2 HAVING sum(amount) <> 0) x;
COMMIT;
