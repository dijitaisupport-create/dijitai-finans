import { z } from 'zod';

export const uuid = z.string().uuid('Geçersiz kimlik');
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarih YYYY-AA-GG olmalı');
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Ay YYYY-AA olmalı');
export const amount = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,15}(\.\d{1,2})?$/.test(v) && Number(v) > 0, 'Tutar sıfırdan büyük, en fazla 2 ondalıklı olmalı');

export function parse<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  return schema.parse(data);
}

export const dateOf = (d: string) => new Date(`${d}T00:00:00.000Z`);
export const fmtDate = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
