import crypto from 'node:crypto';
import Admin from '../../models/admin/Admin.js';
import { hashPassword } from '../../utils/password.js';
import { sendEmail } from '../messaging/email.js';
import { tellOfStaff } from './staffNews.js';

/*
 * Passwords for the admin console (22 Dec 2026). Staff choose their own with a one-time link, so nobody
 * else ever sees one. The link comes by email ("Forgot password?"), or from scripts/makeSuperAdmin.js on
 * the server: that is how the first owner gets in, before any email is set up. It works once, for an hour,
 * and only the newest one; the database keeps its fingerprint, never the link.
 */
const LINK_MS = 60 * 60 * 1000;
const EMAIL_AGAIN_MS = 2 * 60 * 1000;
export const SAME_EMAIL = { locale: 'en', strength: 2 }; // capital letters make no difference

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Fingerprints of the fixed passwords in the old seed script. That code is on GitHub, so they open nothing any more.
const OLD_SEED_PASSWORDS = new Set([
    '07332d0763582abe70cc30fbf693753be34b16f1250a4c4a09c607500304b93b',
    '60fe74406e7f353ed979f350f2fbb6a2e8690a5fa7d1b0c32983d1d8b3f95f67',
]);
export const isOldSeedPassword = (password) => OLD_SEED_PASSWORDS.has(sha256(password));

/** What is wrong with a new password, in words for the person choosing it, or null. */
export function passwordProblem(password) {
    if (password.length < 8) return 'Password must be at least 8 characters';
    if (isOldSeedPassword(password)) return 'This password was in our old code. Choose another one.';
    return null;
}

/** The console's address: ADMIN_PANEL_URL, else the "admin." website in the server's own list (CORS_ORIGINS), else ''. */
export function adminPanelUrl() {
    const sites = (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim());
    return (process.env.ADMIN_PANEL_URL || sites.find((s) => /^https?:\/\/admin\./.test(s)) || '').replace(/\/+$/, '');
}

/** Saves a new password; sessions and links from before it are over. → the account, or null when nobody matches. */
export async function savePassword(filter, password) {
    const admin = await Admin.findOneAndUpdate(
        filter,
        { $set: { password: await hashPassword(password), password_changed_at: new Date() }, $unset: { password_link: 1 } },
        { new: true },
    );
    if (admin) await tellOfStaff(admin);
    return admin;
}

/** A new one-time link for the account that matches. → { admin, url }, or null when nobody does. */
export async function makePasswordLink(filter, extra = {}) {
    const secret = crypto.randomBytes(32).toString('base64url');
    const password_link = { hash: sha256(secret), expires_at: new Date(Date.now() + LINK_MS), ...extra };
    const admin = await Admin.findOneAndUpdate(filter, { $set: { password_link } }, { new: true, collation: SAME_EMAIL });
    // Behind the #, so the secret stays in the browser and never lands in a server's log.
    return admin && { admin, url: `${adminPanelUrl()}/reset-password#${secret}` };
}

/** The link was opened and a password chosen. → the account, or null when the link was used, replaced or is too old. */
export const usePasswordLink = (secret, password) => savePassword({
    'password_link.hash': sha256(secret),
    'password_link.expires_at': { $gt: new Date() },
    active: { $ne: false },
}, password);

/** "Forgot password?": sends the link to that person's own email, at most every two minutes. Does nothing for an email it doesn't know. */
export async function emailPasswordLink(email) {
    const now = new Date();
    const made = await makePasswordLink({
        email,
        active: { $ne: false },
        $or: [{ 'password_link.emailed_at': null }, { 'password_link.emailed_at': { $lte: new Date(now.getTime() - EMAIL_AGAIN_MS) } }],
    }, { emailed_at: now });
    if (!made) return;
    const sent = await sendEmail({
        to: made.admin.email,
        subject: 'Choose a new password for Oykloom Admin',
        text: `Hello ${made.admin.name},\n\nUse this link to choose a new password for the Oykloom admin console. It works once, for 1 hour:\n\n${made.url}\n\nYou didn’t ask for this? Then ignore this email. Your password stays the same.`,
    });
    if (sent.sent) return;
    console.warn(`[staff] the password email was not sent: ${sent.reason}`);
    await Admin.updateOne({ _id: made.admin._id }, { $unset: { 'password_link.emailed_at': 1 } }); // so they can ask again at once
}
