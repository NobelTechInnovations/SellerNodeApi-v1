import Admin from '../../../models/admin/Admin.js';
import { addressOf } from '@oykloom/events/guard';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';
import { generateToken } from '../../../utils/jwt.js';
import { tryPassword } from '../../../utils/password.js';
import { emailConfigured } from '../../../services/messaging/email.js';
import { adminPanelUrl, emailPasswordLink, isOldSeedPassword, passwordProblem, SAME_EMAIL, usePasswordLink } from '../../../services/admin/staffPasswords.js';

// POST /v1/admin/auth — staff login (email + password)
export const login = async (req, res) => {
    try {
        const email = String(req.body?.email || '').trim().toLowerCase();
        const password = String(req.body?.password || '');
        if (!email || !password) return sendError(res, 'Email and password are required', null, 400);
        if (isOldSeedPassword(password)) return sendError(res, 'This password was in our old code, so it no longer works. Use “Forgot password?” to choose a new one.', null, 403);

        // case-insensitive email match
        const admin = await Admin.findOne({ email }).collation(SAME_EMAIL).select('+password');
        const tried = await tryPassword(password, {
            account: `staff ${email}`,
            address: addressOf(req),
            stored: admin?.password,
            keep: (hash) => Admin.updateOne({ _id: admin._id, password: admin.password }, { $set: { password: hash } }),
        });
        if (tried === 'wait') return sendError(res, 'Too many wrong tries. Try again in 15 minutes, or use “Forgot password?”.', null, 429);
        if (tried === 'wrong') return sendError(res, 'Invalid email or password', null, 401);
        if (admin.active === false) return sendError(res, 'This staff account is disabled', null, 403);

        await Admin.updateOne({ _id: admin._id }, { $set: { last_login_at: new Date() } });
        const token = await generateToken(admin);
        return sendSuccess(res, 'Logged in successfully', { token, role: admin.role, name: admin.name });
    } catch (err) {
        console.error('admin login:', err.message);
        return sendError(res, 'Failed to login', null, 500);
    }
};

// POST /v1/admin/auth/forgot { email }: a link to choose a new password, by email. The answer is the same for
// every email and is given before anything is looked up, so nobody can find out who works here.
export const forgotPassword = async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) return sendError(res, 'Enter your email', null, 400);
    if (!emailConfigured() || !adminPanelUrl()) {
        console.warn(`[staff] no password email: ${emailConfigured() ? 'ADMIN_PANEL_URL is not set' : 'no email in Settings ▸ Keys'}`);
        return sendError(res, 'Password emails are not set up yet. Ask the owner to give you a new password under Staff.', null, 503);
    }
    sendSuccess(res, 'If this email belongs to a staff account, the link is on its way. It works for 1 hour.');
    await emailPasswordLink(email).catch((err) => console.error('[staff] password link:', err.message));
};

// POST /v1/admin/auth/reset { token, password }: token is the part of the link behind the #.
export const resetPassword = async (req, res) => {
    const password = String(req.body?.password || '');
    const problem = passwordProblem(password);
    if (problem) return sendError(res, problem, null, 400);
    try {
        const admin = await usePasswordLink(String(req.body?.token || ''), password);
        if (!admin) return sendError(res, 'This link was already used or is too old. Ask for a new one.', null, 400);
        return sendSuccess(res, 'Password saved', { email: admin.email });
    } catch (err) {
        console.error('admin reset password:', err.message);
        return sendError(res, 'Could not save the password. Try again.', null, 500);
    }
};

// GET /v1/admin/auth/me — who is logged in (role is read fresh from the DB)
export const me = async (req, res) => {
    const { _id, name, email, role, last_login_at } = req.admin;
    return sendSuccess(res, 'OK', { id: _id, name, email, role, last_login_at });
};
