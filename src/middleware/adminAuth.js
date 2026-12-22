import jwt from 'jsonwebtoken';
import { ADMIN_ROLES, READ_ONLY_ADMIN_ROLES } from '@oykloom/events';
import Admin from '../models/admin/Admin.js';
import { sendError } from '../utils/responseHandler.js';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Staff login check for /v1/admin/*. The role is read from the database,
 * so a role change or a disabled account takes effect on the next request.
 * Read-only roles (support) may only use GET.
 */
const adminAuth = async (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) return sendError(res, 'No token provided', null, 401);

    let decoded;
    try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (error) {
        return sendError(res, error.name === 'TokenExpiredError' ? 'Token expired' : 'Invalid token', null, 401);
    }

    try {
        const admin = await Admin.findById(decoded.id).select('-password');
        if (!admin || admin.active === false) {
            return sendError(res, 'Staff account not found or disabled', null, 401);
        }
        if (admin.password_changed_at && decoded.iat < Math.floor(admin.password_changed_at.getTime() / 1000)) {
            return sendError(res, 'Your password was changed. Sign in again.', null, 401);
        }
        if (!ADMIN_ROLES.includes(admin.role)) {
            return sendError(res, 'Access denied. Staff login required.', null, 403);
        }
        if (READ_ONLY_ADMIN_ROLES.includes(admin.role) && !READ_METHODS.has(req.method)) {
            return sendError(res, 'Your role can view this but not change it.', null, 403);
        }
        req.admin = admin;
        return next();
    } catch (error) {
        console.error('adminAuth:', error.message);
        return sendError(res, 'Authentication failed', null, 500);
    }
};

/** Use after adminAuth: only these roles may continue. */
export const requireAdminRole = (...roles) => (req, res, next) =>
    roles.includes(req.admin?.role)
        ? next()
        : sendError(res, 'Your role cannot do this.', null, 403);

export default adminAuth;
