// Staff view of all buyer accounts. Mounted at /v1/admin/buyers.
import mongoose from 'mongoose';
import { EVENTS } from '@oykloom/events';
import BuyerAccount from '../../../models/customers/buyerAccount.js';
import Order from '../../../models/orders/order.js';
import OrderCustomer from '../../../models/customers/customer.js';
import { bus } from '../../../events/bus.js';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';
import { DELETED } from '../../../events/customerEvents.js';

const BLOCKED = 'suspended';
const CLOSED = ['cancelled', 'rejected', 'failed', 'payment_failed'];
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SORTS = {
    newest: { created_at: -1, _id: -1 },
    last_login: { last_login_at: -1, _id: -1 },
    name: { name: 1, _id: 1 },
};

const view = (a, stats) => ({
    id: String(a._id),
    name: a.name || null,
    phone: a.phone || null,
    email: a.email || null,
    status: { [BLOCKED]: 'blocked', [DELETED]: 'deleted' }[a.account_status] || 'active',
    account_level: a.account_level || 'free',
    joined_at: a.created_at || null,
    last_login_at: a.last_login_at || null,
    blocked_reason: a.account_status === BLOCKED ? (a.staff_status?.reason || null) : null,
    status_changed_by: a.staff_status?.by_name || null,
    status_changed_at: a.staff_status?.at || null,
    orders: stats?.orders || 0,
    spent: Math.round(stats?.spent || 0),
    last_order_at: stats?.last_order_at || null,
});

async function orderStats(ids) {
    if (!ids.length) return new Map();
    const rows = await Order.aggregate([
        { $match: { customer_id: { $in: ids } } },
        {
            $group: {
                _id: '$customer_id',
                orders: { $sum: 1 },
                spent: { $sum: { $cond: [{ $in: ['$status', CLOSED] }, 0, { $ifNull: ['$final_amount', 0] }] } },
                last_order_at: { $max: '$createdAt' },
            },
        },
    ]);
    return new Map(rows.map((r) => [String(r._id), r]));
}

// GET /v1/admin/buyers?q=&status=active|blocked|deleted&sort=newest|last_login|name&page=&limit=
export const listBuyers = async (req, res) => {
    try {
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);
        const filter = {};
        if (req.query.status === 'blocked') filter.account_status = BLOCKED;
        if (req.query.status === 'deleted') filter.account_status = DELETED;
        if (req.query.status === 'active') filter.account_status = { $nin: [BLOCKED, DELETED] };
        const q = String(req.query.q || '').trim().slice(0, 60);
        if (q) {
            const rx = { $regex: escapeRegex(q), $options: 'i' };
            filter.$or = [{ name: rx }, { phone: rx }, { email: rx }];
            if (mongoose.isValidObjectId(q)) filter.$or.push({ _id: new mongoose.Types.ObjectId(q) });
        }
        const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000);
        const [total, accounts, all, blocked, deleted, newThisWeek] = await Promise.all([
            BuyerAccount.countDocuments(filter),
            BuyerAccount.find(filter).sort(SORTS[req.query.sort] || SORTS.newest).skip((page - 1) * limit).limit(limit).lean(),
            BuyerAccount.estimatedDocumentCount(),
            BuyerAccount.countDocuments({ account_status: BLOCKED }),
            BuyerAccount.countDocuments({ account_status: DELETED }),
            BuyerAccount.countDocuments({ created_at: { $gte: weekAgo } }),
        ]);
        const stats = await orderStats(accounts.map((a) => a._id));
        return sendSuccess(res, 'OK', {
            buyers: accounts.map((a) => view(a, stats.get(String(a._id)))),
            counts: { all, blocked, deleted, active: Math.max(0, all - blocked - deleted), new_this_week: newThisWeek },
            pagination: { total, page, limit, totalPages: Math.max(Math.ceil(total / limit), 1) },
        });
    } catch (error) {
        console.error('[admin] buyers list failed:', error.message);
        return sendError(res, 'Could not load buyers', null, 500);
    }
};

// GET /v1/admin/buyers/:id — account, order totals, recent orders, last address used
export const getBuyer = async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return sendError(res, 'Invalid buyer id', null, 400);
    try {
        const customerId = new mongoose.Types.ObjectId(id);
        const [account, stats, orders] = await Promise.all([
            BuyerAccount.findById(customerId).lean(),
            orderStats([customerId]),
            Order.find({ customer_id: customerId }).sort({ createdAt: -1 }).limit(15)
                .select('order_number status final_amount total_amount delivery_type createdAt orderCustomer').lean(),
        ]);
        if (!account && !orders.length) return sendError(res, 'Buyer not found', null, 404);
        const lastSnap = orders[0]?.orderCustomer
            ? await OrderCustomer.findById(orders[0].orderCustomer).select('name phone address pincode latitude longitude').lean()
            : null;
        const base = account || { _id: customerId, name: lastSnap?.name, phone: lastSnap?.phone };
        return sendSuccess(res, 'OK', {
            buyer: {
                ...view(base, stats.get(id)),
                last_address: lastSnap && account?.account_status !== DELETED ? { address: lastSnap.address, pincode: lastSnap.pincode, latitude: lastSnap.latitude, longitude: lastSnap.longitude } : null,
                recent_orders: orders.map((o) => ({
                    order_number: o.order_number, status: o.status, amount: o.final_amount ?? o.total_amount ?? 0,
                    delivery_type: o.delivery_type || 'same_day', created_at: o.createdAt,
                })),
            },
        });
    } catch (error) {
        console.error('[admin] buyer detail failed:', error.message);
        return sendError(res, 'Could not load the buyer', null, 500);
    }
};

async function setStatus(req, res, status) {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return sendError(res, 'Invalid buyer id', null, 400);
    const reason = String(req.body?.reason || '').trim().slice(0, 300) || null;
    if (status === BLOCKED && !reason) return sendError(res, 'Give a reason for blocking', null, 400);

    const customerId = new mongoose.Types.ObjectId(id);
    const account = await BuyerAccount.findById(customerId, { account_status: 1 }).lean();
    if (!account && !await Order.exists({ customer_id: customerId })) return sendError(res, 'Buyer not found', null, 404);
    if (account?.account_status === DELETED) return sendError(res, 'The buyer deleted this account.', null, 409);

    const at = new Date();
    await BuyerAccount.updateOne(
        { _id: customerId },
        { $set: { account_status: status, staff_status: { status, reason, by: req.admin._id, by_name: req.admin.name, at } } },
        { upsert: true },
    );
    // buyer-service owns the account: it applies the block (login and every request refuse it)
    await bus.publish(EVENTS.CUSTOMER_STATUS_SET, id, {
        customer_id: id, account_status: status, reason, by: String(req.admin._id), set_at: at.toISOString(),
    });
    return sendSuccess(res, status === BLOCKED ? 'Buyer blocked' : 'Buyer unblocked', { id, status: status === BLOCKED ? 'blocked' : 'active' });
}

// POST /v1/admin/buyers/:id/block { reason }
export const blockBuyer = (req, res) => setStatus(req, res, BLOCKED);
// POST /v1/admin/buyers/:id/unblock
export const unblockBuyer = (req, res) => setStatus(req, res, 'good');
