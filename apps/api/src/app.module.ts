import { ReceiptsController } from './receipts/receipts.controller';
import { PayrollController } from './employees/payroll.controller';
import { NotificationsController } from './notifications/notifications.controller';
import { NotificationsService } from './notifications/notifications.service';
import { OpsStatusService } from './ops/ops-status.service';
import { OpsController } from './ops/ops.controller';
import { UatController } from './uat/uat.controller';
import { AiController } from './ai/ai.controller';
import { AiDataService } from './ai/ai-data.service';
import { AiFindingsService } from './ai/findings.service';
import { AiAssistantService } from './ai/assistant.service';
import { AiGatewayService } from './ai/gateway.service';
import { PlanningController } from './planning/planning.controller';
import { PlanningService } from './planning/planning.service';
import { PartnersController } from './partners/partners.controller';
import { ControlSettingsController } from './settings/control-settings.controller';
import { DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { UploadFailureInterceptor } from './common/upload-failure.interceptor';
import { AppConfig, CONFIG } from './config';
import { PrismaService } from './common/prisma.service';
import { AllExceptionsFilter } from './common/errors';
import { AuthService } from './auth/auth.service';
import { AuthGuard } from './auth/auth.guard';
import { AuthController } from './auth/auth.controller';
import { QuickLoginService } from './auth/quick-login.service';
import { LoginCardsController } from './staff/login-cards.controller';
import { LedgerService } from './ledger/ledger.service';
import { OrgController } from './org/org.controller';
import { AccountsController } from './accounts/accounts.controller';
import { TransactionsController } from './transactions/transactions.controller';
import { TransfersController } from './transfers/transfers.controller';
import { ReconciliationController } from './reconciliation/reconciliation.controller';
import { PeriodsController } from './periods/periods.controller';
import { StockController } from './stock/stock.controller';
import { UsersController } from './users/users.controller';
import { ReportService } from './reports/report.service';
import { ReportsController } from './reports/reports.controller';
import { SummaryController } from './summary/summary.controller';
import { ImportsController } from './imports/imports.controller';
import { HealthController } from './health.controller';
import { GoLiveController } from './setup/golive.controller';
import { SetupController } from './setup/setup.controller';
import { CounterpartiesController } from './counterparties/counterparties.controller';
import { ExpensesController } from './expenses/expenses.controller';
import { EInvoicesController } from './einvoices/einvoices.controller';
import { LeasesController } from './leases/leases.controller';
import { EmployeesController } from './employees/employees.controller';
import { ProfitabilityController } from './profitability/profitability.controller';
import { BudgetController } from './budget/budget.controller';
import { LoansController } from './loans/loans.controller';
import { ForecastController } from './forecast/forecast.controller';
import { DocumentsController } from './documents/documents.controller';
import { DayEndController } from './dayend/dayend.controller';
import { IntercoController } from './interco/interco.controller';
import { CorrectionsController } from './corrections/corrections.controller';
import { BriefController } from './brief/brief.controller';
import { CashBookController } from './cashbook/cashbook.controller';
import { BillsController } from './bills/bills.controller';
import { PaymentPlanController } from './bills/payment-plan.controller';
import { AccountantReconController } from './reports/accountant-recon.controller';
import { AdisyonPassController, AdisyonStaffController, IntegrationClientsController } from './integrations/adisyon-pass.controller';
import { IntegrationService } from './settings/integration.service';
import { BranchPanelController } from './branchops/branch-panel.controller';
import { BranchCenterController } from './branchops/branch-center.controller';
import { BranchExpenseService } from './branchops/branch-expense.service';
import { BranchCashService } from './branchops/branch-cash.service';
import { DayEndService } from './branchops/day-end.service';
import { DayEndCenterController } from './branchops/day-end.controller';
import { OcrService } from './documents/ocr.service';
import { OcrLabController } from './documents/ocr-lab.controller';
import { StaffService } from './staff/staff.service';
import { StaffBranchController } from './staff/staff-branch.controller';
import { StaffCenterController } from './staff/staff-center.controller';
import { TeamBranchController, TeamCenterController, TeamStaffController } from './staff/team.controller';
import { TeamService } from './staff/team.service';
import { MobileService } from './mobile/mobile.service';
import { StaffWorkService } from './mobile/staff-work.service';
import { MobileStaffController } from './mobile/mobile-staff.controller';
import { MobileBranchController } from './mobile/mobile-branch.controller';
import { MobileCenterController } from './mobile/mobile-center.controller';
import { ShipmentCenterController, ShipmentIntegrationController, TerminalController } from './shipments/shipments.controller';
import { ShipmentService } from './shipments/shipment.service';
import { NfcService } from './shipments/nfc.service';
import { DataHealthService } from './reports/data-health.service';
import { IntegrationsController } from './integrations/integrations.controller';
import { ExternalDayController } from './integrations/external-day.controller';
import { ExternalDayService } from './integrations/external-day.service';
import { IntegrationSettingsController } from './settings/integration-settings.controller';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [ShipmentCenterController, ShipmentIntegrationController, TerminalController, HealthController, AuthController, OrgController, AccountsController, TransactionsController, TransfersController, ReconciliationController, PeriodsController, StockController, UsersController, ReportsController, SummaryController, ImportsController, SetupController,
    GoLiveController, CounterpartiesController, ExpensesController, EInvoicesController, LeasesController, EmployeesController, DocumentsController, ForecastController, LoansController, BudgetController, ProfitabilityController, DayEndController, IntercoController, CorrectionsController, BriefController, CashBookController, BillsController, PaymentPlanController, AccountantReconController, IntegrationClientsController, AdisyonPassController, AdisyonStaffController, ControlSettingsController, NotificationsController, PayrollController, ReceiptsController, IntegrationSettingsController, BranchPanelController, BranchCenterController, DayEndCenterController, IntegrationsController, OpsController, UatController, AiController, PartnersController, PlanningController, OcrLabController, StaffBranchController, StaffCenterController, LoginCardsController, MobileStaffController, MobileBranchController, MobileCenterController, TeamBranchController, TeamStaffController, TeamCenterController, ExternalDayController],
      providers: [
        { provide: CONFIG, useValue: config },
        PrismaService,
        AuthService,
        QuickLoginService,
        LedgerService,
        ReportService,
        DataHealthService,
        NotificationsService,
        OpsStatusService,
        AiDataService,
        PlanningService,
        AiGatewayService,
        AiFindingsService,
        AiAssistantService,
        IntegrationService,
        BranchExpenseService,
        BranchCashService,
        DayEndService,
        MobileService,
        StaffWorkService,
        ShipmentService,
        NfcService,
        OcrService,
        StaffService,
        TeamService,
        ExternalDayService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
        { provide: APP_INTERCEPTOR, useClass: UploadFailureInterceptor },
      ],
    };
  }
}
