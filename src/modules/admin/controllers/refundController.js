// Admin ▸ Refunds: cash-on-delivery refunds staff pay by UPI, and online ones PayU refused.
// buyer-service owns the refunds and sends the online ones by itself. Mounted at /v1/admin/refunds.
import mongoose from 'mongoose';
import { EVENTS, round2 } from '@oykloom/events';
import Refund from '../../../models/orders/refund.js';
import { bus } from '../../../events/bus.js';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const OPEN = { status: { $in: ['initiated', 'processing', 'failed'] } };
// What staff must do something about (the last: PayU has it, but gave no number to follow it by).
const PAY_BY_HAND = [{ gateway: 'manual', status: { $in: ['initiated', 'failed'] } }, { gateway: 'payu', status: 'failed' }, { gateway: 'payu', status: 'processing', request_id: null }];
const TODO = { decision: null, $or: PAY_BY_HAND };
const FILTERS = { todo: TODO, sending: { $and: [OPEN, { $nor: [TODO] }] }, done: { status: 'processed' }, all: {} };

const view = (r) => {
    const waiting = !r.decision;
    const manual = r.gateway === 'manual';
    const toBalance = r.gateway === 'balance'; // the part paid from the Oykloom balance: buyer-service puts it back at once
    const online = !manual && !toBalance;
    return {
        id: String(r._id),
        order_number: r.order_number,
        order_id: r.order_id,
        reason: r.reason,
        amount: r.amount,
        order_amount: r.order_amount,
        online,
        to_balance: toBalance,
        upi: r.method?.startsWith('upi:') ? r.method.slice(4) : null,
        status: r.status,
        buyer: { id: r.customer_id, name: r.customer_name },
        error: r.error,
        payu: online ? { token: r.token, request_id: r.request_id } : null,
        bank_ref: r.bank_ref || r.paid_reference || null,
        paid_by: r.paid_by,
        initiated_at: r.initiated_at,
        expected_by: r.expected_by,
        processed_at: r.processed_at,
        decision: r.decision,
        can_pay: waiting && !toBalance && (manual ? ['initiated', 'failed'].includes(r.status) : r.status === 'failed' || (r.status === 'processing' && !r.request_id)),
        can_retry: waiting && online && r.status === 'failed',
    };
};

// GET /v1/admin/refunds?status=todo|sending|done|all&q=<order number or buyer>&page=&limit=
export const listRefunds = async (req, res) => {
    try {
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);
        const filter = { $and: [FILTERS[req.query.status] || FILTERS.todo] };
        const q = String(req.query.q || '').trim().slice(0, 60);
        if (q) {
            const rx = new RegExp(escapeRegex(q), 'i');
            filter.$and.push({ $or: [{ order_number: rx }, { customer_name: rx }, { bank_ref: rx }] });
        }
        const [rows, total, sums] = await Promise.all([
            Refund.find(filter).sort(req.query.status === 'done' ? { processed_at: -1 } : { expected_by: 1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
            Refund.countDocuments(filter),
            Refund.aggregate([{ $match: TODO }, { $group: { _id: null, n: { $sum: 1 }, amount: { $sum: '$amount' }, late: { $sum: { $cond: [{ $lt: ['$expected_by', new Date()] }, 1, 0] } } } }]),
        ]);
        return sendSuccess(res, 'OK', {
            refunds: rows.map(view),
            summary: { todo_count: sums[0]?.n || 0, todo_amount: round2(sums[0]?.amount || 0), late: sums[0]?.late || 0 },
            pagination: { page, limit, total, pages: Math.ceil(total / limit) },
        });
    } catch (error) {
        console.error('[admin] refunds list failed:', error.message);
        return sendError(res, 'Could not load refunds', null, 500);
    }
};

/**
 * POST /v1/admin/refunds/:id/decide
 *   { action: 'paid', reference }  staff sent the money themselves; reference = the bank's UTR
 *   { action: 'retry' }            send a failed online refund to PayU again
 */
export const decideRefund = async (req, res) => {
    try {
        const r = mongoose.isValidObjectId(req.params.id) ? await Refund.findById(req.params.id).lean() : null;
        if (!r) return sendError(res, 'Refund not found', null, 404);
        const action = req.body?.action;
        const can = view(r);
        if (!['paid', 'retry'].includes(action)) return sendError(res, 'Choose paid or retry', null, 400);
        const reference = action === 'paid' ? String(req.body.reference || '').replace(/\s+/g, '').toUpperCase() : null;
        if (action === 'paid' && !/^[A-Z0-9]{6,30}$/.test(reference)) return sendError(res, 'Enter the bank reference (UTR) of the transfer', null, 400);
        if (r.decision) return sendError(res, `${r.decision.by_name || 'Someone'} just did this one. Refresh the list.`, null, 409);
        if (action === 'paid' && !can.can_pay) return sendError(res, 'This refund is already paid or on its way', null, 409);
        if (action === 'retry' && !can.can_retry) return sendError(res, 'Only an online refund that failed can be sent again', null, 409);

        const at = new Date();
        let claimed;
        try {
            claimed = await Refund.updateOne(
                { _id: r._id, status: r.status, at: r.at, decision: null },
                { $set: { decision: { action, by: String(req.admin._id), by_name: req.admin.name || null, at }, ...(reference ? { paid_reference: reference } : {}) } },
            );
        } catch (err) {
            if (err?.code !== 11000) throw err;
            const other = await Refund.findOne({ paid_reference: reference }, { order_number: 1 }).lean();
            return sendError(res, `That bank reference already paid the refund of order ${other?.order_number || ''}`.trim(), null, 409);
        }
        if (claimed.modifiedCount !== 1) return sendError(res, 'This refund just changed. Refresh the list.', null, 409);
        try {
            await bus.publish(EVENTS.REFUND_DECIDED, r.order_number, {
                order_number: r.order_number, key: r.key, action, reference, by: String(req.admin._id), by_name: req.admin.name || null, at: at.toISOString(),
            });
        } catch (err) {
            await Refund.updateOne({ _id: r._id, 'decision.at': at }, { $set: { decision: null } });
            throw err;
        }
        return sendSuccess(res, action === 'paid' ? 'Refund marked paid' : 'Sent to PayU again', { id: String(r._id) });
    } catch (error) {
        console.error('[admin] refund decision failed:', error.message);
        return sendError(res, 'Could not save it', null, 500);
    }
};
