// Admin ▸ Complaints: the staff queue behind the Grievance page's promise
// (acknowledge within 24 hours, decide within 15 days). Mounted at /v1/admin/complaints.
import mongoose from 'mongoose';
import { EVENTS, COMPLAINT_CATEGORIES, COMPLAINT_STATUSES, COMPLAINT_OUTCOMES, CAFE_ORDER_PREFIX, canMoveComplaint, complaintOverdue } from '@oykloom/events';
import { can } from '@oykloom/events/permissions';
import { escapeRegex } from '@oykloom/events/guard';
import Admin from '../../../models/admin/Admin.js';
import Complaint from '../../../models/support/complaint.js';
import { giveBack, ticketMoney, TICKET_REFUND_REASONS } from '../../../services/support/ticketRefunds.js';
import { bus } from '../../../events/bus.js';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';

const STATUS_TEXT = { open: 'New', acknowledged: 'Acknowledged', in_progress: 'In progress', resolved: 'Resolved', closed: 'Closed' };

const view = (c, now = new Date()) => ({
    reference: c.reference,
    status: c.status,
    category: c.category,
    category_label: COMPLAINT_CATEGORIES[c.category] || c.category,
    subject: c.subject,
    details: c.details,
    order_number: c.order_number || null,
    order: c.order || null, // as it was when the ticket was opened
    photos: c.photos || [],
    seller_id: c.seller_id ? String(c.seller_id) : null,
    buyer: { id: c.customer_id || null, name: c.customer_name || null, phone: c.customer_phone || null, email: c.customer_email || null },
    filed_at: c.filed_at || c.createdAt,
    ack_due: c.ack_due,
    resolve_due: c.resolve_due,
    acknowledged_at: c.acknowledged_at || null,
    resolved_at: c.resolved_at || null,
    resolution: c.resolution || null,
    outcome: c.outcome || null, // upheld | rejected, once decided
    assigned_to: c.assigned_to?.id ? c.assigned_to : null,
    waiting: c.notes?.length ? c.notes.filter((n) => !n.internal).at(-1)?.from === 'buyer' && !['resolved', 'closed'].includes(c.status) : false, // the buyer wrote last
    notes: c.notes || [],
    history: c.history || [],
    asked: c.asked || [],
    ...complaintOverdue(c, now),
});

// GET /v1/admin/complaints?status=open|acknowledged|in_progress|resolved|closed|active&overdue=1&agent=me|none|<id>&about=shop|cafe|other&q=&page=&limit=
export const listComplaints = async (req, res) => {
    try {
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);
        const now = new Date();
        const filter = {};
        const st = String(req.query.status || 'active');
        if (st === 'active') filter.status = { $in: ['open', 'acknowledged', 'in_progress'] };
        else if (COMPLAINT_STATUSES.includes(st)) filter.status = st;
        if (req.query.overdue === '1') {
            filter.$or = [
                { status: 'open', ack_due: { $lt: now } },
                { status: { $in: ['open', 'acknowledged', 'in_progress'] }, resolve_due: { $lt: now } },
            ];
        }
        const agent = String(req.query.agent || '');
        if (agent === 'none') filter['assigned_to.id'] = null;
        else if (agent === 'me') filter['assigned_to.id'] = String(req.admin._id);
        else if (mongoose.isValidObjectId(agent)) filter['assigned_to.id'] = agent;
        const cafe = new RegExp(`^${CAFE_ORDER_PREFIX}`);
        if (req.query.about === 'cafe') filter.order_number = cafe;
        else if (req.query.about === 'shop') filter.order_number = { $nin: [null, ''], $not: cafe };
        else if (req.query.about === 'other') filter.order_number = null;
        const q = String(req.query.q || '').trim().slice(0, 60);
        if (q) {
            const rx = new RegExp(escapeRegex(q), 'i');
            filter.$and = [{ $or: [{ reference: rx }, { order_number: rx }, { customer_phone: rx }, { customer_name: rx }, { subject: rx }] }];
        }
        const [rows, total, counts] = await Promise.all([
            Complaint.find(filter, { history: 0, asked: 0 }).sort({ resolve_due: 1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
            Complaint.countDocuments(filter),
            Promise.all([
                Complaint.countDocuments({ status: { $in: ['open', 'acknowledged', 'in_progress'] } }),
                Complaint.countDocuments({ status: 'open', ack_due: { $lt: now } }),
                Complaint.countDocuments({ status: { $in: ['open', 'acknowledged', 'in_progress'] }, resolve_due: { $lt: now } }),
                Complaint.countDocuments({ status: { $in: ['open', 'acknowledged', 'in_progress'] }, 'assigned_to.id': null }),
                Complaint.countDocuments({ status: { $in: ['open', 'acknowledged', 'in_progress'] }, 'assigned_to.id': String(req.admin._id) }),
            ]),
        ]);
        return sendSuccess(res, 'OK', {
            complaints: rows.map((c) => { const { notes, ...row } = view(c, now); return row; }), // eslint-disable-line no-unused-vars
            summary: { active: counts[0], ack_overdue: counts[1], resolve_overdue: counts[2], unassigned: counts[3], mine: counts[4] },
            pagination: { page, limit, total, pages: Math.ceil(total / limit) },
        });
    } catch (error) {
        console.error('[admin] complaints list failed:', error.message);
        return sendError(res, 'Could not load complaints', null, 500);
    }
};

// GET /v1/admin/complaints/:reference
export const getComplaint = async (req, res) => {
    const c = await Complaint.findOne({ reference: String(req.params.reference || '').toUpperCase() }).lean().catch(() => null);
    if (!c) return sendError(res, 'Complaint not found', null, 404);
    return sendSuccess(res, 'OK', { complaint: view(c), money: await ticketMoney(c), reasons: TICKET_REFUND_REASONS });
};

/** Colleagues who may work on tickets. */
export const listAgents = async (req, res) => {
    const staff = await Admin.find({ active: { $ne: false } }, 'name role').sort({ name: 1 }).lean();
    return sendSuccess(res, 'OK', { agents: staff.filter((a) => can(a.role, 'work')).map((a) => ({ id: String(a._id), name: a.name })), me: String(req.admin._id) });
};

// POST /v1/admin/complaints/:reference/refund { amount, reason, note?, seller_pays?, upi? }
export const refundComplaint = async (req, res) => {
    try {
        const c = await Complaint.findOne({ reference: String(req.params.reference || '').toUpperCase() }).lean();
        if (!c) return sendError(res, 'Complaint not found', null, 404);
        const saved = await giveBack(c, req.body || {}, { id: String(req.admin._id), name: req.admin.name || 'Staff' });
        return sendSuccess(res, 'Asked for. It shows here in a moment.', { complaint: view(saved), money: await ticketMoney(saved), reasons: TICKET_REFUND_REASONS });
    } catch (error) {
        if (error.status) return sendError(res, error.message, null, error.status);
        console.error('[admin] ticket refund failed:', error.message);
        return sendError(res, 'Could not give the money back', null, 500);
    }
};

/**
 * POST /v1/admin/complaints/:reference/update
 * { status?, outcome?: 'upheld'|'rejected', message?, internal?: bool, resolution?, assign_to_me?: bool, assign_to?: staff id | null }
 * A message not marked internal goes to the buyer. Deciding (resolved/closed) needs a
 * resolution: the decision, or for outcome "rejected" the reason the buyer sees.
 */
export const updateComplaint = async (req, res) => {
    try {
        const c = await Complaint.findOne({ reference: String(req.params.reference || '').toUpperCase() }).lean();
        if (!c) return sendError(res, 'Complaint not found', null, 404);
        const b = req.body || {};
        const status = b.status ? String(b.status) : null;
        const message = String(b.message || '').trim().slice(0, 4000);
        const internal = Boolean(b.internal);
        const resolution = String(b.resolution || '').trim().slice(0, 1000);
        const outcome = b.outcome == null || b.outcome === '' ? null : String(b.outcome);
        if (outcome && !COMPLAINT_OUTCOMES[outcome]) return sendError(res, 'Outcome is upheld or rejected', null, 400);
        if (status && !COMPLAINT_STATUSES.includes(status)) return sendError(res, 'Unknown status', null, 400);
        if (status && !canMoveComplaint(c.status, status)) return sendError(res, `A ${c.status.replace('_', ' ')} complaint can't go back to ${status.replace('_', ' ')}`, null, 409);
        const deciding = status === 'resolved' || status === 'closed';
        if (outcome && !deciding && !['resolved', 'closed'].includes(c.status)) return sendError(res, 'Choose upheld or rejected when you resolve it', null, 400);
        if (deciding && !resolution && !c.resolution) return sendError(res, outcome === 'rejected' ? 'Write the reason the buyer will see' : 'Write the decision (resolution) the buyer will see', null, 400);
        let agent; // undefined: stays as it is; null: nobody
        if (b.assign_to_me) agent = { id: String(req.admin._id), name: req.admin.name || null };
        else if (b.assign_to === null || b.assign_to === '') agent = null;
        else if (b.assign_to) {
            const a = mongoose.isValidObjectId(b.assign_to) ? await Admin.findOne({ _id: b.assign_to, active: { $ne: false } }, 'name role').lean() : null;
            if (!a || !can(a.role, 'work')) return sendError(res, 'This colleague can’t work on tickets', null, 400);
            agent = { id: String(a._id), name: a.name };
        }
        if (agent !== undefined && (agent?.id || null) === (c.assigned_to?.id || null)) agent = undefined;
        if (!status && !message && !resolution && agent === undefined) return sendError(res, 'Nothing to update', null, 400);

        const at = new Date();
        const set = {};
        if (status && status !== c.status) {
            set.status = status;
            if (!c.acknowledged_at && status !== 'open') set.acknowledged_at = at;
            if ((status === 'resolved' || status === 'closed') && !c.resolved_at) set.resolved_at = at;
        }
        if (resolution) set.resolution = resolution;
        if (outcome) set.outcome = outcome;
        else if (deciding && !c.outcome) set.outcome = 'upheld';
        const said = [
            set.status && `Moved it to “${STATUS_TEXT[set.status]}”${set.outcome === 'rejected' ? ': not upheld' : ''}`,
            agent !== undefined && (agent ? `Gave it to ${agent.name}` : 'Took it back from everybody'),
            resolution && resolution !== c.resolution && `Decision: ${resolution}`,
        ].filter(Boolean).map((text) => ({ at, by_name: req.admin.name || 'Staff', text }));
        if (agent) set.assigned_to = agent;
        const update = { ...(Object.keys(set).length ? { $set: set } : {}), ...(agent === null ? { $unset: { assigned_to: 1 } } : {}), $push: {} };
        if (said.length) update.$push.history = { $each: said };
        if (message) update.$push = { ...update.$push, notes: { from: 'staff', text: message, internal, by: String(req.admin._id), by_name: req.admin.name || null, at } };
        if (!Object.keys(update.$push).length) delete update.$push;
        const done = await Complaint.findOneAndUpdate({ _id: c._id, status: c.status }, update, { new: true }).lean();
        if (!done) return sendError(res, 'The complaint just changed. Refresh and try again.', null, 409);

        // The buyer sees status changes, the decision and non-internal messages.
        if (set.status || set.resolution || set.outcome || (message && !internal)) {
            await bus.publish(EVENTS.COMPLAINT_UPDATED, c.reference, {
                reference: c.reference,
                customer_id: c.customer_id || null, // notification-service tells this buyer
                status: done.status,
                outcome: done.outcome || null,
                message: message && !internal ? message : null,
                resolution: set.resolution || null,
                at: at.toISOString(),
            });
        }
        return sendSuccess(res, 'Complaint updated', { complaint: view(done), money: await ticketMoney(done), reasons: TICKET_REFUND_REASONS });
    } catch (error) {
        console.error('[admin] complaint update failed:', error.message);
        return sendError(res, 'Could not update the complaint', null, 500);
    }
};
