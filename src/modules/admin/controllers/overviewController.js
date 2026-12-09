// GET /v1/admin/overview — the numbers on the admin home page (seller DB only;
// drivers come from delivery-service's own admin endpoints).
import User from '../../../models/users/user.js';
import Product from '../../../models/products/product.js';
import Order from '../../../models/orders/order.js';
import BuyerAccount from '../../../models/customers/buyerAccount.js';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';

const CLOSED = ['cancelled', 'rejected', 'failed', 'payment_failed'];
const DONE = ['delivered', 'returned', ...CLOSED];
const DAY = 24 * 3600 * 1000;
// "Today" in India (IST), not the server's UTC day.
const startOfIstDay = () => {
    const offset = 330 * 60 * 1000;
    return new Date(Math.floor((Date.now() + offset) / DAY) * DAY - offset);
};

export const getOverview = async (req, res) => {
    try {
        const today = startOfIstDay();
        const weekAgo = new Date(Date.now() - 7 * DAY);
        const [sellerRows, productRows, buyers, newBuyers, blockedBuyers, orderRows, openOrders] = await Promise.all([
            User.aggregate([{ $match: { deleted_at: null } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
            Product.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
            BuyerAccount.estimatedDocumentCount(),
            BuyerAccount.countDocuments({ created_at: { $gte: weekAgo } }),
            BuyerAccount.countDocuments({ account_status: 'suspended' }),
            Order.aggregate([
                { $match: { createdAt: { $gte: weekAgo } } },
                {
                    $group: {
                        _id: null,
                        week: { $sum: 1 },
                        today: { $sum: { $cond: [{ $gte: ['$createdAt', today] }, 1, 0] } },
                        revenue_week: { $sum: { $cond: [{ $in: ['$status', CLOSED] }, 0, { $ifNull: ['$final_amount', 0] }] } },
                        revenue_today: {
                            $sum: { $cond: [{ $and: [{ $gte: ['$createdAt', today] }, { $not: [{ $in: ['$status', CLOSED] }] }] }, { $ifNull: ['$final_amount', 0] }, 0] },
                        },
                        standard_week: { $sum: { $cond: [{ $eq: ['$delivery_type', 'standard'] }, 1, 0] } },
                    },
                },
            ]),
            Order.countDocuments({ status: { $nin: DONE } }),
        ]);
        const by = (rows) => Object.fromEntries(rows.map((r) => [r._id || 'unknown', r.n]));
        const sellers = by(sellerRows);
        const products = by(productRows);
        const o = orderRows[0] || {};
        return sendSuccess(res, 'OK', {
            sellers: {
                total: Object.values(sellers).reduce((a, b) => a + b, 0),
                active: sellers.active || 0,
                waiting: (sellers.pending || 0) + (sellers['in-review'] || 0),
                suspended: (sellers.suspended || 0) + (sellers.banned || 0),
            },
            buyers: { total: buyers, new_this_week: newBuyers, blocked: blockedBuyers },
            products: {
                total: Object.values(products).reduce((a, b) => a + b, 0),
                live: products.published || 0,
                in_review: products['in-review'] || 0,
            },
            orders: {
                today: o.today || 0,
                week: o.week || 0,
                open: openOrders,
                revenue_today: Math.round(o.revenue_today || 0),
                revenue_week: Math.round(o.revenue_week || 0),
                same_day_week: (o.week || 0) - (o.standard_week || 0),
                standard_week: o.standard_week || 0,
            },
        });
    } catch (error) {
        console.error('[admin] overview failed:', error.message);
        return sendError(res, 'Could not load the overview', null, 500);
    }
};
