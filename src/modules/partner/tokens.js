import crypto from 'crypto';

export const ACCESS_TTL_S = 3600;
export const CODE_TTL_MS = 10 * 60 * 1000;

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const newToken = (prefix) => `${prefix}_${b64url(crypto.randomBytes(32))}`;
export const hash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

/** RFC 7636 S256: BASE64URL(SHA256(verifier)) === challenge. */
export function pkceOk(verifier, challenge) {
    if (typeof verifier !== 'string' || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
    const got = Buffer.from(b64url(crypto.createHash('sha256').update(verifier).digest()));
    const want = Buffer.from(String(challenge || ''));
    return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// Webhook secrets are stored encrypted (AES-256-GCM) under a key derived from the server secret.
function key() {
    const base = process.env.PARTNER_SECRET_KEY || process.env.JWT_SECRET;
    if (!base) throw new Error('PARTNER_SECRET_KEY or JWT_SECRET must be set');
    return crypto.createHash('sha256').update(`oykloom-partner:${base}`).digest();
}

export function seal(text) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const body = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), body].map((b) => b.toString('base64')).join('.');
}

export function open(sealed) {
    const [iv, tag, body] = String(sealed).split('.').map((s) => Buffer.from(s, 'base64'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

/** X-Oykloom-Signature: t=<unix>,v1=<hex HMAC-SHA256("<t>.<raw body>", secret)> */
export function sign(secret, rawBody, now = Date.now()) {
    const t = Math.floor(now / 1000);
    const v1 = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
    return `t=${t},v1=${v1}`;
}
