import { NOT_COLLECTED_REASONS, RETURN_REASONS, returnReasonCode, returnSettings } from '@oykloom/events';
import { pickupBy, staffActions, stockOpen, REVIEW_REASONS } from './returns.js';

const person = (d) => (d ? { name: d.name || null, phone: d.phone || null, vehicle_number: d.vehicle_number || null } : null);

/** A return as the shop or staff see it. The shop's code: only for the shop, once the item is on its way to it. */
export function returnRequestView(order, { staff = false } = {}) {
    const rr = order.return_request;
    if (!rr) return rr || null;
    const { pickup: p, log, review, ...rest } = rr;
    const how = p?.by || (order.status === 'return_requested' ? pickupBy(order) : 'seller');
    const hours = returnSettings().auto_approve_hours;
    const open = order.status === 'return_requested';
    return {
        ...rest,
        reason_code: returnReasonCode(rr),
        reason: RETURN_REASONS[rr.reason_code] || rr.reason,
        how,
        approves_itself_at: open && rr.reason_code && hours > 0 && how !== 'none' && rr.requested_at ? new Date(+new Date(rr.requested_at) + hours * 3600e3) : null,
        review: review ? { ...review, text: REVIEW_REASONS[review.reason] || review.reason } : null,
        pickup: p ? {
            by: p.by, attempt: p.attempt || null, stage: p.stage || null, at: p.at || null, next_try_at: p.stage === 'waiting' ? p.next_try_at : null,
            stopping: Boolean(p.cancelling), driver: person(p.driver),
            store_code: !staff && p.stage === 'collected' ? p.store_code || null : null,
            collected_at: p.collected_at || null, checks: p.checks || [], flagged: Boolean(p.flagged), photos: p.photos || [],
            tries: (p.tries || []).map((t) => ({ attempt: t.attempt, reason: t.reason, text: NOT_COLLECTED_REASONS[t.reason] || t.reason, note: t.note, at: t.at, driver: person(t.driver), checks: t.checks || [], photos: t.photos || [] })),
        } : null,
        ...(staff ? { log: log || [] } : {}),
        actions: staff ? staffActions(order) : { approve: open, reject: open, receive: order.status === 'return_in_process' && how === 'seller', restock: stockOpen(order) },
    };
}
