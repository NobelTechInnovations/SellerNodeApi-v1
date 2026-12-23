import {
    EVENTS, NOT_COLLECTED_REASONS, RETRY_REASONS, RETURN_REASONS, needsPickup, pickupFrom, returnPlan, returnReasonCode, returnSettings, returnStageMoves,
} from '@oykloom/events';
import { bus } from '../../events/bus.js';
import Order from '../../models/orders/order.js';
import { changeOrderStatus, eventPayload, orderPlaces, putBack } from '../../events/orderEvents.js';

/**
 * Returns on the shop's side (owner, 23 Dec 2026). The rules are staff's: Admin ▸ Settings ▸ Returns.
 *
 *   buyer asks ─▶ return_requested ─ the shop, staff or time approves ─▶ return_in_process
 *     pickup.by driver  same-day: a driver checks and photographs the item at the buyer's door
 *                       (delivery-service, return.pickup_*); the shop's code ends it ─▶ returned
 *               seller  standard: the shop arranges it and marks it received ─▶ returned
 *               none    nothing to collect (an item was missing), or staff refund without it ─▶ returned
 *   returned ─▶ buyer-service refunds; the shop puts the item back on sale or not.
 *
 * return_request.pickup.stage: waiting (a driver is asked at next_try_at), asked, then what delivery-service
 * reports (returnStageMoves). return_request.review: a person has to decide (Admin ▸ Returns).
 */
const LIVE = ['asked', 'searching', 'assigned']; // a driver is looked for or on the way to the buyer
const WITH_DRIVER = ['collected', 'handed_over'];
export const REVIEW_REASONS = Object.freeze({ ...NOT_COLLECTED_REASONS, stopped: 'The driver was stopped', no_answer: 'The shop did not answer' });

const no = (error, status = 409) => ({ ok: false, status, error });
const at = (field) => `return_request.${field}`;
const under = (o, prefix) => Object.fromEntries(Object.entries(o).map(([k, v]) => [at(prefix ? `${prefix}.${k}` : k), v]));
const plain = (order) => (typeof order?.toObject === 'function' ? order.toObject() : order);
const line = (text, when = new Date()) => ({ [at('log')]: { at: when, text } });
const WHO = { seller: 'the shop', staff: 'Oykloom', system: 'Oykloom (no answer from the shop)', buyer: 'the buyer', driver: 'the driver' };

/** How the item gets back to the shop: driver | seller | none. */
export function pickupBy(order) {
    if (!needsPickup(returnReasonCode(order.return_request || {}))) return 'none';
    return (order.delivery_type || 'same_day') === 'same_day' && returnSettings().driver_pickup ? 'driver' : 'seller';
}

/** What the buyer's copy needs to know about the pickup, sent with the status. */
const pickupNews = (p) => ({ return_pickup: { by: p.by, attempt: p.attempt || null, next_try_at: p.next_try_at || null } });

const received = (order, { by, reason = null, pickup, set = {}, now = new Date(), log }) => changeOrderStatus(order, 'returned', {
    by, reason, set: { ...set, [at('received_at')]: now, [at('review')]: null }, push: line(log, now), event: pickupNews(pickup),
});

/** The shop, staff or the scheduler (no answer) accepts the return. */
export async function approveReturn(order, { by = 'seller', note = null, now = new Date() } = {}) {
    if (order.status !== 'return_requested') return no('There is no open return request on this order');
    const how = pickupBy(order);
    const set = under({ decision: 'approved', decided_at: now, decided_by: by, note, review: null });
    const log = `Approved by ${WHO[by]}`;
    if (how === 'none') return received(order, { by, reason: note, now, pickup: { by: how }, set: { ...set, [at('pickup')]: { by: how } }, log: `${log}: nothing to collect` });
    const pickup = how === 'driver' ? { by: how, attempt: 1, stage: 'waiting', at: now, next_try_at: new Date(pickupFrom(+now)), tries: [] } : { by: how };
    const r = await changeOrderStatus(order, 'return_in_process', { by, reason: note, set: { ...set, [at('pickup')]: pickup }, push: line(log, now), event: pickupNews(pickup) });
    if (!r.ok) return no(r.error);
    if (how === 'driver') await askDriver(order._id, now);
    return r;
}

/** Asks for a driver once it is time. Once per try, however often it is called. */
export async function askDriver(id, now = new Date()) {
    const order = await Order.findById(id).lean();
    const { pickup: p, ...rr } = order?.return_request || {};
    if (order?.status !== 'return_in_process' || p?.by !== 'driver' || p.stage !== 'waiting' || new Date(p.next_try_at) > now) return false;
    const { shop, buyer } = await orderPlaces(order);
    const code = returnReasonCode(rr);
    await bus.publish(EVENTS.RETURN_PICKUP_REQUESTED, order.order_number, eventPayload(order, {
        attempt: p.attempt, pickup: buyer, drop: shop,
        items: (rr.items || []).map(({ name, sku, qty, image, amount }) => ({ name, sku: sku || null, qty, image: image || null, amount })),
        reason_code: code, reason: rr.reason || RETURN_REASONS[code] || null, details: rr.details || null, buyer_photos: rr.photos || [], plan: returnPlan(code),
    }), { id: `return_pickup:${order.order_number}:${p.attempt}` });
    await Order.updateOne({ _id: id, [at('pickup.attempt')]: p.attempt, [at('pickup.stage')]: 'waiting' }, { $set: under({ stage: 'asked', at: now }, 'pickup') });
    return true;
}

/** Nobody is fetching it at this moment, so a person may decide. */
function idle(order) {
    const p = order.return_request?.pickup;
    if (order.status === 'return_requested') return null;
    if (order.status !== 'return_in_process') return no('This return is already closed');
    if (p?.by === 'driver' && WITH_DRIVER.includes(p.stage)) return no('A driver has the item: it is on its way to the shop');
    if (p?.by === 'driver' && LIVE.includes(p.stage)) return no('A driver is asked or on the way. Stop the driver first');
    return null;
}

/** What staff can do now (Admin ▸ Returns): the same rules as the steps below. */
export function staffActions(order) {
    const p = order.return_request?.pickup;
    const going = order.status === 'return_in_process';
    const free = !idle(order);
    return {
        approve: order.status === 'return_requested', reject: free, refund: free,
        received: going && p?.by !== 'driver',
        send_driver: going && free && (order.delivery_type || 'same_day') === 'same_day',
        stop_driver: going && p?.by === 'driver' && LIVE.includes(p.stage) && !p.cancelling,
    };
}

/** Not accepted: the shop before it is approved, staff also after a try that brought nothing. */
export async function rejectReturn(order, { by = 'seller', reason, now = new Date() } = {}) {
    if (by === 'seller' && order.status !== 'return_requested') return no('There is no open return request on this order');
    const busy = idle(order);
    if (busy) return busy;
    const r = await changeOrderStatus(order, 'return_rejected', { by, reason, set: under({ decision: 'rejected', decided_at: now, decided_by: by, note: reason, review: null }), push: line(`Not accepted by ${WHO[by]}: ${reason}`, now) });
    return r.ok ? r : no(r.error);
}

/** A return the shop arranged itself has arrived. */
export async function receiveReturn(order, { by = 'seller', now = new Date() } = {}) {
    if (order.status !== 'return_in_process') return no('There is no approved return on this order');
    const p = order.return_request?.pickup || { by: 'seller' };
    if (p.by === 'driver') return no('A driver brings it back. Give them your return code when you have the item');
    const r = await received(order, { by, now, pickup: p, log: `Received, says ${WHO[by]}` });
    return r.ok ? r : no(r.error);
}

/** Staff: another driver, now. */
export async function sendDriver(order, { by = 'staff', now = new Date() } = {}) {
    const p = order.return_request?.pickup;
    if (order.status !== 'return_in_process') return no('Approve the return first');
    const busy = idle(order);
    if (busy) return busy;
    if ((order.delivery_type || 'same_day') !== 'same_day') return no('A standard order: the shop arranges the pickup');
    const first = p?.by !== 'driver';
    const fresh = { by: 'driver', attempt: first ? 1 : p.attempt + (p.stage === 'waiting' ? 0 : 1), stage: 'waiting', at: now, next_try_at: now, tries: first ? [] : p.tries || [] };
    const r = await Order.updateOne({ _id: order._id, status: 'return_in_process', [at('pickup')]: plain(order).return_request.pickup ?? null }, { $set: { [at('pickup')]: fresh, [at('review')]: null }, $push: line(`A driver is asked by ${WHO[by]}`, now) });
    if (!r.modifiedCount) return no('The return just changed. Refresh and try again');
    await askDriver(order._id, now);
    return { ok: true, status: 'return_in_process' };
}

/** Staff or the buyer: call the driver off. It counts once delivery-service says so (the item may be collected already). */
export async function stopDriver(order, { by = 'staff', reason = null, now = new Date() } = {}) {
    const p = order.return_request?.pickup;
    if (order.status !== 'return_in_process' || p?.by !== 'driver' || !LIVE.includes(p.stage)) return no('No driver is asked or on the way');
    await bus.publish(EVENTS.RETURN_PICKUP_CANCELLED, order.order_number, eventPayload(order, { attempt: p.attempt, reason: reason || (by === 'buyer' ? 'The buyer keeps the item' : 'Stopped by Oykloom') }), { id: `return_stop:${order.order_number}:${p.attempt}` });
    await Order.updateOne({ _id: order._id, [at('pickup.attempt')]: p.attempt, [at('pickup.stage')]: { $in: LIVE } }, { $set: { [at('pickup.cancelling')]: { by, reason, at: now } } });
    return { ok: true, status: order.status };
}

/** Staff: give the money back, the buyer keeps the item. */
export async function refundWithoutPickup(order, { by = 'staff', reason = null, now = new Date() } = {}) {
    const busy = idle(order);
    if (busy) return busy;
    const p = order.return_request?.pickup || {};
    const pickup = { ...plain(p), by: 'none' };
    const r = await received(order, { by, reason, now, pickup, set: { [at('pickup')]: pickup, ...under({ decision: 'approved', decided_at: now, decided_by: by, note: reason, kept_by_buyer: true }) }, log: `Refund without collecting it, decided by ${WHO[by]}${reason ? `: ${reason}` : ''}` });
    return r.ok ? r : no(r.error);
}

// ─────────────────────────────── what the driver does (return.pickup_updated)

export async function applyReturnPickup(event) {
    const d = event.data || {};
    const order = await Order.findOne({ order_number: d.order_number }).lean();
    const p = order?.return_request?.pickup;
    if (order?.status !== 'return_in_process' || p?.by !== 'driver' || !returnStageMoves(p, d)) return;
    const when = new Date(d.at || event.occurredAt || Date.now());
    const now = { stage: d.stage, at: when, cancelling: ['collected', 'handed_over'].includes(d.stage) ? null : p.cancelling || null };
    const found = { checks: d.checks || p.checks || [], flagged: Boolean(d.flagged ?? p.flagged), photos: d.photos || p.photos || [] };
    const save = async (set, text) => {
        const r = await Order.updateOne({ _id: order._id, status: order.status, [at('pickup.attempt')]: p.attempt, [at('pickup.stage')]: p.stage }, { $set: set, ...(text ? { $push: line(text, when) } : {}) });
        if (!r.modifiedCount) throw new Error(`return ${order.order_number} changed meanwhile, retrying`);
    };
    const tell = (step, extra) => bus.publish(EVENTS.RETURN_UPDATED, order.order_number, eventPayload(order, { attempt: p.attempt, step, at: when, ...extra }), { id: `return_step:${order.order_number}:${p.attempt}:${step}` });
    const mustBe = (r) => { if (!r.ok) throw new Error(`return ${order.order_number}: ${r.error}`); };

    switch (d.stage) {
        case 'searching':
            return save(under({ ...now, store_code: d.store_code || p.store_code || null, driver: null }, 'pickup'), d.released_driver_id ? `The driver gave it back (${d.reason || 'no reason'}); another one is asked` : null);
        case 'assigned':
            return save(under({ ...now, driver: d.driver || null }, 'pickup'), `${d.driver?.name || 'A driver'} is on the way to the buyer`);
        case 'collected':
            return save(under({ ...now, ...found, collected_at: when }, 'pickup'), `Collected${found.flagged ? ', with a remark' : ''}`);
        case 'handed_over':
            return mustBe(await received(order, { by: 'driver', now: when, pickup: p, set: under({ ...now, ...found }, 'pickup'), log: 'Handed over at the shop with its code' }));
        case 'not_collected': {
            const s = returnSettings();
            const tried = { attempt: p.attempt, reason: d.reason, note: d.note || null, at: when, driver: p.driver || null, ...found };
            const why = `Not collected: ${NOT_COLLECTED_REASONS[d.reason] || d.reason}`;
            const tries = [...(p.tries || []), tried];
            if (RETRY_REASONS.includes(d.reason) && p.attempt < s.pickup_tries && !p.cancelling) {
                const next = new Date(pickupFrom(+when + s.retry_after_hours * 3600e3));
                await tell('retry', { next_try_at: next, reason: d.reason });
                return save({ [at('pickup')]: { by: 'driver', attempt: p.attempt + 1, stage: 'waiting', at: when, next_try_at: next, tries } }, `${why}. Next try planned`);
            }
            await tell('review', { reason: d.reason });
            return save({ ...under({ ...now, ...found, tries }, 'pickup'), [at('review')]: { reason: d.reason, at: when } }, `${why}. Oykloom decides`);
        }
        case 'cancelled':
            if (p.cancelling?.by === 'buyer') return mustBe(await keptByBuyer(order, when, under({ ...now, driver: null }, 'pickup')));
            await tell('review', { reason: 'stopped' });
            return save({ ...under({ ...now, driver: null }, 'pickup'), [at('review')]: { reason: 'stopped', at: when } }, 'The driver was stopped. Oykloom decides');
        default:
            return undefined;
    }
}

// ─────────────────────────────── the buyer keeps it (order.return_cancelled)

const keptByBuyer = (order, now, set = {}) => changeOrderStatus(order, 'return_rejected', { by: 'buyer', set: { ...set, ...under({ decision: 'cancelled', decided_at: now, decided_by: 'buyer', review: null }) }, push: line('The buyer keeps it', now) });

export async function applyReturnCancelled(event) {
    const d = event.data || {};
    const order = await Order.findOne({ order_number: d.order_number });
    if (!order?.return_request) return;
    const now = new Date(d.at || event.occurredAt || Date.now());
    const p = order.return_request.pickup;
    if (order.status === 'return_in_process' && p?.by === 'driver' && LIVE.includes(p.stage)) { await stopDriver(order, { by: 'buyer', now }); return; }
    const free = order.status === 'return_requested' || (order.status === 'return_in_process' && p?.by === 'driver' && !WITH_DRIVER.includes(p.stage));
    if (!free) return; // collected, or the shop has arranged it: the return goes on
    const r = await keptByBuyer(order, now);
    if (!r.ok) throw new Error(`return ${order.order_number}: ${r.error}`);
}

// ─────────────────────────────── the item is back: on sale again or not

export const stockOpen = (order) => ['returned', 'refunded'].includes(order.status) && ['driver', 'seller'].includes(order.return_request?.pickup?.by) && !order.return_request.stock;

/** Once per return. restock: the returned units go back where they were taken from; else they stay off sale. */
export async function settleReturnStock(order, { restock, by = 'seller', now = new Date() } = {}) {
    const o = plain(order);
    if (!stockOpen(o)) return no(o.return_request?.stock ? 'This was already decided' : 'There is no returned item to decide on');
    const claim = await Order.updateOne({ _id: o._id, [at('stock')]: null }, { $set: { [at('stock')]: { action: restock ? 'restocked' : 'damaged', at: now, by } }, $push: line(restock ? 'Back on sale' : 'Damaged: kept off sale', now) });
    if (!claim.modifiedCount) return no('This was already decided');
    if (restock) {
        const lines = o.stock?.lines || [];
        for (const it of o.return_request.items || []) {
            const from = lines.find((t) => (t.kind === 'combination' ? it.sku && t.sku === it.sku : it.product_id && t.product_id === it.product_id));
            if (from) await putBack({ ...from, qty: Math.min(Number(it.qty) || 0, from.qty) });
        }
    }
    return { ok: true, status: o.status };
}

// ─────────────────────────────── every minute (slaScheduler)

/** Approves what the shop left unanswered and asks drivers whose time has come. */
export async function runReturns({ now = new Date(), limit = 100 } = {}) {
    const hours = returnSettings().auto_approve_hours;
    let approved = 0;
    if (hours > 0) {
        const due = await Order.find({ status: 'return_requested', [at('reason_code')]: { $type: 'string' }, [at('requested_at')]: { $lte: new Date(+now - hours * 3600e3) }, [at('review')]: null }).limit(limit);
        for (const order of due) {
            if (pickupBy(order) === 'none') { // money back with nothing seen: never by itself
                await bus.publish(EVENTS.RETURN_UPDATED, order.order_number, eventPayload(order, { attempt: 0, step: 'review', reason: 'no_answer', at: now }), { id: `return_step:${order.order_number}:0:review` });
                await Order.updateOne({ _id: order._id, status: 'return_requested' }, { $set: { [at('review')]: { reason: 'no_answer', at: now } }, $push: line('No answer from the shop. Oykloom decides', now) });
            } else if ((await approveReturn(order, { by: 'system', now })).ok) approved += 1;
        }
    }
    const waiting = await Order.find({ status: 'return_in_process', [at('pickup.stage')]: 'waiting', [at('pickup.next_try_at')]: { $lte: now } }, { _id: 1 }).limit(limit).lean();
    let asked = 0;
    for (const { _id } of waiting) if (await askDriver(_id, now)) asked += 1;
    return { approved, asked };
}
