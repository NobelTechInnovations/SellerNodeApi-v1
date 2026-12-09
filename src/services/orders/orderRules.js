import { getPolicy, orderFees, penaltyFor, round2, DELIVERY_TYPES } from '@oykloom/events';
import ProductMeta from '../../models/products/productMeta.js';
import Product from '../../models/products/product.js';
import Category from '../../models/products/category.js';
import SellerCharge from '../../models/earn/sellerCharge.js';

/** Statuses before the seller has shipped (packed for same-day, tracking for standard). */
export const PRE_DISPATCH = ['pending', 'payment_received', 'cod_pending_verification', 'cod_confirmed', 'confirmed', 'processing'];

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

/**
 * Fees for a new seller order from its lines, fixed at placement so later
 * changes to the schedule never touch it. Lines without a known weight
 * count as 500 g between them (weight_known says whether all were known).
 */
export async function feeSnapshot(lines, policy = getPolicy()) {
    const ids = [...new Set(lines.map((l) => l.productId).filter(Boolean))];
    const [weights, departments] = await Promise.all([weightsFor(ids), departmentsFor(ids, policy)]);
    let weightG = 0;
    let known = lines.length > 0;
    for (const l of lines) {
        const w = weights.get(l.productId);
        if (w > 0) weightG += w * (Number(l.qty) || 1);
        else known = false;
    }
    const fees = orderFees({
        lines: lines.map((l) => ({ amount: Number(l.total) || 0, qty: l.qty, department: departments.get(l.productId) })),
        weightG,
    }, policy);
    return {
        lines: fees.lines.map((f, i) => ({ ...f, weight_g: weights.get(lines[i].productId) ? weights.get(lines[i].productId) * (Number(lines[i].qty) || 1) : null })),
        totals: { ...fees.totals, weight_known: known },
        rates: {
            commission_rate: policy.commissionRate,
            platform_fee_per_unit: policy.platformFeePerUnit,
            gst_rate: policy.gstRate,
            delivery: policy.delivery,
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
    const p = penaltyFor(kind, orderValue(order), policy);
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
            total: p.total,
            reason: reason || undefined,
        });
        return doc.toObject();
    } catch (err) {
        if (err?.code === 11000) return SellerCharge.findOne({ order_id: order._id, kind }).lean();
        throw err;
    }
}
