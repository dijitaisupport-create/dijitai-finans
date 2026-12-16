-- Paket 08: şube masrafında ödeme kaynağı genişler (ekleyici; mevcut satırlar CASH/EMPLOYEE olarak geçerli kalır).
-- COMPANY_CARD = şirket kartı (kart borcu), CREDIT = veresiye alım (tedarikçiye borç). Yalnız CASH şube kasasını azaltır.
-- Geri dönüş: eski sürüm yalnız CASH/EMPLOYEE yazar; yeni türde satır varsa eski kod onları "kasa dışı" olarak gösterir.
ALTER TABLE "branch_expense" DROP CONSTRAINT be_values;
ALTER TABLE "branch_expense" ADD CONSTRAINT be_values CHECK ("amount" > 0 AND "paidFrom" IN ('CASH', 'EMPLOYEE', 'COMPANY_CARD', 'CREDIT') AND ("paidFrom" <> 'EMPLOYEE' OR "employeeId" IS NOT NULL)
  AND "status" IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED') AND ("status" = 'APPROVED') = ("journalId" IS NOT NULL)
  AND "reimbursedAmount" >= 0 AND "reimbursedAmount" <= "amount" AND ("paidFrom" = 'EMPLOYEE' OR "reimbursedAmount" = 0)
  AND char_length("description") BETWEEN 2 AND 300 AND ("decisionNote" IS NULL OR char_length("decisionNote") <= 300));
