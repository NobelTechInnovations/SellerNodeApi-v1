import mongoose from 'mongoose';
import Order from '../../../models/orders/order.js';
import User from '../../../models/users/user.js';
import SellerBusinessDetails from '../../../models/users/sellerBusinessDetails.js';
import '../../../models/customers/customer.js'; // populate('orderCustomer')
import { returnRequestView } from '../../../services/orders/returnView.js';
import { approveReturn, refundWithoutPickup, rejectReturn, receiveReturn, sendDriver, stopDriver } from '../../../services/orders/returns.js';

// Admin ▸ Returns (23 Dec 2026): every return, those that wait for a decision first.
const OPEN = ['return_requested', 'return_in_process'];
const TABS = {
    decide: { status: { $in: OPEN }, 'return_request.review': { $type: 'object' } },
    requested: { status: 'return_requested' },
    pickup: { status: 'return_in_process' },
    done: { status: { $in: ['returned', 'refunded', 'return_rejected'] }, return_request: { $type: 'object' } },
};
const ALL = { $or: [{ status: { $in: OPEN } }, TABS.done] };
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** GET /v1/admin/returns?tab=decide|requested|pickup|done&q=&page= */
export const listReturns = async (req, res) => {
    try {
        const { tab, q } = req.query;
        const limit = 25;
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const filter = { ...(Object.hasOwn(TABS, tab || '') ? TABS[tab] : ALL) };
        if (q && String(q).trim()) filter.order_number = { $regex: escapeRegex(String(q).trim().slice(0, 60)), $options: 'i' };
        const [orders, total, ...counts] = await Promise.all([
            Order.aggregate([
                { $match: filter },
                { $addFields: { _first: { $cond: [{ $and: [{ $in: ['$status', OPEN] }, { $gt: ['$return_request.review', null] }] }, 0, { $cond: [{ $in: ['$status', OPEN] }, 1, 2] }] } } },
                { $sort: { _first: 1, 'return_request.requested_at': -1, _id: -1 } }, { $skip: (page - 1) * limit }, { $limit: limit },
            ]),
            Order.countDocuments(filter),
            ...Object.values(TABS).map((t) => Order.countDocuments(t)),
        ]);
        await Order.populate(orders, { path: 'orderCustomer', select: 'name phone pincode' });
        const ids = [...new Set(orders.map((o) => o.seller_id).filter(Boolean).map(String))];
        const [sellers, shops] = await Promise.all([User.find({ _id: { $in: ids } }).select('name phone').lean(), SellerBusinessDetails.find({ seller_id: { $in: ids } }).select('seller_id business_name').lean()]);
        const phone = new Map(sellers.map((u) => [String(u._id), u]));
        const shop = new Map(shops.map((b) => [String(b.seller_id), b.business_name]));
        return res.json({
            success: true,
            data: {
                rows: orders.map((o) => ({
                    _id: o._id, order_number: o.order_number, status: o.status, delivery_type: o.delivery_type || 'same_day',
                    seller: o.seller_id ? { id: String(o.seller_id), name: shop.get(String(o.seller_id)) || phone.get(String(o.seller_id))?.name || null, phone: phone.get(String(o.seller_id))?.phone || null } : null,
                    customer: o.orderCustomer ? { name: o.orderCustomer.name, phone: o.orderCustomer.phone, pincode: o.orderCustomer.pincode } : null,
                    return_request: returnRequestView(o, { staff: true }),
                })),
                counts: Object.fromEntries(Object.keys(TABS).map((k, i) => [k, counts[i]])),
                page, pages: Math.max(1, Math.ceil(total / limit)), total,
            },
        });
    } catch (error) {
        console.error('[admin] returns:', error.message);
        return res.status(500).json({ success: false, message: 'Could not load the returns.' });
    }
};

const ACTIONS = {
    approve: { run: approveReturn, say: 'Approved.' },
    reject: { run: rejectReturn, say: 'Rejected. The buyer sees the reason.', reason: true },
    'send-driver': { run: sendDriver, say: 'A driver is asked now.' },
    'stop-driver': { run: stopDriver, say: 'The driver is called off. It counts as soon as their phone has it.' },
    refund: { run: refundWithoutPickup, say: 'Refund started. The buyer keeps the item.', reason: true },
    received: { run: receiveReturn, say: 'Marked as received. The refund starts.' },
};

/** POST /v1/admin/returns/:orderId/:action { reason? } */
export const actOnReturn = async (req, res) => {
    const { orderId, action } = req.params;
    const a = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
    const reason = String(req.body?.reason || '').trim().slice(0, 300) || null;
    if (!a) return res.status(400).json({ success: false, message: `Choose one of: ${Object.keys(ACTIONS).join(', ')}` });
    if (a.reason && !reason) return res.status(400).json({ success: false, message: 'Write the reason.' });
    try {
        const order = mongoose.isValidObjectId(orderId) ? await Order.findById(orderId) : null;
        if (!order?.return_request) return res.status(404).json({ success: false, message: 'Return not found' });
        const r = await a.run(order, { by: 'staff', reason, note: reason });
        if (!r.ok) return res.status(r.status || 409).json({ success: false, message: `${r.error}.` });
        const fresh = await Order.findById(order._id).lean();
        return res.json({ success: true, message: a.say, data: { status: fresh.status, return_request: returnRequestView(fresh, { staff: true }) } });
    } catch (error) {
        console.error('[admin] return action:', error.message);
        return res.status(500).json({ success: false, message: 'Could not save it. Try again.' });
    }
};
