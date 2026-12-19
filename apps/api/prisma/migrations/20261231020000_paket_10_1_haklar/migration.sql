-- Paket 10.1 — uygulama rolünün tablo haklarını test ortamında doğrulanan asgari kümeye indirir (yalnız hak; veri ve şema değişmez).
--
-- Neden: deploy/sql/01-roles.sql, finans_owner'ın açtığı her yeni tabloya finans_app için varsayılan olarak
-- SELECT, INSERT, UPDATE, DELETE veriyordu. Migration'lar yalnız gereken hakları açıkça verdiği için test ve geliştirme
-- veritabanlarında (varsayılan hak yok) uygulama rolü daha dar haklarla çalışır ve tüm testler bu dar haklarla geçer.
-- 01-roles.sql ile kurulan bir veritabanında ise 81 tabloda fazladan hak kalır (çoğu DELETE; ekleme-yalnız tasarlanan
-- belge içeriği, giriş hareketleri, teslim kayıtları, maaş geçmişi, izin ekleri ve tenant_plan dahil). Bu migration o
-- fazlayı geri alır ve finans_app için varsayılan tablo/dizi haklarını kaldırır. finans_backup'ın okuma hakları değişmez.
-- Hakkı zaten olmayan veritabanında (test/geliştirme) REVOKE etkisizdir.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finans_app') THEN
    REVOKE DELETE ON "ai_analysis_run", "ai_error", "ai_finding", "ai_finding_event", "ai_question", "ai_setting", "ai_usage", "allocation_rule", "branch_access_link", "branch_device", "branch_expense", "branch_setting", "cash_handover", "cash_remittance", "control_setting", "cost_behavior", "day_end_report", "day_end_revision", "department", "document", "employee_assignment", "employee_responsibility", "expected_delivery", "expected_delivery_line", "expense_draft", "expense_reimbursement", "goods_receipt", "integration_connection", "integration_setting", "job_role", "leave_request", "loan", "login_session", "notification", "notification_delivery", "notification_preference", "notification_run", "ocr_job", "partner", "pass_card", "passkey_credential", "payroll_cash_review", "personal_device", "plan_scenario", "pos_terminal", "quick_login_request", "responsibility_template", "schedule_week", "shift", "shift_template", "staff_login_card", "staff_task", "staff_task_rule", "staffing_need", "staffing_report", "uat_run", "uat_step_result", "user_invite", "work_break", "work_correction", "work_record" FROM finans_app;
    REVOKE INSERT, DELETE ON "ocr_control" FROM finans_app;
    REVOKE INSERT, UPDATE, DELETE ON "tenant_plan" FROM finans_app;
    REVOKE UPDATE ON "branch_expense_line", "goods_receipt_invoice", "ocr_test_run", "push_subscription" FROM finans_app;
    REVOKE UPDATE, DELETE ON "clock_event", "delivery_event", "delivery_receipt", "delivery_receipt_line", "document_content", "employee_pay_history", "goods_receipt_line", "interco_dismissal", "leave_attachment", "loan_installment", "login_event", "nfc_read", "physical_count", "staff_alert_ack" FROM finans_app;
    ALTER DEFAULT PRIVILEGES FOR ROLE finans_owner IN SCHEMA public REVOKE ALL ON TABLES FROM finans_app;
    ALTER DEFAULT PRIVILEGES FOR ROLE finans_owner IN SCHEMA public REVOKE ALL ON SEQUENCES FROM finans_app;
  END IF;
END $$;
