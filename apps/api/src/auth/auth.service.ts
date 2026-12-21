import { Injectable, UnauthorizedException, HttpException, HttpStatus, Inject } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import * as core from '@dijitai-finans/core';
import { createHash } from 'node:crypto';
import { AppConfig, CONFIG } from '../config';
import { PrismaService, Tx } from '../common/prisma.service';
import { AuthContext, Permission, Role, ROLE_DEFAULT_PERMISSIONS } from './context';
import { DUMMY_HASH, hashPassword, verifyPassword } from './password';

interface TokenPayload {
  sub: string;
  tid: string;
  sv: number;
  /** Şube personeli: QR bağlantısıyla veya yetkili cihazla seçilen şube */
  br?: string;
  /** Paket 09.23: oturum kaydı (çıkış, kilit, hareketsizlik, kart/cihaz iptali bu satırı kapatır) */
  sid?: string;
}

export type LoginMethod = 'PASSWORD' | 'CARD' | 'PASSKEY';

export type LoginEventKind = 'SCAN_ACCEPTED' | 'SCAN_REJECTED' | 'VERIFY_FAIL' | 'LOGIN_OK' | 'LOGIN_FAIL' | 'ABANDONED' | 'LOCKED' | 'SCREEN_LOCK' | 'RESUME' | 'STEP_UP' | 'LOGOUT' | 'SESSION_END' | 'ADMIN' | 'ALERT';

/** Paket 09.23: giriş hareketi (IP, parola, PIN, ham QR veya belirteç yazılmaz) */
export interface LoginEventInput {
  tenantId: string;
  kind: LoginEventKind;
  method?: LoginMethod | null;
  reason?: string | null;
  userId?: string | null;
  employeeId?: string | null;
  branchId?: string | null;
  deviceId?: string | null;
  cardId?: string | null;
  requestId?: string | null;
  sessionId?: string | null;
  actorId?: string | null;
  withinShift?: boolean | null;
  durationMs?: number | null;
}

export function loginEventData(e: LoginEventInput) {
  return {
    tenantId: e.tenantId,
    kind: e.kind,
    method: e.method ?? null,
    reason: e.reason ?? null,
    userId: e.userId ?? null,
    employeeId: e.employeeId ?? null,
    branchId: e.branchId ?? null,
    deviceId: e.deviceId ?? null,
    cardId: e.cardId ?? null,
    requestId: e.requestId ?? null,
    sessionId: e.sessionId ?? null,
    actorId: e.actorId ?? null,
    withinShift: e.withinShift ?? null,
    durationMs: e.durationMs == null ? null : Math.max(0, Math.min(600000, Math.round(e.durationMs))),
  };
}

export interface NewSession {
  tenantId: string;
  userId: string;
  method: LoginMethod;
  branchId?: string | null;
  deviceId?: string | null;
  cardId?: string | null;
  requestId?: string | null;
}

export interface SessionWhere {
  tenantId: string;
  userId?: string;
  cardId?: string;
  deviceId?: string;
  id?: string;
}

/** Açık oturumları kapatır ve her biri için hareket yazar (aynı işlemde). Başka modüller de kullanır (ayrılış, iptal). */
export async function endSessionsTx(tx: Tx, where: SessionWhere, reason: string, actorId?: string | null): Promise<number> {
  const open = await tx.loginSession.findMany({ where: { ...where, endedAt: null }, select: { id: true, userId: true, deviceId: true, cardId: true, branchId: true } });
  if (!open.length) return 0;
  await tx.loginSession.updateMany({ where: { id: { in: open.map((o) => o.id) }, endedAt: null }, data: { endedAt: new Date(), endReason: reason } });
  await tx.loginEvent.createMany({ data: open.map((o) => loginEventData({ tenantId: where.tenantId, kind: reason === 'LOGOUT' ? 'LOGOUT' : 'SESSION_END', reason, userId: o.userId, deviceId: o.deviceId, cardId: o.cardId, branchId: o.branchId, sessionId: o.id, actorId: actorId ?? null })) });
  return open.length;
}

export const DEVICE_COOKIE = 'dfk_cihaz';

export interface DeviceRow {
  id: string;
  tenantId: string;
  branchId: string;
  branchName: string;
  label: string;
  publicKey: string | null;
  valid: boolean;
}

export const linkHash = (token: string) => createHash('sha256').update(token).digest('hex');

export const COOKIE_NAME = 'dfk_oturum';

/** Çok fazla hatalı parola: bilinen ve bilinmeyen hesaplarda aynı metin ve kod */
const rateLimited = (minutes: number) =>
  new HttpException({ message: `Çok fazla başarısız deneme. ${minutes} dakika sonra tekrar deneyin.`, code: 'RATE_LIMIT', retryAfterMin: minutes }, HttpStatus.TOO_MANY_REQUESTS);

/** Oturum kaydının son görülme zamanı en çok bu aralıkla güncellenir */
const SEEN_EVERY_MS = 30_000;

@Injectable()
export class AuthService {
  private attempts = new Map<string, { count: number; until: number }>();

  constructor(
    private readonly db: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Hızlı ilk katman (bellek): aynı e-posta + IP için 5 hata / 5 dakika. API yeniden başlarsa sıfırlanır; asıl sınır
   * aşağıdaki kalıcı hesap sayacıdır. Bilinmeyen e-postalar için de aynı yanıtı üretir (hesap varlığı açığa çıkmaz).
   */
  private throttle(key: string) {
    const a = this.attempts.get(key);
    if (a && a.count >= 5 && a.until > Date.now()) throw rateLimited(5);
  }

  private bump(key: string) {
    const a = this.attempts.get(key);
    const count = a && a.until > Date.now() ? a.count + 1 : 1;
    this.attempts.set(key, { count, until: Date.now() + 5 * 60_000 });
    if (this.attempts.size > 10_000) this.attempts.clear(); // bellek koruması (asıl sınır kalıcı sayaçtadır)
  }

  private fail(key: string): never {
    this.bump(key);
    throw new UnauthorizedException({ message: 'E-posta veya parola hatalı', code: 'INVALID_CREDENTIALS' });
  }

  /**
   * Kalıcı parola deneme sayacı (login_event üzerinden, hesap bazında). Pencere: son PASSWORD_FAIL_WINDOW_MIN dakika,
   * ama hesabın son başarılı girişinden (her yöntem) sonrası. Hesap başına danışma kilidiyle sayım, parola doğrulama ve
   * hata kaydı tek işlemde sıralanır; eşzamanlı denemeler sınırı aşamaz. Kilit pencere dolunca kendiliğinden kalkar.
   */
  private async passwordAttempt(u: { id: string; tenantId: string; passwordHash: string | null }, password: string): Promise<'ok' | 'wrong' | { locked: number }> {
    const limit = this.config.PASSWORD_FAIL_LIMIT;
    const windowMs = this.config.PASSWORD_FAIL_WINDOW_MIN * 60_000;
    return this.db.tx({ tenantId: u.tenantId, userId: u.id }, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('pwfail:' || ${u.id}), 0)`;
      const since = new Date(Date.now() - windowMs);
      const lastOk = await tx.loginEvent.findFirst({ where: { userId: u.id, kind: 'LOGIN_OK', at: { gt: since } }, orderBy: { at: 'desc' }, select: { at: true } });
      const from = lastOk && lastOk.at > since ? lastOk.at : since;
      const fails = await tx.loginEvent.findMany({ where: { userId: u.id, kind: 'LOGIN_FAIL', reason: 'PASSWORD_WRONG', at: { gt: from } }, orderBy: { at: 'asc' }, select: { at: true } });
      if (fails.length >= limit) {
        // En eski hata pencereden çıkınca bir deneme hakkı açılır
        const unlock = fails[fails.length - limit].at.getTime() + windowMs;
        await tx.loginEvent.create({ data: loginEventData({ tenantId: u.tenantId, kind: 'LOGIN_FAIL', userId: u.id, method: 'PASSWORD', reason: 'PASSWORD_LOCKED' }) });
        return { locked: Math.max(1, Math.ceil((unlock - Date.now()) / 60_000)) };
      }
      const ok = await verifyPassword(password, u.passwordHash ?? DUMMY_HASH);
      if (ok && u.passwordHash) return 'ok';
      await tx.loginEvent.create({ data: loginEventData({ tenantId: u.tenantId, kind: 'LOGIN_FAIL', userId: u.id, method: 'PASSWORD', reason: 'PASSWORD_WRONG' }) });
      return 'wrong';
    });
  }

  /** Bilinmeyen e-postalar için bellek sayacı (yalnız yanıtın bilinen hesaplarla aynı görünmesi için) */
  private unknownAttempt(email: string): number | null {
    const key = `?|${email}`;
    const a = this.attempts.get(key);
    const windowMs = this.config.PASSWORD_FAIL_WINDOW_MIN * 60_000;
    if (a && a.until > Date.now() && a.count >= this.config.PASSWORD_FAIL_LIMIT) return Math.max(1, Math.ceil((a.until - Date.now()) / 60_000));
    this.attempts.set(key, { count: a && a.until > Date.now() ? a.count + 1 : 1, until: a && a.until > Date.now() ? a.until : Date.now() + windowMs });
    return null;
  }

  /** QR bağlantısını doğrular (müşteri bağlamı olmadan, yalnız şube adı ve geçerlilik) */
  async lookupLink(token: string) {
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) return null;
    const rows = await this.db.client.$queryRaw<{ id: string; tenantId: string; branchId: string; branchName: string; valid: boolean }[]>`SELECT * FROM branch_link_lookup(${linkHash(token)})`;
    return rows[0] ?? null;
  }

  /** Paket 09.19: hesap daveti (müşteri bağlamı olmadan; yalnız ad ve geçerlilik) */
  async lookupInvite(token: string) {
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) return null;
    const rows = await this.db.client.$queryRaw<{ id: string; tenantId: string; userId: string; userName: string; valid: boolean }[]>`SELECT * FROM user_invite_lookup(${linkHash(token)})`;
    return rows[0] ?? null;
  }

  /** Davetle ilk parola: tek kullanımlık; açık oturumlar kapanır. Parola günlüğe yazılmaz. */
  async acceptInvite(token: string, password: string) {
    const inv = await this.lookupInvite(token);
    if (!inv || !inv.valid) throw new UnauthorizedException({ message: 'Davet bağlantısı geçersiz, kullanılmış veya süresi dolmuş. Merkez yöneticisinden yeni bağlantı isteyin.', code: 'INVITE_INVALID' });
    const passwordHash = await hashPassword(password);
    await this.db.tx({ tenantId: inv.tenantId, userId: inv.userId }, async (tx) => {
      const used = await tx.userInvite.updateMany({ where: { id: inv.id, usedAt: null, revokedAt: null }, data: { usedAt: new Date() } });
      if (!used.count) throw new UnauthorizedException({ message: 'Davet bağlantısı zaten kullanılmış', code: 'INVITE_INVALID' });
      await tx.user.update({ where: { id: inv.userId }, data: { passwordHash, scopeVersion: { increment: 1 } } });
      await tx.auditLog.create({ data: { tenantId: inv.tenantId, userId: inv.userId, action: 'user.invite_accepted', entity: 'user', entityId: inv.userId } });
    });
    return { ok: true };
  }

  /** Paket 09.23: yetkili şube cihazı çerezini doğrular (müşteri bağlamı olmadan; yalnız özet eşleşmesi) */
  async lookupDevice(secret: string | undefined): Promise<DeviceRow | null> {
    if (!secret || !/^[A-Za-z0-9_-]{32,64}$/.test(secret)) return null;
    const rows = await this.db.client.$queryRaw<DeviceRow[]>`SELECT * FROM branch_device_lookup(${linkHash(secret)})`;
    const d = rows[0];
    return d && d.valid ? d : null;
  }

  /** Giriş hareketini yazar; hata olursa girişi bozmaz (istatistik ikincildir) */
  async recordEvent(e: LoginEventInput) {
    try {
      await this.db.tx({ tenantId: e.tenantId, userId: e.userId ?? undefined }, (tx) => tx.loginEvent.create({ data: loginEventData(e) }));
    } catch {
      /* hareket yazılamadıysa giriş sürer */
    }
  }

  /** Yeni oturum kaydı + LOGIN_OK hareketi (aynı işlemde). Dönen kimlik belirtece yazılır. */
  async startSession(tx: Tx, s: NewSession, extra: { durationMs?: number | null; withinShift?: boolean | null; employeeId?: string | null } = {}): Promise<string> {
    const row = await tx.loginSession.create({ data: { tenantId: s.tenantId, userId: s.userId, method: s.method, branchId: s.branchId ?? null, deviceId: s.deviceId ?? null, cardId: s.cardId ?? null, requestId: s.requestId ?? null } });
    await tx.loginEvent.create({ data: loginEventData({ tenantId: s.tenantId, kind: 'LOGIN_OK', method: s.method, userId: s.userId, branchId: s.branchId, deviceId: s.deviceId, cardId: s.cardId, requestId: s.requestId, sessionId: row.id, ...extra }) });
    return row.id;
  }

  /** Açık oturumları kapatır (çıkış, kart/cihaz iptali, PIN sıfırlama, ayrılış). Kapatılan sayı döner. */
  endSessions(tx: Tx, where: SessionWhere, reason: string, actorId?: string | null): Promise<number> {
    return endSessionsTx(tx, where, reason, actorId);
  }

  /** Oturum belirteci (yalnız sunucu imzalı JWT; çerezde httpOnly). Kimlik ve durum oturum kaydındadır. */
  issue(tenantId: string, userId: string, scopeVersion: number, br: string | undefined, sid: string, hours?: number): string {
    return jwt.sign({ sub: userId, tid: tenantId, sv: scopeVersion, ...(br ? { br } : {}), sid } satisfies TokenPayload, this.config.JWT_SECRET, {
      expiresIn: `${hours ?? this.config.SESSION_HOURS}h`,
      algorithm: 'HS256',
    });
  }

  /** Kullanıcının giriş için gereken alanları (müşteri bağlamında) */
  async userForSession(tenantId: string, userId: string) {
    return this.db.tx({ tenantId, userId }, (tx) => tx.user.findUnique({ where: { id: userId }, select: { id: true, tenantId: true, role: true, status: true, scopeVersion: true } }));
  }

  async login(email: string, password: string, ip: string, linkToken?: string, deviceSecret?: string, durationMs?: number): Promise<{ token: string; ctx: AuthContext }> {
    const key = `${email.toLowerCase()}|${ip}`;
    this.throttle(key);
    const u = await this.db.findUserForLogin(email);
    if (!u) {
      const locked = this.unknownAttempt(email.toLowerCase());
      if (locked) throw rateLimited(locked);
      await verifyPassword(password, DUMMY_HASH); // bilinen hesapla aynı süre
      this.fail(key);
    }
    const r = await this.passwordAttempt(u, password);
    if (r !== 'ok') {
      if (r === 'wrong') this.fail(key);
      this.bump(key);
      throw rateLimited(r.locked);
    }
    if (u.status !== 'ACTIVE') {
      await this.recordEvent({ tenantId: u.tenantId, kind: 'LOGIN_FAIL', userId: u.id, method: 'PASSWORD', reason: 'ACCOUNT_DISABLED' });
      throw new UnauthorizedException({ message: 'Hesap kapalı. Merkez yöneticisine başvurun.', code: 'ACCOUNT_DISABLED' });
    }
    let br: string | undefined;
    let dv: string | undefined;
    if (u.role === 'BRANCH_STAFF') {
      const device = linkToken ? null : await this.lookupDevice(deviceSecret);
      const r = await this.branchForLogin(u.tenantId, u.id, linkToken, device);
      br = r.branchId;
      dv = r.deviceId;
    }
    // Önce yetki ve kapsam doğrulanır (kapsamsız hesap oturum kaydı oluşturmaz)
    await this.loadContext(u.tenantId, u.id, u.scopeVersion, br);
    const sid = await this.db.tx({ tenantId: u.tenantId, userId: u.id }, (tx) => this.startSession(tx, { tenantId: u.tenantId, userId: u.id, method: 'PASSWORD', branchId: br ?? null, deviceId: dv ?? null }, { durationMs }));
    const ctx = await this.loadContext(u.tenantId, u.id, u.scopeVersion, br, sid);
    this.attempts.delete(key);
    return { token: this.issue(u.tenantId, u.id, u.scopeVersion, br, sid), ctx };
  }

  /**
   * Şube personeli girişinde şube: QR bağlantısı verildiyse o şube (kullanıcının kapsamında olmalı); yetkili şube
   * cihazıysa cihazın şubesi; yoksa tek şubesi. Şube ayarında "QR zorunlu" ise bağlantısız giriş reddedilir; geçiş
   * anahtarı (güçlü doğrulama) tek şubeli personel için bu kuralın yerine geçer.
   */
  async branchForLogin(tenantId: string, userId: string, linkToken?: string, device?: DeviceRow | null, strong = false): Promise<{ branchId?: string; deviceId?: string }> {
    const link = linkToken ? await this.lookupLink(linkToken) : null;
    if (linkToken && (!link || !link.valid || link.tenantId !== tenantId)) throw new UnauthorizedException({ message: 'Şube giriş bağlantısı geçersiz veya süresi dolmuş. Merkezden yeni bağlantı isteyin.', code: 'LINK_INVALID' });
    return this.db.tx({ tenantId, userId }, async (tx) => {
      const scopes = await tx.userScope.findMany({ where: { userId }, select: { branchId: true } });
      const mine = scopes.map((s) => s.branchId).filter(Boolean) as string[];
      if (link) {
        if (!mine.includes(link.branchId)) throw new UnauthorizedException({ message: 'Bu şubede çalışma yetkiniz yok. Merkez yöneticisine başvurun.', code: 'BRANCH_NOT_ALLOWED' });
        await tx.branchAccessLink.update({ where: { id: link.id }, data: { lastUsedAt: new Date(), useCount: { increment: 1 } } });
        return { branchId: link.branchId };
      }
      // Paket 09.23: yetkili şube cihazı QR bağlantısı yerine geçer (yalnız aynı müşteri ve kullanıcının kapsamındaki şube)
      if (device && device.tenantId === tenantId && mine.includes(device.branchId)) {
        await tx.branchDevice.update({ where: { id: device.id }, data: { lastSeenAt: new Date() } });
        return { branchId: device.branchId, deviceId: device.id };
      }
      if (strong && mine.length === 1) return { branchId: mine[0] };
      const settings = await tx.branchSetting.findMany({ where: { branchId: { in: mine } }, select: { branchId: true, requireQr: true } });
      const open = mine.filter((b) => !settings.find((x) => x.branchId === b)?.requireQr);
      if (!open.length) throw new UnauthorizedException({ message: 'Bu şubeye giriş, şubedeki QR bağlantısıyla veya yetkili şube cihazından yapılır.', code: 'QR_REQUIRED' });
      return { branchId: open.length === 1 ? open[0] : undefined };
    });
  }

  /** Her istekte kullanıcı, durum, kapsam sürümü ve oturum kaydı veritabanından doğrulanır */
  async verify(token: string | undefined, opts: { allowLocked?: boolean } = {}): Promise<AuthContext> {
    if (!token) throw new UnauthorizedException({ message: 'Oturum gerekli', code: 'UNAUTHORIZED' });
    let p: TokenPayload;
    try {
      p = jwt.verify(token, this.config.JWT_SECRET, { algorithms: ['HS256'] }) as unknown as TokenPayload;
    } catch {
      throw new UnauthorizedException({ message: 'Oturum süresi doldu, tekrar giriş yapın', code: 'SESSION_EXPIRED' });
    }
    return this.loadContext(p.tid, p.sub, p.sv, p.br, p.sid, opts);
  }

  async loadContext(tenantId: string, userId: string, expectedVersion: number, br?: string, sid?: string, opts: { allowLocked?: boolean; touch?: boolean } = {}): Promise<AuthContext> {
    const r = await this.db.tx({ tenantId, userId }, async (tx): Promise<AuthContext | { endedFor: string }> => {
      // Paket 09.23: oturum kaydı. Kapanmış oturum, kilitli ekran, iptal edilen kart veya cihaz bu oturumu durdurur.
      let session: { id: string; method: string; deviceId: string | null; cardId: string | null; lockedAt: Date | null; elevatedAt: Date | null; lastSeenAt: Date; endedAt: Date | null; endReason?: string | null; branchId: string | null } | null = null;
      if (sid) {
        session = await tx.loginSession.findUnique({ where: { id: sid }, select: { id: true, method: true, deviceId: true, cardId: true, lockedAt: true, elevatedAt: true, lastSeenAt: true, endedAt: true, endReason: true, branchId: true } });
        if (!session || session.endedAt) {
          // Yetki veya parola değişikliğiyle kapanan oturum mevcut "yetkileriniz değişti" iletisini korur
          if (session && (session.endReason === 'ROLE_CHANGED' || session.endReason === 'PASSWORD_RESET')) throw new UnauthorizedException({ message: 'Yetkileriniz değişti, tekrar giriş yapın', code: 'SCOPE_CHANGED' });
          throw new UnauthorizedException({ message: 'Oturum kapandı. Tekrar giriş yapın.', code: 'SESSION_ENDED' });
        }
        if (session.deviceId) {
          const d = await tx.branchDevice.findUnique({ where: { id: session.deviceId }, select: { revokedAt: true, branchId: true, secretHash: true } });
          if (!d || d.revokedAt || !d.secretHash || (br && d.branchId !== br)) {
            await this.endSessions(tx, { tenantId, id: session.id }, 'DEVICE_REVOKED');
            return { endedFor: 'DEVICE_REVOKED' };
          }
          // Ortak cihaz: hareketsizlikte ekran kilidi, daha uzun hareketsizlikte sunucuda kapanış (şube ayarı)
          const st = await tx.branchSetting.findUnique({ where: { tenantId_branchId: { tenantId, branchId: d.branchId } }, select: { terminalLockMinutes: true, terminalCloseMinutes: true } });
          const idle = Date.now() - session.lastSeenAt.getTime();
          if (idle > (st?.terminalCloseMinutes ?? 15) * 60_000) {
            await this.endSessions(tx, { tenantId, id: session.id }, 'IDLE');
            return { endedFor: 'IDLE' };
          }
          if (!session.lockedAt && idle > (st?.terminalLockMinutes ?? 2) * 60_000) {
            const at = new Date();
            await tx.loginSession.update({ where: { id: session.id }, data: { lockedAt: at, elevatedAt: null } });
            await tx.loginEvent.create({ data: loginEventData({ tenantId, kind: 'SCREEN_LOCK', reason: 'IDLE', userId, deviceId: session.deviceId, cardId: session.cardId, sessionId: session.id }) });
            if (!opts.allowLocked) return { endedFor: 'LOCKED' };
            session = { ...session, lockedAt: at, elevatedAt: null };
          }
        }
        if (session.cardId) {
          const c = await tx.staffLoginCard.findUnique({ where: { id: session.cardId }, select: { status: true, userId: true, employeeId: true } });
          const e = c ? await tx.employee.findUnique({ where: { id: c.employeeId }, select: { active: true, endDate: true, userId: true } }) : null;
          const today = new Date(core.todayInTz(this.config.APP_TIMEZONE));
          if (!c || c.status !== 'ACTIVE' || c.userId !== userId || !e || !e.active || e.userId !== userId || (e.endDate && e.endDate < today)) {
            await this.endSessions(tx, { tenantId, id: session.id }, 'CARD_REVOKED');
            return { endedFor: 'CARD_REVOKED' };
          }
        }
        if (session.lockedAt && !opts.allowLocked) throw new HttpException({ message: 'Ekran kilitlendi. Devam etmek için PIN’inizi girin veya personel değiştirin.', code: 'SCREEN_LOCKED' }, HttpStatus.LOCKED);
        if (opts.touch !== false && Date.now() - session.lastSeenAt.getTime() > SEEN_EVERY_MS && !session.lockedAt) {
          await tx.loginSession.update({ where: { id: session.id }, data: { lastSeenAt: new Date() } });
        }
      }
      const via = (session?.method as AuthContext['via']) ?? 'PASSWORD';
      const u = await tx.user.findUnique({ where: { id: userId }, include: { scopes: true } });
      if (!u || u.tenantId !== tenantId || u.status !== 'ACTIVE') {
        throw new UnauthorizedException({ message: 'Hesap kapalı veya bulunamadı', code: 'ACCOUNT_DISABLED' });
      }
      if (u.scopeVersion !== expectedVersion) {
        throw new UnauthorizedException({ message: 'Yetkileriniz değişti, tekrar giriş yapın', code: 'SCOPE_CHANGED' });
      }
      const role = u.role as Role;
      const businessIds = u.scopes.filter((s) => s.businessId && !s.branchId).map((s) => s.businessId!);
      const branchIds = u.scopes.filter((s) => s.branchId).map((s) => s.branchId!);
      const all = role === 'CENTER_ADMIN' && u.scopes.length === 0;
      if (!all && businessIds.length === 0 && branchIds.length === 0) {
        // Kapsamı belirlenmemiş hesap kapalıdır (özellikle Patron)
        throw new UnauthorizedException({ message: 'Hesabınız için görüntüleme kapsamı tanımlanmamış. Merkez yöneticisine başvurun.', code: 'NO_SCOPE' });
      }
      const base = { sessionId: session?.id ?? null, deviceId: session?.deviceId ?? null, locked: !!session?.lockedAt, via };
      if (role === 'BRANCH_STAFF') {
        // Şube personeli yalnız şube kapsamıyla çalışır; oturum şubesi hâlâ kapsamında olmalı
        if (businessIds.length || !branchIds.length) throw new UnauthorizedException({ message: 'Şube personeli hesabının şube kapsamı geçersiz. Merkez yöneticisine başvurun.', code: 'NO_SCOPE' });
        if (br && !branchIds.includes(br)) throw new UnauthorizedException({ message: 'Yetkileriniz değişti, tekrar giriş yapın', code: 'SCOPE_CHANGED' });
        const active = br ?? (branchIds.length === 1 ? branchIds[0] : null);
        // Paket 09.9: şube personeline yalnız "şube yöneticisi" profili verilebilir (merkez işlem izni verilmez).
        // Paket 09.23: kartla açılan ortak cihaz oturumunda yönetici yetkisi ek doğrulama (geçiş anahtarı veya parola) ister.
        const manager = (u.permissions as Permission[]).includes('branch_manager');
        const needsStepUp = manager && via === 'CARD' && !session?.elevatedAt;
        const permissions: Permission[] = manager && !needsStepUp ? ['branch_manager'] : [];
        // Paket 09.30: kasa yetkisi oturum türünden bağımsızdır (ortak cihazda kartla da kasa işlemi yapılır)
        if ((u.permissions as Permission[]).includes('branch_cash')) permissions.push('branch_cash');
        return { userId: u.id, tenantId, role, name: u.name, permissions, scope: { all: false, businessIds: [], branchIds: active ? [active] : branchIds }, branchId: active, ...base, stepUpAvailable: needsStepUp };
      }
      if (via === 'CARD') throw new UnauthorizedException({ message: 'Kartla giriş yalnız şube personeli içindir', code: 'CARD_ROLE' });
      const permissions = Array.from(new Set([...ROLE_DEFAULT_PERMISSIONS[role], ...(role === 'OWNER' ? [] : (u.permissions as Permission[]))]));
      return { userId: u.id, tenantId, role, name: u.name, permissions, scope: { all, businessIds, branchIds }, ...base };
    });
    if ('endedFor' in r) {
      if (r.endedFor === 'LOCKED') throw new HttpException({ message: 'Ekran kilitlendi. Devam etmek için PIN’inizi girin veya personel değiştirin.', code: 'SCREEN_LOCKED' }, HttpStatus.LOCKED);
      const msg = r.endedFor === 'IDLE' ? 'Uzun süre işlem yapılmadığı için oturum kapandı. Tekrar giriş yapın.' : r.endedFor === 'DEVICE_REVOKED' ? 'Şube cihazının yetkisi kaldırıldı. Tekrar giriş yapın.' : 'Giriş kartı geçerli değil. Merkez yöneticisine başvurun.';
      throw new UnauthorizedException({ message: msg, code: r.endedFor === 'IDLE' ? 'SESSION_ENDED' : r.endedFor });
    }
    return r;
  }
}
