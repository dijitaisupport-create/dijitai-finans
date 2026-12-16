import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { assertBalanced, JournalDraft, reversal, UnbalancedJournalError, todayInTz } from '@dijitai-finans/core';
import { Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate } from '../common/validate';
import { AuthContext, canSeeInformal, inScope } from '../auth/context';
import { LedgerKind, Prisma } from '../generated/prisma/client';

const MONEY_KINDS = new Set(['CASH', 'BANK', 'POS_PENDING', 'BLOCKED']);

export interface PostMeta {
  idempotencyKey: string;
  memo?: string | null;
  transferId?: string | null;
  importRowId?: string | null;
  leaseId?: string | null;
  employeeId?: string | null;
  reversalOfId?: string | null;
  correctionReason?: string | null;
  /** Şubesiz satırlarda: CENTER (merkeze ait) veya UNALLOCATED (henüz dağıtılmamış) */
  allocation?: 'CENTER' | 'UNALLOCATED';
  /** Cari: RECEIVABLE/PAYABLE satırlarına yazılır (satırda ayrıca belirtilmemişse) */
  counterpartyId?: string | null;
  /** Vade tarihi (alacak/borç doğuran kayıtlarda) */
  dueDate?: string | null;
  /** Masraf kartı ve dönemi (YYYY-AA) */
  recurringExpenseId?: string | null;
  recurringPeriod?: string | null;
  /** Kira tahakkukunun dönemi (YYYY-AA) */
  rentPeriod?: string | null;
  /** Maaş ödemesinin ait olduğu ay (YYYY-AA) */
  salaryPeriod?: string | null;
  /** Kredi taksiti (ödeme kaydı) */
  loanInstallmentId?: string | null;
  /** Faturasız/belgesiz hareket. Verilmezse belgesiz kasaya dokunan kayıt faturasız sayılır. */
  invoiceless?: boolean;
  /** Fatura ve irsaliye numarası (alış kayıtlarında) */
  documentNo?: string | null;
  waybillNo?: string | null;
  /** Belgenin karşı tarafı (peşin alışta borç satırı olmasa da). Verilmezse counterpartyId */
  partyId?: string | null;
  /** Ortak (sermaye, ortak cari, kâr dağıtımı kayıtlarında zorunlu) */
  partnerId?: string | null;
  /** Kapsam kontrolünü sistem işlemleri için atla (ör. seed) */
  system?: boolean;
}

@Injectable()
export class LedgerService {
  /**
   * Dengeli, atomik ve tekrar denemeye dayanıklı kayıt. Aynı idempotencyKey ile
   * ikinci çağrı yeni hareket üretmez, mevcut kaydı döndürür.
   */
  async post(tx: Tx, ctx: Pick<AuthContext, 'tenantId' | 'userId' | 'scope'> & Partial<Pick<AuthContext, 'role' | 'permissions'>>, draft: JournalDraft, meta: PostMeta): Promise<{ id: string; created: boolean }> {
    const existing = await tx.journal.findUnique({ where: { tenantId_idempotencyKey: { tenantId: ctx.tenantId, idempotencyKey: meta.idempotencyKey } }, select: { id: true } });
    if (existing) return { id: existing.id, created: false };

    try {
      assertBalanced(draft);
    } catch (e) {
      if (e instanceof UnbalancedJournalError) throw new DomainError(e.message, 'UNBALANCED');
      throw e;
    }

    const bizIds = Array.from(new Set(draft.lines.map((l) => l.businessId)));
    const businesses = await tx.business.findMany({ where: { id: { in: bizIds } }, select: { id: true, currency: true, active: true } });
    if (businesses.length !== bizIds.length) throw new DomainError('İşletme bulunamadı veya kapsam dışında', 'INVALID_REFERENCE');

    const accIds = Array.from(new Set(draft.lines.filter((l) => MONEY_KINDS.has(l.kind)).map((l) => l.accountKey)));
    const accounts = await tx.moneyAccount.findMany({ where: { id: { in: accIds } } });
    const accById = new Map(accounts.map((a) => [a.id, a]));

    for (const l of draft.lines) {
      if (!meta.system && !inScope(ctx.scope, l.businessId, l.branchId)) {
        throw new ForbiddenException({ message: 'Bu işletme/şube için kayıt yetkiniz yok', code: 'OUT_OF_SCOPE' });
      }
      if (MONEY_KINDS.has(l.kind)) {
        const a = accById.get(l.accountKey);
        if (!a) throw new DomainError('Hesap bulunamadı', 'INVALID_REFERENCE');
        if (a.kind !== l.kind) throw new DomainError(`Hesap türü uyuşmuyor: ${a.name}`, 'ACCOUNT_KIND');
        if (a.businessId !== l.businessId) throw new DomainError(`${a.name} hesabı bu işletmeye ait değil`, 'ACCOUNT_BUSINESS');
        if (!a.active) throw new DomainError(`${a.name} hesabı pasif`, 'ACCOUNT_INACTIVE');
        const biz = businesses.find((b) => b.id === a.businessId)!;
        if (a.currency !== biz.currency) throw new DomainError('Farklı para birimi: doğrulanmış kur olmadan kayıt yapılamaz', 'CURRENCY');
      }
    }

    const informal = accounts.some((a) => a.informal);
    if (informal && !meta.system && !canSeeInformal({ role: ctx.role ?? 'OWNER', permissions: ctx.permissions })) {
      throw new ForbiddenException({ message: 'Belgesiz kasaya kayıt "Belgesiz kasalar" izni gerektirir', code: 'PERMISSION_REQUIRED', details: { permission: 'informal_cash' } });
    }

    const cpIds = Array.from(new Set(draft.lines.map((l) => (l.kind === 'RECEIVABLE' || l.kind === 'PAYABLE' ? (l.counterpartyId ?? meta.counterpartyId) : null)).filter(Boolean) as string[]));
    if (cpIds.length) {
      const cps = await tx.counterparty.findMany({ where: { id: { in: cpIds } } });
      if (cps.length !== cpIds.length) throw new DomainError('Cari bulunamadı', 'INVALID_REFERENCE');
      if (!meta.reversalOfId) {
        for (const l of draft.lines) {
          const id = l.counterpartyId ?? meta.counterpartyId;
          const cp = id && (l.kind === 'RECEIVABLE' || l.kind === 'PAYABLE') ? cps.find((c) => c.id === id)! : null;
          if (!cp) continue;
          if (!cp.active) throw new DomainError(`${cp.name} carisi pasif`, 'COUNTERPARTY_INACTIVE');
          if (l.kind === 'RECEIVABLE' && cp.kind === 'SUPPLIER') throw new DomainError(`${cp.name} tedarikçi olarak tanımlı; alacak için müşteri veya müşteri+tedarikçi olmalı`, 'COUNTERPARTY_KIND');
          if (l.kind === 'PAYABLE' && cp.kind === 'CUSTOMER') throw new DomainError(`${cp.name} müşteri olarak tanımlı; borç için tedarikçi veya müşteri+tedarikçi olmalı`, 'COUNTERPARTY_KIND');
        }
      }
    }
    if (meta.dueDate && meta.dueDate < draft.date) throw new DomainError('Vade tarihi kayıt tarihinden önce olamaz', 'DUE_DATE');

    const primaryBiz = draft.lines[0].businessId;
    const partyId = meta.partyId ?? meta.counterpartyId ?? null;
    if (partyId && !cpIds.includes(partyId) && !(await tx.counterparty.findUnique({ where: { id: partyId }, select: { id: true } }))) throw new DomainError('Cari bulunamadı', 'INVALID_REFERENCE');
    const documentNo = meta.documentNo?.trim() || null;
    if (documentNo && !meta.reversalOfId) {
      // Aynı fatura ikinci kez gider olmasın (eşzamanlı girişte veritabanı benzersiz dizini de reddeder)
      const dup = await tx.$queryRaw<{ id: string; date: Date }[]>`
        SELECT id, date FROM journal
        WHERE "businessId" = ${primaryBiz}::uuid AND "documentNo" IS NOT NULL AND upper(btrim("documentNo")) = upper(${documentNo})
          AND "reversalOfId" IS NULL AND "reversedById" IS NULL
          AND COALESCE("counterpartyId", '00000000-0000-0000-0000-000000000000'::uuid) = COALESCE(${partyId}::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
        LIMIT 1`;
      if (dup.length) throw new DomainError(`${documentNo} numaralı fatura bu işletmede ${partyId ? 'bu cari için ' : ''}${fmtDate(dup[0].date)} tarihinde zaten kayıtlı. Aynı fatura ikinci kez gider olmaz; düzeltmek için önceki kaydı ters çevirin.`, 'DUPLICATE_DOCUMENT', 409, { journalId: dup[0].id });
    }
    if (!meta.reversalOfId) await this.assertOpeningOrder(tx, ctx.tenantId, draft, meta.counterpartyId ?? null);
    const j = await tx.journal.create({
      data: {
        tenantId: ctx.tenantId,
        businessId: primaryBiz,
        type: draft.type,
        date: dateOf(draft.date),
        memo: meta.memo ?? draft.memo ?? null,
        idempotencyKey: meta.idempotencyKey,
        transferId: meta.transferId ?? null,
        importRowId: meta.importRowId ?? null,
        leaseId: meta.leaseId ?? null,
        employeeId: meta.employeeId ?? null,
        reversalOfId: meta.reversalOfId ?? null,
        correctionReason: meta.correctionReason ?? null,
        dueDate: meta.dueDate ? dateOf(meta.dueDate) : null,
        recurringExpenseId: meta.recurringExpenseId ?? null,
        recurringPeriod: meta.recurringExpenseId ? (meta.recurringPeriod ?? null) : null,
        rentPeriod: meta.leaseId && draft.type === 'RENT_ACCRUAL' ? (meta.rentPeriod ?? null) : null,
        salaryPeriod: meta.employeeId ? (meta.salaryPeriod ?? null) : null,
        loanInstallmentId: meta.loanInstallmentId ?? null,
        invoiceless: meta.invoiceless ?? informal,
        documentNo,
        counterpartyId: partyId,
        waybillNo: meta.waybillNo ?? null,
        partnerId: meta.partnerId ?? null,
        createdById: ctx.userId || null,
      },
      select: { id: true },
    });
    await tx.journalLine.createMany({
      data: draft.lines.map((l) => {
        const acc = MONEY_KINDS.has(l.kind) ? accById.get(l.accountKey)! : null;
        const branchId = l.branchId ?? acc?.branchId ?? null;
        return {
          tenantId: ctx.tenantId,
          journalId: j.id,
          businessId: l.businessId,
          date: dateOf(draft.date),
          kind: l.kind as LedgerKind,
          moneyAccountId: acc?.id ?? null,
          branchId,
          activityId: l.activityId ?? null,
          counterpartyBusinessId: l.counterpartyBusinessId ?? null,
          counterpartyId: l.kind === 'RECEIVABLE' || l.kind === 'PAYABLE' ? (l.counterpartyId ?? meta.counterpartyId ?? null) : null,
          category: l.category ?? null,
          allocation: branchId ? null : (meta.allocation ?? 'CENTER'),
          amount: l.amount,
        };
      }),
    });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId || null, action: 'journal.post', entity: 'journal', entityId: j.id, data: { type: draft.type, date: draft.date } } });
    return { id: j.id, created: true };
  }

  /** Gerekçeli ters kayıt. Orijinal kayıt silinmez. */
  /**
   * Açılış ve geçmiş hareketlerin çift sayılmasını engeller (ör. 1 Ocak 2027 başlangıcı):
   * - Bir hesabın (kasa/banka) veya carinin (işletme + borç/alacak) açılış kaydı varsa, açılış tarihinden önceye hareket girilemez;
   *   o dönemin sonucu açılış bakiyesine zaten dahildir.
   * - Açılış kaydı, önünde hareket olan hesaba veya cariye girilemez; ikinci açılış da girilemez (önce eskisi ters çevrilir).
   * Ters çevrilmiş kayıtlar (ve ters kayıtları) hesaba katılmaz.
   */
  private async assertOpeningOrder(tx: Tx, tenantId: string, draft: JournalDraft, metaCp: string | null) {
    const isOpening = draft.type === 'OPENING' || draft.type === 'OPENING_PAYABLE' || draft.type === 'OPENING_RECEIVABLE';
    const money = [...new Set(draft.lines.filter((l) => l.kind === 'CASH' || l.kind === 'BANK').map((l) => l.accountKey))];
    const items = [...new Map(draft.lines.filter((l) => (l.kind === 'PAYABLE' || l.kind === 'RECEIVABLE') && (l.counterpartyId ?? metaCp)).map((l) => {
      const k = { businessId: l.businessId, kind: l.kind, cp: (l.counterpartyId ?? metaCp)! };
      return [`${k.businessId}|${k.kind}|${k.cp}`, k];
    })).values()];
    if (!money.length && !items.length) return;
    if (isOpening) for (const k of [...money, ...items.map((x) => `${x.businessId}|${x.kind}|${x.cp}`)]) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`opening:${tenantId}:${k}`}))`;
    const live = Prisma.sql`j."reversedById" IS NULL AND j."reversalOfId" IS NULL`;
    const openingTypes = Prisma.sql`j.type IN ('OPENING','OPENING_PAYABLE','OPENING_RECEIVABLE')`;
    for (const acc of money) {
      if (isOpening) {
        const prev = await tx.$queryRaw<{ date: Date }[]>`SELECT j.date FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
          WHERE l."moneyAccountId" = ${acc}::uuid AND ${openingTypes} AND ${live} LIMIT 1`;
        if (prev.length) throw new DomainError(`Bu hesabın ${fmtDate(prev[0].date)} tarihli açılış bakiyesi zaten var. Değiştirmek için önce eski açılış kaydını ters çevirin.`, 'OPENING_EXISTS', 409);
        const before = await tx.$queryRaw<{ n: bigint; first: Date | null }[]>`SELECT COUNT(*) n, MIN(j.date) first FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
          WHERE l."moneyAccountId" = ${acc}::uuid AND l.date < ${draft.date}::date AND ${live}`;
        if (Number(before[0].n) > 0) throw new DomainError(`Bu hesapta açılış tarihinden önce ${before[0].n} hareket var (ilki ${fmtDate(before[0].first)}). Açılış bakiyesi bu hareketlerle birlikte iki kez sayılır. Açılışı ilk hareketten önceki bir tarihe girin veya önceki hareketleri ters çevirin.`, 'OPENING_AFTER_HISTORY', 422);
      } else {
        const op = await tx.$queryRaw<{ date: Date }[]>`SELECT j.date FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
          WHERE l."moneyAccountId" = ${acc}::uuid AND j.type = 'OPENING' AND ${live} AND j.date > ${draft.date}::date LIMIT 1`;
        if (op.length) throw new DomainError(`Bu hesabın açılış bakiyesi ${fmtDate(op[0].date)} tarihinde girildi; önceki tarihli hareket açılışa zaten dahildir ve iki kez sayılır. Hareketi açılış tarihine veya sonrasına girin.`, 'BEFORE_OPENING', 422);
      }
    }
    for (const it of items) {
      const kind = Prisma.sql`${it.kind}::"LedgerKind"`;
      if (isOpening) {
        const prev = await tx.$queryRaw<{ date: Date }[]>`SELECT j.date FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
          WHERE l."businessId" = ${it.businessId}::uuid AND l.kind = ${kind} AND l."counterpartyId" = ${it.cp}::uuid AND ${openingTypes} AND ${live} LIMIT 1`;
        if (prev.length) throw new DomainError(`Bu carinin bu işletmede ${fmtDate(prev[0].date)} tarihli açılış ${it.kind === 'PAYABLE' ? 'borcu' : 'alacağı'} zaten var. Değiştirmek için önce eski kaydı ters çevirin.`, 'OPENING_EXISTS', 409);
        const before = await tx.$queryRaw<{ n: bigint; first: Date | null }[]>`SELECT COUNT(*) n, MIN(j.date) first FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
          WHERE l."businessId" = ${it.businessId}::uuid AND l.kind = ${kind} AND l."counterpartyId" = ${it.cp}::uuid AND l.date < ${draft.date}::date AND ${live}`;
        if (Number(before[0].n) > 0) throw new DomainError(`Bu carinin açılış tarihinden önce ${before[0].n} kaydı var (ilki ${fmtDate(before[0].first)}). Açılış ${it.kind === 'PAYABLE' ? 'borcu' : 'alacağı'} bunlarla birlikte iki kez sayılır.`, 'OPENING_AFTER_HISTORY', 422);
      } else {
        const op = await tx.$queryRaw<{ date: Date }[]>`SELECT j.date FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
          WHERE l."businessId" = ${it.businessId}::uuid AND l.kind = ${kind} AND l."counterpartyId" = ${it.cp}::uuid AND ${openingTypes} AND ${live} AND j.date > ${draft.date}::date LIMIT 1`;
        if (op.length) throw new DomainError(`Bu carinin açılış ${it.kind === 'PAYABLE' ? 'borcu' : 'alacağı'} ${fmtDate(op[0].date)} tarihinde girildi; önceki tarihli fatura veya ödeme açılışa zaten dahildir ve iki kez sayılır.`, 'BEFORE_OPENING', 422);
      }
    }
  }

  async reverse(tx: Tx, ctx: AuthContext, journalId: string, reason: string, date?: string): Promise<{ id: string }> {
    const j = await tx.journal.findUnique({ where: { id: journalId }, include: { lines: true } });
    if (!j) throw new NotFoundException({ message: 'Kayıt bulunamadı', code: 'NOT_FOUND' });
    for (const l of j.lines) {
      if (!inScope(ctx.scope, l.businessId, l.branchId)) throw new ForbiddenException({ message: 'Bu kaydı düzeltme yetkiniz yok', code: 'OUT_OF_SCOPE' });
    }
    if (j.partnerId && !ctx.permissions?.includes('partners')) throw new ForbiddenException({ message: 'Ortak hareketini düzeltmek "Ortaklar ve sermaye" izni gerektirir', code: 'PERMISSION_REQUIRED', details: { permission: 'partners' } });
    if (j.reversalOfId) throw new DomainError('Ters kayıt yeniden ters çevrilemez; yeni kayıt girin', 'ALREADY_REVERSAL');
    if (j.reversedById) throw new DomainError('Bu kayıt zaten ters çevrilmiş', 'ALREADY_REVERSED');
    if (!reason || reason.trim().length < 5) throw new DomainError('Düzeltme gerekçesi en az 5 karakter olmalı', 'REASON_REQUIRED');
    const rdate = date ?? todayInTz();
    const draft = reversal(
      {
        type: j.type,
        date: fmtDate(j.date)!,
        lines: j.lines.map((l) => ({
          accountKey: l.moneyAccountId ?? l.kind,
          kind: l.kind,
          businessId: l.businessId,
          branchId: l.branchId,
          activityId: l.activityId,
          counterpartyBusinessId: l.counterpartyBusinessId,
          counterpartyId: l.counterpartyId,
          category: l.category,
          amount: l.amount.toString(),
        })),
      },
      rdate,
    );
    const allocation = (j.lines.find((l) => l.allocation)?.allocation as 'CENTER' | 'UNALLOCATED' | undefined) ?? 'CENTER';
    const r = await this.post(tx, ctx, draft, { idempotencyKey: `reversal:${j.id}`, memo: `Ters kayıt: ${reason.trim()}`, allocation, transferId: j.transferId, reversalOfId: j.id, correctionReason: reason.trim(), invoiceless: j.invoiceless, documentNo: j.documentNo, waybillNo: j.waybillNo, partyId: j.counterpartyId, partnerId: j.partnerId });
    await tx.journal.update({ where: { id: j.id }, data: { reversedById: r.id } });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'journal.reverse', entity: 'journal', entityId: j.id, data: { reason: reason.trim(), reversalId: r.id } } });
    return { id: r.id };
  }
}
