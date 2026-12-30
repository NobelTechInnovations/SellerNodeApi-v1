import mongoose from 'mongoose';
import { EVENTS, DELIVERY_TYPES, UNDELIVERED_REASONS, canTransition, getPolicy, orderKind } from '@oykloom/events';
import { bus, EJSON } from './bus.js';
import Order from '../models/orders/order.js';
import OrderProduct from '../models/orders/orderProduct.js';
import OrderCustomer from '../models/customers/customer.js';
import DriverOrder from '../models/orders/driverOrder.js';
import ProductMeta from '../models/products/productMeta.js';
import ProductCombination from '../models/products/productCombination.js';
import ShopOffer from '../models/shops/shopOffer.js';
import { recordShopMiss } from '../services/shops/shopReliability.js';
import SellerBusinessDetails from '../models/users/sellerBusinessDetails.js';
import ServiceableZone from '../models/admin/ServiceableZone.js';
import User from '../models/users/user.js';
import { feeSnapshot, slaFor, recordCharge, sellerGstPlace } from '../services/orders/orderRules.js';
import { dropOrderCounts } from '../services/admin/orderCounts.js';

/**
 * The seller side of the order lifecycle.
 *
 *   buyer-service  ──order.placed──▶  createSellerOrder()      (order appears in the seller panel)
 *   seller panel   ──accept/pack──▶   changeOrderStatus()      ──order.status_changed──▶ buyer, notifications
 *   packed         ──────────────▶    requestDelivery()        ──delivery.requested────▶ delivery-service job queue
 *   delivery-service ──delivery.*──▶  applyDeliveryEvent()     (status follows the driver)
 *
 * If delivery-service is down, requestDelivery() still succeeds: the
 * request sits in the outbox / Kafka and becomes a delivery job as soon as
 * delivery-service is back.
 */

// Stock is taken when an order arrives and given back if it is cancelled,
// rejected or fails. STOCK_RESERVATION=false turns this off.
const STOCK_RESERVATION = String(process.env.STOCK_RESERVATION || 'true').toLowerCase() !== 'false';
const STOCK_RETURNING = ['cancelled', 'rejected', 'failed'];

// ─────────────────────────────── helpers

export function eventPayload(order, extra = {}) {
    return {
        order_number: order.order_number,
        order_id: String(order._id),
        order_group_id: order.order_group_id || null,
        seller_id: order.seller_id ? String(order.seller_id) : null,
        customer_id: order.customer_id ? String(order.customer_id) : null,
        status: order.status,
        delivery_type: order.delivery_type || DELIVERY_TYPES.SAME_DAY,
        ...extra,
    };
}

// A mongoose document or a plain object, as a plain object.
const plain = (o) => (typeof o?.toObject === 'function' ? o.toObject() : o);

/** Compare-and-set status change that never moves an order backwards. */
async function moveOrder(orderNumber, to, set = {}) {
    const order = await Order.findOne({ order_number: orderNumber }).lean();
    if (!order) {
        console.warn(`[orders] ${orderNumber} not found in seller DB — skipped`);
        return { order: null, changed: false };
    }
    if (!canTransition(order.status, to)) return { order, changed: false };
    const res = await Order.updateOne({ _id: order._id, status: order.status }, { $set: { status: to, ...set } });
    if (res.modifiedCount !== 1) throw new Error(`order ${orderNumber} changed concurrently, retrying`);
    return { order: { ...order, status: to }, changed: true };
}

/**
 * Takes stock for every line, or none at all. A line with a variant (sku of
 * a ProductCombination) takes from that variant; a simple product from its
 * ProductMeta; a shared generic item (item.shared) from this shop's
 * ShopOffer. Returns { ok, taken: [{ kind, sku?, product_id?, seller_id?, qty }] }
 * or { ok: false, short } after putting back what it took.
 */
async function reserveStock(items, sellerId = null) {
    const taken = [];
    const undo = () => Promise.allSettled(taken.map((t) => putBack(t)));
    for (const item of items) {
        const qty = Number(item.qty) || 0;
        if (qty <= 0) continue;
        if (item.shared) {
            const o = sellerId && mongoose.isValidObjectId(String(sellerId))
                ? await ShopOffer.updateOne({ seller_id: sellerId, product_id: item.productId, active: true, stock: { $gte: qty } }, { $inc: { stock: -qty } })
                : { modifiedCount: 0 };
            if (o.modifiedCount === 1) { taken.push({ kind: 'offer', seller_id: String(sellerId), product_id: item.productId, qty }); continue; }
            await undo();
            return { ok: false, short: item };
        }
        if (item.sku) {
            const r = await ProductCombination.updateOne({ sku: item.sku, stock: { $gte: qty } }, { $inc: { stock: -qty } });
            if (r.modifiedCount === 1) { taken.push({ kind: 'combination', sku: item.sku, qty }); continue; }
            // The variant exists but has too few: short (never take from another place).
            if (await ProductCombination.exists({ sku: item.sku })) { await undo(); return { ok: false, short: item }; }
        }
        const m = await ProductMeta.updateOne({ product_id: item.productId, stock: { $gte: qty } }, { $inc: { stock: -qty } });
        if (m.modifiedCount === 1) { taken.push({ kind: 'meta', product_id: item.productId, qty }); continue; }
        await undo();
        return { ok: false, short: item };
    }
    return { ok: true, taken };
}

export function putBack(t) {
    if (t.kind === 'offer') return ShopOffer.updateOne({ seller_id: t.seller_id, product_id: t.product_id }, { $inc: { stock: t.qty } });
    return t.kind === 'combination'
        ? ProductCombination.updateOne({ sku: t.sku }, { $inc: { stock: t.qty } })
        : ProductMeta.updateOne({ product_id: t.product_id }, { $inc: { stock: t.qty } });
}

/**
 * Gives an order's stock back, once: a cancelled, rejected or failed order.
 * Only orders that took stock (stock.reserved) give any back; the flag is
 * claimed atomically, so retries and two instances never return it twice.
 */
export async function releaseStock(order) {
    // Read it fresh: callers may hold an older copy, or one without the stock field.
    const fresh = order?._id ? await Order.findById(order._id, { stock: 1, order_number: 1 }).lean() : null;
    if (!fresh?.stock?.reserved || fresh.stock.released_at) return { released: false };
    const now = new Date();
    const claim = await Order.updateOne(
        { _id: order._id, 'stock.reserved': true, 'stock.released_at': null },
        { $set: { 'stock.released_at': now } },
    );
    if (claim.modifiedCount !== 1) return { released: false };
    const lines = Array.isArray(fresh.stock.lines) ? fresh.stock.lines : [];
    const results = await Promise.allSettled(lines.map((t) => putBack(t)));
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed) console.error(`[orders] ${fresh.order_number}: ${failed} stock line(s) not given back`);
    return { released: true, lines: lines.length };
}

// ─────────────────────────────── order.placed (from buyer-service)

export async function createSellerOrder(event) {
    const d = event.data;
    if (await Order.exists({ order_number: d.order_number })) return; // already created (redelivery)

    const orderId = new mongoose.Types.ObjectId(d.order_id);
    // Leftovers from a half-finished earlier attempt (crash before the Order
    // itself was written) are cleared so retries never duplicate lines.
    await Promise.all([
        OrderProduct.deleteMany({ order_id: orderId }),
        OrderCustomer.deleteMany({ orderId }),
    ]);

    const delivery = d.delivery || {};
    const customerDoc = await OrderCustomer.create({
        orderId,
        name: delivery.name || delivery.phone || 'Customer',
        email: delivery.email,
        phone: delivery.phone || 'N/A',
        address: delivery.address || 'N/A',
        pincode: delivery.pincode || 'N/A',
        latitude: delivery.latitude,
        longitude: delivery.longitude,
        exact: delivery.exact === true,
    });

    const lines = await OrderProduct.insertMany((d.items || []).map((i) => ({
        order_id: orderId,
        sku: i.sku,
        productId: i.productId,
        product_type: i.product_type,
        base_price: i.base_price,
        qty: i.qty,
        total: i.total,
        shipping: i.shipping || 0,
        tax: i.tax || 0,
        discount: i.discount || 0,
        sellerId: d.seller_id,
        product_instance: i.product_instance,
    })));

    let status = 'pending';
    let rejectReason = null;
    let stockTaken = null;
    if (STOCK_RESERVATION) {
        const stock = await reserveStock(d.items || [], d.seller_id);
        if (!stock.ok) {
            status = 'rejected';
            rejectReason = `out_of_stock:${stock.short.sku || stock.short.productId}`;
        } else {
            stockTaken = stock.taken;
        }
    }

    // Oykloom's fees, fixed now (the order keeps them even if the schedule changes).
    let fees = null;
    try {
        const place = await sellerGstPlace(d.seller_id);
        fees = await feeSnapshot(lines, undefined, place);
        await OrderProduct.bulkWrite(lines.map((l, i) => ({
            updateOne: { filter: { _id: l._id }, update: { $set: { fees: fees.lines[i], weight_g: fees.lines[i].weight_g } } },
        })));
    } catch (err) {
        console.warn(`[orders] fees for ${d.order_number} not computed: ${err.message}`);
    }
    const deliveryType = d.delivery_type === DELIVERY_TYPES.STANDARD ? DELIVERY_TYPES.STANDARD : DELIVERY_TYPES.SAME_DAY;
    const sla = slaFor(deliveryType, new Date());
    // Shared items Oykloom routed here: the shop must accept in time or the
    // order moves to the next shop.
    const shared = d.routing?.shared === true;
    const acceptMs = (Number(getPolicy().shopRouting?.acceptMinutes) || 5) * 60e3;
    const order = await Order.create({
        routing: { shared, accept_by: shared ? new Date(Date.now() + acceptMs) : null, attempt: Number(d.routing?.attempt) || 0 },
        _id: orderId,
        fees: fees ? { ...fees.totals, rates: fees.rates } : null,
        // An out-of-stock rejection took nothing, so it gives nothing back.
        stock: stockTaken ? { reserved: true, lines: stockTaken, released_at: null } : { reserved: false },
        dispatch_by: sla.dispatch_by,
        auto_cancel_at: sla.auto_cancel_at,
        order_number: d.order_number,
        order_group_id: d.order_group_id,
        seller_id: d.seller_id,
        delivery_type: deliveryType,
        customer_id: d.customer_id,
        customer_email: d.customer_email,
        status,
        total_amount: d.total_amount,
        total_qty: d.total_qty,
        total_item: d.total_item,
        sub_total_amount: d.sub_total_amount,
        final_amount: d.final_amount,
        discount: d.discount,
        tax: d.tax,
        shipping: d.shipping,
        extra: { ...(d.extra || {}), payment: d.payment || null, placed_via: 'buyer-service', reject_reason: rejectReason },
        orderProduct: lines[0]?._id,
        orderCustomer: customerDoc._id,
    });

    if (status === 'rejected') {
        await bus.publish(EVENTS.ORDER_STATUS_CHANGED, order.order_number, eventPayload(order, {
            previous: 'pending', reason: rejectReason, by: 'system', reroute: shared,
        }));
    }
}

// ─────────────────────────────── seller actions

/**
 * Seller (or admin) moves an order. Returns { ok, status, error }.
 * Packing an order (ready_to_ship) automatically requests a driver.
 */
// by: seller | buyer | system | admin | staff | driver. chargeSeller: staff cancelled because of the seller (admin only).
// push: list fields to add to; event: more fields for the event (returns).
export async function changeOrderStatus(order, to, { reason = null, by = 'seller', forceLocal = false, set = {}, push = null, event = {}, chargeSeller = false } = {}) {
    const from = order.status;
    if (!canTransition(from, to)) {
        return { ok: false, error: `Order is "${from}" and cannot be moved to "${to}"` };
    }
    const now = new Date();
    const fields = { ...set };
    const sameDay = (order.delivery_type || DELIVERY_TYPES.SAME_DAY) === DELIVERY_TYPES.SAME_DAY;
    let charge = null;
    // Shipping moment: packed for same-day (a driver collects it), tracking entered for standard.
    if ((to === 'ready_to_ship' || to === 'shipped') && !order.dispatched_at) {
        fields.dispatched_at = now;
        if (sameDay && order.dispatch_by && now > new Date(order.dispatch_by)) charge = 'late_dispatch';
    }
    // A shop that rejects (or doesn't accept in time) a shared order loses it
    // to the next shop: no fee, but it counts as a miss.
    const shopMiss = order.routing?.shared === true && (to === 'cancelled' || to === 'rejected') && (by === 'seller' || by === 'system');
    if (to === 'cancelled' || to === 'rejected') {
        fields.cancellation = { by, reason: reason || null, at: now };
        if (by === 'seller' || (by === 'admin' && chargeSeller)) charge = 'seller_cancellation';
        else if (by === 'system') charge = 'auto_cancellation';
        if (shopMiss && to === 'rejected') charge = null;
    }
    if (to === 'delivered') fields.delivered_at = now;
    const res = await Order.updateOne({ _id: order._id, status: from }, { $set: { status: to, ...fields }, ...(push ? { $push: push } : {}) });
    if (res.modifiedCount !== 1) return { ok: false, error: 'Order was changed by someone else, refresh and try again' };
    await dropOrderCounts();
    order.status = to;
    for (const [k, v] of Object.entries(fields)) if (!k.includes('.')) order[k] = v;
    // The charge first (money), then the stock goes back.
    let charged = null;
    if (charge) {
        try {
            charged = await recordCharge(plain(order), charge, reason);
        } catch (err) {
            console.error(`[orders] ${charge} charge for ${order.order_number} not recorded: ${err.message}`);
        }
    }
    if (STOCK_RETURNING.includes(to)) {
        try {
            await releaseStock(plain(order));
        } catch (err) {
            console.error(`[orders] stock for ${order.order_number} not given back: ${err.message}`);
        }
    }
    await bus.publish(EVENTS.ORDER_STATUS_CHANGED, order.order_number, eventPayload(order, {
        previous: from,
        reason,
        by,
        tracking: to === 'shipped' ? fields.tracking || null : undefined,
        return_note: to === 'return_in_process' || to === 'return_rejected' ? reason || null : undefined,
        reroute: shopMiss || undefined,
        ...event,
    }));
    if (shopMiss) await recordShopMiss(order.seller_id).catch((err) => console.warn(`[shops] miss for ${order.order_number} not counted: ${err.message}`));
    if (to === 'ready_to_ship') await requestDelivery(order, { forceLocal });
    return { ok: true, status: to, charge: charged };
}

// ─────────────────────────────── buyer actions (buyer-service events)

/** The buyer cancelled before a driver picked it up: no charge for the cancel; a driver job is withdrawn. */
export async function applyBuyerCancel(event) {
    const d = event.data || {};
    const order = await Order.findOne({ order_number: d.order_number });
    if (!order || order.status === 'cancelled') return;
    const r = await changeOrderStatus(order, 'cancelled', { by: 'buyer', reason: d.reason || 'Cancelled by the buyer' });
    if (!r.ok) {
        console.warn(`[orders] buyer cancel of ${d.order_number} not applied: ${r.error}`);
        // The buyer cancelled while a driver was on the way to the store, and the driver picked it up in
        // those same seconds: it is on its way. The buyer is told to give their cancel code at the door;
        // staff see it on the order (Admin ▸ Orders) in case the buyer takes it anyway.
        const now = await Order.findOne({ _id: order._id }, { status: 1 }).lean();
        if (now?.status === 'out_for_delivery') {
            await Order.updateOne({ _id: order._id }, { $set: { 'extra.delivery.buyer_cancel_late': { at: new Date(d.cancelled_at || event.occurredAt || Date.now()), reason: d.reason || null } } });
        }
    }
}

/** The buyer asked to return delivered items: the seller decides in the panel (services/orders/returns.js). */
export async function applyReturnRequest(event) {
    const d = event.data || {};
    await moveOrder(d.order_number, 'return_requested', {
        return_request: {
            items: d.items || [],
            reason: d.reason || null,
            reason_code: d.reason_code || null,
            details: d.details || null,
            photos: d.photos || [], // the buyer's own
            refund_method: d.refund_method || null,
            amount: d.amount || 0,
            requested_at: new Date(d.requested_at || event.occurredAt || Date.now()),
            decision: null,
            log: [{ at: new Date(d.requested_at || event.occurredAt || Date.now()), text: 'The buyer asked for a return' }],
        },
    });
}

/**
 * Hands a packed order to the right delivery system. Safe to call again
 * (both consumers key the request by order number).
 *   same_day (or older orders without a type) → delivery.requested → delivery-service, local drivers
 *   standard                                  → shipment.requested → Oykloom global delivery
 * A standard order is never offered to local drivers, unless an admin
 * explicitly sends it to one (forceLocal).
 */
export async function requestDelivery(order, { forceLocal = false } = {}) {
    const [{ shop, buyer }, lines] = await Promise.all([orderPlaces(order), OrderProduct.find({ order_id: order._id }).lean()]);
    const deliveryType = order.delivery_type === DELIVERY_TYPES.STANDARD && !forceLocal ? DELIVERY_TYPES.STANDARD : DELIVERY_TYPES.SAME_DAY;
    const eventType = deliveryType === DELIVERY_TYPES.STANDARD ? EVENTS.SHIPMENT_REQUESTED : EVENTS.DELIVERY_REQUESTED;

    await bus.publish(eventType, order.order_number, eventPayload(order, {
        delivery_type: deliveryType,
        pickup: shop,
        drop: buyer,
        items: lines.map((l) => ({ name: l.product_instance?.name || l.sku || 'Item', quantity: l.qty, price: l.base_price })),
        amount: order.final_amount,
        payment: order.extra?.payment || null,
    }));
}

/** The shop and the buyer of an order as a driver needs them: name, phone, address, PIN and [lng, lat] (exact: set on the spot). */
export async function orderPlaces(order) {
    const [customer, business, zone, seller] = await Promise.all([
        order.orderCustomer ? OrderCustomer.findById(order.orderCustomer).lean() : OrderCustomer.findOne({ orderId: order._id }).lean(),
        SellerBusinessDetails.findOne({ seller_id: order.seller_id }).lean(),
        ServiceableZone.findOne({ seller_id: order.seller_id }).lean(),
        User.findById(order.seller_id).lean(),
    ]);

    // GeoJSON is [lng, lat]. Prefer the serviceable zone (set at onboarding),
    // then the business location. No Google geocoding needed.
    const pickupCoords = [zone?.location?.coordinates, business?.location?.coordinates]
        .find((c) => Array.isArray(c) && c.length === 2 && (c[0] !== 0 || c[1] !== 0)) || null;
    const dropCoords = customer?.longitude != null && customer?.latitude != null
        ? [Number(customer.longitude), Number(customer.latitude)]
        : null;

    return {
        shop: {
            name: business?.business_name || seller?.name || 'Store',
            phone: seller?.phone || 'N/A',
            address: business?.business_address || zone?.seller_info?.business_address || 'N/A',
            pincode: business?.pincode || zone?.seller_info?.pincode || 'N/A',
            coordinates: pickupCoords,
            exact: business?.location_source === 'exact' && String(pickupCoords) === String(business.location?.coordinates),
        },
        buyer: {
            name: customer?.name || 'Customer',
            phone: customer?.phone || 'N/A',
            address: customer?.address || 'N/A',
            pincode: customer?.pincode || 'N/A',
            coordinates: dropCoords,
            exact: Boolean(dropCoords) && customer.exact === true,
        },
    };
}

// ─────────────────────────────── delivery-service updates

export async function applyDeliveryEvent(event) {
    const d = event.data;
    if (orderKind(d?.order_number) !== 'shop') return; // a café order or a Quick Order: its own service follows its driver
    switch (event.type) {
        case EVENTS.DELIVERY_JOB_CREATED:
            await moveOrder(d.order_number, 'ready_to_pickup', {
                'extra.delivery.job_id': d.job_id,
                'extra.delivery.store_otp': d.store_otp,
                'extra.delivery.requested_at': event.occurredAt,
            });
            break;
        case EVENTS.DELIVERY_ASSIGNED: {
            const { changed, order } = await moveOrder(d.order_number, 'driver_accepted', { 'extra.delivery.driver': d.driver, 'extra.delivery.searching_again': false });
            // A new driver after the first gave it back: same status, new driver.
            if (!changed && order?.status === 'driver_accepted') {
                await Order.updateOne({ _id: order._id, status: 'driver_accepted' }, { $set: { 'extra.delivery.driver': d.driver, 'extra.delivery.searching_again': false } });
            }
            if (changed || order?.status === 'driver_accepted') {
                await DriverOrder.updateOne(
                    { order_number: order.order_number },
                    { $set: { driver_details: d.driver, status: 'driver_accepted' } },
                    { upsert: true },
                );
            }
            break;
        }
        case EVENTS.DELIVERY_PICKED_UP:
            await moveOrder(d.order_number, 'out_for_delivery', { 'extra.delivery.picked_up_at': event.occurredAt });
            await DriverOrder.updateOne({ order_number: d.order_number }, { $set: { status: 'out_for_delivery' } });
            break;
        case EVENTS.DELIVERY_DELIVERED:
            await moveOrder(d.order_number, 'delivered', { 'extra.delivery.delivered_at': event.occurredAt, delivered_at: event.occurredAt ? new Date(event.occurredAt) : new Date() });
            await DriverOrder.updateOne({ order_number: d.order_number }, { $set: { status: 'delivered' } });
            break;
        // The driver gave it back before pickup (or staff took it off them): another driver is being found.
        case EVENTS.DELIVERY_UNASSIGNED:
            await Order.updateOne({ order_number: d.order_number, status: 'driver_accepted' }, { $set: { 'extra.delivery.driver': null, 'extra.delivery.searching_again': true } });
            await DriverOrder.updateOne({ order_number: d.order_number }, { $set: { driver_details: null } });
            break;
        case EVENTS.DELIVERY_FAILED: {
            // Refused (the buyer's cancel code), nobody there or no such address: the driver brings it back.
            // Its stock goes on sale again only when the store takes it back (delivery.returned, its return code).
            const { order } = await moveOrder(d.order_number, 'rto_return', {
                'extra.delivery.return_otp': d.return_otp || null,
                'extra.delivery.undelivered': {
                    reason: d.reason,
                    text: UNDELIVERED_REASONS[d.reason] || d.reason || null,
                    note: d.note || null, // the driver's own words: staff only
                    location: d.location || null,
                    at: new Date(d.at || event.occurredAt || Date.now()),
                },
            });
            // From before return codes (no return_otp): the stock went back at once, as it used to.
            if (order?.status === 'rto_return' && !d.return_otp) await releaseStock(order);
            await DriverOrder.updateOne({ order_number: d.order_number }, { $set: { status: 'rto_return' } });
            break;
        }
        case EVENTS.DELIVERY_RETURNED: {
            // The store gave the driver its return code: the items are back, so they are on sale again (once).
            const order = await Order.findOne({ order_number: d.order_number }).lean();
            if (!order || order.status !== 'rto_return') break;
            await Order.updateOne({ _id: order._id }, { $set: { 'extra.delivery.returned_at': new Date(d.at || event.occurredAt || Date.now()) }, $unset: { 'extra.delivery.return_otp': '' } });
            await releaseStock(order);
            await DriverOrder.updateOne({ order_number: d.order_number }, { $set: { status: 'rto_delivered' } });
            break;
        }
        default:
            break;
    }
}

// ─────────────────────────────── buyer behaviour → seller analytics

export async function storeBehaviorEvent(event) {
    const doc = EJSON.deserialize(event.data.doc, { relaxed: false });
    if (doc.event_type !== 'purchase' && await forgotten(doc)) return; // arrived after the visitor turned personalisation off
    await mongoose.connection.db.collection('userevents').replaceOne({ _id: doc._id }, doc, { upsert: true });
}

// Visitors who turned personalisation off: { _id: 'c:<customer>' | 'a:<anon id>', at }.
const forgetKeys = (cid, aid) => [cid && `c:${cid}`, aid && `a:${aid}`].filter(Boolean);

async function forgotten(doc) {
    const keys = forgetKeys(doc.customer_id, doc.anon_id);
    if (!keys.length) return false;
    const hit = await mongoose.connection.db.collection('forgotten_visitors').findOne({ _id: { $in: keys }, at: { $gte: doc.created_at || new Date(0) } });
    return Boolean(hit);
}

/** behavior.forgotten: delete this visitor's behaviour events (purchases stay; they are order records). */
export async function forgetBehaviorEvents(event) {
    const { customer_id: cid = null, anon_id: aid = null } = event.data || {};
    const at = event.data?.at ? new Date(event.data.at) : new Date();
    const keys = forgetKeys(cid, aid);
    if (!keys.length) return;
    const db = mongoose.connection.db;
    await db.collection('forgotten_visitors').bulkWrite(keys.map((_id) => ({ updateOne: { filter: { _id }, update: { $max: { at } }, upsert: true } })));
    const who = [cid && { customer_id: cid }, aid && { anon_id: aid }].filter(Boolean);
    await db.collection('userevents').deleteMany({ $or: who, event_type: { $ne: 'purchase' }, created_at: { $lte: at } });
}
