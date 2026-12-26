// Staff accounts (owner only). Mounted at /v1/admin/staff.
import mongoose from 'mongoose';
import { ADMIN_ROLES } from '@oykloom/events';
import Admin from '../../../models/admin/Admin.js';
import StaffAction from '../../../models/admin/StaffAction.js';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';
import { hashPassword } from '../../../utils/password.js';
import { tellOfStaff } from '../../../services/admin/staffNews.js';
import { passwordProblem, SAME_EMAIL, savePassword } from '../../../services/admin/staffPasswords.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PUBLIC = 'name email role active last_login_at createdAt';

const view = (a) => ({
    id: a._id, name: a.name, email: a.email, role: a.role,
    active: a.active !== false, last_login_at: a.last_login_at || null, createdAt: a.createdAt,
});

// At least one active owner must remain, or nobody could manage staff.
async function wouldLeaveNoOwner(target, next) {
    const isOwnerNow = target.role === 'super_admin' && target.active !== false;
    const isOwnerAfter = (next.role ?? target.role) === 'super_admin' && (next.active ?? target.active) !== false;
    if (!isOwnerNow || isOwnerAfter) return false;
    const others = await Admin.countDocuments({ _id: { $ne: target._id }, role: 'super_admin', active: { $ne: false } });
    return others === 0;
}

export const listStaff = async (req, res) => {
    const staff = await Admin.find({}, PUBLIC).sort({ role: 1, name: 1 }).lean();
    return sendSuccess(res, 'OK', { staff: staff.map(view), roles: ADMIN_ROLES });
};

/** What staff changed, newest first: ?staff=<id>&page=&limit= */
export const listActivity = async (req, res) => {
    const limit = Math.min(100, Math.max(1, Math.round(Number(req.query.limit)) || 50));
    const page = Math.max(1, Math.round(Number(req.query.page)) || 1);
    const filter = req.query.staff ? { staff_id: String(req.query.staff) } : {};
    const [actions, total] = await Promise.all([
        StaffAction.find(filter).sort({ at: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
        StaffAction.countDocuments(filter),
    ]);
    return sendSuccess(res, 'OK', { actions: actions.map(({ _id, ...a }) => ({ id: _id, ...a })), total, page, pages: Math.max(1, Math.ceil(total / limit)) });
};

export const createStaff = async (req, res) => {
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const role = String(req.body?.role || 'manager');

    if (name.length < 2) return sendError(res, 'Name must be at least 2 characters', null, 400);
    if (!EMAIL_RE.test(email)) return sendError(res, 'Enter a valid email', null, 400);
    const problem = passwordProblem(password);
    if (problem) return sendError(res, problem, null, 400);
    if (!ADMIN_ROLES.includes(role)) return sendError(res, `Role must be one of ${ADMIN_ROLES.join(', ')}`, null, 400);

    const taken = await Admin.findOne({ email }).collation(SAME_EMAIL).lean();
    if (taken) return sendError(res, 'A staff account with this email already exists', null, 409);

    try {
        const admin = await Admin.create({
            name, email, role, password: await hashPassword(password), created_by: req.admin._id,
        });
        await tellOfStaff(admin);
        return sendSuccess(res, 'Staff account created', { staff: view(admin) }, 201);
    } catch (err) {
        if (err.code === 11000) return sendError(res, 'A staff account with this email already exists', null, 409);
        console.error('createStaff:', err.message);
        return sendError(res, 'Could not create the staff account', null, 500);
    }
};

export const updateStaff = async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return sendError(res, 'Invalid staff id', null, 400);
    const target = await Admin.findById(id);
    if (!target) return sendError(res, 'Staff account not found', null, 404);

    const next = {};
    if (req.body?.name !== undefined) {
        const name = String(req.body.name).trim();
        if (name.length < 2) return sendError(res, 'Name must be at least 2 characters', null, 400);
        next.name = name;
    }
    if (req.body?.role !== undefined) {
        if (!ADMIN_ROLES.includes(req.body.role)) return sendError(res, `Role must be one of ${ADMIN_ROLES.join(', ')}`, null, 400);
        next.role = req.body.role;
    }
    if (req.body?.active !== undefined) next.active = Boolean(req.body.active);

    const isSelf = String(target._id) === String(req.admin._id);
    if (isSelf && ((next.role && next.role !== target.role) || next.active === false)) {
        return sendError(res, 'You cannot change your own role or disable yourself', null, 400);
    }
    if (await wouldLeaveNoOwner(target, next)) {
        return sendError(res, 'Keep at least one active owner (super_admin)', null, 400);
    }

    Object.assign(target, next);
    await target.save();
    await tellOfStaff(target);
    return sendSuccess(res, 'Staff account updated', { staff: view(target) });
};

export const resetStaffPassword = async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return sendError(res, 'Invalid staff id', null, 400);
    const password = String(req.body?.password || '');
    const problem = passwordProblem(password);
    if (problem) return sendError(res, problem, null, 400);
    if (!(await savePassword({ _id: id }, password))) return sendError(res, 'Staff account not found', null, 404);
    return sendSuccess(res, 'Password changed');
};
