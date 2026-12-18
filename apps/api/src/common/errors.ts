import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Response } from 'express';
import { z, ZodError } from 'zod';
import { ScheduleError } from '@dijitai-finans/core';

// Paket 09: doğrulama iletileri Türkçe (zod'un yerleşik tr dil paketi); alan adları kullanıcıya anlaşılır etiketle yazılır
z.config(z.locales.tr());
const FIELD_LABEL: Record<string, string> = {
  amount: 'Tutar', categoryId: 'Gider başlığı', description: 'Açıklama', date: 'Tarih', counted: 'Sayılan tutar', cashSales: 'Nakit satış',
  paidFrom: 'Ödeme kaynağı', employeeId: 'Personel', counterpartyId: 'Cari', businessId: 'İşletme', branchId: 'Şube', accountId: 'Hesap',
  name: 'Ad', email: 'E-posta', password: 'Parola', note: 'Not', reason: 'Gerekçe', documentNo: 'Belge no', terminalNo: 'Terminal no',
  startsAt: 'Başlangıç', endsAt: 'Bitiş', weekStart: 'Hafta', employee: 'Personel', role: 'Görev',
};
/** "pos.0.amount" → "Tutar"; bilinmeyen alan teknik adla değil "Bir alan" olarak yazılır */
export function fieldLabel(path: (string | number | symbol)[]): string {
  const last = [...path].reverse().find((p) => typeof p === 'string') as string | undefined;
  return (last && FIELD_LABEL[last]) || 'Bir alan';
}

export class DomainError extends HttpException {
  constructor(message: string, code = 'DOMAIN_ERROR', status = HttpStatus.UNPROCESSABLE_ENTITY, details?: unknown) {
    super({ message, code, details }, status);
  }
}

const PG_MESSAGES: Record<string, { status: number; code: string; message: string }> = {
  '23P01': { status: 409, code: 'OVERLAP', message: 'Bu tarih aralığı mevcut bir kayıtla çakışıyor' },
  '23505': { status: 409, code: 'DUPLICATE', message: 'Bu kayıt zaten var' },
  '23503': { status: 422, code: 'INVALID_REFERENCE', message: 'İlişkili kayıt bulunamadı veya kapsam dışında' },
  '23514': { status: 422, code: 'CONSTRAINT', message: 'Kayıt iş kurallarına uymuyor' },
  '42501': { status: 403, code: 'IMMUTABLE', message: 'Bu işlem için yetki yok veya kayıt değiştirilemez' },
};

function findPgError(e: unknown): { code?: string; message?: string; hint?: string } | null {
  let cur: any = e;
  for (let i = 0; i < 6 && cur; i++) {
    const code = cur.code ?? cur.meta?.code ?? cur.originalCode ?? cur.cause?.originalCode;
    if (code === 'P2002') return { code: '23505', message: cur.message };
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) && !/^P[1-9]\d{3}$/.test(code)) return { code, message: cur.message ?? cur.originalMessage ?? cur.meta?.message, hint: cur.hint };
    cur = cur.cause ?? cur.meta?.driverAdapterError?.cause ?? cur.meta?.driverAdapterError;
  }
  const text = String((e as any)?.message ?? '');
  if (/Dönem kilitli/.test(text)) return { code: 'P0001', message: text };
  if (/Başka işletmenin çalışanına/.test(text)) return { code: 'P0001', message: text };
  if (/exclusion constraint|ba_no_overlap/.test(text)) return { code: '23P01', message: text };
  if (/Unique constraint/.test(text)) return { code: '23505', message: text };
  return null;
}

/** Prisma/PostgreSQL hatalarını kullanıcıya anlamlı ve hassas veri içermeyen yanıtlara çevirir */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('Hata');
  catch(e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (e instanceof HttpException) {
      const body = e.getResponse();
      const status = e.getStatus();
      const payload = typeof body === 'string' ? { message: body } : (body as Record<string, unknown>);
      res.status(status).json({ statusCode: status, code: payload.code ?? (status === 403 ? 'FORBIDDEN' : status === 401 ? 'UNAUTHORIZED' : status === 404 ? 'NOT_FOUND' : 'ERROR'), message: payload.message, details: payload.details });
      return;
    }
    if (e instanceof ZodError) {
      const first = e.issues[0];
      const msg = first ? `Bilgileri kontrol edin. ${first.path.length ? `${fieldLabel(first.path)}: ` : ''}${first.message}` : 'Bilgileri kontrol edin.';
      res.status(400).json({ statusCode: 400, code: 'VALIDATION', message: msg, details: e.issues.map((i) => ({ field: i.path.join('.'), label: fieldLabel(i.path), message: i.message })) });
      return;
    }
    if (e instanceof ScheduleError) {
      res.status(422).json({ statusCode: 422, code: 'SCHEDULE_INVALID', message: e.message });
      return;
    }
    if ((e as { code?: unknown })?.code === 'P2025') {
      // Güncellenecek/silinecek kayıt yok: RLS başka müşterinin kaydını gizlediğinde de buraya düşer. 500 yerine 404.
      res.status(404).json({ statusCode: 404, code: 'NOT_FOUND', message: 'Kayıt bulunamadı' });
      return;
    }
    const pg = findPgError(e);
    if (pg?.code === 'P0001') {
      res.status(422).json({ statusCode: 422, code: /kilitli/.test(pg.message ?? '') ? 'PERIOD_LOCKED' : 'RULE', message: (pg.message ?? '').replace(/\(.*?\)$/, '').trim() });
      return;
    }
    if (pg?.code && PG_MESSAGES[pg.code]) {
      const m = PG_MESSAGES[pg.code];
      res.status(m.status).json({ statusCode: m.status, code: m.code, message: m.message });
      return;
    }
    this.log.error(e instanceof Error ? e.stack : String(e));
    res.status(500).json({ statusCode: 500, code: 'INTERNAL', message: 'Beklenmeyen bir hata oluştu. Lütfen tekrar deneyin.' });
  }
}
