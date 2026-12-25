import { createCache } from '@oykloom/events/fast';
import Order from '../../models/orders/order.js';

/**
 * All orders counted by delivery type and by status, for the tabs of Admin's order page. Counted once in 15 seconds,
 * however many of the staff look; a change made here (changeOrderStatus) shows at once.
 */
const cache = createCache({ prefix: 'seller' });
const TAG = 'order-counts';

export const orderCounts = () => cache.wrap(TAG, { ttlSec: 15, tag: TAG }, async () => {
    const rows = await Order.aggregate([{ $group: { _id: { type: { $ifNull: ['$delivery_type', 'same_day'] }, status: '$status' }, n: { $sum: 1 } } }]);
    const by = (key) => rows.reduce((m, r) => { m[r._id[key]] = (m[r._id[key]] || 0) + r.n; return m; }, {});
    return { byType: by('type'), byStatus: by('status') };
});

export const dropOrderCounts = () => cache.drop(TAG);
