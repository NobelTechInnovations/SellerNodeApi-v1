import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import bcrypt from 'bcryptjs';
import { createAttempts } from '@oykloom/events/fast';

/**
 * Passwords of staff and sellers. Kept with argon2id (19 MB, 2 passes), each with its own salt. Those from before
 * 26 Dec 2026 are bcrypt: they still open the door and are kept the new way from then on.
 */
const COST = { memory: 19456, passes: 2, parallelism: 1 };
const FORM = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([\w+/]{22})\$([\w+/]{43})$/;
const derive = promisify(argon2);
const hashWith = (plain, nonce, cost) => derive('argon2id', { message: Buffer.from(String(plain)), nonce, tagLength: 32, ...cost });
const text = (bytes) => bytes.toString('base64').replaceAll('=', '');

export async function hashPassword(plain) {
    const salt = randomBytes(16);
    return `$argon2id$v=19$m=${COST.memory},t=${COST.passes},p=${COST.parallelism}$${text(salt)}$${text(await hashWith(plain, salt, COST))}`;
}

let nobodys; // compared with when an account has no password or doesn't exist, so that takes as long

/** → { ok, old }; old: right, but still bcrypt, so the caller saves hashPassword(plain) */
export async function checkPassword(plain, stored) {
    if (/^\$2[aby]\$/.test(stored)) {
        const ok = await bcrypt.compare(String(plain), stored);
        return { ok, old: ok };
    }
    const real = FORM.exec(stored);
    const [, memory, passes, parallelism, salt, hash] = real || FORM.exec(await (nobodys ??= hashPassword(randomBytes(16))));
    const mine = await hashWith(plain, Buffer.from(salt, 'base64'), { memory: Number(memory), passes: Number(passes), parallelism: Number(parallelism) });
    return { ok: timingSafeEqual(mine, Buffer.from(hash, 'base64')) && Boolean(real), old: false };
}

const tries = createAttempts({ prefix: 'password', windowSec: 15 * 60 });

/**
 * One try to sign in → 'ok', 'wrong' or 'wait': after 5 wrong ones from one address, or 30 from everywhere, for 15 minutes.
 * An account nobody has counts and takes as long as a real one. The count belongs to the password: a new one starts at nothing.
 * keep(hash) saves an old password the new way.
 */
export async function tryPassword(plain, { account, address, stored, keep }) {
    const password = `${account} ${stored ?? ''}`;
    const here = `${password} ${address}`;
    if (await tries.add(here) > 5 || await tries.add(password) > 30) return 'wait';
    const { ok, old } = await checkPassword(plain, stored);
    if (!ok) return 'wrong';
    await Promise.all([tries.clear(here), tries.clear(password)]);
    if (old) await keep(await hashPassword(plain));
    return 'ok';
}
