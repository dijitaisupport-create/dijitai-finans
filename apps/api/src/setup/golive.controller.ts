import { Body, Controller, ForbiddenException, Get, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate, isoDate, uuid } from '../common/validate';
import { Auth, CenterStaff, Roles } from '../auth/decorators';
import { AuthContext, canSeeBusiness, hasPermission } from '../auth/context';
import { LedgerService } from '../ledger/ledger.service';
import { quotaOverview } from '../common/quota';
import { storageReport } from '../common/storage';

/** Önerilen başlangıç: kullanıcının hedefi 1 Ocak 2027 (kayıtlı tarih yoksa öneri olarak gösterilir, kaydedilmez) */
const SUGGESTED_START = '2027-01-01';
const amount = z.union([z.string(), z.number()]).transform((v) => { const t = String(v).trim().replace(/\s/g, ''); return t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t; }).refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v) && Number(v) > 0, 'Tutar sıfırdan büyük olmalı');
const OpenItemDto = z
  .object({
    businessId: uuid,
    counterpartyId: uuid,
    side: z.enum(['PAYABLE', 'RECEIVABLE']),
    amount,
    date: isoDate.optional(),
    dueDate: isoDate.nullable().optional(),
    documentNo: z.string().trim().max(40).optional(),
    note: z.string().trim().max(300).optional(),
    idempotencyKey: z.string().min(8).max(100),
  })
  .strict();

export type ReadyState = 'done' | 'todo' | 'check' | 'optional' | 'na';
interface Item { key: string; title: string; state: ReadyState; detail: string; href: string }

/**
 * Gerçek kullanıma hazırlık: işletme bazında başlangıç kontrol listesi ve açılıştaki açık borç/alacak girişi.
 * Durumlar yalnız veritabanındaki gerçek kayıtlardan hesaplanır; örnek veri üretilmez.
 * Çift sayım engeli LedgerService.assertOpeningOrder içindedir (açılıştan önceye hareket, hareketten sonraya açılış girilemez).
 */
@Controller('kurulum')
export class GoLiveController {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  /** Paket 10: lisans ve kullanım (yalnız merkez yöneticisi görür; sınırları yalnız Dijitai sunucu komutuyla değiştirir) */
  @Roles('CENTER_ADMIN')
  @Get('lisans')
  license(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, (tx) => quotaOverview(tx));
  }

  /** Paket 10.1: dosya alanı envanteri (yalnız sayı ve bayt; dosya adı/içerik yok) */
  @Roles('CENTER_ADMIN')
  @Get('depolama')
  storage(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, (tx) => storageReport(tx));
  }

  @CenterStaff()
  @Get('baslangic')
  readiness(@Auth() ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const setting = await tx.controlSetting.findFirst({ select: { startDate: true } });
      const startDate = fmtDate(setting?.startDate ?? null);
      const start = startDate ?? SUGGESTED_START;
      const businesses = (await tx.business.findMany({ where: { active: true }, orderBy: { name: 'asc' } })).filter((b) => canSeeBusiness(ctx.scope, b.id));
      const ids = businesses.map((b) => b.id);
      if (!ids.length) return { startDate, suggestedStart: SUGGESTED_START, businesses: [], group: await this.group(tx), ready: false, missing: 0 };
      const [branches, users, accounts, openings, openItems, history, cps] = await Promise.all([
        tx.$queryRaw<{ businessId: string; branchId: string }[]>`SELECT "businessId", "branchId" FROM branch_assignment WHERE "validFrom" <= ${start}::date AND ("validTo" IS NULL OR "validTo" >= ${start}::date)`,
        tx.user.findMany({ where: { status: 'ACTIVE', role: { in: ['CENTER_ADMIN', 'FINANCE_STAFF'] } }, select: { role: true, scopes: { select: { businessId: true, branchId: true } } } }),
        tx.moneyAccount.findMany({ where: { active: true, kind: { in: ['CASH', 'BANK'] }, businessId: { in: ids } }, select: { id: true, name: true, kind: true, businessId: true, branchId: true } }),
        tx.$queryRaw<{ accountId: string; date: Date }[]>`SELECT l."moneyAccountId" "accountId", MIN(j.date) date FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
          WHERE j.type = 'OPENING' AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL AND l."moneyAccountId" IS NOT NULL GROUP BY 1`,
        tx.$queryRaw<{ businessId: string; kind: string; n: bigint; total: string; first: Date }[]>`SELECT l."businessId", l.kind::text kind, COUNT(*) n, SUM(ABS(l.amount))::text total, MIN(j.date) first FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
          WHERE j.type IN ('OPENING_PAYABLE','OPENING_RECEIVABLE') AND l.kind IN ('PAYABLE','RECEIVABLE') AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL GROUP BY 1, 2`,
        // Başlangıçtan önceki hareketler (açılış hariç): açılışsız hesaplarda başlangıç bakiyesine dahil edilmesi gerekenleri gösterir
        tx.$queryRaw<{ accountId: string; n: bigint }[]>`SELECT l."moneyAccountId" "accountId", COUNT(*) n FROM journal_line l JOIN journal j ON j.id = l."journalId" AND j."tenantId" = l."tenantId"
          WHERE l."moneyAccountId" IS NOT NULL AND l.date < ${start}::date AND j.type <> 'OPENING' AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL GROUP BY 1`,
        tx.counterparty.count({ where: { active: true } }),
      ]);
      const openingOf = new Map(openings.map((o) => [o.accountId, fmtDate(o.date)!]));
      const historyOf = new Map(history.map((h) => [h.accountId, Number(h.n)]));
      const rows = businesses.map((b) => {
        const accs = accounts.filter((a) => a.businessId === b.id);
        const cash = accs.filter((a) => a.kind === 'CASH');
        const bank = accs.filter((a) => a.kind === 'BANK');
        const noOpening = accs.filter((a) => !openingOf.has(a.id));
        const offDate = accs.filter((a) => openingOf.has(a.id) && openingOf.get(a.id) !== start);
        const preHistory = accs.filter((a) => !openingOf.has(a.id) && (historyOf.get(a.id) ?? 0) > 0);
        const staff = users.filter((u) => u.role === 'FINANCE_STAFF' && u.scopes.some((s) => s.businessId === b.id || (!!s.branchId && branches.some((x) => x.branchId === s.branchId && x.businessId === b.id))));
        const pay = openItems.find((o) => o.businessId === b.id && o.kind === 'PAYABLE');
        const rec = openItems.find((o) => o.businessId === b.id && o.kind === 'RECEIVABLE');
        const brCount = branches.filter((x) => x.businessId === b.id).length;
        const items: Item[] = [
          { key: 'firma', title: 'Firma', state: 'done', detail: b.standalone ? 'Firmasız nakit birimi' : b.name, href: '/isletmeler' },
          { key: 'sube', title: 'Şubeler', state: b.standalone ? 'na' : brCount ? 'done' : 'optional', detail: b.standalone ? 'Nakit biriminde şube açılmaz' : brCount ? `${brCount} şube` : 'Şube yok; işletme tek yerdeyse sorun değil', href: '/isletmeler' },
          { key: 'kullanici', title: 'Kullanıcılar', state: staff.length ? 'done' : 'optional', detail: staff.length ? `${staff.length} finans çalışanı` : 'Yalnız merkez yöneticisi giriş yapabilir', href: '/kullanicilar' },
          { key: 'kasa', title: 'Kasa', state: cash.length ? 'done' : 'todo', detail: cash.length ? `${cash.length} kasa` : 'Kasa tanımlı değil', href: '/hesaplar' },
          { key: 'banka', title: 'Banka', state: b.standalone ? 'na' : bank.length ? 'done' : 'todo', detail: b.standalone ? 'Nakit biriminde banka yok' : bank.length ? `${bank.length} banka hesabı` : 'Banka hesabı tanımlı değil', href: '/hesaplar' },
          (() => {
            // Hesabın açılışı yok ve hareketi de yok: eksik. Açılışı yok ama hareketi var: başlangıç bakiyesi sıfır kabul edilmiş, kontrol edilmeli.
            const missingAll = noOpening.filter((a) => !preHistory.includes(a));
            const names = (l: typeof accs) => l.map((a) => a.name).join(', ');
            const parts: string[] = [];
            if (missingAll.length) parts.push(`Açılışı girilmeyen: ${names(missingAll)}.`);
            if (preHistory.length) parts.push(`Hareketi olup açılışı olmayan: ${names(preHistory)}; ilk bakiye sıfır kabul ediliyor, doğru değilse ilk hareketten önceki güne açılış girin.`);
            if (offDate.length) parts.push(`Açılışı ${start} dışında bir tarihte: ${offDate.map((a) => `${a.name} (${openingOf.get(a.id)})`).join(', ')}; sonraki hareketler de sistemdeyse sorun yok.`);
            return {
              key: 'acilis', title: 'Açılış bakiyeleri',
              state: (!accs.length || missingAll.length ? 'todo' : preHistory.length || offDate.length ? 'check' : 'done') as ReadyState,
              detail: !accs.length ? 'Önce kasa ve banka hesabı ekleyin' : parts.length ? parts.join(' ') : `${accs.length} hesabın açılışı ${start} tarihinde`,
              href: '/kurulum#adim-5',
            };
          })(),
          { key: 'cari', title: 'Cariler', state: cps ? 'done' : 'todo', detail: cps ? `Grupta ${cps} cari` : 'Tedarikçi ve müşteri kartı yok', href: '/cariler' },
          { key: 'borc', title: 'Açık borçlar', state: pay ? 'done' : b.standalone ? 'optional' : 'check', detail: pay ? `${pay.n} cari, toplam ${core.money(pay.total).toFixed(2)} TL` : 'Başlangıçta ödenmemiş tedarikçi borcu yoksa bu adım boş kalabilir', href: '/kurulum#acik-kalemler' },
          { key: 'alacak', title: 'Açık alacaklar', state: rec ? 'done' : 'optional', detail: rec ? `${rec.n} cari, toplam ${core.money(rec.total).toFixed(2)} TL` : 'Başlangıçta tahsil edilmemiş alacak yoksa boş kalır', href: '/kurulum#acik-kalemler' },
        ];
        return { businessId: b.id, name: b.shortName, standalone: b.standalone, items, missing: items.filter((i) => i.state === 'todo').length, toCheck: items.filter((i) => i.state === 'check').length };
      });
      const missing = rows.reduce((s, r) => s + r.missing, 0) + (startDate ? 0 : 1);
      return { startDate, suggestedStart: SUGGESTED_START, businesses: rows, group: await this.group(tx), ready: missing === 0, missing };
    });
  }

  /** Grup düzeyi: başlangıç tarihi ve örnek (sentetik) veri izi. Canlıda örnek veri bulunmamalı. */
  private async group(tx: Tx) {
    const synthetic = await tx.$queryRaw<{ n: bigint }[]>`SELECT (SELECT COUNT(*) FROM business WHERE name ILIKE '%(sentetik)%') + (SELECT COUNT(*) FROM counterparty WHERE name ILIKE '%(sentetik)%') n`;
    return { syntheticRecords: Number(synthetic[0].n) };
  }

  @Roles('CENTER_ADMIN')
  @Put('baslangic-tarihi')
  setStart(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = z.object({ startDate: isoDate }).strict().parse(body);
    if (!dto.startDate.endsWith('-01')) throw new DomainError('Başlangıç tarihi bir ayın ilk günü olmalı (ör. 2027-01-01); dönem karşılaştırmaları ay başından çalışır', 'START_NOT_MONTH_START');
    return this.db.tx(ctx, async (tx) => {
      const before = await tx.controlSetting.findFirst({ select: { startDate: true } });
      await tx.controlSetting.upsert({ where: { tenantId: ctx.tenantId }, create: { tenantId: ctx.tenantId, startDate: dateOf(dto.startDate), updatedById: ctx.userId }, update: { startDate: dateOf(dto.startDate), updatedById: ctx.userId, updatedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'golive.start_date', entity: 'control_setting', entityId: ctx.tenantId, data: { from: fmtDate(before?.startDate ?? null), to: dto.startDate } } });
      return { startDate: dto.startDate };
    });
  }

  @CenterStaff()
  @Get('acik-kalemler')
  openItems(@Auth() ctx: AuthContext, @Query('businessId') businessId?: string) {
    if (businessId) uuid.parse(businessId);
    return this.db.tx(ctx, async (tx) => {
      const rows = await tx.$queryRaw<{ journalId: string; businessId: string; date: Date; dueDate: Date | null; type: string; documentNo: string | null; memo: string | null; counterpartyId: string; counterparty: string; amount: string }[]>`
        SELECT j.id "journalId", l."businessId", j.date, j."dueDate", j.type, j."documentNo", j.memo, c.id "counterpartyId", c.name counterparty, ABS(l.amount)::text amount
        FROM journal j JOIN journal_line l ON l."journalId" = j.id AND l."tenantId" = j."tenantId" AND l.kind IN ('PAYABLE','RECEIVABLE')
        JOIN counterparty c ON c.id = l."counterpartyId" AND c."tenantId" = l."tenantId"
        WHERE j.type IN ('OPENING_PAYABLE','OPENING_RECEIVABLE') AND j."reversedById" IS NULL AND j."reversalOfId" IS NULL
        ORDER BY c.name, j.date`;
      return {
        items: rows
          .filter((r) => canSeeBusiness(ctx.scope, r.businessId) && (!businessId || r.businessId === businessId))
          .map((r) => ({ journalId: r.journalId, businessId: r.businessId, side: r.type === 'OPENING_PAYABLE' ? 'PAYABLE' : 'RECEIVABLE', date: fmtDate(r.date), dueDate: fmtDate(r.dueDate), documentNo: r.documentNo, note: r.memo, counterpartyId: r.counterpartyId, counterparty: r.counterparty, amount: core.money(r.amount).toFixed(2) })),
      };
    });
  }

  /** Açılıştaki açık borç veya alacak: gider/gelir oluşturmaz; ödemesi ve tahsilatı normal akıştan yapılır */
  @CenterStaff()
  @Post('acik-kalem')
  addOpenItem(@Auth() ctx: AuthContext, @Body() body: unknown) {
    const dto = OpenItemDto.parse(body);
    if (!hasPermission(ctx, 'approve')) throw new ForbiddenException({ message: 'Açılış kayıtları onay izni gerektirir', code: 'PERMISSION_REQUIRED' });
    return this.db.tx(ctx, async (tx) => {
      const setting = await tx.controlSetting.findFirst({ select: { startDate: true } });
      const date = dto.date ?? fmtDate(setting?.startDate ?? null);
      if (!date) throw new DomainError('Önce sisteme başlangıç tarihini belirleyin', 'START_DATE_REQUIRED');
      if (date > core.todayInTz() && date !== fmtDate(setting?.startDate ?? null)) throw new DomainError('Açılış tarihi gelecekte olamaz (başlangıç tarihi hariç)', 'FUTURE_DATE');
      const cp = await tx.counterparty.findUnique({ where: { id: dto.counterpartyId }, select: { name: true } });
      if (!cp) throw new DomainError('Cari bulunamadı', 'INVALID_REFERENCE', 404);
      const draft = core.openingOpenItem({ businessId: dto.businessId, date, side: dto.side, counterpartyId: dto.counterpartyId, amount: dto.amount });
      const r = await this.ledger.post(tx, ctx, draft, {
        idempotencyKey: `opening-item:${dto.idempotencyKey}`,
        counterpartyId: dto.counterpartyId,
        dueDate: dto.dueDate ?? null,
        documentNo: dto.documentNo || null,
        memo: dto.note || `Açılış ${dto.side === 'PAYABLE' ? 'borcu' : 'alacağı'}: ${cp.name}`,
      });
      return { journalId: r.id, created: r.created, date };
    });
  }
}
