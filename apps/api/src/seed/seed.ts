/**
 * Sentetik pilot verisi (yalnız geliştirme). Gerçek kişi, vergi kimliği veya unvan içermez.
 * - Müşteri 1: 1 grup, 5 işletme, 10 şube, 70 personel, kafe/otopark/kira, ~12 ay hareket
 * - Müşteri 2: izolasyon testleri için küçük ikinci sentetik müşteri
 * Çalıştırma: pnpm db:seed  (DATABASE_OWNER_URL gerekli, NODE_ENV=production'da reddedilir)
 */
import { randomUUID } from 'node:crypto';
import * as core from '@dijitai-finans/core';
import { PrismaClient } from '../generated/prisma/client';
import { hashPassword } from '../auth/password';
import { ownerClient } from './owner-client';
import { bulkPost, BulkJournal } from './bulk';
import { DEFAULT_INCOME_SOURCES, defaultCategoryRows } from '../expenses/defaults';

/** Sentetik vade: tarih + n gün */
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

export const DEMO_PASSWORD = process.env.SEED_PASSWORD ?? 'Dijitai-Demo-2026!';

function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function* days(from: string, to: string) {
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) yield new Date(t).toISOString().slice(0, 10);
}
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
const r2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

const FIRST = ['Ayşe', 'Mehmet', 'Elif', 'Can', 'Zeynep', 'Emre', 'Selin', 'Burak', 'Deniz', 'Ece', 'Murat', 'Gizem', 'Oğuz', 'Büşra', 'Kaan', 'Derya', 'Serkan', 'Melis', 'Hakan', 'Ceren'];
const LAST = ['Yılmaz', 'Kaya', 'Demir', 'Şahin', 'Çelik', 'Yıldız', 'Aydın', 'Öztürk', 'Arslan', 'Doğan', 'Kılıç', 'Aslan', 'Koç', 'Kurt', 'Özdemir'];

export interface SeedResult {
  tenantId: string;
  businesses: Record<string, string>;
  users: Record<string, string>;
}

export async function seedPilot(db: PrismaClient, opts: { slug?: string; from?: string; to?: string; withLedger?: boolean } = {}): Promise<SeedResult> {
  const R = rng(20261211);
  const slug = opts.slug ?? 'pilot-sentetik';
  const today = core.todayInTz();
  const FROM = opts.from ?? '2025-12-01';
  const TO = opts.to ?? addDays(today, -1);
  const tenant = await db.tenant.create({ data: { name: 'Pilot Müşteri (sentetik)', slug } });
  const T = tenant.id;
  const group = await db.group.create({ data: { tenantId: T, name: 'Örnek Grup (sentetik)' } });

  const acts = Object.fromEntries(
    await Promise.all(
      [['CAFE', 'Kafe'], ['PARKING', 'Otopark'], ['RENTAL', 'Kira geliri'], ['OTHER', 'Diğer faaliyet']].map(async ([code, name]) => [code, (await db.activity.create({ data: { tenantId: T, code, name } })).id]),
    ),
  ) as Record<string, string>;
  await db.expenseCategory.createMany({ data: defaultCategoryRows(T) });
  await db.incomeSource.createMany({ data: DEFAULT_INCOME_SOURCES.map((name) => ({ tenantId: T, name })) });

  const bizDefs = [
    { k: 'A', name: 'Merkez Kafe İşletmesi', short: 'Merkez Kafe', branches: [['KF-01', 'Kafe Çarşı', 'İstanbul'], ['KF-02', 'Kafe Meydan', 'İstanbul'], ['KF-03', 'Kafe Park', 'Kocaeli']], staff: 20 },
    { k: 'B', name: 'Kent Otopark İşletmesi', short: 'Kent Otopark', branches: [['OP-01', 'Otopark Merkez', 'İstanbul'], ['OP-02', 'Otopark Hastane', 'İstanbul'], ['OP-03', 'Otopark İstasyon', 'Kocaeli']], staff: 14 },
    { k: 'C', name: 'Çarşı Gayrimenkul Yönetimi', short: 'Çarşı Gayrimenkul', branches: [['KF-04', 'Kafe Pasaj', 'İstanbul']], staff: 6 },
    { k: 'D', name: 'Sahil Kafe ve Otopark', short: 'Sahil', branches: [['SH-01', 'Sahil Batı', 'Tekirdağ'], ['SH-02', 'Sahil Doğu', 'Tekirdağ']], staff: 18 },
    { k: 'E', name: 'Grup Dağıtım Merkezi', short: 'Dağıtım Merkezi', branches: [['DM-01', 'Merkez Depo', 'Kocaeli']], staff: 12 },
  ];
  const biz: Record<string, string> = {};
  const branchOf: Record<string, { id: string; biz: string; code: string }> = {};
  for (const d of bizDefs) {
    const b = await db.business.create({ data: { tenantId: T, groupId: group.id, name: d.name, shortName: d.short } });
    biz[d.k] = b.id;
    await db.legalEntityMapping.create({ data: { tenantId: T, businessId: b.id, verificationStatus: 'UNVERIFIED', validFrom: new Date(`${FROM}T00:00:00Z`), note: 'Hukuki yapı henüz doğrulanmadı' } });
    for (const [code, name, city] of d.branches) {
      const br = await db.branch.create({ data: { tenantId: T, code, name, city } });
      await db.branchAssignment.create({ data: { tenantId: T, branchId: br.id, businessId: b.id, validFrom: new Date('2024-01-01T00:00:00Z') } });
      branchOf[code] = { id: br.id, biz: b.id, code };
    }
  }

  // Personel (kullanıcı hesabı açmaz)
  const employees: { id: string; biz: string; salary: number; branch: string | null }[] = [];
  let n = 0;
  for (const d of bizDefs) {
    for (let i = 0; i < d.staff; i++) {
      const name = `${FIRST[(n * 7) % FIRST.length]} ${LAST[(n * 11) % LAST.length]}`;
      const salary = Math.round((26000 + R() * 22000) / 100) * 100;
      const br = d.branches[i % d.branches.length][0];
      const e = await db.employee.create({ data: { tenantId: T, businessId: biz[d.k], branchId: branchOf[br].id, fullName: name, title: i === 0 ? 'Şube sorumlusu' : 'Personel', monthlySalary: salary.toFixed(2) } });
      employees.push({ id: e.id, biz: biz[d.k], salary, branch: branchOf[br].id });
      n++;
    }
  }

  // Hesaplar
  const accountBranch = new Map<string, string | null>();
  const acc = async (bizId: string, branchId: string | null, name: string, kind: 'CASH' | 'BANK' | 'POS_PENDING', last4?: string) => {
    const a = await db.moneyAccount.create({ data: { tenantId: T, businessId: bizId, branchId, name, kind, ibanLast4: last4, isAvailable: kind !== 'POS_PENDING' } });
    accountBranch.set(a.id, branchId);
    return a.id;
  };
  const bank: Record<string, string> = {};
  const centerCash: Record<string, string> = {};
  for (const d of bizDefs) {
    bank[d.k] = await acc(biz[d.k], null, `${d.short} Banka (TL)`, 'BANK', String(1000 + Math.floor(R() * 8999)));
    centerCash[d.k] = await acc(biz[d.k], null, `${d.short} Merkez Kasa`, 'CASH');
  }
  const branchCash: Record<string, string> = {};
  const branchPos: Record<string, string> = {};
  for (const code of Object.keys(branchOf)) {
    branchCash[code] = await acc(branchOf[code].biz, branchOf[code].id, `${code} Kasa`, 'CASH');
    if (!code.startsWith('DM')) branchPos[code] = await acc(branchOf[code].biz, branchOf[code].id, `${code} Bekleyen POS`, 'POS_PENDING');
  }
  // Belgesiz (faturasız) nakit kasası örneği: OP-03 otoparkının ayrı kasası. Hasılatı bankaya yatırılmaz, elden nakit çıkışı yapılır.
  const INFORMAL = 'OP-03';
  const informalCash = await acc(branchOf[INFORMAL].biz, branchOf[INFORMAL].id, `${INFORMAL} Belgesiz Kasa`, 'CASH');
  await db.moneyAccount.update({ where: { id: informalCash }, data: { informal: true } });

  // Kira sözleşmeleri (kiraya veren olarak) — taşınmaz/sözleşme ile izlenir, şube açılmaz
  const leases: { id: string; biz: string; rent: number; reliability: number; start: string; counterpartyId: string }[] = [];
  const leaseDefs: [string, string, string, number, number][] = [
    ['C', 'Pasaj Dükkân 1', 'Kiracı A (sentetik)', 30000, 1],
    ['C', 'Pasaj Dükkân 2', 'Kiracı B (sentetik)', 22500, 0.6],
    ['C', 'Pasaj Ofis Katı', 'Kiracı C (sentetik)', 41000, 0.9],
    ['C', 'Çarşı Depo', 'Kiracı D (sentetik)', 12000, 1],
    ['E', 'Depo Ek Bina', 'Kiracı E (sentetik)', 18000, 0.8],
    ['A', 'Kafe Çarşı Üst Kat', 'Kiracı F (sentetik)', 9500, 1],
  ];
  for (const [k, prop, lessee, rent, rel] of leaseDefs) {
    const p = await db.property.create({ data: { tenantId: T, businessId: biz[k], name: prop } });
    // Kiracı cari kartı (sentetik ad, vergi no yok)
    const cp = await db.counterparty.create({ data: { tenantId: T, name: lessee, kind: 'CUSTOMER', note: 'Sentetik kiracı' } });
    const l = await db.leaseContract.create({ data: { tenantId: T, propertyId: p.id, businessId: biz[k], activityId: acts.RENTAL, lesseeName: lessee, counterpartyId: cp.id, monthlyRent: rent.toFixed(2), dueDay: 5, startDate: new Date('2025-01-01T00:00:00Z') } });
    leases.push({ id: l.id, biz: biz[k], rent, reliability: rel, start: FROM, counterpartyId: cp.id });
  }

  // Stok: merkez depo + şube depoları (aynı işletme içi dağıtım gider oluşturmaz)
  const items = await Promise.all([['Kahve çekirdeği', 'kg'], ['Süt', 'lt'], ['Karton bardak', 'adet']].map(([name, unit]) => db.stockItem.create({ data: { tenantId: T, name, unit } })));
  const whCenterA = await db.warehouse.create({ data: { tenantId: T, businessId: biz.A, name: 'Merkez Kafe Ana Depo' } });
  for (const code of ['KF-01', 'KF-02', 'KF-03']) await db.warehouse.create({ data: { tenantId: T, businessId: biz.A, branchId: branchOf[code].id, name: `${code} Depo` } });
  await db.warehouse.create({ data: { tenantId: T, businessId: biz.E, branchId: branchOf['DM-01'].id, name: 'Dağıtım Merkezi Depo' } });
  const g = randomUUID();
  await db.stockMovement.createMany({ data: items.map((it, i) => ({ tenantId: T, itemId: it.id, warehouseId: whCenterA.id, quantity: [400, 900, 20000][i], type: 'PURCHASE', groupId: g, date: new Date(`${FROM}T00:00:00Z`) })) });

  // Kullanıcılar: 1 merkez yöneticisi, 2 finans çalışanı, patron hesapları
  const pw = await hashPassword(DEMO_PASSWORD);
  const mk = async (email: string, name: string, role: 'CENTER_ADMIN' | 'FINANCE_STAFF' | 'OWNER', scopes: { businessId?: string; branchId?: string }[], permissions: string[] = []) =>
    (await db.user.create({ data: { tenantId: T, email, name, role, passwordHash: pw, permissions, scopes: { create: scopes.map((s) => ({ businessId: s.businessId ?? null, branchId: s.branchId ?? null })) } } })).id;
  const users = {
    admin: await mk(`yonetici@${slug}.test`, 'Merkez Yöneticisi (sentetik)', 'CENTER_ADMIN', []),
    finance1: await mk(`finans1@${slug}.test`, 'Finans Çalışanı 1 (sentetik)', 'FINANCE_STAFF', bizDefs.map((d) => ({ businessId: biz[d.k] })), ['import', 'approve', 'documents']),
    finance2: await mk(`finans2@${slug}.test`, 'Finans Çalışanı 2 (sentetik)', 'FINANCE_STAFF', [{ businessId: biz.B }, { businessId: biz.D }], ['import']),
    owner: await mk(`patron@${slug}.test`, 'Patron (sentetik)', 'OWNER', bizDefs.map((d) => ({ businessId: biz[d.k] }))),
    ownerLimited: await mk(`patron2@${slug}.test`, 'Ortak — yalnız Sahil (sentetik)', 'OWNER', [{ businessId: biz.D }]),
    ownerNoScope: await mk(`patron3@${slug}.test`, 'Kapsamsız patron hesabı (sentetik)', 'OWNER', []),
  };

  if (opts.withLedger !== false) {
    const J: BulkJournal[] = [];
    const push = (draft: core.JournalDraft, key: string, extra: Partial<BulkJournal> = {}) => J.push({ draft, key, ...extra });

    // Masraf kartları (sentetik): şube elektrik/su/ödenen kira, işletme muhasebe
    const cat = Object.fromEntries((await db.expenseCategory.findMany({ where: { tenantId: T } })).map((c) => [c.name, c.id]));
    const card: Record<string, string> = {};
    const mkCard = async (k: string, data: { businessId: string; branchId?: string; name: string; category: string; dueDay: number; amount: string; allocation?: string }) => {
      const r = await db.recurringExpense.create({
        data: { tenantId: T, businessId: data.businessId, branchId: data.branchId ?? null, allocation: data.branchId ? null : (data.allocation ?? 'CENTER'), categoryId: cat[data.category], name: data.name, dueDay: data.dueDay, amountMode: 'ESTIMATED', amount: data.amount, startMonth: FROM.slice(0, 7), note: 'Sentetik masraf kartı' },
      });
      card[k] = r.id;
    };
    for (const d of bizDefs) {
      for (const br of d.branches) {
        const b = branchOf[br[0]];
        await mkCard(`elec-${br[0]}`, { businessId: b.biz, branchId: b.id, name: `${br[1]} elektrik`, category: 'Elektrik', dueDay: 10, amount: '6500.00' });
        await mkCard(`water-${br[0]}`, { businessId: b.biz, branchId: b.id, name: `${br[1]} su`, category: 'Su', dueDay: 10, amount: '1500.00' });
        if (!br[0].startsWith('DM')) await mkCard(`prent-${br[0]}`, { businessId: b.biz, branchId: b.id, name: `${br[1]} işyeri kirası`, category: 'İşyeri kirası (ödenen)', dueDay: 10, amount: '22000.00' });
      }
      await mkCard(`acct-${d.k}`, { businessId: biz[d.k], name: `${d.short} muhasebe hizmeti`, category: 'Muhasebe ve danışmanlık', dueDay: 10, amount: '5500.00' });
    }
    const rec = (k: string, day: string) => ({ recurringExpenseId: card[k], recurringPeriod: day.slice(0, 7) });

    // Açılış bakiyeleri (gelir değildir)
    for (const d of bizDefs) {
      push(core.openingBalance({ businessId: biz[d.k], date: FROM, account: { key: bank[d.k], kind: 'BANK' }, amount: r2(250000 + R() * 400000) }), `open-bank-${d.k}`);
      push(core.openingBalance({ businessId: biz[d.k], date: FROM, account: { key: centerCash[d.k], kind: 'CASH' }, amount: r2(5000 + R() * 15000) }), `open-cash-${d.k}`);
    }
    for (const code of Object.keys(branchOf)) push(core.openingBalance({ businessId: branchOf[code].biz, date: FROM, account: { key: branchCash[code], kind: 'CASH' }, amount: r2(1500 + R() * 3000) }), `open-bcash-${code}`);

    const cafeBranches: [string, number][] = [['KF-01', 1], ['KF-02', 0.8], ['KF-03', 0.6], ['KF-04', 0.7], ['SH-01', 0.9], ['SH-02', 0.75]];
    const parkBranches: [string, number][] = [['OP-01', 1], ['OP-02', 1.3], ['OP-03', 0.7], ['SH-01', 0.5], ['SH-02', 0.45]];
    const cashBalance: Record<string, number> = {};
    let informalBalance = 0;
    const posBalance: Record<string, number> = {};
    const cafeSalesByBizWeek = new Map<string, number>();

    for (const day of days(FROM, TO)) {
      const dt = new Date(`${day}T00:00:00Z`);
      const dow = dt.getUTCDay();
      const m = dt.getUTCMonth() + 1;
      const weekend = dow === 0 || dow === 6 ? 1.35 : 1;
      for (const [code, size] of cafeBranches) {
        const b = branchOf[code];
        const seaside = code.startsWith('SH') ? ([6, 7, 8].includes(m) ? 1.9 : [5, 9].includes(m) ? 1.3 : 0.6) : 1;
        const season = [12, 1, 2].includes(m) ? 1.1 : 1;
        const total = 24000 * size * weekend * seaside * season * (0.85 + R() * 0.3);
        const cardShare = 0.62 + R() * 0.12;
        const cash = total * (1 - cardShare);
        const card = total * cardShare;
        push(core.cashSale({ businessId: b.biz, branchId: b.id, activityId: acts.CAFE, date: day, moneyAccount: { key: branchCash[code], kind: 'CASH' }, amount: r2(cash), category: 'Kafe nakit satış' }), `cafe-cash-${code}-${day}`, { memo: 'Ödeme yöntemi: nakit' });
        push(core.cardSale({ businessId: b.biz, branchId: b.id, activityId: acts.CAFE, date: day, posKey: branchPos[code], amount: r2(card) }), `cafe-card-${code}-${day}`, { memo: 'Ödeme yöntemi: kart' });
        posBalance[code] = (posBalance[code] ?? 0) + Number(r2(card));
        cashBalance[code] = (cashBalance[code] ?? 0) + Number(r2(cash));
        const wk = `${b.biz}|${code}|${Math.floor(Date.parse(day) / (7 * 86400000))}`;
        cafeSalesByBizWeek.set(wk, (cafeSalesByBizWeek.get(wk) ?? 0) + total);
        if (R() < 0.08) {
          const a = r2(40 + R() * 160);
          cashBalance[code] -= Number(a);
          push({ type: 'RETURN', date: day, lines: [
            { accountKey: 'CONTRA_REVENUE', kind: 'CONTRA_REVENUE', businessId: b.biz, branchId: b.id, activityId: acts.CAFE, amount: a, category: 'İade ve indirim' },
            { accountKey: branchCash[code], kind: 'CASH', businessId: b.biz, branchId: b.id, amount: core.money(a).neg().toFixed(2) },
          ] }, `ret-${code}-${day}`, { memo: 'Müşteri iadesi' });
        }
      }
      for (const [code, size] of parkBranches) {
        const b = branchOf[code];
        const seaside = code.startsWith('SH') ? ([6, 7, 8].includes(m) ? 2.2 : 0.5) : 1;
        const vehicles = Math.round(180 * size * seaside * (dow === 0 ? 0.7 : 1) * (0.85 + R() * 0.3));
        const total = vehicles * 85;
        const cash = total * 0.45;
        push(core.cashSale({ businessId: b.biz, branchId: b.id, activityId: acts.PARKING, date: day, moneyAccount: { key: branchCash[code], kind: 'CASH' }, amount: r2(cash), category: 'Otopark günlük hasılat' }), `park-cash-${code}-${day}`, { memo: `Araç sayısı: ${vehicles}` });
        if (code === INFORMAL) {
          // Faturasız gece/hafta sonu hasılatı ayrı kasaya girer
          const extra = r2(600 + R() * 900);
          push(core.cashSale({ businessId: b.biz, branchId: b.id, activityId: acts.PARKING, date: day, moneyAccount: { key: informalCash, kind: 'CASH' }, amount: extra, category: 'Otopark günlük hasılat' }), `inf-cash-${code}-${day}`, { memo: 'Faturasız hasılat', invoiceless: true });
          informalBalance += Number(extra);
        }
        push(core.cardSale({ businessId: b.biz, branchId: b.id, activityId: acts.PARKING, date: day, posKey: branchPos[code], amount: r2(total - cash) }), `park-card-${code}-${day}`, { memo: 'Otopark kartlı tahsilat' });
        posBalance[code] = (posBalance[code] ?? 0) + Number(r2(total - cash));
        cashBalance[code] = (cashBalance[code] ?? 0) + Number(r2(cash));
      }
      // POS geçişi: ertesi iş günü, %1,8 komisyon (son gün açık kalır)
      if (day < TO) {
        for (const code of Object.keys(posBalance)) {
          const gross = posBalance[code];
          if (gross <= 0 || dow === 0) continue;
          const b = branchOf[code];
          const bk = Object.entries(biz).find(([, v]) => v === b.biz)![0];
          push(core.posSettlement({ businessId: b.biz, branchId: b.id, date: addDays(day, 1), posKey: branchPos[code], bankKey: bank[bk], gross: r2(gross), net: r2(gross * 0.982) }), `pos-${code}-${day}`);
          posBalance[code] = 0;
        }
      }
      // Haftalık kasa → banka (aynı işletme içi transfer)
      if (dow === 1) {
        for (const code of Object.keys(cashBalance)) {
          const amt = Math.floor((cashBalance[code] - 2000) / 100) * 100;
          if (amt <= 0) continue;
          const b = branchOf[code];
          const bk = Object.entries(biz).find(([, v]) => v === b.biz)![0];
          push(core.internalTransfer({ businessId: b.biz, date: day, from: { key: branchCash[code], kind: 'CASH' }, to: { key: bank[bk], kind: 'BANK' }, amount: amt.toFixed(2), branchId: b.id, toBranchId: null }), `dep-${code}-${day}`, { memo: 'Kasadan bankaya yatırma' });
          cashBalance[code] -= amt;
        }
        // Belgesiz kasa: haftalık fişsiz masraf ve kalanın elden nakit çıkışı (2.000 TL kasada kalır)
        if (informalBalance > 0) {
          const b = branchOf[INFORMAL];
          const small = r2(150 + R() * 250);
          push(core.expensePaid({ businessId: b.biz, branchId: b.id, activityId: acts.PARKING, date: day, moneyAccount: { key: informalCash, kind: 'CASH' }, amount: small, category: 'Temizlik' }), `inf-exp-${day}`, { memo: 'Fişsiz temizlik malzemesi', invoiceless: true });
          informalBalance -= Number(small);
          const draw = Math.floor((informalBalance - 2000) / 100) * 100;
          if (draw > 0) {
            push(core.ownerDraw({ businessId: b.biz, branchId: b.id, date: day, moneyAccount: { key: informalCash, kind: 'CASH' }, amount: draw.toFixed(2) }), `inf-draw-${day}`, { memo: 'Haftalık teslim', invoiceless: true });
            informalBalance -= draw;
          }
        }
        // Haftalık kafe maliyeti (malzeme), vadeli: satışların ~%31'i
        for (const [wk, sales] of cafeSalesByBizWeek) {
          const [bizId, code] = wk.split('|');
          push(core.expenseAccrued({ businessId: bizId, branchId: branchOf[code].id, activityId: acts.CAFE, date: day, amount: r2(sales * (0.29 + R() * 0.04)), kind: 'COGS', category: 'Kafe malzeme maliyeti' }), `cogs-${wk}-${day}`, { memo: 'Tedarikçi faturası (sentetik)', dueDate: plusDays(day, 30) });
        }
        cafeSalesByBizWeek.clear();
      }
      const dom = dt.getUTCDate();
      // Aylık kira tahakkuku ve tahsilat (kısmi/gecikmeli olabilir)
      if (dom === 1) {
        for (const l of leases) {
          push(core.rentAccrual({ businessId: l.biz, activityId: acts.RENTAL, date: day, amount: l.rent.toFixed(2) }), `rent-${l.id}-${day}`, { leaseId: l.id, memo: 'Aylık kira tahakkuku', counterpartyId: l.counterpartyId, dueDate: `${day.slice(0, 8)}05`, rentPeriod: day.slice(0, 7) });
        }
      }
      if (dom === 6) {
        for (const l of leases) {
          const k = Object.entries(biz).find(([, v]) => v === l.biz)![0];
          const paid = R() < l.reliability ? l.rent : Math.round(l.rent * (0.4 + R() * 0.3));
          push(core.collection({ businessId: l.biz, activityId: acts.RENTAL, date: day, moneyAccount: { key: bank[k], kind: 'BANK' }, amount: paid.toFixed(2) }), `rentcol-${l.id}-${day}`, { leaseId: l.id, counterpartyId: l.counterpartyId, memo: paid < l.rent ? 'Kısmi kira tahsilatı' : 'Kira tahsilatı' });
        }
      }
      // Maaşlar: her işletme kendi çalışanına öder (ayın 5'i)
      if (dom === 5) {
        for (const e of employees) {
          const k = Object.entries(biz).find(([, v]) => v === e.biz)![0];
          push(core.expensePaid({ businessId: e.biz, branchId: e.branch, date: day, moneyAccount: { key: bank[k], kind: 'BANK' }, amount: e.salary.toFixed(2), category: 'Personel maaşı' }), `sal-${e.id}-${day}`, { employeeId: e.id, memo: 'Maaş ödemesi' });
        }
      }
      // Aylık sabit giderler
      if (dom === 10) {
        for (const d of bizDefs) {
          const k = d.k;
          for (const br of d.branches) {
            const b = branchOf[br[0]];
            const summer = [6, 7, 8].includes(m) ? 1.25 : [12, 1, 2].includes(m) ? 1.15 : 1;
            push(core.expenseAccrued({ businessId: b.biz, branchId: b.id, date: day, amount: r2(6500 * summer * (0.9 + R() * 0.2)), category: 'Elektrik' }), `elec-${br[0]}-${day}`, { dueDate: plusDays(day, 20), ...rec(`elec-${br[0]}`, day) });
            push(core.expensePaid({ businessId: b.biz, branchId: b.id, date: day, moneyAccount: { key: bank[k], kind: 'BANK' }, amount: r2(1200 + R() * 600), category: 'Su' }), `water-${br[0]}-${day}`, rec(`water-${br[0]}`, day));
            if (!br[0].startsWith('DM')) push(core.expensePaid({ businessId: b.biz, branchId: b.id, date: day, moneyAccount: { key: bank[k], kind: 'BANK' }, amount: r2(18000 + 9000 * R()), category: 'İşyeri kirası (ödenen)' }), `prent-${br[0]}-${day}`, { memo: 'Ödenen işyeri kirası', ...rec(`prent-${br[0]}`, day) });
          }
          push(core.expensePaid({ businessId: biz[k], date: day, moneyAccount: { key: bank[k], kind: 'BANK' }, amount: r2(4000 + R() * 3000), category: 'Muhasebe ve danışmanlık' }), `acct-${k}-${day}`, { allocation: 'CENTER', ...rec(`acct-${k}`, day) });
          if (R() < 0.5) push(core.expensePaid({ businessId: biz[k], date: day, moneyAccount: { key: bank[k], kind: 'BANK' }, amount: r2(1500 + R() * 4000), category: 'Bakım ve onarım' }), `maint-${k}-${day}`, { allocation: 'UNALLOCATED', memo: 'Şubeye dağıtılmadı' });
        }
      }
      // Vadeli giderlerin (elektrik + malzeme) ödemesi: ayın 20'si
      if (dom === 20) {
        for (const d of bizDefs) J.push({ draft: { type: 'PAYABLE_SETTLE_PLACEHOLDER', date: day, lines: [] }, key: `paysettle-${d.k}-${day}` });
      }
      // Grup içi fon: Dağıtım Merkezi → Sahil (kış aylarında)
      if (dom === 15 && [12, 1, 2, 3].includes(m)) {
        push(core.intercoTransfer({ date: day, fromBusinessId: biz.E, toBusinessId: biz.D, from: { key: bank.E, kind: 'BANK' }, to: { key: bank.D, kind: 'BANK' }, amount: '60000.00' }), `ic-${day}`, { memo: 'Grup içi fon transferi' });
      }
      // Dağıtım merkezi diğer gelir (lojistik hizmeti, grup dışı)
      if (dom === 25) push(core.cashSale({ businessId: biz.E, branchId: branchOf['DM-01'].id, activityId: acts.OTHER, date: day, moneyAccount: { key: bank.E, kind: 'BANK' }, amount: r2(560000 + R() * 60000), category: 'Lojistik hizmet geliri' }), `log-${day}`);
    }

    // Borç ödemeleri: her ayın 20'sinde o güne kadar tahakkuk eden borçların ~%90'ı
    const payable: Record<string, number> = {};
    const finalJ: BulkJournal[] = [];
    for (const it of J) {
      if (it.draft.type === 'PAYABLE_SETTLE_PLACEHOLDER') {
        const k = it.key.split('-')[1];
        const owed = payable[biz[k]] ?? 0;
        const amt = Math.floor(owed * 0.9);
        if (amt > 0) {
          finalJ.push({ draft: core.payablePayment({ businessId: biz[k], date: it.draft.date, moneyAccount: { key: bank[k], kind: 'BANK' }, amount: amt.toFixed(2) }), key: it.key, memo: 'Tedarikçi ve fatura ödemeleri' });
          payable[biz[k]] = owed - amt;
        }
        continue;
      }
      for (const l of it.draft.lines) if (l.kind === 'PAYABLE') payable[l.businessId] = (payable[l.businessId] ?? 0) - Number(l.amount);
      finalJ.push(it);
    }
    const res = await bulkPost(db, T, finalJ, accountBranch);
    console.log(`  ${res.journals} kayıt, ${res.lines} satır`);

    // İş günü sonu kasa sayımları (bazıları farklı) ve inceleme kuyruğu örnekleri
    // (API akışıyla aynı kurallar; burada küçük örnek)
    const lastMonday = [...days(addDays(TO, -6), TO)].find((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 2) ?? TO;
    for (const [code, diff] of [['KF-01', -100], ['OP-02', 0], ['SH-01', 40]] as const) {
      const b = branchOf[code];
      const bal = await db.$queryRaw<{ b: string }[]>`SELECT COALESCE(SUM(amount),0)::text b FROM journal_line WHERE "moneyAccountId" = ${branchCash[code]}::uuid AND date <= ${lastMonday}::date`;
      const expected = core.money(bal[0].b);
      const r = core.cashCountDifference({ businessId: b.biz, branchId: b.id, date: lastMonday, cashKey: branchCash[code], expected, counted: expected.plus(diff) });
      let journalId: string | null = null;
      if (r.journal) {
        await bulkPost(db, T, [{ draft: r.journal, key: `count-${code}-${lastMonday}`, memo: 'Kasa sayım farkı' }], accountBranch);
        journalId = (await db.journal.findFirst({ where: { tenantId: T, idempotencyKey: `seed:count-${code}-${lastMonday}` } }))!.id;
        await db.reviewItem.create({ data: { tenantId: T, businessId: b.biz, branchId: b.id, kind: 'CASH_COUNT_DIFF', title: `${code} Kasa: sayım farkı ${r.difference}`, amount: r.difference, refType: 'journal', refId: journalId } });
      }
      await db.cashCount.create({ data: { tenantId: T, moneyAccountId: branchCash[code], date: new Date(`${lastMonday}T00:00:00Z`), expected: expected.toFixed(2), counted: expected.plus(diff).toFixed(2), difference: r.difference, journalId } });
    }
    // Son grup içi transferlerden biri doğrulanmamış olarak incelemede
    const tr = await db.transfer.create({ data: { tenantId: T, kind: 'INTERCO', fromAccountId: bank.E, toAccountId: bank.D, fromBusinessId: biz.E, toBusinessId: biz.D, amount: '25000.00', date: new Date(`${TO}T00:00:00Z`), purpose: 'Fon transferi', verificationStatus: 'UNVERIFIED', createdById: users.finance1 } });
    await bulkPost(db, T, [{ draft: core.intercoTransfer({ date: TO, fromBusinessId: biz.E, toBusinessId: biz.D, from: { key: bank.E, kind: 'BANK' }, to: { key: bank.D, kind: 'BANK' }, amount: '25000.00' }), key: `ic-open-${TO}`, transferId: tr.id, memo: 'Fon transferi' }], accountBranch);
    await db.reviewItem.create({ data: { tenantId: T, businessId: biz.E, kind: 'INTERCO_UNVERIFIED', title: 'İşletmeler arası transfer doğrulanmadı: Fon transferi', amount: '25000.00', refType: 'transfer', refId: tr.id } });
  }

  // Veri kaynakları: maliyetler aylık kapanışla gelir (içinde bulunulan ay eksik), banka günlük
  const prevMonthEnd = core.monthRange(core.addMonths(core.monthOf(today), -1)).to;
  for (const d of bizDefs) {
    const base = { tenantId: T, businessId: biz[d.k] };
    await db.dataSource.createMany({
      data: [
        { ...base, kind: 'SALES', name: 'Kasa/POS günlük satış (sentetik)', lastSuccessAt: new Date(), coveredFrom: new Date(`${FROM}T00:00:00Z`), coveredThrough: new Date(`${TO}T00:00:00Z`) },
        { ...base, kind: 'COSTS', name: 'Luca maliyet dışa aktarımı (sentetik)', lastSuccessAt: new Date(), coveredFrom: new Date(`${FROM}T00:00:00Z`), coveredThrough: new Date(`${prevMonthEnd}T00:00:00Z`) },
        { ...base, kind: 'BANK', name: 'Banka ekstresi (sentetik)', lastSuccessAt: new Date(), coveredFrom: new Date(`${FROM}T00:00:00Z`), coveredThrough: new Date(`${TO}T00:00:00Z`) },
      ],
    });
  }
  return { tenantId: T, businesses: biz, users };
}

/** İzolasyon testleri için ikinci sentetik müşteri */
export async function seedSecondTenant(db: PrismaClient, slug = 'ikinci-sentetik') {
  const t = await db.tenant.create({ data: { name: 'İkinci Müşteri (sentetik)', slug } });
  const g = await db.group.create({ data: { tenantId: t.id, name: 'İkinci Grup' } });
  const b = await db.business.create({ data: { tenantId: t.id, groupId: g.id, name: 'Başka Kafe', shortName: 'Başka Kafe' } });
  const a = await db.moneyAccount.create({ data: { tenantId: t.id, businessId: b.id, name: 'Başka Kasa', kind: 'CASH' } });
  await db.expenseCategory.createMany({ data: defaultCategoryRows(t.id) });
  await db.incomeSource.createMany({ data: DEFAULT_INCOME_SOURCES.map((name) => ({ tenantId: t.id, name })) });
  const pw = await hashPassword(DEMO_PASSWORD);
  const u = await db.user.create({ data: { tenantId: t.id, email: `yonetici@${slug}.test`, name: 'İkinci Yönetici', role: 'CENTER_ADMIN', passwordHash: pw } });
  const m = new Map<string, string | null>([[a.id, null]]);
  await bulkPost(db, t.id, [{ draft: core.cashSale({ businessId: b.id, date: '2026-11-02', moneyAccount: { key: a.id, kind: 'CASH' }, amount: '777.77' }), key: 'x1' }], m);
  return { tenantId: t.id, businessId: b.id, accountId: a.id, userId: u.id };
}

async function main() {
  const db = ownerClient();
  const existing = await db.tenant.findUnique({ where: { slug: 'pilot-sentetik' } });
  if (existing) {
    console.log('Sentetik veri zaten var. Sıfırlamak için: pnpm --filter @dijitai-finans/api db:reset-dev');
    await db.$disconnect();
    return;
  }
  console.log('Sentetik pilot verisi oluşturuluyor...');
  const t0 = Date.now();
  const r = await seedPilot(db);
  await seedSecondTenant(db);
  console.log(`Tamamlandı (${Math.round((Date.now() - t0) / 1000)} sn). Giriş: yonetici@pilot-sentetik.test, finans1@…, finans2@…, patron@…, patron2@… — parola: ${DEMO_PASSWORD}`);
  console.log(`Müşteri: ${r.tenantId}`);
  await db.$disconnect();
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
