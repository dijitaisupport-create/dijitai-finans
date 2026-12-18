import { Inject, Injectable } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import * as core from '@dijitai-finans/core';
import { PrismaService, Tx } from '../common/prisma.service';
import { DomainError } from '../common/errors';
import { AppConfig, CONFIG } from '../config';

/**
 * Paket 09.30: Dijitai Pass NFC altyapısı (bağımsız, donanımdan ayrık).
 *
 * Güvenlik ilkesi: sabit çip UID'si TEK BAŞINA kimlik kanıtı değildir (kopyalanabilir). Her okumada kartın kendi gizli
 * anahtarıyla ürettiği mesaj doğrulama kodu (MAC) ve sürekli artan sayaç doğrulanır; aynı veya eski sayaç (tekrar
 * oynatma) reddedilir. Kimlik ayrıca PIN ile doğrulanır (kart + bildiği bilgi). Okuma yalnız NFC okuyucu yetkisi
 * verilmiş, eşleştirilmiş şube cihazından ve cihaz imzasıyla kabul edilir.
 *
 * Hedef donanım: NTAG 424 DNA (AES-128, SUN/SDM: şifreli PICC verisi + CMAC + okuma sayacı). Bu doğrulayıcı henüz
 * yazılmadı ve gerçek kartla denenmedi: chipAuth = NTAG424_SUN olan kart "NFC_NOT_READY" ile reddedilir.
 *
 * Simülatör (yalnız geliştirme/test; üretimde yapılandırma tarafından kapatılır): kart başına türetilmiş HMAC-SHA256
 * anahtarı, ileti DJN1.<kartRef>.<sayaç>.<mac>. Ham UID, ham okuma ve PIN hiçbir tabloda saklanmaz; nfc_read yalnız
 * sonuç kodunu tutar.
 */
export type NfcPurpose = 'ENROLL' | 'IDENTIFY' | 'DELIVERY';

export const NFC_RESULT_LABEL: Record<string, string> = {
  OK: 'Kabul edildi',
  ENROLLED: 'Kart tanımlandı',
  BAD_FORMAT: 'Okuma biçimi geçersiz',
  UNKNOWN_CARD: 'Tanımsız kart',
  BAD_MAC: 'Kart doğrulanamadı',
  REPLAY: 'Tekrar oynatma (eski okuma)',
  NOT_READER: 'Cihazın okuyucu yetkisi yok',
  NOT_ASSIGNED: 'Kart kimseye atanmamış',
  CARD_CLOSED: 'Kart kayıp veya kullanım dışı',
  OTHER_BRANCH: 'Başka şubenin personeli',
  NOT_READY: 'Gerçek NFC doğrulayıcı hazır değil',
};

const MSG_REJECT = 'Kart okunamadı veya bu cihazda kullanılamıyor. Yöneticinize başvurun.';

@Injectable()
export class NfcService {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly db: PrismaService,
  ) {}

  simulator() {
    return this.config.NFC_SIMULATOR === 'on';
  }

  private master() {
    return createHash('sha256').update(`nfc-sim:${this.config.JWT_SECRET}`).digest();
  }

  private simRef(tenantId: string, passId: string) {
    return createHmac('sha256', this.master()).update(`uid:${tenantId}:${passId}`).digest('base64url').slice(0, 22);
  }

  private simKey(tenantId: string, passId: string, ver: number) {
    return createHmac('sha256', this.master()).update(`key:${tenantId}:${passId}:${ver}`).digest();
  }

  private simMac(tenantId: string, passId: string, ver: number, ref: string, counter: number) {
    return createHmac('sha256', this.simKey(tenantId, passId, ver)).update(`${ref}.${counter}`).digest('base64url').slice(0, 32);
  }

  private uidHash(ref: string) {
    return createHash('sha256').update(`nfc:${ref}`).digest('hex');
  }

  async log(tx: Tx, d: { tenantId: string; deviceId: string; branchId: string; purpose: NfcPurpose; result: string; passCardId?: string | null; loginCardId?: string | null; userId?: string | null }) {
    await tx.nfcRead.create({ data: { tenantId: d.tenantId, deviceId: d.deviceId, branchId: d.branchId, purpose: d.purpose, result: d.result, passCardId: d.passCardId ?? null, loginCardId: d.loginCardId ?? null, userId: d.userId ?? null } });
  }

  /**
   * Kart tanımlama (okuyucu cihazda). Simülatörde kart anahtarı türetilir. Gerçek NTAG 424 kartı için anahtar
   * yükleme/doğrulama henüz yok: NFC_NOT_READY.
   */
  async enroll(tx: Tx, ctx: { tenantId: string; userId: string }, pass: { id: string; kind: string; status: string; chipEnrolledAt: Date | null; chipKeyVersion: number | null }, device: { id: string; branchId: string; nfcReader: boolean; revokedAt: Date | null; secretHash: string | null }) {
    if (pass.kind !== 'NFC') throw new DomainError('Yalnız NFC türündeki Dijitai Pass tanımlanır', 'PASS_KIND', 409);
    if (pass.status === 'LOST' || pass.status === 'RETIRED') throw new DomainError('Kayıp veya kullanım dışı kart tanımlanmaz', 'PASS_STATE', 409);
    if (!device.nfcReader || device.revokedAt || !device.secretHash) throw new DomainError('Seçilen cihaz eşleştirilmiş bir NFC okuyucu değil', 'NOT_READER', 409);
    if (!this.simulator()) {
      await this.log(tx, { tenantId: ctx.tenantId, deviceId: device.id, branchId: device.branchId, purpose: 'ENROLL', result: 'NOT_READY', passCardId: pass.id, userId: ctx.userId });
      throw new DomainError('Gerçek NFC kart tanımlama henüz hazır değil (NTAG 424 DNA doğrulayıcısı ve gerçek cihaz testi bekleniyor)', 'NFC_NOT_READY', 409);
    }
    const ver = (pass.chipKeyVersion ?? 0) + 1;
    const ref = this.simRef(ctx.tenantId, pass.id);
    await tx.passCard.update({ where: { id: pass.id }, data: { chipUidHash: this.uidHash(ref), chipAuth: 'SIMULATED', chipKeyVersion: ver, chipCounter: 0, chipEnrolledAt: new Date(), updatedAt: new Date() } });
    await this.log(tx, { tenantId: ctx.tenantId, deviceId: device.id, branchId: device.branchId, purpose: 'ENROLL', result: 'ENROLLED', passCardId: pass.id, userId: ctx.userId });
    await tx.auditLog.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, action: 'pass_card.nfc_enroll', entity: 'pass_card', entityId: pass.id, data: { deviceId: device.id, keyVersion: ver, mode: 'SIMULATED', reEnroll: !!pass.chipEnrolledAt } } });
    return { ok: true, mode: 'SIMULATED', keyVersion: ver };
  }

  /** Simülatör: kartın bir sonraki okumasını üretir (yalnız geliştirme/test). Sayaç ancak doğrulamada ilerler. */
  simulateTap(tenantId: string, pass: { id: string; chipAuth: string | null; chipKeyVersion: number | null; chipCounter: number }, opts: { counter?: number } = {}) {
    if (!this.simulator()) throw new DomainError('NFC simülatörü kapalı', 'NFC_SIM_OFF', 404);
    if (pass.chipAuth !== 'SIMULATED' || !pass.chipKeyVersion) throw new DomainError('Kart simülatörde tanımlı değil', 'NOT_ENROLLED', 409);
    const ref = this.simRef(tenantId, pass.id);
    const counter = opts.counter ?? pass.chipCounter + 1;
    return { message: `DJN1.${ref}.${counter}.${this.simMac(tenantId, pass.id, pass.chipKeyVersion, ref, counter)}`, uidOnly: `DJN1.${ref}` };
  }

  /**
   * Okuma doğrulaması (terminal). Başarısız denemeler de kaydedilir (ayrı işlemde; hata işlemi geri alınsa bile kalır).
   * Dönen loginCardId ile PIN doğrulaması ayrıca yapılır.
   */
  async identify(device: { id: string; tenantId: string; branchId: string }, message: string, purpose: NfcPurpose): Promise<{ passCardId: string; loginCardId: string }> {
    type Out = { result: string; passCardId?: string; loginCardId?: string; userId?: string };
    const out = await this.db.tx({ tenantId: device.tenantId }, async (tx): Promise<Out> => {
      const dev = await tx.branchDevice.findUnique({ where: { id: device.id }, select: { nfcReader: true, revokedAt: true } });
      const done = async (o: Out) => {
        await this.log(tx, { tenantId: device.tenantId, deviceId: device.id, branchId: device.branchId, purpose, result: o.result, passCardId: o.passCardId ?? null, loginCardId: o.loginCardId ?? null, userId: o.userId ?? null });
        return o;
      };
      if (!dev?.nfcReader || dev.revokedAt) return done({ result: 'NOT_READER' });
      const m = core.parseSimNfc(message);
      if (!m) return done({ result: /^DJN1\.[A-Za-z0-9_-]+$/.test(String(message ?? '').trim()) ? 'BAD_MAC' : 'BAD_FORMAT' });
      const pass = await tx.passCard.findFirst({ where: { chipUidHash: this.uidHash(m.ref) } });
      if (!pass) return done({ result: 'UNKNOWN_CARD' });
      if (pass.chipAuth === 'NTAG424_SUN' || !this.simulator()) return done({ result: 'NOT_READY', passCardId: pass.id });
      const want = Buffer.from(this.simMac(device.tenantId, pass.id, pass.chipKeyVersion ?? 0, m.ref, m.counter));
      const got = Buffer.from(m.mac);
      if (want.length !== got.length || !timingSafeEqual(want, got)) return done({ result: 'BAD_MAC', passCardId: pass.id });
      // Sayaç atomik ilerler: aynı/eski sayaçla ikinci okuma (kopya veya tekrar oynatma) reddedilir
      const moved = await tx.passCard.updateMany({ where: { id: pass.id, chipCounter: { lt: m.counter } }, data: { chipCounter: m.counter } });
      if (moved.count !== 1) return done({ result: 'REPLAY', passCardId: pass.id });
      if (pass.status === 'LOST' || pass.status === 'RETIRED') return done({ result: 'CARD_CLOSED', passCardId: pass.id });
      const live = await tx.staffLoginCard.findFirst({ where: { passCardId: pass.id, status: { not: 'REVOKED' } }, select: { id: true, userId: true } });
      if (pass.status !== 'ASSIGNED' || !live) return done({ result: 'NOT_ASSIGNED', passCardId: pass.id });
      return done({ result: 'OK', passCardId: pass.id, loginCardId: live.id, userId: live.userId });
    });
    if (out.result !== 'OK') {
      const code = out.result === 'NOT_READY' ? 'NFC_NOT_READY' : out.result === 'NOT_READER' ? 'NOT_READER' : 'NFC_REJECTED';
      throw new DomainError(out.result === 'NOT_READY' ? 'Gerçek NFC kart doğrulaması henüz hazır değil' : out.result === 'NOT_READER' ? 'Bu cihaz NFC okuyucu olarak yetkilendirilmedi' : MSG_REJECT, code, 403);
    }
    return { passCardId: out.passCardId!, loginCardId: out.loginCardId! };
  }

  /** Kartın okuma geçmişi (merkez) */
  async history(tx: Tx, passCardId: string) {
    const rows = await tx.nfcRead.findMany({ where: { passCardId }, orderBy: { at: 'desc' }, take: 100 });
    const devs = new Map((await tx.branchDevice.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.deviceId))] } }, select: { id: true, label: true, nfcReaderLabel: true } })).map((d) => [d.id, d.nfcReaderLabel || d.label]));
    const brs = new Map((await tx.branch.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.branchId))] } }, select: { id: true, name: true } })).map((b) => [b.id, b.name]));
    const users = new Map((await tx.user.findMany({ where: { id: { in: rows.map((r) => r.userId).filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    return rows.map((r) => ({ at: r.at.toISOString(), purpose: r.purpose, purposeLabel: r.purpose === 'ENROLL' ? 'Tanımlama' : r.purpose === 'DELIVERY' ? 'Teslim alma' : 'Kimlik', result: r.result, resultLabel: NFC_RESULT_LABEL[r.result] ?? r.result, ok: r.result === 'OK' || r.result === 'ENROLLED', device: devs.get(r.deviceId) ?? '—', branch: brs.get(r.branchId) ?? '—', user: r.userId ? (users.get(r.userId) ?? null) : null }));
  }
}
