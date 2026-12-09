import mongoose from 'mongoose';
import { createLease, sleep, DELIVERY_TYPES } from '@oykloom/events';
import Order from '../../models/orders/order.js';
import { changeOrderStatus } from '../../events/orderEvents.js';
import { PRE_DISPATCH } from './orderRules.js';

/**
 * Cancels same-day orders the seller has not shipped by auto_cancel_at
 * (24 hours by default). changeOrderStatus records the auto-cancellation
 * charge (1.3% + GST), tells the buyer and withdraws any driver job.
 * Returns how many orders it cancelled.
 */
export async function cancelOverdueOrders({ now = new Date(), limit = 200 } = {}) {
    const due = await Order.find({
        delivery_type: { $ne: DELIVERY_TYPES.STANDARD },
        status: { $in: PRE_DISPATCH },
        auto_cancel_at: { $ne: null, $lte: now },
    }).limit(limit);
    let cancelled = 0;
    for (const order of due) {
        const r = await changeOrderStatus(order, 'cancelled', { by: 'system', reason: 'Not shipped in time' });
        if (r.ok) cancelled += 1;
    }
    return cancelled;
}

/** Checks every SLA_CHECK_MS (default a minute); one instance at a time. SLA_SCHEDULE=off turns it off. */
export function startSlaScheduler({ logger = console } = {}) {
    if (String(process.env.SLA_SCHEDULE || 'on').toLowerCase() === 'off') return { stop() {} };
    const every = Number(process.env.SLA_CHECK_MS || 60 * 1000);
    let stopped = false;
    (async () => {
        const lease = createLease(mongoose.connection, 'seller-service:sla-run', { ttlMs: 5 * 60 * 1000 });
        while (!stopped) {
            await sleep(every);
            if (stopped || mongoose.connection.readyState !== 1) continue;
            try {
                if (!(await lease.acquire())) continue;
                const n = await cancelOverdueOrders();
                if (n) logger.log(`[sla] cancelled ${n} same-day order(s) not shipped in time`);
            } catch (err) {
                logger.warn(`[sla] check failed: ${err.message}`);
            } finally {
                await lease.release();
            }
        }
    })();
    return { stop() { stopped = true; } };
}
