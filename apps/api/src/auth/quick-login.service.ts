import { HttpException, HttpStatus, Inject, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createPublicKey, randomBytes, randomUUID, scrypt as _scrypt, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';
import { promisify } from 'node:util';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import * as core from '@dijitai-finans/core';
import { AppConfig, CONFIG } from '../config';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { dateOf, fmtDate } from '../common/validate';
import { AuthService, DeviceRow, endSessionsTx, linkHash, loginEventData, type LoginEventInput } from './auth.service';
import { verifyPassword } from './password';
import type { AuthContext } from './context';

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const PIN_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/** PIN ve etkinleştirme kodu: scrypt + rastgele tuz (mevcut parola altyapısıyla aynı yaklaşım). Merkez PIN'i göremez. */
export async function hashSecret(v: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(v, salt, 32, PIN_PARAMS);
  return `scrypt$${PIN_PARAMS.N}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifySecret(v: string, stored: string | null | undefined): Promise<boolean> {
  const [alg, n, saltB64, keyB64] = (stored ?? 'scrypt$16384$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(32).toString('base64')).split('$');
  if (alg !== 'scrypt') return false;
  const key = Buffer.from(keyB64, 'base64');
  const test = await scrypt(v, Buffer.from(saltB64, 'base64'), key.length, { ...PIN_PARAMS, N: Number(n) });
  return !!stored && timingSafeEqual(key, test);
}

export const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;
export const KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** Kart içeriği (DJF1.<256 bit>), okunur kart numarası ve tek kullanımlık etkinleştirme kodu */
export function newCardSecrets() {
  return { payload: core.cardPayload(randomBytes(32).toString('base64url')), cardNo: core.cardNoFrom(randomBytes(8)), activationCode: core.activationCodeFrom(randomBytes(4)) };
}

/** Kart okutma isteği ömrü ve etkinleştirme kodu ömrü */
const REQUEST_TTL_MS = 3 * 60_000;
export const ACTIVATION_DAYS = 14;

const MSG = {
  staffNoPasskey: 'Şube personeli için parmak izi veya yüz ile giriş kullanılmıyor. Kullanıcı adı ve parola ya da şubedeki kart ve PIN ile girin.',
  rejected: 'Bu kart bu cihazda kullanılamıyor. Sorun sürerse merkez yöneticisine başvurun.',
  verify: 'Kart veya PIN doğrulanamadı.',
  locked: `Çok fazla hatalı deneme. ${core.LOCK_MIN} dakika sonra tekrar deneyin veya merkez yöneticisine başvurun.`,
  expired: 'Kart okutmanın süresi doldu. Kartınızı yeniden okutun.',
  used: 'Bu kart okutması kullanıldı. Kartınızı yeniden okutun.',
  device: 'Kartla giriş yalnız merkezin bu şubeye tanımladığı cihazda yapılır. Kullanıcı adı ve parolayla giriş yapabilirsiniz.',
  branchOff: 'Bu şubede kartla giriş henüz açık değil. Kullanıcı adı ve parolayla giriş yapın.',
};

type Fail = { status: number; code: string; message: string; extra?: Record<string, unknown> };
const fail = (f: Fail): never => {
  throw new HttpException({ message: f.message, code: f.code, details: f.extra }, f.status);
};

interface Challenge {
  challenge: string;
  until: number;
  userId?: string;
  requestId?: string;
  purpose: 'register' | 'login' | 'card' | 'stepup';
}

interface CardRow {
  id: string;
  tenantId: string;
  employeeId: string;
  userId: string;
  status: string;
  pinHash: string | null;
  activationHash: string | null;
  activationExpiresAt: Date | null;
  lockedUntil: Date | null;
  failResetAt: Date | null;
  cardNo: string;
}

/**
 * Paket 09.23 hızlı giriş. Ortak şube cihazında: kişisel kart okutulur (yalnız hesabı bulur), tek kullanımlık kısa ömürlü
 * bir doğrulama isteği açılır, kişi 6 haneli PIN'iyle doğrular. Kart tek başına oturum açamaz; QR parola doldurmaz.
 * Kişisel telefonda geçiş anahtarı (WebAuthn). Mevcut oturum, kapsam ve şube kurallarının üzerine kurulur.
 */
@Injectable()
export class QuickLoginService {
  private challenges = new Map<string, Challenge>();
  private nonces = new Map<string, { deviceId: string; until: number }>();
  private hits = new Map<string, { n: number; until: number }>();

  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  enabled() {
    if (this.config.QUICK_LOGIN !== 'on') throw new ServiceUnavailableException({ message: 'Hızlı giriş kapalı. Kullanıcı adı ve parolayla giriş yapın.', code: 'QUICK_LOGIN_OFF' });
  }

  /** Anahtar başına dakikada en çok `max` istek (bellekte; tek API süreci). Asıl deneme sınırı veritabanındadır. */
  throttle(key: string, max = 20) {
    const now = Date.now();
    if (this.hits.size > 10000) for (const [k, v] of this.hits) if (v.until < now) this.hits.delete(k);
    const h = this.hits.get(key);
    const n = h && h.until > now ? h.n + 1 : 1;
    this.hits.set(key, { n, until: h && h.until > now ? h.until : now + 60_000 });
    if (n > max) throw new HttpException({ message: 'Çok fazla deneme. Bir dakika sonra tekrar deneyin.', code: 'RATE_LIMIT' }, HttpStatus.TOO_MANY_REQUESTS);
  }

  private async branchEnabled(tenantId: string, branchId: string): Promise<boolean> {
    const s = await this.db.tx({ tenantId }, (tx) => tx.branchSetting.findUnique({ where: { tenantId_branchId: { tenantId, branchId } }, select: { quickLoginEnabled: true } }));
    return !!s?.quickLoginEnabled;
  }

  // ------------------------------------------------------------ yetkili şube cihazı

  async deviceStatus(secret: string | undefined) {
    const d = await this.auth.lookupDevice(secret);
    if (!d) return { trusted: false };
    return { trusted: true, branchName: d.branchName, label: d.label, cardLogin: this.config.QUICK_LOGIN === 'on' && (await this.branchEnabled(d.tenantId, d.branchId)) };
  }

  /**
   * Eşleştirme: tek kullanımlık, 15 dk geçerli bağlantı + cihazda üretilen dışa aktarılamaz ECDSA P-256 anahtarının
   * açık kısmı. Başarılıysa cihaz çerezi döner (yalnız özeti saklanır). Kayıt silinirse yeniden eşleştirme gerekir.
   */
  async pair(token: string, publicKey: string, platform: string | undefined): Promise<{ secret: string; branchName: string; label: string }> {
    this.enabled();
    if (!TOKEN_RE.test(token)) throw new UnauthorizedException({ message: 'Eşleştirme bağlantısı geçersiz veya süresi dolmuş. Merkezden yeni bağlantı isteyin.', code: 'PAIR_INVALID' });
    const spki = parseDeviceKey(publicKey);
    if (!spki) throw new DomainError('Bu tarayıcı güvenli cihaz anahtarı oluşturamadı. Güncel bir tarayıcı kullanın.', 'DEVICE_KEY_INVALID', 400);
    const rows = await this.db.client.$queryRaw<DeviceRow[]>`SELECT * FROM branch_device_pair_lookup(${linkHash(token)})`;
    const p = rows[0];
    if (!p || !p.valid) throw new UnauthorizedException({ message: 'Eşleştirme bağlantısı geçersiz, kullanılmış veya süresi dolmuş. Merkezden yeni bağlantı isteyin.', code: 'PAIR_INVALID' });
    const secret = randomBytes(32).toString('base64url');
    await this.db.tx({ tenantId: p.tenantId }, async (tx) => {
      const u = await tx.branchDevice.updateMany({ where: { id: p.id, secretHash: null, revokedAt: null, pairHash: linkHash(token) }, data: { secretHash: linkHash(secret), publicKey, pairHash: null, pairExpiresAt: null, pairedAt: new Date(), lastSeenAt: new Date(), platform: platform?.slice(0, 40) ?? null } });
      if (!u.count) throw new UnauthorizedException({ message: 'Eşleştirme bağlantısı zaten kullanılmış', code: 'PAIR_INVALID' });
      await tx.auditLog.create({ data: { tenantId: p.tenantId, action: 'branch_device.paired', entity: 'branch_device', entityId: p.id, data: { branchId: p.branchId } } });
    });
    return { secret, branchName: p.branchName, label: p.label };
  }

  private async requireDevice(secret: string | undefined): Promise<DeviceRow> {
    const d = await this.auth.lookupDevice(secret);
    if (!d || !d.publicKey) throw new UnauthorizedException({ message: MSG.device, code: 'DEVICE_REQUIRED' });
    return d;
  }

  /** Cihaz sınaması: 60 sn geçerli, tek kullanımlık; cihaz kendi anahtarıyla imzalar */
  async deviceChallenge(secret: string | undefined) {
    this.enabled();
    const d = await this.requireDevice(secret);
    this.throttle(`nonce:${d.id}`, 60);
    const now = Date.now();
    if (this.nonces.size > 5000) for (const [k, v] of this.nonces) if (v.until < now) this.nonces.delete(k);
    const nonce = randomBytes(24).toString('base64url');
    this.nonces.set(nonce, { deviceId: d.id, until: now + 60_000 });
    return { nonce };
  }

  private checkProof(d: DeviceRow, proof: { nonce: string; signature: string } | undefined) {
    const n = proof ? this.nonces.get(proof.nonce) : undefined;
    if (proof) this.nonces.delete(proof.nonce);
    let ok = false;
    if (n && n.deviceId === d.id && n.until > Date.now() && d.publicKey) {
      try {
        const key = createPublicKey({ key: Buffer.from(d.publicKey, 'base64url'), format: 'der', type: 'spki' });
        ok = cryptoVerify('sha256', Buffer.from(proof!.nonce), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(proof!.signature, 'base64url'));
      } catch {
        ok = false;
      }
    }
    if (!ok) throw new UnauthorizedException({ message: 'Cihaz doğrulanamadı. Sayfayı yenileyip kartı yeniden okutun; sorun sürerse cihazı yeniden eşleştirin.', code: 'DEVICE_PROOF' });
  }

  // ------------------------------------------------------------ kart okutma → tek kullanımlık doğrulama isteği

  private async cardByPayload(text: string): Promise<{ id: string; tenantId: string } | null> {
    const payload = core.parseCardPayload(text);
    if (!payload) return null;
    const rows = await this.db.client.$queryRaw<{ id: string; tenantId: string }[]>`SELECT * FROM staff_card_lookup(${linkHash(payload)})`;
    return rows[0] ?? null;
  }

  /** Kartın oturum açabilecek durumda olup olmadığı (neden yalnız sunucu kaydına yazılır, kullanıcıya genel ileti) */
  private async cardProblem(tx: Tx, c: CardRow, branchId: string | null): Promise<string | null> {
    if (c.status === 'REVOKED') return 'CARD_REVOKED';
    if (c.status === 'SUSPENDED') return 'CARD_SUSPENDED';
    if (core.cardState({ status: c.status, pinHash: c.pinHash, activationExpiresAt: c.activationExpiresAt }) === 'EXPIRED') return 'ACTIVATION_EXPIRED';
    const emp = await tx.employee.findUnique({ where: { id: c.employeeId }, select: { active: true, endDate: true, userId: true } });
    const today = core.todayInTz(this.config.APP_TIMEZONE);
    if (!emp || !emp.active || (emp.endDate && fmtDate(emp.endDate)! < today) || emp.userId !== c.userId) return 'EMPLOYEE_INACTIVE';
    const u = await tx.user.findUnique({ where: { id: c.userId }, include: { scopes: true } });
    if (!u || u.status !== 'ACTIVE') return 'ACCOUNT_DISABLED';
    if (u.role !== 'BRANCH_STAFF') return 'CARD_ROLE';
    if (branchId && !u.scopes.some((s) => s.branchId === branchId)) return 'BRANCH_NOT_ALLOWED';
    return null;
  }

  /**
   * Kart okutma (yalnız yetkili şube cihazında, cihaz imzasıyla). Aynı tarama anahtarı aynı isteği döndürür (kameranın
   * art arda kareleri ve ağ yeniden denemeleri tek okutma sayılır). Doğrulamadan önce kimlik gösterilmez.
   */
  async scan(input: { card: string; scanKey: string; proof?: { nonce: string; signature: string } }, deviceSecret: string | undefined) {
    this.enabled();
    const device = await this.requireDevice(deviceSecret);
    this.throttle(`card:${device.id}`, 30);
    this.checkProof(device, input.proof);
    if (!(await this.branchEnabled(device.tenantId, device.branchId))) fail({ status: 403, code: 'QUICK_LOGIN_BRANCH_OFF', message: MSG.branchOff });
    const hit = await this.cardByPayload(input.card);
    const ev = { tenantId: device.tenantId, branchId: device.branchId, deviceId: device.id, method: 'CARD' as const };
    if (!hit || hit.tenantId !== device.tenantId) {
      // Bilinmeyen veya başka müşterinin kartı kişiye bağlanmaz
      await this.auth.recordEvent({ ...ev, kind: 'SCAN_REJECTED', reason: hit ? 'OTHER_TENANT' : 'CARD_UNKNOWN' });
      fail({ status: 403, code: 'CARD_REJECTED', message: MSG.rejected });
    }
    const out = await this.db.tx({ tenantId: device.tenantId }, async (tx): Promise<{ fail: Fail } | { requestId: string; mode: string; cardNo: string; expiresAt: Date; repeat: boolean }> => {
      const same = await tx.quickLoginRequest.findUnique({ where: { tenantId_scanKey: { tenantId: device.tenantId, scanKey: input.scanKey } } });
      if (same) {
        if (same.deviceId !== device.id || same.cardId !== hit!.id) return { fail: { status: 409, code: 'SCAN_USED', message: MSG.used } };
        if (same.status !== 'PENDING') return { fail: { status: 409, code: 'SCAN_USED', message: MSG.used } };
        const c = await tx.staffLoginCard.findUniqueOrThrow({ where: { id: same.cardId }, select: { cardNo: true } });
        return { requestId: same.id, mode: same.mode, cardNo: c.cardNo, expiresAt: same.expiresAt, repeat: true };
      }
      await tx.$queryRaw`SELECT id FROM staff_login_card WHERE id = ${hit!.id}::uuid FOR UPDATE`;
      const c = (await tx.staffLoginCard.findUnique({ where: { id: hit!.id } })) as CardRow | null;
      if (!c) return { fail: { status: 403, code: 'CARD_REJECTED', message: MSG.rejected } };
      const problem = await this.cardProblem(tx, c, device.branchId);
      if (problem) {
        await tx.loginEvent.create({ data: loginEventData({ ...ev, kind: 'SCAN_REJECTED', reason: problem, cardId: c.id }) });
        return { fail: { status: 403, code: 'CARD_REJECTED', message: problem === 'ACTIVATION_EXPIRED' ? 'Bu kartın etkinleştirme süresi doldu. Merkez yöneticisinden yeni etkinleştirme kodu isteyin.' : MSG.rejected } };
      }
      const now = new Date();
      if (c.lockedUntil && c.lockedUntil > now) return { fail: { status: 423, code: 'CARD_LOCKED', message: MSG.locked, extra: { lockedUntil: c.lockedUntil.toISOString() } } };
      // Entegrasyon istemcisinde (ör. Adisyon kasası) Finans cihazı yoktur: yalnız kart kilidi uygulanır
      const dev = device.id ? await tx.branchDevice.findUnique({ where: { id: device.id }, select: { lockedUntil: true } }) : null;
      if (dev?.lockedUntil && dev.lockedUntil > now) return { fail: { status: 423, code: 'DEVICE_LOCKED', message: `Bu cihazda çok fazla hatalı deneme yapıldı. ${core.LOCK_MIN} dakika sonra tekrar deneyin.` } };
      // Aynı cihazda aynı kartın bekleyen okutması yarım kalır (yeni okutma ayrı sayılır)
      const prev = await tx.quickLoginRequest.findMany({ where: { cardId: c.id, deviceId: device.id, status: 'PENDING' }, select: { id: true } });
      if (prev.length) {
        await tx.quickLoginRequest.updateMany({ where: { id: { in: prev.map((p) => p.id) } }, data: { status: 'SUPERSEDED', finishedAt: now } });
        await tx.loginEvent.createMany({ data: prev.map((p) => loginEventData({ ...ev, kind: 'ABANDONED', reason: 'RESCANNED', cardId: c.id, userId: c.userId, employeeId: c.employeeId, requestId: p.id })) });
      }
      const mode = c.pinHash ? 'PIN' : 'ACTIVATE';
      const r = await tx.quickLoginRequest.create({ data: { tenantId: device.tenantId, cardId: c.id, userId: c.userId, employeeId: c.employeeId, branchId: device.branchId, deviceId: device.id, scanKey: input.scanKey, mode, expiresAt: new Date(now.getTime() + REQUEST_TTL_MS) } });
      await tx.loginEvent.create({ data: loginEventData({ ...ev, kind: 'SCAN_ACCEPTED', cardId: c.id, userId: c.userId, employeeId: c.employeeId, requestId: r.id }) });
      return { requestId: r.id, mode, cardNo: c.cardNo, expiresAt: r.expiresAt, repeat: false };
    });
    if ('fail' in out) return fail(out.fail);
    return { requestId: out.requestId, mode: out.mode, card: core.maskCardNo(out.cardNo), expiresAt: out.expiresAt.toISOString(), branchName: device.branchName };
  }

  /** Hatalı doğrulama: hareket yazılır; 10 dk içinde 5 hata kartı (hesapla birlikte), 15 hata cihazı 15 dk bekletir */
  private async registerFail(tx: Tx, a: { tenantId: string; card: CardRow; deviceId: string | null; branchId: string | null; requestId: string | null; method: 'CARD' | 'PASSKEY'; reason: string }): Promise<{ left: number; locked: boolean }> {
    const now = new Date();
    await tx.loginEvent.create({ data: loginEventData({ tenantId: a.tenantId, kind: 'VERIFY_FAIL', method: a.method, reason: a.reason, cardId: a.card.id, userId: a.card.userId, employeeId: a.card.employeeId, deviceId: a.deviceId, branchId: a.branchId, requestId: a.requestId }) });
    const windowStart = new Date(now.getTime() - core.FAIL_WINDOW_MIN * 60_000);
    const since = a.card.failResetAt && a.card.failResetAt > windowStart ? a.card.failResetAt : windowStart;
    const fails = await tx.loginEvent.count({ where: { kind: 'VERIFY_FAIL', at: { gt: since }, OR: [{ cardId: a.card.id }, { userId: a.card.userId }] } });
    let locked = false;
    if (fails >= core.FAIL_LIMIT) {
      locked = true;
      await tx.staffLoginCard.update({ where: { id: a.card.id }, data: { lockedUntil: new Date(now.getTime() + core.LOCK_MIN * 60_000), lockCount: { increment: 1 } } });
      if (a.requestId) await tx.quickLoginRequest.updateMany({ where: { id: a.requestId, status: 'PENDING' }, data: { status: 'EXPIRED', finishedAt: now } });
      await tx.loginEvent.create({ data: loginEventData({ tenantId: a.tenantId, kind: 'LOCKED', reason: 'CARD_FAIL_LIMIT', cardId: a.card.id, userId: a.card.userId, employeeId: a.card.employeeId, deviceId: a.deviceId, branchId: a.branchId, requestId: a.requestId }) });
      await this.maybeAlert(tx, a.tenantId, { cardId: a.card.id });
    }
    if (a.deviceId) {
      const dev = await tx.branchDevice.findUnique({ where: { id: a.deviceId }, select: { failResetAt: true, lockedUntil: true } });
      const dsince = dev?.failResetAt && dev.failResetAt > windowStart ? dev.failResetAt : windowStart;
      const dfails = await tx.loginEvent.count({ where: { kind: 'VERIFY_FAIL', deviceId: a.deviceId, at: { gt: dsince } } });
      if (dfails >= core.DEVICE_FAIL_LIMIT && !(dev?.lockedUntil && dev.lockedUntil > now)) {
        await tx.branchDevice.update({ where: { id: a.deviceId }, data: { lockedUntil: new Date(now.getTime() + core.LOCK_MIN * 60_000), failResetAt: now } });
        await tx.loginEvent.create({ data: loginEventData({ tenantId: a.tenantId, kind: 'LOCKED', reason: 'DEVICE_FAIL_LIMIT', deviceId: a.deviceId, branchId: a.branchId }) });
        await this.maybeAlert(tx, a.tenantId, { deviceId: a.deviceId });
      }
    }
    return { left: core.attemptsLeft(fails), locked };
  }

  /** Aynı kart/cihaz 24 saatte ikinci kez kilitlenirse merkez yöneticilerine tek uyarı (aynı gün tekrar üretilmez) */
  private async maybeAlert(tx: Tx, tenantId: string, k: { cardId?: string; deviceId?: string }) {
    const since = new Date(Date.now() - 24 * 3600_000);
    const locks = await tx.loginEvent.count({ where: { kind: 'LOCKED', at: { gt: since }, ...(k.cardId ? { cardId: k.cardId } : { deviceId: k.deviceId, cardId: null }) } });
    if (!core.shouldAlert(locks)) return;
    const day = core.todayInTz(this.config.APP_TIMEZONE);
    const dedupKey = `login-alert:${k.cardId ? `card:${k.cardId}` : `device:${k.deviceId}`}:${day}`;
    const admins = await tx.user.findMany({ where: { role: 'CENTER_ADMIN', status: 'ACTIVE' }, select: { id: true, permissions: true } });
    let created = 0;
    for (const a of admins) {
      const exists = await tx.notification.findUnique({ where: { tenantId_userId_dedupKey: { tenantId, userId: a.id, dedupKey } }, select: { id: true } });
      if (exists) continue;
      await tx.notification.create({ data: { tenantId, userId: a.id, kind: 'SYSTEM', severity: 'warning', dedupKey, refKey: 'login-alert', title: k.cardId ? 'Giriş kartında tekrarlanan hatalı deneme' : 'Şube cihazında tekrarlanan hatalı deneme', body: 'Son 24 saatte ikinci kez deneme sınırına ulaşıldı. Giriş hareketlerini inceleyin; gerekirse kartı askıya alın.', href: '/personel/giris-kartlari?g=hareketler' } });
      created++;
    }
    if (created) await tx.loginEvent.create({ data: loginEventData({ tenantId, kind: 'ALERT', reason: k.cardId ? 'CARD_REPEATED_LOCK' : 'DEVICE_REPEATED_LOCK', cardId: k.cardId ?? null, deviceId: k.deviceId ?? null }) });
  }

  /**
   * PIN (veya ilk etkinleştirme) doğrulaması. İstek tek kullanımlıktır: eşzamanlı iki doğrulama sıraya girer, ikincisi
   * reddedilir. Aynı deneme anahtarıyla yinelenen istek (bağlantı kesintisi) yeni oturum veya ek sayaç üretmez.
   */
  async verify(input: { requestId: string; attemptKey: string; pin?: string; activationCode?: string; newPin?: string; durationMs?: number }, deviceSecret: string | undefined) {
    this.enabled();
    const device = await this.requireDevice(deviceSecret);
    this.throttle(`card:${device.id}`, 30);
    if (input.newPin) {
      const problem = core.pinProblem(input.newPin);
      if (problem) fail({ status: 422, code: 'PIN_WEAK', message: problem });
    }
    type Out = { fail: Fail } | { ok: { userId: string; sessionId: string; scopeVersion: number; shift: { start: string; end: string } | null; name: string } };
    const out = await this.db.tx({ tenantId: device.tenantId }, async (tx): Promise<Out> => {
      await tx.$queryRaw`SELECT id FROM quick_login_request WHERE id = ${input.requestId}::uuid FOR UPDATE`;
      const r = await tx.quickLoginRequest.findUnique({ where: { id: input.requestId } });
      if (!r || r.deviceId !== device.id) return { fail: { status: 401, code: 'VERIFY_FAILED', message: MSG.verify } };
      const c = (await tx.staffLoginCard.findUnique({ where: { id: r.cardId } })) as CardRow;
      const u0 = await tx.user.findUnique({ where: { id: r.userId }, select: { scopeVersion: true } });
      const emp0 = await tx.employee.findUnique({ where: { id: r.employeeId }, select: { fullName: true } });
      // Bağlantı kesintisi: aynı deneme anahtarı yinelenirse sonuç aynıdır, yeni sayaç veya oturum oluşmaz
      if (r.lastAttemptKey === input.attemptKey) {
        if (r.status === 'DONE' && r.lastAttemptOk && r.sessionId) {
          const s = await tx.loginSession.findUnique({ where: { id: r.sessionId }, select: { endedAt: true } });
          if (s && !s.endedAt) return { ok: { userId: r.userId, sessionId: r.sessionId, scopeVersion: u0?.scopeVersion ?? -1, shift: null, name: shortName(emp0?.fullName ?? '') } };
        }
        return { fail: { status: 401, code: 'VERIFY_FAILED', message: MSG.verify } };
      }
      if (r.status === 'DONE') return { fail: { status: 409, code: 'SCAN_USED', message: MSG.used } };
      if (r.status !== 'PENDING') return { fail: { status: 410, code: 'SCAN_EXPIRED', message: r.status === 'EXPIRED' && c.lockedUntil && c.lockedUntil > new Date() ? MSG.locked : MSG.expired } };
      const now = new Date();
      if (r.expiresAt <= now) {
        await tx.quickLoginRequest.update({ where: { id: r.id }, data: { status: 'EXPIRED', finishedAt: now } });
        await tx.loginEvent.create({ data: loginEventData({ tenantId: r.tenantId, kind: 'ABANDONED', method: 'CARD', reason: 'EXPIRED', cardId: r.cardId, userId: r.userId, employeeId: r.employeeId, deviceId: r.deviceId, branchId: r.branchId, requestId: r.id }) });
        return { fail: { status: 410, code: 'SCAN_EXPIRED', message: MSG.expired } };
      }
      await tx.quickLoginRequest.update({ where: { id: r.id }, data: { lastAttemptKey: input.attemptKey, lastAttemptOk: false } });
      if (c.lockedUntil && c.lockedUntil > now) return { fail: { status: 423, code: 'CARD_LOCKED', message: MSG.locked } };
      const dev = await tx.branchDevice.findUnique({ where: { id: device.id }, select: { lockedUntil: true } });
      if (dev?.lockedUntil && dev.lockedUntil > now) return { fail: { status: 423, code: 'DEVICE_LOCKED', message: `Bu cihazda çok fazla hatalı deneme yapıldı. ${core.LOCK_MIN} dakika sonra tekrar deneyin.` } };
      // Kart, hesap veya kapsam okutmadan sonra değiştiyse
      const problem = await this.cardProblem(tx, c, device.branchId);
      if (problem) {
        await tx.quickLoginRequest.update({ where: { id: r.id }, data: { status: 'ABANDONED', finishedAt: now } });
        await tx.loginEvent.create({ data: loginEventData({ tenantId: r.tenantId, kind: 'SCAN_REJECTED', method: 'CARD', reason: problem, cardId: r.cardId, deviceId: device.id, branchId: device.branchId, requestId: r.id }) });
        return { fail: { status: 403, code: 'CARD_REJECTED', message: MSG.rejected } };
      }
      let good = false;
      if (r.mode === 'ACTIVATE') {
        if (c.pinHash) return { fail: { status: 409, code: 'SCAN_USED', message: MSG.used } };
        if (!input.activationCode || !input.newPin) return { fail: { status: 422, code: 'ACTIVATION_REQUIRED', message: 'Etkinleştirme kodunu ve yeni PIN’inizi girin.' } };
        good = !!c.activationExpiresAt && c.activationExpiresAt > now && (await verifySecret(input.activationCode, c.activationHash));
        if (good) await tx.staffLoginCard.update({ where: { id: c.id }, data: { pinHash: await hashSecret(input.newPin), pinSetAt: now, activationHash: null, activationExpiresAt: null } });
      } else {
        if (!input.pin) return { fail: { status: 422, code: 'PIN_REQUIRED', message: 'PIN’inizi girin.' } };
        good = await verifySecret(input.pin, c.pinHash);
      }
      if (!good) {
        await tx.quickLoginRequest.update({ where: { id: r.id }, data: { fails: { increment: 1 } } });
        const f = await this.registerFail(tx, { tenantId: r.tenantId, card: c, deviceId: device.id, branchId: device.branchId, requestId: r.id, method: 'CARD', reason: r.mode === 'ACTIVATE' ? 'ACTIVATION_WRONG' : 'PIN_WRONG' });
        if (f.locked) return { fail: { status: 423, code: 'CARD_LOCKED', message: MSG.locked } };
        return { fail: { status: 401, code: 'VERIFY_FAILED', message: `${MSG.verify} Kalan deneme: ${f.left}.`, extra: { attemptsLeft: f.left } } };
      }
      // Vardiya penceresi (yalnız yayımlanmış program, bu şube). Doğru PIN hata sayacını artırmaz.
      const today = core.todayInTz(this.config.APP_TIMEZONE);
      const shift = await this.shiftNow(tx, r.employeeId, device.branchId, today);
      const setting = await tx.branchSetting.findUnique({ where: { tenantId_branchId: { tenantId: device.tenantId, branchId: device.branchId } }, select: { cardShiftOnly: true } });
      if (setting?.cardShiftOnly && !shift.current) {
        await tx.quickLoginRequest.update({ where: { id: r.id }, data: { status: 'ABANDONED', finishedAt: now } });
        await tx.loginEvent.create({ data: loginEventData({ tenantId: r.tenantId, kind: 'LOGIN_FAIL', method: 'CARD', reason: 'SHIFT_REQUIRED', cardId: c.id, userId: c.userId, employeeId: c.employeeId, deviceId: device.id, branchId: device.branchId, requestId: r.id }) });
        return { fail: { status: 403, code: 'SHIFT_REQUIRED', message: shift.next ? `Kartla giriş vardiya saatinizde açılır (bugün ${shift.next.start.slice(11)}–${shift.next.end.slice(11)}; 60 dk önce başlar). Gerekirse kullanıcı adı ve parolayla giriş yapın.` : 'Bu şubede kartla giriş yalnız vardiya saatinde açılır ve şu an yayımlanmış vardiyanız yok. Gerekirse kullanıcı adı ve parolayla giriş yapın.' } };
      }
      const sessionId = await this.auth.startSession(tx, { tenantId: r.tenantId, userId: r.userId, method: 'CARD', branchId: device.branchId, deviceId: device.id, cardId: c.id, requestId: r.id }, { durationMs: input.durationMs, withinShift: shift.anyToday ? !!shift.current : null, employeeId: r.employeeId });
      await tx.quickLoginRequest.update({ where: { id: r.id }, data: { status: 'DONE', sessionId, lastAttemptOk: true, finishedAt: now } });
      await tx.staffLoginCard.update({ where: { id: c.id }, data: { failResetAt: now, lockedUntil: null, lastUsedAt: now, useCount: { increment: 1 } } });
      await tx.branchDevice.update({ where: { id: device.id }, data: { lastSeenAt: now } });
      return { ok: { userId: r.userId, sessionId, scopeVersion: u0?.scopeVersion ?? -1, shift: shift.current ? { start: shift.current.start.slice(11), end: shift.current.end.slice(11) } : null, name: shortName(emp0?.fullName ?? '') } };
    });
    if ('fail' in out) return fail(out.fail);
    const ok = out.ok;
    const ctx = await this.auth.loadContext(device.tenantId, ok.userId, ok.scopeVersion, device.branchId, ok.sessionId);
    const token = this.auth.issue(device.tenantId, ok.userId, ok.scopeVersion, device.branchId, ok.sessionId, this.config.CARD_SESSION_HOURS);
    return { token, ctx, shift: ok.shift, greeting: ok.name };
  }

  // ------------------------------------------------------------ Paket 09.30: yetkili terminal ve kart sahibi doğrulaması

  /** Yetkili şube cihazı (eşleştirilmiş, imza zorunlu). Hızlı giriş anahtarından bağımsızdır (teslim alma, NFC okuyucu). */
  async terminal(deviceSecret: string | undefined, proof: { nonce: string; signature: string } | undefined) {
    const d = await this.requireDevice(deviceSecret);
    this.throttle(`term:${d.id}`, 60);
    this.checkProof(d, proof);
    return d;
  }

  /** Eşleştirilmiş terminal (imzasız; yalnız önceden imzayla verilmiş tek kullanımlık doğrulamayla birlikte kullanılır) */
  async terminalDevice(deviceSecret: string | undefined) {
    const d = await this.requireDevice(deviceSecret);
    this.throttle(`term:${d.id}`, 60);
    return d;
  }

  /** Terminal sınaması (hızlı giriş kapalı olsa da teslim/NFC için) */
  async terminalChallenge(deviceSecret: string | undefined) {
    const d = await this.requireDevice(deviceSecret);
    this.throttle(`nonce:${d.id}`, 60);
    const now = Date.now();
    if (this.nonces.size > 5000) for (const [k, v] of this.nonces) if (v.until < now) this.nonces.delete(k);
    const nonce = randomBytes(24).toString('base64url');
    this.nonces.set(nonce, { deviceId: d.id, until: now + 60_000 });
    return { nonce };
  }

  /** QR kart içeriğinden kart kimliği (yalnız cihazın müşterisinde) */
  async cardIdFromQr(text: string, tenantId: string) {
    const hit = await this.cardByPayload(text);
    return hit && hit.tenantId === tenantId ? hit.id : null;
  }

  /**
   * Kart sahibini PIN ile doğrular; oturum AÇMAZ, kayıt oluşturmaz (teslim alma gibi işlem onayı için). Hatalı PIN aynı
   * deneme sınırına sayılır (10 dk'da 5 hata → kart kilidi). Kimlik ancak doğru PIN'den sonra döner.
   */
  async verifyHolder(device: { id: string | null; tenantId: string; branchId: string }, cardId: string, pin: string, method: 'CARD' = 'CARD') {
    type Out = { fail: Fail } | { ok: { cardId: string; userId: string; employeeId: string } };
    const out = await this.db.tx({ tenantId: device.tenantId }, async (tx): Promise<Out> => {
      await tx.$queryRaw`SELECT id FROM staff_login_card WHERE id = ${cardId}::uuid FOR UPDATE`;
      const c = (await tx.staffLoginCard.findUnique({ where: { id: cardId } })) as CardRow | null;
      if (!c) return { fail: { status: 403, code: 'CARD_REJECTED', message: MSG.rejected } };
      const now = new Date();
      if (c.lockedUntil && c.lockedUntil > now) return { fail: { status: 423, code: 'CARD_LOCKED', message: MSG.locked } };
      // Entegrasyon istemcisinde (ör. Adisyon kasası) Finans cihazı yoktur: yalnız kart kilidi uygulanır
      const dev = device.id ? await tx.branchDevice.findUnique({ where: { id: device.id }, select: { lockedUntil: true } }) : null;
      if (dev?.lockedUntil && dev.lockedUntil > now) return { fail: { status: 423, code: 'DEVICE_LOCKED', message: `Bu cihazda çok fazla hatalı deneme yapıldı. ${core.LOCK_MIN} dakika sonra tekrar deneyin.` } };
      const problem = await this.cardProblem(tx, c, device.branchId);
      if (problem) {
        await tx.loginEvent.create({ data: loginEventData({ tenantId: c.tenantId, kind: 'SCAN_REJECTED', method, reason: problem, cardId: c.id, deviceId: device.id, branchId: device.branchId }) });
        return { fail: { status: 403, code: 'CARD_REJECTED', message: MSG.rejected } };
      }
      if (!c.pinHash) return { fail: { status: 409, code: 'CARD_NOT_ACTIVE', message: 'Kart henüz etkinleştirilmedi. Önce kartla bir kez giriş yapıp PIN belirleyin.' } };
      if (!(await verifySecret(pin, c.pinHash))) {
        const f = await this.registerFail(tx, { tenantId: c.tenantId, card: c, deviceId: device.id, branchId: device.branchId, requestId: null, method, reason: 'HOLDER_PIN_WRONG' });
        if (f.locked) return { fail: { status: 423, code: 'CARD_LOCKED', message: MSG.locked } };
        return { fail: { status: 401, code: 'VERIFY_FAILED', message: `${MSG.verify} Kalan deneme: ${f.left}.`, extra: { attemptsLeft: f.left } } };
      }
      await tx.staffLoginCard.update({ where: { id: c.id }, data: { failResetAt: now, lastUsedAt: now } });
      return { ok: { cardId: c.id, userId: c.userId, employeeId: c.employeeId } };
    });
    if ('fail' in out) return fail(out.fail);
    return out.ok;
  }

  /** Vazgeç: bekleyen okutma yarım kalır */
  async cancel(requestId: string, deviceSecret: string | undefined) {
    const device = await this.requireDevice(deviceSecret);
    await this.db.tx({ tenantId: device.tenantId }, async (tx) => {
      const r = await tx.quickLoginRequest.findUnique({ where: { id: requestId } });
      if (!r || r.deviceId !== device.id || r.status !== 'PENDING') return;
      await tx.quickLoginRequest.update({ where: { id: r.id }, data: { status: 'ABANDONED', finishedAt: new Date() } });
      await tx.loginEvent.create({ data: loginEventData({ tenantId: r.tenantId, kind: 'ABANDONED', method: 'CARD', reason: 'CANCELLED', cardId: r.cardId, userId: r.userId, employeeId: r.employeeId, deviceId: r.deviceId, branchId: r.branchId, requestId: r.id }) });
    });
    return { ok: true };
  }

  /** Bugünün (ve dünden taşan) yayımlanmış çalışma vardiyaları; şu anki pencere ve sıradaki */
  async shiftNow(tx: Tx, employeeId: string, branchId: string, today: string) {
    const rows = await tx.workShift.findMany({ where: { employeeId, branchId, kind: 'WORK', workDate: { gte: dateOf(core.addDaysIso(today, -1)), lte: dateOf(today) } }, orderBy: { startsAt: 'asc' } });
    const pub = new Set((await tx.scheduleWeek.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.weekId))] }, status: 'PUBLISHED' }, select: { id: true } })).map((w) => w.id));
    const list = rows.filter((r) => pub.has(r.weekId) && r.startsAt && r.endsAt).map((r) => ({ startsAt: r.startsAt!.toISOString().slice(0, 16), endsAt: r.endsAt!.toISOString().slice(0, 16), day: fmtDate(r.workDate)! }));
    const now = core.localNowIso(this.config.APP_TIMEZONE);
    const cur = core.withinShiftWindow(list, now);
    const todays = list.filter((r) => r.day === today || r.endsAt.slice(0, 10) === today);
    const next = todays.find((r) => r.startsAt > now) ?? null;
    return { current: cur ? { start: cur.startsAt, end: cur.endsAt } : null, next: next ? { start: next.startsAt, end: next.endsAt } : null, anyToday: todays.length > 0 };
  }

  // ------------------------------------------------------------ ortak cihaz oturumu: kilit, kilit açma, yönetici doğrulaması, çıkış

  /** Ortak cihaz oturumunda ekran kilidi ve kapanış süreleri (şube ayarı) */
  async terminalSettings(ctx: AuthContext) {
    if (!ctx.deviceId) return null;
    const st = await this.db.tx(ctx, async (tx) => {
      const d = await tx.branchDevice.findUnique({ where: { id: ctx.deviceId! }, select: { branchId: true } });
      return d ? tx.branchSetting.findUnique({ where: { tenantId_branchId: { tenantId: ctx.tenantId, branchId: d.branchId } }, select: { terminalLockMinutes: true, terminalCloseMinutes: true } }) : null;
    });
    return { lockMinutes: st?.terminalLockMinutes ?? 2, closeMinutes: st?.terminalCloseMinutes ?? 15, canResume: ctx.via === 'CARD' };
  }

  async lockScreen(ctx: AuthContext) {
    if (!ctx.sessionId) return { ok: true };
    await this.db.tx(ctx, async (tx) => {
      const s = await tx.loginSession.findUnique({ where: { id: ctx.sessionId! } });
      if (!s || s.endedAt || s.lockedAt) return;
      await tx.loginSession.update({ where: { id: s.id }, data: { lockedAt: new Date(), elevatedAt: null } });
      await tx.loginEvent.create({ data: loginEventData({ tenantId: ctx.tenantId, kind: 'SCREEN_LOCK', reason: 'MANUAL', userId: ctx.userId, deviceId: s.deviceId, cardId: s.cardId, sessionId: s.id }) });
    });
    return { ok: true };
  }

  /** Kilitli ekranı aynı kişi PIN'iyle açar (yeni oturum sayılmaz). Hatalar deneme sınırına girer. */
  async resume(ctx: AuthContext, pin: string) {
    this.enabled();
    if (!ctx.sessionId) throw new DomainError('Bu oturum kilitli değil', 'NOT_LOCKED', 409);
    const r = await this.db.tx(ctx, async (tx): Promise<{ fail: Fail } | { ok: true }> => {
      const s = await tx.loginSession.findUnique({ where: { id: ctx.sessionId! } });
      if (!s || s.endedAt) return { fail: { status: 401, code: 'SESSION_ENDED', message: 'Oturum kapandı. Tekrar giriş yapın.' } };
      if (!s.lockedAt) return { ok: true };
      if (!s.cardId) return { fail: { status: 409, code: 'RESUME_NOT_AVAILABLE', message: 'Bu oturum PIN ile açılamaz. Personel değiştirip yeniden giriş yapın.' } };
      await tx.$queryRaw`SELECT id FROM staff_login_card WHERE id = ${s.cardId}::uuid FOR UPDATE`;
      const c = (await tx.staffLoginCard.findUnique({ where: { id: s.cardId } })) as CardRow;
      const now = new Date();
      if (c.lockedUntil && c.lockedUntil > now) return { fail: { status: 423, code: 'CARD_LOCKED', message: MSG.locked } };
      if (!(await verifySecret(pin, c.pinHash))) {
        const f = await this.registerFail(tx, { tenantId: ctx.tenantId, card: c, deviceId: s.deviceId, branchId: s.branchId, requestId: null, method: 'CARD', reason: 'RESUME_PIN_WRONG' });
        if (f.locked) {
          await endSessionsTx(tx, { tenantId: ctx.tenantId, id: s.id }, 'FAIL_LIMIT');
          return { fail: { status: 423, code: 'CARD_LOCKED', message: MSG.locked } };
        }
        return { fail: { status: 401, code: 'VERIFY_FAILED', message: `${MSG.verify} Kalan deneme: ${f.left}.`, extra: { attemptsLeft: f.left } } };
      }
      await tx.loginSession.update({ where: { id: s.id }, data: { lockedAt: null, lastSeenAt: now } });
      await tx.staffLoginCard.update({ where: { id: c.id }, data: { failResetAt: now } });
      await tx.loginEvent.create({ data: loginEventData({ tenantId: ctx.tenantId, kind: 'RESUME', method: 'CARD', userId: ctx.userId, cardId: c.id, deviceId: s.deviceId, branchId: s.branchId, sessionId: s.id }) });
      return { ok: true };
    });
    if ('fail' in r) return fail(r.fail);
    return { ok: true };
  }

  private stepUpTries = new Map<string, { n: number; until: number }>();

  /**
   * Kartla açılmış ortak cihaz oturumunda şube yöneticisi yetkileri: kişisel geçiş anahtarı veya hesabın parolasıyla ek
   * doğrulama. Ekran kilitlenince veya oturum kapanınca düşer.
   */
  async stepUp(ctx: AuthContext, input: { password?: string; challengeId?: string; response?: AuthenticationResponseJSON }) {
    if (!ctx.sessionId || ctx.via !== 'CARD' || !ctx.stepUpAvailable) throw new DomainError('Bu oturumda ek doğrulama gerekmiyor', 'STEP_UP_NOT_NEEDED', 409);
    const key = ctx.sessionId;
    const t = this.stepUpTries.get(key);
    if (t && t.n >= 5 && t.until > Date.now()) throw new HttpException({ message: 'Çok fazla hatalı deneme. 5 dakika sonra tekrar deneyin.', code: 'RATE_LIMIT' }, HttpStatus.TOO_MANY_REQUESTS);
    let ok = false;
    if (input.password) {
      const u = await this.db.tx(ctx, (tx) => tx.user.findUnique({ where: { id: ctx.userId }, select: { passwordHash: true } }));
      ok = !!u && (await verifyPassword(input.password, u.passwordHash));
    } else if (input.challengeId && input.response && ctx.role !== 'BRANCH_STAFF') {
      const expectedChallenge = this.takeChallenge(input.challengeId, { userId: ctx.userId, purpose: 'stepup' });
      ok = (await this.verifyAssertion(ctx.tenantId, input.response, expectedChallenge, ctx.userId)) != null;
    }
    if (!ok) {
      this.stepUpTries.set(key, { n: (t && t.until > Date.now() ? t.n : 0) + 1, until: Date.now() + 5 * 60_000 });
      await this.auth.recordEvent({ tenantId: ctx.tenantId, kind: 'LOGIN_FAIL', reason: 'STEP_UP_FAILED', userId: ctx.userId, deviceId: ctx.deviceId, sessionId: ctx.sessionId });
      throw new DomainError('Doğrulanamadı. Parolanızı veya geçiş anahtarınızı yeniden deneyin.', 'STEP_UP_FAILED', 401);
    }
    this.stepUpTries.delete(key);
    await this.db.tx(ctx, async (tx) => {
      await tx.loginSession.update({ where: { id: ctx.sessionId! }, data: { elevatedAt: new Date() } });
      await tx.loginEvent.create({ data: loginEventData({ tenantId: ctx.tenantId, kind: 'STEP_UP', method: input.password ? 'PASSWORD' : 'PASSKEY', userId: ctx.userId, deviceId: ctx.deviceId, sessionId: ctx.sessionId }) });
    });
    return { ok: true };
  }

  async stepUpOptions(ctx: AuthContext) {
    this.enabled();
    if (ctx.role === 'BRANCH_STAFF') throw new DomainError('Parolanızla doğrulayın.', 'STAFF_NO_PASSKEY', 403);
    const rp = this.rp();
    const creds = await this.db.tx(ctx, (tx) => tx.passkeyCredential.findMany({ where: { userId: ctx.userId, revokedAt: null }, select: { credentialId: true, transports: true } }));
    if (!creds.length) throw new DomainError('Tanımlı geçiş anahtarınız yok. Parolanızla doğrulayın.', 'NO_PASSKEY', 404);
    const options = await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: 'required', timeout: 120_000, allowCredentials: creds.map((c) => ({ id: c.credentialId, transports: c.transports as AuthenticatorTransport[] })) });
    return { options, challengeId: this.putChallenge({ challenge: options.challenge, until: Date.now() + 5 * 60_000, userId: ctx.userId, purpose: 'stepup' }) };
  }

  /** Çıkış: oturum kaydı sunucuda kapanır (eski belirteç ve eski API çağrıları reddedilir) */
  async logout(token: string | undefined) {
    if (!token) return;
    try {
      const ctx = await this.auth.verify(token, { allowLocked: true });
      if (ctx.sessionId) await this.db.tx(ctx, (tx) => endSessionsTx(tx, { tenantId: ctx.tenantId, id: ctx.sessionId! }, 'LOGOUT'));
    } catch {
      /* süresi geçmiş veya kapanmış oturum: yapılacak bir şey yok */
    }
  }

  // ------------------------------------------------------------ PIN

  /** Oturumdaki şube personeli kendi kartının PIN'ini değiştirir (mevcut PIN gerekir) */
  async changePin(ctx: AuthContext, currentPin: string, newPin: string) {
    const problem = core.pinProblem(newPin);
    if (problem) throw new DomainError(problem, 'PIN_WEAK');
    const r = await this.db.tx(ctx, async (tx): Promise<{ fail: Fail } | { ok: true }> => {
      const c = (await tx.staffLoginCard.findFirst({ where: { userId: ctx.userId, status: 'ACTIVE' } })) as CardRow | null;
      if (!c || !c.pinHash) return { fail: { status: 404, code: 'NO_CARD', message: 'Etkin bir giriş kartınız veya PIN’iniz yok' } };
      if (c.lockedUntil && c.lockedUntil > new Date()) return { fail: { status: 423, code: 'CARD_LOCKED', message: MSG.locked } };
      if (!(await verifySecret(currentPin, c.pinHash))) {
        const f = await this.registerFail(tx, { tenantId: ctx.tenantId, card: c, deviceId: ctx.deviceId ?? null, branchId: ctx.branchId ?? null, requestId: null, method: 'CARD', reason: 'PIN_CHANGE_WRONG' });
        return { fail: f.locked ? { status: 423, code: 'CARD_LOCKED', message: MSG.locked } : { status: 401, code: 'PIN_WRONG', message: `Mevcut PIN hatalı. Kalan deneme: ${f.left}.` } };
      }
      if (await verifySecret(newPin, c.pinHash)) return { fail: { status: 422, code: 'PIN_SAME', message: 'Yeni PIN eskisiyle aynı olamaz' } };
      await tx.staffLoginCard.update({ where: { id: c.id }, data: { pinHash: await hashSecret(newPin), pinSetAt: new Date(), failResetAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'login_card.pin_changed', entity: 'staff_login_card', entityId: c.id } });
      return { ok: true };
    });
    if ('fail' in r) return fail(r.fail);
    return { ok: true };
  }

  /**
   * İlk PIN'i kişi kendi doğrulanmış hesabında (parola veya geçiş anahtarıyla açılmış kişisel oturum) belirleyebilir.
   * Ortak cihazdaki kart oturumunda kullanılamaz.
   */
  async setInitialPin(ctx: AuthContext, newPin: string) {
    if (ctx.via === 'CARD' || ctx.deviceId) throw new DomainError('İlk PIN kendi hesabınızla açtığınız kişisel oturumda belirlenir', 'PERSONAL_SESSION_REQUIRED', 403);
    const problem = core.pinProblem(newPin);
    if (problem) throw new DomainError(problem, 'PIN_WEAK');
    return this.db.tx(ctx, async (tx) => {
      const c = await tx.staffLoginCard.findFirst({ where: { userId: ctx.userId, status: 'ACTIVE' } });
      if (!c) throw new DomainError('Etkin bir giriş kartınız yok', 'NO_CARD', 404);
      if (c.pinHash) throw new DomainError('PIN zaten belirlenmiş. "PIN’i değiştir" bölümünü kullanın.', 'PIN_EXISTS', 409);
      await tx.staffLoginCard.update({ where: { id: c.id }, data: { pinHash: await hashSecret(newPin), pinSetAt: new Date(), activationHash: null, activationExpiresAt: null, failResetAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'login_card.pin_set_by_owner', entity: 'staff_login_card', entityId: c.id } });
      return { ok: true };
    });
  }

  /** Kişinin kendi kart özeti (PIN veya kart içeriği dönmez) */
  async myCard(ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) => {
      const c = await tx.staffLoginCard.findFirst({ where: { userId: ctx.userId, status: { not: 'REVOKED' } }, orderBy: { createdAt: 'desc' } });
      if (!c) return { card: null };
      const state = core.cardState(c);
      return { card: { card: core.maskCardNo(c.cardNo), state, stateLabel: core.CARD_STATE_LABEL[state], canSetPin: state === 'AWAITING_ACTIVATION' && ctx.via !== 'CARD' && !ctx.deviceId } };
    });
  }

  // ------------------------------------------------------------ geçiş anahtarı (WebAuthn)

  private rp() {
    const origin = this.config.WEBAUTHN_ORIGIN ?? this.config.PUBLIC_URL ?? (this.config.NODE_ENV === 'production' ? null : 'http://localhost:3000');
    if (!origin) throw new ServiceUnavailableException({ message: 'Geçiş anahtarı için sunucu adresi tanımlı değil', code: 'PASSKEY_NOT_CONFIGURED' });
    const url = new URL(origin);
    return { origin: url.origin, rpID: this.config.WEBAUTHN_RP_ID ?? url.hostname };
  }

  private putChallenge(c: Challenge): string {
    const now = Date.now();
    if (this.challenges.size > 5000) for (const [k, v] of this.challenges) if (v.until < now) this.challenges.delete(k);
    if (this.challenges.size > 5000) throw new HttpException({ message: 'Sunucu yoğun. Biraz sonra tekrar deneyin.', code: 'RATE_LIMIT' }, HttpStatus.TOO_MANY_REQUESTS);
    const id = randomUUID();
    this.challenges.set(id, c);
    return id;
  }

  /** Sınama tek kullanımlıktır ve amacına (kayıt, giriş, kart, ek doğrulama) bağlıdır */
  private takeChallenge(id: string | undefined, want: { userId?: string; purpose: Challenge['purpose']; requestId?: string }): string {
    const c = id ? this.challenges.get(id) : undefined;
    if (id) this.challenges.delete(id);
    if (!c || c.until < Date.now() || c.purpose !== want.purpose || (want.userId && c.userId !== want.userId) || (want.requestId && c.requestId !== want.requestId)) throw new UnauthorizedException({ message: 'Geçiş anahtarı isteğinin süresi doldu. Tekrar deneyin.', code: 'PASSKEY_CHALLENGE' });
    return c.challenge;
  }

  async registrationOptions(ctx: AuthContext) {
    this.enabled();
    // Ortak şube cihazına kişisel geçiş anahtarı eklenmez (bir sonraki kişi o anahtarla giremesin)
    if (ctx.role === 'BRANCH_STAFF') throw new DomainError(MSG.staffNoPasskey, 'STAFF_NO_PASSKEY', 403);
    if (ctx.deviceId) throw new DomainError('Ortak şube cihazına geçiş anahtarı eklenmez. Kendi telefonunuzdan ekleyin.', 'SHARED_DEVICE', 403);
    if (ctx.via === 'CARD') throw new DomainError('Kartla açılan oturumda geçiş anahtarı eklenmez', 'SHARED_DEVICE', 403);
    const rp = this.rp();
    const existing = await this.db.tx(ctx, (tx) => tx.passkeyCredential.findMany({ where: { userId: ctx.userId, revokedAt: null }, select: { credentialId: true, transports: true } }));
    if (existing.length >= 10) throw new DomainError('En çok 10 geçiş anahtarı tanımlanabilir. Kullanmadığınızı kaldırın.', 'PASSKEY_LIMIT');
    const options = await generateRegistrationOptions({
      rpName: 'Dijitai Finans',
      rpID: rp.rpID,
      userID: new TextEncoder().encode(ctx.userId),
      userName: ctx.name,
      userDisplayName: ctx.name,
      attestationType: 'none',
      excludeCredentials: existing.map((e) => ({ id: e.credentialId, transports: e.transports as AuthenticatorTransport[] })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      timeout: 120_000,
    });
    const id = this.putChallenge({ challenge: options.challenge, until: Date.now() + 5 * 60_000, userId: ctx.userId, purpose: 'register' });
    return { options, challengeId: id };
  }

  async register(ctx: AuthContext, challengeId: string, response: RegistrationResponseJSON, label: string) {
    this.enabled();
    if (ctx.role === 'BRANCH_STAFF') throw new DomainError(MSG.staffNoPasskey, 'STAFF_NO_PASSKEY', 403);
    if (ctx.deviceId || ctx.via === 'CARD') throw new DomainError('Ortak şube cihazına geçiş anahtarı eklenmez. Kendi telefonunuzdan ekleyin.', 'SHARED_DEVICE', 403);
    const rp = this.rp();
    const expectedChallenge = this.takeChallenge(challengeId, { userId: ctx.userId, purpose: 'register' });
    let v;
    try {
      v = await verifyRegistrationResponse({ response, expectedChallenge, expectedOrigin: rp.origin, expectedRPID: rp.rpID, requireUserVerification: true });
    } catch {
      throw new DomainError('Geçiş anahtarı doğrulanamadı. Tekrar deneyin.', 'PASSKEY_INVALID', 400);
    }
    if (!v.verified || !v.registrationInfo) throw new DomainError('Geçiş anahtarı doğrulanamadı. Tekrar deneyin.', 'PASSKEY_INVALID', 400);
    const info = v.registrationInfo;
    return this.db.tx(ctx, async (tx) => {
      const p = await tx.passkeyCredential.create({
        data: { tenantId: ctx.tenantId, userId: ctx.userId, credentialId: info.credential.id, publicKey: Buffer.from(info.credential.publicKey), counter: BigInt(info.credential.counter), transports: (response.response.transports ?? []).slice(0, 8), deviceType: info.credentialDeviceType, backedUp: info.credentialBackedUp, label },
      });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'passkey.register', entity: 'passkey_credential', entityId: p.id, data: { label } } });
      return { id: p.id, label: p.label };
    });
  }

  async authenticationOptions() {
    this.enabled();
    const rp = this.rp();
    const options = await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: 'required', timeout: 120_000 });
    return { options, challengeId: this.putChallenge({ challenge: options.challenge, until: Date.now() + 5 * 60_000, purpose: 'login' }) };
  }

  /** Doğrulanmış geçiş anahtarı → kullanıcı (sayaç ilerler). Beklenen kullanıcı verilirse başka kullanıcının anahtarı reddedilir. */
  private async verifyAssertion(tenantHint: string | null, response: AuthenticationResponseJSON, expectedChallenge: string, expectUserId?: string): Promise<{ tenantId: string; userId: string } | null> {
    const rp = this.rp();
    const credId = typeof response?.id === 'string' && response.id.length <= 1024 ? response.id : '';
    const rows = credId ? await this.db.client.$queryRaw<{ id: string; tenantId: string; userId: string }[]>`SELECT * FROM passkey_lookup(${credId})` : [];
    const hit = rows[0];
    if (!hit || (tenantHint && hit.tenantId !== tenantHint) || (expectUserId && hit.userId !== expectUserId)) return null;
    const ok = await this.db.tx({ tenantId: hit.tenantId, userId: hit.userId }, async (tx) => {
      const p = await tx.passkeyCredential.findUnique({ where: { id: hit.id } });
      if (!p || p.revokedAt) return false;
      try {
        const v = await verifyAuthenticationResponse({
          response,
          expectedChallenge,
          expectedOrigin: rp.origin,
          expectedRPID: rp.rpID,
          requireUserVerification: true,
          credential: { id: p.credentialId, publicKey: new Uint8Array(p.publicKey), counter: Number(p.counter), transports: p.transports as AuthenticatorTransport[] },
        });
        if (!v.verified) return false;
        await tx.passkeyCredential.update({ where: { id: p.id }, data: { counter: BigInt(v.authenticationInfo.newCounter), lastUsedAt: new Date() } });
        return true;
      } catch {
        return false;
      }
    });
    return ok ? { tenantId: hit.tenantId, userId: hit.userId } : null;
  }

  async passkeyLogin(challengeId: string | undefined, response: AuthenticationResponseJSON, _deviceSecret: string | undefined, durationMs?: number) {
    this.enabled();
    const expectedChallenge = this.takeChallenge(challengeId, { purpose: 'login' });
    const credId = typeof response?.id === 'string' && response.id.length <= 1024 ? response.id : '';
    const who = await this.verifyAssertion(null, response, expectedChallenge);
    if (!who) {
      const rows = credId ? await this.db.client.$queryRaw<{ id: string; tenantId: string; userId: string }[]>`SELECT * FROM passkey_lookup(${credId})` : [];
      if (rows[0]) await this.auth.recordEvent({ tenantId: rows[0].tenantId, kind: 'LOGIN_FAIL', method: 'PASSKEY', userId: rows[0].userId, reason: 'PASSKEY_INVALID' });
      throw new UnauthorizedException({ message: 'Geçiş anahtarı doğrulanamadı veya kaldırılmış. Kullanıcı adı ve parolayla giriş yapın.', code: 'PASSKEY_INVALID' });
    }
    const u = await this.auth.userForSession(who.tenantId, who.userId);
    if (!u || u.status !== 'ACTIVE') {
      await this.auth.recordEvent({ tenantId: who.tenantId, kind: 'LOGIN_FAIL', method: 'PASSKEY', userId: who.userId, reason: 'ACCOUNT_DISABLED' });
      throw new UnauthorizedException({ message: 'Hesap kapalı. Merkez yöneticisine başvurun.', code: 'ACCOUNT_DISABLED' });
    }
    const br: string | undefined = undefined;
    const dv: string | undefined = undefined;
    // Paket 09.30: şube personeli geçiş anahtarı (parmak izi/yüz) ile giriş yapmaz; kayıtlı anahtar varsa da kabul edilmez
    if (u.role === 'BRANCH_STAFF') {
      await this.auth.recordEvent({ tenantId: u.tenantId, kind: 'LOGIN_FAIL', method: 'PASSKEY', userId: u.id, reason: 'STAFF_NO_PASSKEY' });
      throw new UnauthorizedException({ message: MSG.staffNoPasskey, code: 'STAFF_NO_PASSKEY' });
    }
    await this.auth.loadContext(u.tenantId, u.id, u.scopeVersion, br);
    const sid = await this.db.tx({ tenantId: u.tenantId, userId: u.id }, (tx) => this.auth.startSession(tx, { tenantId: u.tenantId, userId: u.id, method: 'PASSKEY', branchId: br ?? null, deviceId: dv ?? null }, { durationMs }));
    const ctx = await this.auth.loadContext(u.tenantId, u.id, u.scopeVersion, br, sid);
    return { token: this.auth.issue(u.tenantId, u.id, u.scopeVersion, br, sid), ctx };
  }

  /**
   * Kişisel telefon: uygulamanın giriş ekranında kart okutulur, aynı hesaba bağlı geçiş anahtarıyla doğrulanır.
   * Kart yalnız hesabı bulur; doğrulama geçiş anahtarıdır. Şubenin hızlı giriş anahtarı açık olmalıdır.
   */
  async cardPasskeyStart(input: { card: string; scanKey: string }) {
    this.enabled();
    // Paket 09.30: kişisel telefonda kart + geçiş anahtarı akışı kapatıldı (personelde biyometri yok)
    fail({ status: 403, code: 'STAFF_NO_PASSKEY', message: MSG.staffNoPasskey });
    const hit = await this.cardByPayload(input.card);
    if (!hit) fail({ status: 403, code: 'CARD_REJECTED', message: 'Bu kart kullanılamıyor. Kullanıcı adı ve parolayla giriş yapın.' });
    const out = await this.db.tx({ tenantId: hit!.tenantId }, async (tx): Promise<{ fail: Fail; event?: LoginEventInput } | { requestId: string; userId: string; creds: { credentialId: string; transports: string[] }[]; branchId: string | null }> => {
      const same = await tx.quickLoginRequest.findUnique({ where: { tenantId_scanKey: { tenantId: hit!.tenantId, scanKey: input.scanKey } } });
      if (same) return { fail: { status: 409, code: 'SCAN_USED', message: MSG.used } };
      const c = (await tx.staffLoginCard.findUnique({ where: { id: hit!.id } })) as CardRow;
      const problem = await this.cardProblem(tx, c, null);
      if (problem) {
        await tx.loginEvent.create({ data: loginEventData({ tenantId: c.tenantId, kind: 'SCAN_REJECTED', method: 'PASSKEY', reason: problem, cardId: c.id }) });
        return { fail: { status: 403, code: 'CARD_REJECTED', message: 'Bu kart kullanılamıyor. Kullanıcı adı ve parolayla giriş yapın.' } };
      }
      const scopes = await tx.userScope.findMany({ where: { userId: c.userId }, select: { branchId: true } });
      const branches = scopes.map((s) => s.branchId).filter(Boolean) as string[];
      const branchId = branches.length === 1 ? branches[0] : null;
      const st = branchId ? await tx.branchSetting.findUnique({ where: { tenantId_branchId: { tenantId: c.tenantId, branchId } }, select: { quickLoginEnabled: true } }) : null;
      if (!st?.quickLoginEnabled) return { fail: { status: 403, code: 'QUICK_LOGIN_BRANCH_OFF', message: MSG.branchOff } };
      const creds = await tx.passkeyCredential.findMany({ where: { userId: c.userId, revokedAt: null }, select: { credentialId: true, transports: true } });
      if (!creds.length) return { fail: { status: 404, code: 'NO_PASSKEY', message: 'Bu telefonda hızlı giriş ayarlanmamış. Kullanıcı adı ve parolayla giriş yapıp "Bu telefonda hızlı giriş ayarla"yı seçin.' } };
      const now = new Date();
      const r = await tx.quickLoginRequest.create({ data: { tenantId: c.tenantId, cardId: c.id, userId: c.userId, employeeId: c.employeeId, branchId, deviceId: null, scanKey: input.scanKey, mode: 'PASSKEY', expiresAt: new Date(now.getTime() + REQUEST_TTL_MS) } });
      await tx.loginEvent.create({ data: loginEventData({ tenantId: c.tenantId, kind: 'SCAN_ACCEPTED', method: 'PASSKEY', cardId: c.id, userId: c.userId, employeeId: c.employeeId, branchId, requestId: r.id }) });
      return { requestId: r.id, userId: c.userId, creds, branchId };
    });
    if ('fail' in out) return fail(out.fail);
    const rp = this.rp();
    const options = await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: 'required', timeout: 120_000, allowCredentials: out.creds.map((c) => ({ id: c.credentialId, transports: c.transports as AuthenticatorTransport[] })) });
    const challengeId = this.putChallenge({ challenge: options.challenge, until: Date.now() + REQUEST_TTL_MS, userId: out.userId, requestId: out.requestId, purpose: 'card' });
    return { requestId: out.requestId, options, challengeId };
  }

  async cardPasskeyFinish(input: { requestId: string; challengeId: string; response: AuthenticationResponseJSON; durationMs?: number }) {
    this.enabled();
    const c0 = this.challenges.get(input.challengeId);
    const expectedChallenge = this.takeChallenge(input.challengeId, { purpose: 'card', requestId: input.requestId });
    const userId = c0!.userId!;
    const who = await this.verifyAssertion(null, input.response, expectedChallenge, userId);
    type Out = { fail: Fail } | { ok: { tenantId: string; sessionId: string; branchId: string | null; scopeVersion: number } };
    // İstek, doğrulanan anahtarın müşterisinde aranır; anahtar doğrulanamadıysa kullanıcının müşterisi passkey kaydından bulunur
    const tenantId = who?.tenantId ?? (await this.tenantOfUserPasskeys(input.response));
    if (!tenantId) fail({ status: 401, code: 'VERIFY_FAILED', message: MSG.verify });
    const out = await this.db.tx({ tenantId: tenantId! }, async (tx): Promise<Out> => {
      await tx.$queryRaw`SELECT id FROM quick_login_request WHERE id = ${input.requestId}::uuid FOR UPDATE`;
      const r = await tx.quickLoginRequest.findUnique({ where: { id: input.requestId } });
      if (!r || r.mode !== 'PASSKEY' || r.userId !== userId) return { fail: { status: 401, code: 'VERIFY_FAILED', message: MSG.verify } };
      if (r.status !== 'PENDING' || r.expiresAt <= new Date()) return { fail: { status: 410, code: 'SCAN_EXPIRED', message: MSG.expired } };
      const c = (await tx.staffLoginCard.findUnique({ where: { id: r.cardId } })) as CardRow;
      if (c.lockedUntil && c.lockedUntil > new Date()) return { fail: { status: 423, code: 'CARD_LOCKED', message: MSG.locked } };
      if (!who) {
        await tx.quickLoginRequest.update({ where: { id: r.id }, data: { fails: { increment: 1 } } });
        const f = await this.registerFail(tx, { tenantId: r.tenantId, card: c, deviceId: null, branchId: r.branchId, requestId: r.id, method: 'PASSKEY', reason: 'PASSKEY_INVALID' });
        return { fail: f.locked ? { status: 423, code: 'CARD_LOCKED', message: MSG.locked } : { status: 401, code: 'VERIFY_FAILED', message: 'Geçiş anahtarı doğrulanamadı. Kartı yeniden okutun.' } };
      }
      const problem = await this.cardProblem(tx, c, r.branchId);
      if (problem) return { fail: { status: 403, code: 'CARD_REJECTED', message: 'Bu kart kullanılamıyor. Kullanıcı adı ve parolayla giriş yapın.' } };
      const now = new Date();
      const sessionId = await this.auth.startSession(tx, { tenantId: r.tenantId, userId: r.userId, method: 'PASSKEY', branchId: r.branchId, cardId: c.id, requestId: r.id }, { durationMs: input.durationMs, employeeId: r.employeeId });
      await tx.quickLoginRequest.update({ where: { id: r.id }, data: { status: 'DONE', sessionId, lastAttemptOk: true, finishedAt: now } });
      await tx.staffLoginCard.update({ where: { id: c.id }, data: { failResetAt: now, lastUsedAt: now, useCount: { increment: 1 } } });
      const u = await tx.user.findUniqueOrThrow({ where: { id: r.userId }, select: { scopeVersion: true } });
      return { ok: { tenantId: r.tenantId, sessionId, branchId: r.branchId, scopeVersion: u.scopeVersion } };
    });
    if ('fail' in out) return fail(out.fail);
    const ok = out.ok;
    const ctx = await this.auth.loadContext(ok.tenantId, userId, ok.scopeVersion, ok.branchId ?? undefined, ok.sessionId);
    return { token: this.auth.issue(ok.tenantId, userId, ok.scopeVersion, ok.branchId ?? undefined, ok.sessionId), ctx };
  }

  private async tenantOfUserPasskeys(response: AuthenticationResponseJSON): Promise<string | null> {
    const credId = typeof response?.id === 'string' && response.id.length <= 1024 ? response.id : '';
    if (!credId) return null;
    const rows = await this.db.client.$queryRaw<{ tenantId: string }[]>`SELECT "tenantId" FROM passkey_lookup(${credId})`;
    return rows[0]?.tenantId ?? null;
  }

  async listPasskeys(ctx: AuthContext) {
    return this.db.tx(ctx, async (tx) =>
      (await tx.passkeyCredential.findMany({ where: { userId: ctx.userId, revokedAt: null }, orderBy: { createdAt: 'asc' } })).map((p) => ({ id: p.id, label: p.label, createdAt: p.createdAt.toISOString(), lastUsedAt: p.lastUsedAt?.toISOString() ?? null, synced: p.backedUp })),
    );
  }

  async removePasskey(ctx: AuthContext, id: string) {
    return this.db.tx(ctx, async (tx) => {
      const p = await tx.passkeyCredential.findUnique({ where: { id } });
      if (!p || p.userId !== ctx.userId || p.revokedAt) throw new DomainError('Geçiş anahtarı bulunamadı', 'NOT_FOUND', 404);
      await tx.passkeyCredential.update({ where: { id }, data: { revokedAt: new Date() } });
      await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'passkey.remove', entity: 'passkey_credential', entityId: id } });
      return { ok: true };
    });
  }
}

/** Cihaz açık anahtarı: base64url SPKI DER, ECDSA P-256 */
export function parseDeviceKey(b64: string): Buffer | null {
  if (typeof b64 !== 'string' || b64.length < 80 || b64.length > 400 || !/^[A-Za-z0-9_-]+$/.test(b64)) return null;
  try {
    const der = Buffer.from(b64, 'base64url');
    const k = createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (k.asymmetricKeyType !== 'ec' || k.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    return der;
  } catch {
    return null;
  }
}

/** "Ayşe Yılmaz" → "Ayşe Y." (kartta ve doğrulama sonrası selamlamada tam ad gösterilmez) */
export function shortName(full: string): string {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? '';
  return `${parts[0]} ${parts[parts.length - 1][0].toLocaleUpperCase('tr-TR')}.`;
}

/** Ayrılan personel veya kapatılan hesap: geçerli kartlar kalıcı iptal, kart oturumları kapanır (aynı işlemde) */
export async function closeQuickLoginForEmployee(tx: Tx, tenantId: string, employeeId: string, actorId: string | null, reason: 'LEFT' | 'MANUAL' = 'LEFT') {
  const cards = await tx.staffLoginCard.findMany({ where: { employeeId, status: { not: 'REVOKED' } }, select: { id: true, userId: true } });
  for (const c of cards) {
    await tx.staffLoginCard.update({ where: { id: c.id }, data: { status: 'REVOKED', revokedAt: new Date(), revokedById: actorId, revokeReason: reason, suspendedAt: null } });
    await tx.loginEvent.create({ data: loginEventData({ tenantId, kind: 'ADMIN', reason: reason === 'LEFT' ? 'CARD_REVOKE_LEFT' : 'CARD_REVOKE', cardId: c.id, userId: c.userId, employeeId, actorId }) });
    await endSessionsTx(tx, { tenantId, cardId: c.id }, 'CARD_REVOKED', actorId);
  }
  return cards.length;
}

/**
 * Personel kartı değiştiğinde hızlı girişi uyumlu tutar:
 * - pasife alınan / ayrılan personelin kartı kalıcı iptal edilir, oturumları kapanır;
 * - bağlı kullanıcı hesabı değiştiyse eski kart iptal edilir (kart hesaba bağlıdır);
 * - şubesi değiştiyse açık kart oturumları kapanır (kart yalnız kendi şubesinin cihazında çalışır).
 */
export async function syncQuickLoginForEmployee(
  tx: Tx,
  tenantId: string,
  before: { id: string; active: boolean; userId: string | null; branchId: string | null },
  after: { active: boolean; userId: string | null; branchId: string | null },
  actorId: string | null,
) {
  if (!after.active) return closeQuickLoginForEmployee(tx, tenantId, before.id, actorId, 'LEFT');
  if (before.userId !== after.userId) return closeQuickLoginForEmployee(tx, tenantId, before.id, actorId, 'MANUAL');
  if (before.branchId !== after.branchId) {
    const cards = await tx.staffLoginCard.findMany({ where: { employeeId: before.id, status: { not: 'REVOKED' } }, select: { id: true } });
    for (const c of cards) await endSessionsTx(tx, { tenantId, cardId: c.id }, 'BRANCH_CHANGED', actorId);
    // Ana şubesi değişen kişinin eski şubedeki Adisyon rolü kapanır; satır kalır ki Adisyon kapanışı listeden öğrensin
    if (before.branchId) {
      const closed = await tx.employeeAdisyonRole.updateMany({ where: { employeeId: before.id, branchId: before.branchId, role: { not: null } }, data: { role: null, updatedById: actorId } });
      if (closed.count) await tx.auditLog.create({ data: { tenantId, userId: actorId, action: 'employee.adisyon_role', entity: 'employee', entityId: before.id, data: { branchId: before.branchId, role: null, reason: 'BRANCH_CHANGED' } } });
    }
  }
  return 0;
}
