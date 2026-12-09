import Admin from '../../../models/admin/Admin.js';
import bcrypt from 'bcryptjs';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';
import { generateToken } from '../../../utils/jwt.js';

// POST /v1/admin/auth — staff login (email + password)
export const login = async (req, res) => {
    try {
        const email = String(req.body?.email || '').trim().toLowerCase();
        const password = String(req.body?.password || '');
        if (!email || !password) return sendError(res, 'Email and password are required', null, 400);

        // case-insensitive email match
        const admin = await Admin.findOne({ email }).collation({ locale: 'en', strength: 2 }).select('+password');
        if (!admin || !(await bcrypt.compare(password, admin.password))) {
            return sendError(res, 'Invalid email or password', null, 401);
        }
        if (admin.active === false) return sendError(res, 'This staff account is disabled', null, 403);

        await Admin.updateOne({ _id: admin._id }, { $set: { last_login_at: new Date() } });
        const token = await generateToken(admin);
        return sendSuccess(res, 'Logged in successfully', { token, role: admin.role, name: admin.name });
    } catch (err) {
        console.error('admin login:', err.message);
        return sendError(res, 'Failed to login', null, 500);
    }
};

// GET /v1/admin/auth/me — who is logged in (role is read fresh from the DB)
export const me = async (req, res) => {
    const { _id, name, email, role, last_login_at } = req.admin;
    return sendSuccess(res, 'OK', { id: _id, name, email, role, last_login_at });
};
