import mongoose from 'mongoose';
import { createLease, sleep, DELIVERY_TYPES } from '@oykloom/events';
import Order from '../../models/orders/order.js';
import { changeOrderStatus } from '../../events/orderEvents.js';
import { NOT_ACCEPTED, PRE_DISPATCH } from './orderRules.js';
import { runReturns } from './returns.js';
import { runShopNotices } from '../shopNotices.js';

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

/**
 * Shared-item orders the shop has not accepted by routing.accept_by
 * (5 minutes by default) are rejected without a fee; buyer-service then
 * moves them to the next shop. Returns how many it rejected.
 */
export async function rejectUnacceptedShared({ now = new Date(), limit = 200 } = {}) {
    const due = await Order.find({
        'routing.shared': true,
        'routing.accept_by': { $ne: null, $lte: now },
        status: { $in: NOT_ACCEPTED },
    }).limit(limit);
    let rejected = 0;
    for (const order of due) {
        const r = await changeOrderStatus(order, 'rejected', { by: 'system', reason: 'Not accepted in time' });
        if (r.ok) rejected += 1;
    }
    return rejected;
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
                const m = await rejectUnacceptedShared();
                if (m) logger.log(`[sla] ${m} shared order(s) not accepted in time, moving to the next shop`);
                const r = await runReturns();
                if (r.approved || r.asked) logger.log(`[returns] ${r.approved} approved without an answer, ${r.asked} driver(s) asked`);
                const s = await runShopNotices();
                if (s) logger.log(`[notices] ${s} reminder(s) to shops`);
            } catch (err) {
                logger.warn(`[sla] check failed: ${err.message}`);
            } finally {
                await lease.release();
            }
        }
    })();
    return { stop() { stopped = true; } };
}
