import mongoose from 'mongoose';
import { createLease, startTimer } from '@oykloom/events';
import Order from '../../models/orders/order.js';
import OrderProduct from '../../models/orders/orderProduct.js';
import SellerPayment from '../../models/earn/sellerPayment.js';
import SellerPaymentSummary from '../../models/earn/sellerPaymentSummary.js';
import QuickSale from '../../models/earn/quickSale.js';
import AdClick from '../../models/ads/adClick.js';
import SellerCharge from '../../models/earn/sellerCharge.js';
import User from '../../models/users/user.js';
import { getPolicy, gstOn, sumGst, withholdingFor, payoutHoldDaysFor, returnPickupFeeFor } from '@oykloom/events';
import { returnedLines } from './returnedLines.js';
import { sellerGstPlace } from '../orders/orderRules.js';

// A sale is paid once delivered and the hold (15 days) has passed; a return
// the seller rejected leaves the sale standing. Returns still open wait.
export const PAYABLE = ['delivered', 'return_rejected'];
const RETURNED = ['returned', 'refunded'];
const IST = 330 * 60 * 1000;
const money = (v) => Number(v) || 0;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const EMPTY = { net_amount: 0, order_amount: 0, marketplace_fees: 0, charges: 0, ads_cost: 0, shipping_charges: 0, return_shipping_charges: 0, order_count: 0, return_count: 0 };

// A line's marketplace fees (fixed when the order was placed); lines from before fees existed have none.
const feesOf = (line) => {
    const f = line.fees || {};
    return {
        commission: money(f.commission), platform_fee: money(f.platform_fee), delivery_fee: money(f.delivery_fee),
        gst: money(f.gst), cgst: money(f.cgst), sgst: money(f.sgst), igst: money(f.igst), fees: money(f.fees),
    };
};

// GST split of a fee recorded before splits existed: put it where it belongs now.
const splitOf = (row, intra) => {
    const gst = money(row.gst);
    if (money(row.cgst) || money(row.sgst) || money(row.igst) || !gst) return { cgst: money(row.cgst), sgst: money(row.sgst), igst: money(row.igst), gst };
    if (intra) { const cgst = round2(gst / 2); return { cgst, sgst: round2(gst - cgst), igst: 0, gst }; }
    return { cgst: 0, sgst: 0, igst: gst, gst };
};

/** When a Quick Order the shop packed may be paid: as a same-day order, and not before the time for tickets is over. */
export const quickDueAt = (s, policy = getPolicy()) => (s.state !== 'delivered' || !s.delivered_at ? null
    : new Date(Math.max(new Date(s.delivered_at).getTime() + payoutHoldDaysFor('same_day', policy) * 86400e3, new Date(s.tickets_until || 0).getTime())));
const quickToPay = { state: 'delivered', payment_id: null, net: { $gt: 0 } };

/** When a delivered order may be paid: hold days after delivery (older orders: their last update). */
const deliveredAt = (order) => new Date(order.delivered_at || order.updatedAt || order.createdAt);

/**
 * Creates the seller's next payout from order lines no earlier payout has
 * settled:
 *   - a delivered (or shipped) line not paid yet is paid, less its marketplace
 *     fees (commission, platform fee, delivery fee and GST on them);
 *   - a returned line is settled once: if an earlier payout paid it, what was
 *     paid is taken back except the commission and platform fee (refunded to
 *     the seller); the delivery fee stays, and the return pickup fee applies
 *     (none when nothing was collected). Only what came back counts: the units
 *     or lines the buyer kept are paid like any sale;
 *   - a Quick Order the shop packed (QuickSale) is paid less its commission and
 *     GST, unless a ticket about it is still open;
 *   - late-dispatch and cancellation charges not billed yet are deducted,
 *     oldest first, as far as this payout covers them (like ads);
 *   - charged sponsored-listing clicks not billed yet are deducted as ads_cost,
 *     oldest first, as far as this payout covers them (the payout never goes
 *     negative because of ads; the rest waits for the next payout).
 *
 * One calculation per seller at a time (a lease), so the daily job and an
 * admin's manual run can never pay the same line twice. runKey marks an
 * automatic run: a seller gets at most one payout per run.
 *
 * Returns { busy: true } | { created: false, data } | { created: true, payment, data }.
 */
/** The seller's payout hold, when staff put one on (Admin ▸ Sellers), else null. */
export async function payoutHold(sellerId) {
    const u = await User.findById(sellerId).select('payout_hold').lean();
    return u?.payout_hold?.on ? u.payout_hold : null;
}

export async function calculatePayout(sellerId, { runKey = null } = {}) {
    const sid = new mongoose.Types.ObjectId(String(sellerId));
    const hold = await payoutHold(sid);
    if (hold) return { held: true, hold, created: false, data: EMPTY };
    const lock = createLease(mongoose.connection, `seller-service:payout:${sid}`, { ttlMs: 5 * 60 * 1000 });
    if (!(await lock.acquire())) return { busy: true };
    try {
        if (runKey && await SellerPayment.exists({ seller_id: sid, run_key: runKey })) return { created: false, data: EMPTY };

        // What earlier payouts already settled, per order line.
        const earlier = await SellerPayment.find({ seller_id: sid }, { orders: 1 }).lean();
        const paidLines = new Set();
        const settledReturns = new Set();
        for (const p of earlier) {
            for (const l of p.orders || []) {
                const id = l.order_product_id && String(l.order_product_id);
                if (!id || l.status === 'return_shipping_charge') continue;
                if (l.is_return) settledReturns.add(id);
                else paidLines.add(id);
            }
        }

        const policy = getPolicy();
        const place = await sellerGstPlace(sid, policy).catch(() => ({ intra: false }));
        // Same-day orders wait sameDayPayoutHoldDays (3), the rest payoutHoldDays (15).
        const holdMsOf = (order) => payoutHoldDaysFor(order.delivery_type || 'same_day', policy) * 86400e3;
        const now = Date.now();

        const lines = await OrderProduct.find({ sellerId: sid }).lean();
        const orders = await Order.find(
            { _id: { $in: [...new Set(lines.map((l) => String(l.order_id)).filter((x) => mongoose.isValidObjectId(x)))] } },
            { status: 1, order_number: 1, createdAt: 1, updatedAt: 1, delivered_at: 1, delivery_type: 1, return_request: 1 },
        ).lean();
        const orderOf = new Map(orders.map((o) => [String(o._id), o]));
        const linesOf = Map.groupBy(lines, (l) => String(l.order_id));
        const backOf = new Map(orders.filter((o) => RETURNED.includes(o.status)).map((o) => [String(o._id), returnedLines(linesOf.get(String(o._id)) || [], o.return_request)]));

        let orderAmount = 0;
        const feeTotals = { commission: 0, platform_fee: 0, delivery_fee: 0, gst: 0, fees: 0 };
        const gstParts = [];
        let shipping = 0;
        let returnFees = 0;
        let sales = 0;
        let returns = 0;
        // Bases for GST TCS / income-tax TDS (off unless staff turn them on).
        let grossSales = 0;
        let netTaxableSales = 0;
        const entries = [];
        for (const line of lines) {
            const id = String(line._id);
            const order = orderOf.get(String(line.order_id));
            if (!order) continue;
            const came = backOf.get(String(order._id))?.get(id)?.share || 0; // the part of this line that came back
            const part = (v, share) => (share === 1 ? money(v) : round2(money(v) * share));
            // OrderProduct.productId is the product's business key; the payout line wants the Product _id
            const productRef = mongoose.isValidObjectId(line.productId) ? line.productId : undefined;

            const whole = feesOf(line);
            const due = deliveredAt(order).getTime() + holdMsOf(order) <= now;
            if ((PAYABLE.includes(order.status) || backOf.has(String(order._id))) && came < 1 && !paidLines.has(id) && due) {
                const kept = 1 - came;
                const amount = part(line.total, kept);
                const f = Object.fromEntries(Object.entries(whole).map(([k, v]) => [k, part(v, kept)]));
                orderAmount += amount;
                grossSales += amount;
                netTaxableSales += Math.max(0, amount - part(line.tax, kept));
                for (const k of Object.keys(feeTotals)) feeTotals[k] = round2(feeTotals[k] + f[k]);
                gstParts.push(splitOf(f, place.intra));
                shipping += part(line.shipping, kept);
                sales += 1;
                entries.push({
                    order_id: order._id, product_id: productRef, order_product_id: line._id, amount,
                    fees: f, net: round2(amount - f.fees),
                    status: order.status, delivery_date: deliveredAt(order), is_return: false,
                });
            }
            if (came > 0 && !settledReturns.has(id)) {
                const amount = part(line.total, came);
                const f = Object.fromEntries(Object.entries(whole).map(([k, v]) => [k, part(v, came)]));
                const returnFee = returnPickupFeeFor(order.return_request || {}, policy);
                // On a return the seller keeps nothing of the sale and gets
                // Oykloom's fees (commission, platform fee, their GST) back.
                // Orders from before 9 Dec 2026 also charged the seller for
                // delivery: that fee and its GST stay with Oykloom.
                // Paid earlier: take back what was paid plus any kept fees.
                // Not paid yet: take back only the kept fees.
                const keptFees = f.delivery_fee > 0 ? round2(f.delivery_fee * (1 + policy.gstRate)) : 0;
                const takeBack = round2((paidLines.has(id) ? amount - f.fees : 0) + Math.min(keptFees, f.fees));
                orderAmount -= takeBack;
                // A sale paid earlier and now returned comes off this payout's TCS base.
                if (paidLines.has(id)) netTaxableSales -= Math.max(0, amount - part(line.tax, came));
                returnFees += returnFee;
                returns += 1;
                entries.push({
                    order_id: order._id, product_id: productRef, order_product_id: line._id, amount: -takeBack,
                    status: 'returned', delivery_date: order.delivered_at || order.createdAt, is_return: true,
                    return_date: order.updatedAt || order.createdAt, return_shipping_charge: returnFee,
                });
            }
        }

        const quick = (await QuickSale.find({ seller_id: sid, ...quickToPay, ticket_open: { $ne: true } }).sort({ delivered_at: 1 }).lean())
            .filter((s) => quickDueAt(s, policy).getTime() <= now);
        for (const s of quick) {
            const f = { commission: money(s.commission), platform_fee: 0, delivery_fee: 0, gst: money(s.gst), fees: round2(money(s.commission) + money(s.gst)) };
            orderAmount += money(s.amount);
            grossSales += money(s.amount);
            netTaxableSales += money(s.amount); // the GST inside a shop's shelf prices isn't known
            for (const k of Object.keys(feeTotals)) feeTotals[k] = round2(feeTotals[k] + f[k]);
            gstParts.push(splitOf(f, place.intra));
            sales += 1;
            entries.push({ quick_order: s.order_number, amount: money(s.amount), fees: f, net: money(s.net), status: 'delivered', delivery_date: s.delivered_at, is_return: false });
        }

        if (!entries.length) return { created: false, data: EMPTY };

        // The return pickup fee is an Oykloom service: GST on it too.
        const returnFeeTax = gstOn(returnFees, place.intra, policy);
        gstParts.push(returnFeeTax);
        const afterFees = round2(orderAmount - feeTotals.fees + shipping - returnFees - returnFeeTax.gst);
        // Late-dispatch and cancellation charges, oldest first, as far as this payout covers them.
        const unbilledCharges = await SellerCharge.find({ seller_id: sid, billed_payment_id: null, total: { $gt: 0 } }, { total: 1, gst: 1, cgst: 1, sgst: 1, igst: 1 })
            .sort({ createdAt: 1 }).lean();
        let chargesTotal = 0;
        const billedCharges = [];
        for (const c of unbilledCharges) {
            if (round2(chargesTotal + c.total) > afterFees) break;
            chargesTotal = round2(chargesTotal + c.total);
            billedCharges.push(c._id);
            gstParts.push(splitOf(c, place.intra));
        }
        const beforeAds = round2(afterFees - chargesTotal);
        // Sponsored-listing clicks, with GST, as far as this payout covers them.
        const unbilled = await AdClick.find(
            { seller_id: sid, charge: { $gt: 0 }, billed_payment_id: null },
            { charge: 1 },
        ).sort({ clicked_at: 1 }).lean();
        let adsCost = 0;
        const billed = [];
        for (const c of unbilled) {
            const next = round2(adsCost + c.charge);
            if (round2(next + gstOn(next, place.intra, policy).gst) > beforeAds) break;
            adsCost = next;
            billed.push(c._id);
        }
        const adsTax = gstOn(adsCost, place.intra, policy);
        gstParts.push(adsTax);
        const gstTotals = sumGst(gstParts);
        // GST TCS (s.52) and TDS (194-O): zero unless switched on in Settings ▸ Fees
        // after Oykloom's CA confirms. Never more than what is left to pay.
        const held = withholdingFor({ netTaxableSales: round2(netTaxableSales), grossSales: round2(grossSales), intra: place.intra }, policy);
        const afterAds = round2(beforeAds - adsCost - adsTax.gst);
        const withheld = round2(Math.min(held.total, Math.max(0, afterAds)));
        const netAmount = round2(afterAds - withheld);

        let payment;
        const session = await mongoose.startSession();
        try {
            await session.withTransaction(async () => {
                [payment] = await SellerPayment.create([{
                    seller_id: sid,
                    payment_date: new Date(),
                    payout_status: 'pending',
                    order_amount: round2(orderAmount),
                    commission: feeTotals.commission,
                    platform_fees: feeTotals.platform_fee,
                    delivery_fees: feeTotals.delivery_fee,
                    gst_on_fees: feeTotals.gst,
                    marketplace_fees: feeTotals.fees,
                    charges: chargesTotal,
                    ads_cost: adsCost,
                    ads_gst: adsTax.gst,
                    shipping_charges: round2(shipping),
                    return_shipping_charges: returnFees,
                    return_fee_gst: returnFeeTax.gst,
                    gst: { cgst: gstTotals.cgst, sgst: gstTotals.sgst, igst: gstTotals.igst, total: gstTotals.gst },
                    hold_days: policy.payoutHoldDays,
                    same_day_hold_days: policy.sameDayPayoutHoldDays,
                    tcs: withheld ? { ...held.tcs, base: round2(netTaxableSales) } : undefined,
                    tds: withheld ? { ...held.tds, base: round2(grossSales) } : undefined,
                    withheld_total: withheld,
                    net_amount: netAmount,
                    orders: entries,
                    run_key: runKey || undefined,
                    description: [
                        billed.length ? `${billed.length} sponsored-listing click${billed.length === 1 ? '' : 's'}` : null,
                        billedCharges.length ? `${billedCharges.length} late or cancellation charge${billedCharges.length === 1 ? '' : 's'}` : null,
                    ].filter(Boolean).join(' · ') || undefined,
                }], { session });
                if (quick.length) {
                    // v: a message about it that came meanwhile changed its amount
                    for (const s of quick) {
                        const r = await QuickSale.updateOne({ _id: s._id, v: s.v, payment_id: null }, { $set: { payment_id: payment._id } }, { session });
                        if (r.modifiedCount !== 1) throw new Error('A Quick Order changed meanwhile; try again');
                    }
                }
                if (billed.length) {
                    const r = await AdClick.updateMany(
                        { _id: { $in: billed }, billed_payment_id: null },
                        { $set: { billed_payment_id: payment._id } },
                        { session },
                    );
                    if (r.modifiedCount !== billed.length) throw new Error('Ad clicks were billed by another run; try again');
                }
                if (billedCharges.length) {
                    const r = await SellerCharge.updateMany(
                        { _id: { $in: billedCharges }, billed_payment_id: null },
                        { $set: { billed_payment_id: payment._id } },
                        { session },
                    );
                    if (r.modifiedCount !== billedCharges.length) throw new Error('Charges were billed by another run; try again');
                }
            });
        } finally {
            await session.endSession();
        }

        // Legacy cache (the panel works from the payout records now).
        await SellerPaymentSummary.findOneAndUpdate(
            { seller_id: sid },
            { $inc: { outstanding_amount: netAmount }, $set: { next_payout_date: payment.payment_date, next_payout_amount: netAmount } },
            { upsert: true },
        );

        return {
            created: true,
            payment,
            data: {
                payment_id: payment._id,
                net_amount: netAmount,
                order_amount: round2(orderAmount),
                marketplace_fees: feeTotals.fees,
                fees: feeTotals,
                charges: chargesTotal,
                charges_billed: billedCharges.length,
                charges_left_unbilled: round2(unbilledCharges.reduce((t, c) => t + c.total, 0) - chargesTotal),
                ads_cost: adsCost,
                ads_gst: adsTax.gst,
                gst: gstTotals,
                ads_clicks_billed: billed.length,
                ads_left_unbilled: round2(unbilled.reduce((t, c) => t + c.charge, 0) - adsCost),
                shipping_charges: round2(shipping),
                return_shipping_charges: returnFees,
                return_fee_gst: returnFeeTax.gst,
                tcs: held.tcs,
                tds: held.tds,
                order_count: sales,
                return_count: returns,
            },
        };
    } finally {
        await lock.release();
    }
}

/**
 * Which automatic run is due now, or null. Daily by default, after
 * PAYOUT_HOUR_IST (03:00 Indian time); PAYOUT_INTERVAL_MS runs it every
 * N ms instead (tests, or more frequent payouts).
 */
export function payoutRunKey(now = Date.now()) {
    const every = Number(process.env.PAYOUT_INTERVAL_MS || 0);
    if (every > 0) return `every-${every}-${Math.floor(now / every)}`;
    const hour = Number(process.env.PAYOUT_HOUR_IST ?? 3);
    const ist = new Date(now + IST);
    if (ist.getUTCHours() < hour) return null;
    return `day-${ist.toISOString().slice(0, 10)}`;
}

/** One automatic run: every seller with delivered, shipped or returned orders, or Quick Orders. */
export async function runPayouts(runKey) {
    const found = await Promise.all([Order.distinct('seller_id', { status: { $in: [...PAYABLE, ...RETURNED] } }), QuickSale.distinct('seller_id', quickToPay)]);
    const sellers = [...new Set(found.flat().filter(Boolean).map(String))];
    const result = { sellers: sellers.length, created: 0, busy: 0, held: 0, failed: 0, net: 0 };
    for (const sid of sellers) {
        if (!sid) continue;
        try {
            const r = await calculatePayout(sid, { runKey });
            if (r.busy) result.busy += 1;
            else if (r.held) result.held += 1;
            else if (r.created) { result.created += 1; result.net = round2(result.net + r.data.net_amount); }
        } catch (err) {
            result.failed += 1;
            console.warn(`[payouts] seller ${sid}: ${err.message}`);
        }
    }
    return result;
}

/** Creates payouts on schedule; one instance runs it at a time. PAYOUT_SCHEDULE=off turns it off. */
export function startPayoutScheduler({ logger = console } = {}) {
    if (String(process.env.PAYOUT_SCHEDULE || 'daily').toLowerCase() === 'off') return { stop() {} };
    let done = null;
    return startTimer(mongoose.connection, 'seller-service:payout-run', async () => {
        const runKey = payoutRunKey();
        if (!runKey || runKey === done) return;
        const r = await runPayouts(runKey);
        done = runKey;
        if (r.created || r.failed) logger.log(`[payouts] ${runKey}: ${r.created} payouts, ₹${r.net}${r.failed ? `, ${r.failed} failed` : ''}`);
    }, { everyMs: Number(process.env.PAYOUT_CHECK_MS || 10 * 60 * 1000), logger });
}
