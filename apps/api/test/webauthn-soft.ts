/**
 * Test için yazılımsal geçiş anahtarı (WebAuthn, ES256, "none" tasdik). Gerçek cihaz veya dış servis kullanmaz.
 */
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString('base64url');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest();

export class SoftAuthenticator {
  readonly credId = randomBytes(32);
  private readonly key: KeyObject;
  private readonly pub: { x: Buffer; y: Buffer };
  counter = 0;
  constructor(
    readonly rpId = 'localhost',
    readonly origin = 'http://localhost:3000',
  ) {
    const kp = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.key = kp.privateKey;
    const jwk = kp.publicKey.export({ format: 'jwk' });
    this.pub = { x: Buffer.from(jwk.x!, 'base64url'), y: Buffer.from(jwk.y!, 'base64url') };
  }

  get id() {
    return b64u(this.credId);
  }

  private clientData(type: string, challenge: string, origin = this.origin) {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  register(challenge: string, opts: { origin?: string } = {}) {
    const cose = new Map<number, number | Uint8Array>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, new Uint8Array(this.pub.x)],
      [-3, new Uint8Array(this.pub.y)],
    ]);
    const credLen = Buffer.alloc(2);
    credLen.writeUInt16BE(this.credId.length);
    const counter = Buffer.alloc(4);
    const authData = Buffer.concat([sha256(this.rpId), Buffer.from([0x45]), counter, Buffer.alloc(16), credLen, this.credId, Buffer.from(isoCBOR.encode(cose as never))]);
    const att = isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]]) as never);
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      clientExtensionResults: {},
      response: { clientDataJSON: b64u(this.clientData('webauthn.create', challenge, opts.origin)), attestationObject: b64u(att), transports: ['internal'] },
    };
  }

  assert(challenge: string, opts: { origin?: string; uv?: boolean; counter?: number } = {}) {
    this.counter = opts.counter ?? this.counter + 1;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const authData = Buffer.concat([sha256(this.rpId), Buffer.from([opts.uv === false ? 0x01 : 0x05]), counter]);
    const cd = this.clientData('webauthn.get', challenge, opts.origin);
    const signature = sign('sha256', Buffer.concat([authData, sha256(cd)]), this.key);
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      clientExtensionResults: {},
      response: { clientDataJSON: b64u(cd), authenticatorData: b64u(authData), signature: b64u(signature), userHandle: undefined },
    };
  }
}
