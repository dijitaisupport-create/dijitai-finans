import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '../generated/prisma/client';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { uuid } from '../common/validate';
import { Auth, CenterStaff, RequirePermission, Roles } from '../auth/decorators';
import { AuthContext, inScope } from '../auth/context';

export const KINDS = ['NETTEFATURA', 'LUCA', 'GENRESMAN', 'BANK', 'POS', 'MEAL_CARD', 'DEPO_OPERASYON'] as const;
type Kind = (typeof KINDS)[number];
const MODES = ['NONE', 'FILE', 'API'] as const;
type Mode = (typeof MODES)[number];

/** Sistem tanımı: ad, dosya aktarım yolu, varsayılan aktarım yolu ve API'nin bu sürümde gerçekten var olup olmadığı */
const DEF: Record<Kind, { name: string; what: string; defaultMode: Mode; fileRoute: string | null; apiClient: false; apiNote: string }> = {
  NETTEFATURA: { name: 'NetteFatura (İşNet e-Fatura)', what: 'Gelen ve giden e-Fatura', defaultMode: 'FILE', fileRoute: '/e-fatura', apiClient: false, apiNote: 'İşNet servis bağlantısı için sunucu IP adresinin VKN ile eşlenmesi gerekir. Bu sürümde servis istemcisi yok; faturalar XML/ZIP dosyasıyla aktarılır.' },
  LUCA: { name: 'Luca', what: 'Muhasebe dışa aktarımı', defaultMode: 'FILE', fileRoute: '/aktarim', apiClient: false, apiNote: 'Luca için doğrulanmış API erişimi yok; dışa aktarım dosyasıyla (CSV/XLSX) aktarılır.' },
  GENRESMAN: { name: 'Genresman', what: 'Satış ve stok dışa aktarımı', defaultMode: 'FILE', fileRoute: '/aktarim', apiClient: false, apiNote: 'Genresman için doğrulanmış API erişimi yok; dışa aktarım dosyasıyla aktarılır.' },
  BANK: { name: 'Bankalar', what: 'Banka hesap hareketleri', defaultMode: 'FILE', fileRoute: '/aktarim', apiClient: false, apiNote: 'Banka API bağlantısı (açık bankacılık) bu sürümde yok; ekstre dosyasıyla aktarılır.' },
  POS: { name: 'POS', what: 'Kartlı satışların bankaya geçişi', defaultMode: 'FILE', fileRoute: '/aktarim', apiClient: false, apiNote: 'POS sağlayıcısı API bağlantısı bu sürümde yok; geçişler banka ekstresinden "POS geçişi" olarak işlenir.' },
  MEAL_CARD: { name: 'Yemek kartları', what: 'Yemek kartı tahsilatları', defaultMode: 'NONE', fileRoute: '/aktarim', apiClient: false, apiNote: 'Yemek kartı şirketleri için API bağlantısı yok; ödemeler banka ekstresinde tahsilat olarak aktarılır.' },
  DEPO_OPERASYON: { name: 'Depo Operasyon', what: 'Mal kabulü ve irsaliyeler', defaultMode: 'NONE', fileRoute: '/mal-kabul', apiClient: false, apiNote: 'Depo Operasyon mal kabulünü Finans sözleşme ucuna gönderebilir (doğrudan veritabanı bağlantısı yok). Gönderim için Depo Operasyon tarafında geliştirme ve servis hesabı gerekir.' },
};
const SOURCE_LABEL: Partial<Record<Kind, string>> = { LUCA: 'Luca dışa aktarımı', GENRESMAN: 'Genresman dışa aktarımı', BANK: 'Banka ekstresi' };

const PutDto = z
  .object({
    mode: z.enum(MODES),
    /** Sır olmayan ayarlar: ortam (test/canlı) ve not. Parola, anahtar vb. bu ekrandan alınmaz. */
    environment: z.enum(['TEST', 'LIVE']).optional(),
    note: z.string().trim().max(200).optional(),
  })
  .strict();

interface Stats {
  lastSuccessAt: string | null;
  lastError: { at: string; message: string } | null;
  imported: number | null;
  duplicates: number | null;
  pending: number | null;
  pendingAmount: string | null;
  unit: string;
  retry: null | { kind: 'OPEN_IMPORT'; href: string; label: string };
}

/**
 * Entegrasyon merkezi: işletme bazında her dış sistemin aktarım yolu ve gerçek aktarım istatistikleri. Hiçbir bağlantı
 * gerçek API çağrısı başarılı olmadan "bağlı" veya "çalışıyor" gösterilmez. Bu sürümde API istemcisi yoktur; "Bağlantıyı
 * dene" dışarı istek göndermez, denemeyi ve nedeni kaydeder.
 */
@Controller('entegrasyonlar')
export class IntegrationsController {
  constructor(private readonly db: PrismaService) {}

  @CenterStaff()
  @Get()
  list(@Auth() ctx: AuthContext, @Query('businessId') businessId?: string) {
    if (businessId) uuid.parse(businessId);
    return this.db.tx(ctx, async (tx) => {
      const businesses = (await tx.business.findMany({ where: { ...(businessId ? { id: businessId } : {}) }, select: { id: true, name: true, standalone: true }, orderBy: { name: 'asc' } })).filter((b) => inScope(ctx.scope, b.id));
      const ids = businesses.map((b) => b.id);
      const rows = await tx.integrationConnection.findMany({ where: { businessId: { in: ids } } });
      const stats = await this.stats(tx, ids);
      return {
        canEdit: ctx.role === 'CENTER_ADMIN',
        businesses: businesses.map((b) => ({
          id: b.id,
          name: b.name,
          connections: KINDS.map((k) => {
            const r = rows.find((x) => x.businessId === b.id && x.kind === k);
            const mode = (r?.mode as Mode | undefined) ?? DEF[k].defaultMode;
            const s = stats.get(`${b.id}:${k}`) ?? null;
            return {
              kind: k,
              name: DEF[k].name,
              what: DEF[k].what,
              mode,
              status: statusOf(k, mode, r ?? null, s),
              api: { available: DEF[k].apiClient, note: DEF[k].apiNote, state: r?.apiState ?? 'NOT_VERIFIED', attempts: r?.attempts ?? 0, lastAttemptAt: r?.lastAttemptAt?.toISOString() ?? null, lastError: r?.lastError ?? null, environment: (r?.config as { environment?: string } | undefined)?.environment ?? null },
              note: (r?.config as { note?: string } | undefined)?.note ?? null,
              fileRoute: DEF[k].fileRoute,
              stats: s,
            };
          }),
        })),
      };
    });
  }

  @Roles('CENTER_ADMIN')
  @Put(':businessId/:kind')
  put(@Auth() ctx: AuthContext, @Param('businessId') businessId: string, @Param('kind') kind: string, @Body() body: unknown) {
    uuid.parse(businessId);
    const k = this.kind(kind);
    const d = PutDto.parse(body ?? {});
    return this.db.tx(ctx, async (tx) => {
      await this.business(tx, ctx, businessId);
      const config = { ...(d.environment ? { environment: d.environment } : {}), ...(d.note ? { note: d.note } : {}) } as Prisma.InputJsonValue;
      const r = await tx.integrationConnection.upsert({
        where: { tenantId_businessId_kind: { tenantId: ctx.tenantId, businessId, kind: k } },
        create: { tenantId: ctx.tenantId, businessId, kind: k, mode: d.mode, config, updatedById: ctx.userId },
        // Aktarım yolu değişince önceki API doğrulaması geçersiz olur
        update: { mode: d.mode, config, updatedById: ctx.userId, ...(d.mode !== 'API' ? { apiState: 'NOT_VERIFIED', lastApiSuccessAt: null } : {}) },
      });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'integration.update', entity: 'integration_connection', entityId: r.id, data: { kind: k, mode: d.mode, environment: d.environment ?? null } } });
      return { ok: true };
    });
  }

  /**
   * Elle yeniden deneme / bağlantı testi. Bu sürümde API istemcisi olmadığı için dışarı istek gönderilmez; deneme ve neden
   * kaydedilir, durum "doğrulanmadı" kalır. Dosya ile aktarımda yeniden deneme aktarım ekranından yapılır.
   */
  @CenterStaff()
  @RequirePermission('import')
  @HttpCode(200)
  @Post(':businessId/:kind/dene')
  retry(@Auth() ctx: AuthContext, @Param('businessId') businessId: string, @Param('kind') kind: string) {
    uuid.parse(businessId);
    const k = this.kind(kind);
    return this.db.tx(ctx, async (tx) => {
      await this.business(tx, ctx, businessId);
      const r = await tx.integrationConnection.findUnique({ where: { tenantId_businessId_kind: { tenantId: ctx.tenantId, businessId, kind: k } } });
      if (!r || r.mode !== 'API') throw new DomainError('Bu bağlantı dosya ile aktarılıyor. Yeniden denemek için dosyayı aktarım ekranından yükleyin.', 'NOT_API', 409);
      const message = DEF[k].apiClient ? 'Bağlantı denenemedi' : `Bağlantı doğrulanamadı: ${DEF[k].apiNote}`;
      const now = new Date();
      await tx.integrationConnection.update({ where: { id: r.id }, data: { attempts: r.attempts + 1, lastAttemptAt: now, lastError: message.slice(0, 500), lastErrorAt: now, apiState: 'NOT_VERIFIED' } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'integration.retry', entity: 'integration_connection', entityId: r.id, data: { kind: k, ok: false } } });
      return { ok: false, verified: false, message };
    });
  }

  private kind(k: string): Kind {
    const v = k.toUpperCase();
    if (!(KINDS as readonly string[]).includes(v)) throw new NotFoundException({ message: 'Bilinmeyen bağlantı türü', code: 'NOT_FOUND' });
    return v as Kind;
  }

  private async business(tx: Tx, ctx: AuthContext, id: string) {
    const b = await tx.business.findUnique({ where: { id }, select: { id: true } });
    if (!b || !inScope(ctx.scope, b.id)) throw new NotFoundException({ message: 'İşletme bulunamadı', code: 'NOT_FOUND' });
  }

  /** Gerçek kayıtlardan istatistik (işletme × sistem). Kaynağı olmayan ölçü null döner; sıfır olarak uydurulmaz. */
  private async stats(tx: Tx, ids: string[]): Promise<Map<string, Stats>> {
    const out = new Map<string, Stats>();
    if (!ids.length) return out;
    const iso = (d: Date | null) => d?.toISOString() ?? null;

    // Dosya aktarımları (Luca, Genresman, banka)
    const batches = await tx.$queryRaw<{ businessId: string; sourceLabel: string; posted: bigint; dups: bigint; pending: bigint; lastOk: Date | null }[]>`
      SELECT "businessId", "sourceLabel", COALESCE(SUM("postedCount") FILTER (WHERE status = 'COMMITTED'), 0) posted,
        COALESCE(SUM("duplicateCount") FILTER (WHERE status = 'COMMITTED'), 0) dups, COUNT(*) FILTER (WHERE status = 'PREVIEW') pending,
        MAX("committedAt") "lastOk"
      FROM import_batch WHERE "businessId" = ANY(${ids}::uuid[]) GROUP BY 1, 2`;
    const errs = await tx.$queryRaw<{ businessId: string; sourceLabel: string; fileName: string; errorCount: number; createdAt: Date; id: string }[]>`
      SELECT DISTINCT ON ("businessId", "sourceLabel") "businessId", "sourceLabel", "fileName", "errorCount", "createdAt", id
      FROM import_batch WHERE "businessId" = ANY(${ids}::uuid[]) AND "errorCount" > 0 AND status <> 'CANCELLED' ORDER BY "businessId", "sourceLabel", "createdAt" DESC`;
    const previews = await tx.$queryRaw<{ businessId: string; sourceLabel: string; id: string }[]>`
      SELECT DISTINCT ON ("businessId", "sourceLabel") "businessId", "sourceLabel", id FROM import_batch
      WHERE "businessId" = ANY(${ids}::uuid[]) AND status = 'PREVIEW' ORDER BY "businessId", "sourceLabel", "createdAt" DESC`;
    for (const b of ids) {
      for (const k of ['LUCA', 'GENRESMAN', 'BANK'] as const) {
        const row = batches.find((x) => x.businessId === b && x.sourceLabel === SOURCE_LABEL[k]);
        const e = errs.find((x) => x.businessId === b && x.sourceLabel === SOURCE_LABEL[k]);
        const p = previews.find((x) => x.businessId === b && x.sourceLabel === SOURCE_LABEL[k]);
        out.set(`${b}:${k}`, {
          lastSuccessAt: iso(row?.lastOk ?? null),
          lastError: e ? { at: e.createdAt.toISOString(), message: `${e.fileName}: ${e.errorCount} satır aktarılamadı` } : null,
          imported: row ? Number(row.posted) : 0,
          duplicates: row ? Number(row.dups) : 0,
          pending: row ? Number(row.pending) : 0,
          pendingAmount: null,
          unit: 'hareket',
          retry: p ? { kind: 'OPEN_IMPORT', href: `/aktarim/${p.id}`, label: 'Bekleyen aktarımı aç' } : e ? { kind: 'OPEN_IMPORT', href: `/aktarim/${e.id}`, label: 'Hatalı satırları gör' } : null,
        });
      }
    }

    // e-Fatura (NetteFatura kaynaklı dosyalar)
    const inv = await tx.$queryRaw<{ businessId: string; n: bigint; pending: bigint; lastOk: Date | null }[]>`
      SELECT "businessId", COUNT(*) n, COUNT(*) FILTER (WHERE status = 'PENDING') pending, MAX("createdAt") "lastOk"
      FROM e_invoice WHERE "businessId" = ANY(${ids}::uuid[]) AND source = 'NetteFatura' GROUP BY 1`;
    const up = await tx.$queryRaw<{ entityId: string; dups: bigint; lastErrAt: Date | null; lastErrN: number | null }[]>`
      SELECT "entityId"::text "entityId", COALESCE(SUM((data->>'duplicates')::int), 0) dups,
        MAX("createdAt") FILTER (WHERE (data->>'errors')::int > 0) "lastErrAt",
        (ARRAY_AGG((data->>'errors')::int ORDER BY "createdAt" DESC) FILTER (WHERE (data->>'errors')::int > 0))[1] "lastErrN"
      FROM audit_log WHERE action = 'einvoice.upload' AND "entityId"::text = ANY(${ids}::text[]) GROUP BY 1`;
    for (const b of ids) {
      const r = inv.find((x) => x.businessId === b);
      const u = up.find((x) => x.entityId === b);
      out.set(`${b}:NETTEFATURA`, {
        lastSuccessAt: iso(r?.lastOk ?? null),
        lastError: u?.lastErrAt ? { at: u.lastErrAt.toISOString(), message: `${u.lastErrN} dosya okunamadı` } : null,
        imported: r ? Number(r.n) : 0,
        duplicates: u ? Number(u.dups) : 0,
        pending: r ? Number(r.pending) : 0,
        pendingAmount: null,
        unit: 'fatura',
        retry: null,
      });
    }

    // POS: banka ekstresinden işlenen POS geçişleri ve bekleyen POS bakiyesi
    const pos = await tx.$queryRaw<{ businessId: string; n: bigint; lastOk: Date | null }[]>`
      SELECT b."businessId", COUNT(*) n, MAX(b."committedAt") "lastOk" FROM import_row r JOIN import_batch b ON b.id = r."batchId" AND b."tenantId" = r."tenantId"
      WHERE b."businessId" = ANY(${ids}::uuid[]) AND r."postAs" = 'POS_SETTLEMENT' AND r.status = 'POSTED' GROUP BY 1`;
    const posBal = await tx.$queryRaw<{ businessId: string; s: string | null; accounts: bigint }[]>`
      SELECT a."businessId", SUM(l.amount)::text s, COUNT(DISTINCT a.id) accounts FROM money_account a LEFT JOIN journal_line l ON l."moneyAccountId" = a.id AND l."tenantId" = a."tenantId"
      WHERE a.kind = 'POS_PENDING' AND a."businessId" = ANY(${ids}::uuid[]) GROUP BY 1`;
    for (const b of ids) {
      const r = pos.find((x) => x.businessId === b);
      const bal = posBal.find((x) => x.businessId === b);
      out.set(`${b}:POS`, { lastSuccessAt: iso(r?.lastOk ?? null), lastError: null, imported: r ? Number(r.n) : 0, duplicates: null, pending: null, pendingAmount: bal ? (bal.s ?? '0.00') : null, unit: 'POS geçişi', retry: null });
    }

    // Depo Operasyon: sözleşme ucundan gelen mal kabulleri
    const dep = await tx.$queryRaw<{ businessId: string; n: bigint; lastOk: Date | null }[]>`
      SELECT "businessId", COUNT(*) n, MAX("createdAt") "lastOk" FROM goods_receipt WHERE "businessId" = ANY(${ids}::uuid[]) AND source = 'DEPO_OPERASYON' GROUP BY 1`;
    const depDup = await tx.$queryRaw<{ businessId: string; n: bigint }[]>`
      SELECT data->>'businessId' "businessId", COUNT(*) n FROM audit_log WHERE action = 'goods_receipt.external_duplicate' AND data->>'businessId' = ANY(${ids}::text[]) GROUP BY 1`;
    for (const b of ids) {
      const r = dep.find((x) => x.businessId === b);
      out.set(`${b}:DEPO_OPERASYON`, { lastSuccessAt: iso(r?.lastOk ?? null), lastError: null, imported: r ? Number(r.n) : 0, duplicates: Number(depDup.find((x) => x.businessId === b)?.n ?? 0), pending: null, pendingAmount: null, unit: 'mal kabulü', retry: null });
    }
    // Yemek kartı: ayrı kayıt türü yok; istatistik üretilmez (sıfır gösterilmez)
    return out;
  }
}

/** Dürüst durum: API doğrulanmadan "bağlı" denmez. Dosya yolunda veri yoksa "henüz aktarım yok". */
export function statusOf(k: Kind, mode: Mode, r: { apiState: string; lastApiSuccessAt: Date | null; lastError: string | null } | null, s: Stats | null): { tone: 'good' | 'info' | 'warning' | 'neutral' | 'critical'; label: string; detail: string } {
  if (mode === 'NONE') return { tone: 'neutral', label: 'Kullanılmıyor', detail: 'Bu işletmede bu sistemden veri alınmıyor.' };
  if (mode === 'API') {
    if (r?.apiState === 'VERIFIED' && r.lastApiSuccessAt) return { tone: 'good', label: 'Bağlı', detail: `Son başarılı bağlantı ${r.lastApiSuccessAt.toISOString()}` };
    return { tone: 'warning', label: 'Doğrulanmadı', detail: r?.lastError ?? DEF[k].apiNote };
  }
  if (k === 'MEAL_CARD') return { tone: 'info', label: 'Banka ekstresiyle', detail: 'Yemek kartı ödemeleri banka ekstresinde tahsilat olarak aktarılır; ayrı istatistik yok.' };
  const has = !!s?.lastSuccessAt || (s?.imported ?? 0) > 0;
  if (!has) return { tone: 'warning', label: 'Henüz aktarım yok', detail: 'Dosya ile aktarım seçili ama bu işletme için aktarılmış kayıt yok.' };
  if (s?.lastError && (!s.lastSuccessAt || s.lastError.at > s.lastSuccessAt)) return { tone: 'warning', label: 'Son aktarımda hata', detail: s.lastError.message };
  return { tone: 'info', label: 'Dosya ile aktarılıyor', detail: 'Kayıtlar dosya yüklenerek alınıyor (otomatik bağlantı yok).' };
}
