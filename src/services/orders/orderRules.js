import { getPolicy, orderFees, penaltyFor, round2, gstPlace, DELIVERY_TYPES } from '@oykloom/events';
import ProductMeta from '../../models/products/productMeta.js';
import SellerBusinessDetails from '../../models/users/sellerBusinessDetails.js';
import SellerWarehouse from '../../models/users/sellerWarehouse.js';
import Product from '../../models/products/product.js';
import Category from '../../models/products/category.js';
import SellerCharge from '../../models/earn/sellerCharge.js';

/** Statuses before the seller has shipped (packed for same-day, tracking for standard). */
export const PRE_DISPATCH = ['pending', 'payment_received', 'cod_pending_verification', 'cod_confirmed', 'confirmed', 'processing'];
/** Before the seller accepted (accept moves an order to processing). */
export const NOT_ACCEPTED = PRE_DISPATCH.filter((s) => s !== 'processing');

/** product_id → shipping weight in grams (ProductMeta.weight), only known weights. */
export async function weightsFor(productIds) {
    const metas = await ProductMeta.find({ product_id: { $in: productIds } }, { product_id: 1, weight: 1 }).lean();
    return new Map(metas.filter((m) => Number(m.weight) > 0).map((m) => [m.product_id, Number(m.weight)]));
}

/** product_id → department name; skipped while every department has the same commission. */
export async function departmentsFor(productIds, policy = getPolicy()) {
    if (!Object.keys(policy.commissionByDepartment || {}).length || !productIds.length) return new Map();
    const products = await Product.find({ product_id: { $in: productIds } }, { product_id: 1, category_id: 1 }).lean();
    const cats = await Category.find({}, { _id: 1, parent: 1, name: 1 }).lean();
    const byId = new Map(cats.map((c) => [String(c._id), c]));
    const rootName = (id) => {
        let c = byId.get(String(id));
        for (let i = 0; c && c.parent && i < 10; i += 1) c = byId.get(String(c.parent)) || c;
        return c?.name || null;
    };
    return new Map(products.map((p) => [p.product_id, p.category_id ? rootName(p.category_id) : null]));
}

/**
 * product_ids that pay commission only (no per-unit platform fee): shared
 * generic items (Product.catalog 'shared') and anything in a same-day-only
 * department (grocery) or under one.
 */
export async function commissionOnlyFor(productIds) {
    const ids = [...new Set((productIds || []).filter(Boolean))];
    if (!ids.length) return new Set();
    const products = await Product.find({ product_id: { $in: ids } }, { product_id: 1, category_id: 1, catalog: 1 }).lean();
    const cats = await Category.find({}, { _id: 1, parent: 1, same_day_only: 1 }).lean();
    const byId = new Map(cats.map((c) => [String(c._id), c]));
    const sameDayOnly = (id) => {
        let c = byId.get(String(id));
        for (let i = 0; c && i < 10; i += 1) {
            if (c.same_day_only === true) return true;
            c = c.parent ? byId.get(String(c.parent)) : null;
        }
        return false;
    };
    return new Set(products.filter((p) => p.catalog === 'shared' || (p.category_id && sameDayOnly(p.category_id))).map((p) => p.product_id));
}

/** Department name for one category id (fee calculator). */
export async function departmentOfCategory(categoryId) {
    if (!categoryId) return null;
    let c = await Category.findById(categoryId, { parent: 1, name: 1 }).lean();
    for (let i = 0; c && c.parent && i < 10; i += 1) {
        const up = await Category.findById(c.parent, { parent: 1, name: 1 }).lean();
        if (!up) break;
        c = up;
    }
    return c?.name || null;
}

const placeCache = new Map(); // seller id → { at, place }

/**
 * Where a seller is for GST on Oykloom's fees ({ state_code, intra, source }):
 * the GSTIN if they gave one, else the business pincode, else their default
 * warehouse's state. intra (Oykloom's own state) → CGST + SGST, otherwise IGST.
 */
export async function sellerGstPlace(sellerId, policy = getPolicy()) {
    const key = String(sellerId || '');
    if (!key) return gstPlace({}, policy);
    const hit = placeCache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.place;
    const [biz, wh] = await Promise.all([
        SellerBusinessDetails.findOne({ seller_id: sellerId }, { business_identity_type: 1, business_identity_number: 1, pincode: 1 }).lean(),
        SellerWarehouse.findOne({ seller_id: sellerId }, { state: 1, pincode: 1, is_default: 1 }).sort({ is_default: -1 }).lean(),
    ]);
    const idType = String(biz?.business_identity_type || '').toLowerCase();
    const place = gstPlace({
        gstin: idType.includes('gst') ? biz?.business_identity_number : null,
        pincode: biz?.pincode || wh?.pincode || null,
        state: wh?.state || null,
    }, policy);
    placeCache.set(key, { at: Date.now(), place });
    return place;
}

/**
 * Oykloom's fees for a new seller order from its lines, fixed at placement
 * so later changes to the schedule never touch it. The buyer pays for
 * delivery, so the weight is kept for information only.
 */
export async function feeSnapshot(lines, policy = getPolicy(), place = { intra: false }) {
    const ids = [...new Set(lines.map((l) => l.productId).filter(Boolean))];
    const [weights, departments, commissionOnly] = await Promise.all([weightsFor(ids), departmentsFor(ids, policy), commissionOnlyFor(ids)]);
    let weightG = 0;
    let known = lines.length > 0;
    for (const l of lines) {
        const w = weights.get(l.productId);
        if (w > 0) weightG += w * (Number(l.qty) || 1);
        else known = false;
    }
    const fees = orderFees({
        lines: lines.map((l) => ({ amount: Number(l.total) || 0, qty: l.qty, department: departments.get(l.productId), commission_only: commissionOnly.has(l.productId) })),
        intra: Boolean(place?.intra),
    }, policy);
    return {
        lines: fees.lines.map((f, i) => ({ ...f, weight_g: weights.get(lines[i].productId) ? weights.get(lines[i].productId) * (Number(lines[i].qty) || 1) : null })),
        totals: { ...fees.totals, weight_g: weightG || null, weight_known: known },
        rates: {
            commission_rate: policy.commissionRate,
            platform_fee_per_unit: policy.platformFeePerUnit,
            grocery_platform_fee_per_unit: policy.groceryPlatformFeePerUnit,
            gst_rate: policy.gstRate,
            gst_state_code: place?.state_code || null,
            gst_intra: Boolean(place?.intra),
            delivery_paid_by: 'buyer',
        },
    };
}

/** Same-day deadlines from when the seller received the order. Standard orders have none. */
export function slaFor(deliveryType, at = new Date(), policy = getPolicy()) {
    if (deliveryType === DELIVERY_TYPES.STANDARD) return { dispatch_by: null, auto_cancel_at: null };
    const t = new Date(at).getTime();
    return {
        dispatch_by: new Date(t + policy.sameDay.dispatchSlaHours * 3600e3),
        auto_cancel_at: new Date(t + policy.sameDay.autoCancelHours * 3600e3),
    };
}

/** The value percentage charges use: what the buyer pays for the items. */
export const orderValue = (order) => round2(order.sub_total_amount || order.total_amount || 0);

/**
 * Records one charge per order and kind (retries and double clicks return
 * the existing one). Returns the charge, or null when it would be ₹0.
 */
export async function recordCharge(order, kind, reason, policy = getPolicy()) {
    const place = await sellerGstPlace(order.seller_id, policy).catch(() => ({ intra: false }));
    const p = penaltyFor(kind, orderValue(order), policy, place.intra);
    if (!(p.total > 0) || !order.seller_id) return null;
    try {
        const doc = await SellerCharge.create({
            seller_id: order.seller_id,
            order_id: order._id,
            order_number: order.order_number,
            kind,
            order_value: orderValue(order),
            rate: p.rate,
            amount: p.amount,
            gst: p.gst,
            cgst: p.cgst,
            sgst: p.sgst,
            igst: p.igst,
            total: p.total,
            reason: reason || undefined,
        });
        return doc.toObject();
    } catch (err) {
        if (err?.code === 11000) return SellerCharge.findOne({ order_id: order._id, kind }).lean();
        throw err;
    }
}
