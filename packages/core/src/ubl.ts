import { XMLParser } from 'fast-xml-parser';
import { money } from './money';
import { isValidDate } from './period';

/**
 * UBL-TR (GİB e-Fatura / e-Arşiv) fatura XML okuyucu. Entegratörden bağımsızdır:
 * NetteFatura ve diğer entegratörlerin indirdiği resmî XML aynı şemayı kullanır.
 * Yalnız yönetim için gereken alanlar okunur; vergi beyanı üretilmez.
 */
export interface UblParty {
  name: string;
  /** 10 haneli VKN. Gerçek kişi (TCKN) ise kişisel veri olduğu için saklanmaz */
  taxId: string | null;
  isPerson: boolean;
}
export interface UblLine {
  name: string;
  quantity: string | null;
  unit: string | null;
  amount: string;
  taxPercent: string | null;
}
export interface UblInvoice {
  ettn: string;
  number: string;
  issueDate: string;
  dueDate: string | null;
  profile: string | null;
  typeCode: string | null;
  currency: string;
  supplier: UblParty;
  customer: UblParty;
  lineExtension: string;
  taxExclusive: string;
  taxAmount: string;
  withholding: string;
  payable: string;
  lines: UblLine[];
  notes: string[];
}

export class UblError extends Error {}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) => ['InvoiceLine', 'PartyIdentification', 'TaxTotal', 'WithholdingTaxTotal', 'Note', 'PaymentMeans', 'TaxSubtotal'].includes(name),
  processEntities: true,
});

type Node = Record<string, unknown> | string | undefined;
const get = (n: unknown, ...path: string[]): Node => {
  let cur: unknown = n;
  for (const p of path) {
    if (cur === null || cur === undefined) return undefined;
    cur = Array.isArray(cur) ? (cur[0] as Record<string, unknown>)?.[p] : (cur as Record<string, unknown>)[p];
  }
  return cur as Node;
};
const text = (n: unknown): string | null => {
  if (n === null || n === undefined) return null;
  if (typeof n === 'string' || typeof n === 'number') return String(n).trim() || null;
  if (typeof n === 'object' && '#text' in (n as Record<string, unknown>)) return String((n as Record<string, unknown>)['#text']).trim() || null;
  return null;
};
const amt = (n: unknown, field: string, required = true): string => {
  const t = text(n);
  if (t === null) {
    if (required) throw new UblError(`${field} okunamadı`);
    return '0.00';
  }
  if (!/^-?\d+(\.\d+)?$/.test(t)) throw new UblError(`${field} sayı değil: ${t}`);
  return money(t).toDecimalPlaces(2).toFixed(2);
};

function party(p: unknown, label: string): UblParty {
  const node = get(p, 'Party');
  if (!node) throw new UblError(`${label} bilgisi yok`);
  const ids = (get(node, 'PartyIdentification') ? ((node as Record<string, unknown>).PartyIdentification as unknown[]) : []).map((x) => get(x, 'ID'));
  let taxId: string | null = null;
  let isPerson = false;
  for (const id of ids) {
    const scheme = typeof id === 'object' && id ? String((id as Record<string, unknown>)['@schemeID'] ?? '').toUpperCase() : '';
    const v = text(id);
    if (scheme === 'VKN' && v && /^\d{10}$/.test(v)) taxId = v;
    if (scheme === 'TCKN') isPerson = true;
  }
  const orgName = text(get(node, 'PartyName', 'Name'));
  const person = get(node, 'Person');
  const personName = person ? [text(get(person, 'FirstName')), text(get(person, 'FamilyName'))].filter(Boolean).join(' ') : '';
  const name = (orgName || personName || '').replace(/\s+/g, ' ').trim();
  if (!name) throw new UblError(`${label} adı yok`);
  return { name: name.slice(0, 200), taxId: isPerson && !taxId ? null : taxId, isPerson: isPerson && !taxId };
}

/** XML metnini okur. Fatura değilse veya zorunlu alan eksikse UblError fırlatır. */
export function parseUblInvoice(xml: string): UblInvoice {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new UblError('Dosyada izin verilmeyen DOCTYPE/ENTITY tanımı var');
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xml) as Record<string, unknown>;
  } catch {
    throw new UblError('XML okunamadı');
  }
  const inv = doc.Invoice as Record<string, unknown> | undefined;
  if (!inv) throw new UblError('Bu dosya bir UBL fatura (Invoice) değil');
  const ettn = text(inv.UUID);
  if (!ettn || !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(ettn)) throw new UblError('ETTN (UUID) okunamadı');
  const number = text(inv.ID);
  if (!number) throw new UblError('Fatura numarası okunamadı');
  const issueDate = text(inv.IssueDate);
  if (!issueDate || !isValidDate(issueDate)) throw new UblError('Fatura tarihi okunamadı');
  const pm = (inv.PaymentMeans as unknown[] | undefined) ?? [];
  const due = pm.map((p) => text(get(p, 'PaymentDueDate'))).find((d) => d && isValidDate(d)) ?? text(get(inv, 'PaymentTerms', 'PaymentDueDate'));
  const total = get(inv, 'LegalMonetaryTotal');
  if (!total) throw new UblError('Fatura toplamları (LegalMonetaryTotal) yok');
  const taxTotals = (inv.TaxTotal as unknown[] | undefined) ?? [];
  const taxAmount = taxTotals.reduce<ReturnType<typeof money>>((s, t) => s.plus(amt(get(t, 'TaxAmount'), 'KDV tutarı', false)), money(0));
  const wTotals = (inv.WithholdingTaxTotal as unknown[] | undefined) ?? [];
  const withholding = wTotals.reduce<ReturnType<typeof money>>((s, t) => s.plus(amt(get(t, 'TaxAmount'), 'Tevkifat tutarı', false)), money(0));
  const lines = ((inv.InvoiceLine as unknown[] | undefined) ?? []).slice(0, 500).map((l) => {
    const q = get(l, 'InvoicedQuantity');
    const pct = text(get(l, 'TaxTotal', 'TaxSubtotal', 'Percent'));
    return {
      name: (text(get(l, 'Item', 'Name')) ?? '').slice(0, 200),
      quantity: text(q),
      unit: q && typeof q === 'object' ? String((q as Record<string, unknown>)['@unitCode'] ?? '') || null : null,
      amount: amt(get(l, 'LineExtensionAmount'), 'Satır tutarı', false),
      taxPercent: pct,
    };
  });
  const currency = (text(inv.DocumentCurrencyCode) ?? 'TRY').toUpperCase();
  return {
    ettn: ettn.toLowerCase(),
    number,
    issueDate,
    dueDate: due && isValidDate(due) && due >= issueDate ? due : null,
    profile: text(inv.ProfileID),
    typeCode: text(inv.InvoiceTypeCode),
    currency,
    supplier: party(inv.AccountingSupplierParty, 'Satıcı'),
    customer: party(inv.AccountingCustomerParty, 'Alıcı'),
    lineExtension: amt(get(total, 'LineExtensionAmount'), 'Mal/hizmet toplamı', false),
    taxExclusive: amt(get(total, 'TaxExclusiveAmount'), 'Vergiler hariç tutar'),
    taxAmount: taxAmount.toFixed(2),
    withholding: withholding.toFixed(2),
    payable: amt(get(total, 'PayableAmount'), 'Ödenecek tutar'),
    lines,
    notes: ((inv.Note as unknown[] | undefined) ?? []).map(text).filter(Boolean).slice(0, 5) as string[],
  };
}
