// Admin ▸ Complaints: the staff queue behind the Grievance page's promise
// (acknowledge within 24 hours, decide within 15 days). Mounted at /v1/admin/complaints.
import { EVENTS, COMPLAINT_CATEGORIES, COMPLAINT_STATUSES, COMPLAINT_OUTCOMES, canMoveComplaint, complaintOverdue } from '@oykloom/events';
import Complaint from '../../../models/support/complaint.js';
import { bus } from '../../../events/bus.js';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const view = (c, now = new Date()) => ({
    reference: c.reference,
    status: c.status,
    category: c.category,
    category_label: COMPLAINT_CATEGORIES[c.category] || c.category,
    subject: c.subject,
    details: c.details,
    order_number: c.order_number || null,
    seller_id: c.seller_id ? String(c.seller_id) : null,
    buyer: { id: c.customer_id || null, name: c.customer_name || null, phone: c.customer_phone || null, email: c.customer_email || null },
    filed_at: c.filed_at || c.createdAt,
    ack_due: c.ack_due,
    resolve_due: c.resolve_due,
    acknowledged_at: c.acknowledged_at || null,
    resolved_at: c.resolved_at || null,
    resolution: c.resolution || null,
    outcome: c.outcome || null, // upheld | rejected, once decided
    assigned_to: c.assigned_to?.name ? c.assigned_to : null,
    notes: c.notes || [],
    ...complaintOverdue(c, now),
});

// GET /v1/admin/complaints?status=open|acknowledged|in_progress|resolved|closed|active&overdue=1&q=&page=&limit=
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
        const q = String(req.query.q || '').trim().slice(0, 60);
        if (q) {
            const rx = new RegExp(escapeRegex(q), 'i');
            filter.$and = [{ $or: [{ reference: rx }, { order_number: rx }, { customer_phone: rx }, { customer_name: rx }, { subject: rx }] }];
        }
        const [rows, total, counts] = await Promise.all([
            Complaint.find(filter, { notes: 0 }).sort({ resolve_due: 1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
            Complaint.countDocuments(filter),
            Promise.all([
                Complaint.countDocuments({ status: { $in: ['open', 'acknowledged', 'in_progress'] } }),
                Complaint.countDocuments({ status: 'open', ack_due: { $lt: now } }),
                Complaint.countDocuments({ status: { $in: ['open', 'acknowledged', 'in_progress'] }, resolve_due: { $lt: now } }),
            ]),
        ]);
        return sendSuccess(res, 'OK', {
            complaints: rows.map((c) => view(c, now)),
            summary: { active: counts[0], ack_overdue: counts[1], resolve_overdue: counts[2] },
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
    return sendSuccess(res, 'OK', { complaint: view(c) });
};

/**
 * POST /v1/admin/complaints/:reference/update
 * { status?, outcome?: 'upheld'|'rejected', message?, internal?: bool, resolution?, assign_to_me?: bool }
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
        if (!status && !message && !resolution && !b.assign_to_me) return sendError(res, 'Nothing to update', null, 400);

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
        if (b.assign_to_me) set.assigned_to = { id: String(req.admin._id), name: req.admin.name || null };
        const update = { $set: set };
        if (message) update.$push = { notes: { from: 'staff', text: message, internal, by: String(req.admin._id), by_name: req.admin.name || null, at } };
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
        return sendSuccess(res, 'Complaint updated', { complaint: view(done) });
    } catch (error) {
        console.error('[admin] complaint update failed:', error.message);
        return sendError(res, 'Could not update the complaint', null, 500);
    }
};
