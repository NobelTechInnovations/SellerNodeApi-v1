import mongoose from 'mongoose';
import { createLease, gstOn } from '@oykloom/events';
import { sellerGstPlace } from '../orders/orderRules.js';
import AdCampaign from '../../models/ads/adCampaign.js';
import AdDailyStat from '../../models/ads/adDailyStat.js';
import AdClick from '../../models/ads/adClick.js';
import Order from '../../models/orders/order.js';
import OrderProduct from '../../models/orders/orderProduct.js';

/*
 * Sponsored listings, seller side. Buyer-service shows the products and sends
 * ad.impressions / ad.clicked (topic oykloom.ads); this service owns the
 * campaigns, decides what each click costs (never more than the bid, never
 * past the daily budget), keeps daily stats and bills the clicks through the
 * seller's next payout (see calculateSellerPayments).
 */

export const ADS_LIMITS = Object.freeze({
    minCpc: 2,               // ₹ per click
    maxCpc: 100,
    minDailyBudget: 50,      // ₹ per day
    maxDailyBudget: 100000,
    maxProducts: 50,
    maxKeywords: 20,
    attributionDays: 7,      // an order within 7 days of a click on the same product counts for the ad
});

const DAY = 24 * 60 * 60 * 1000;
const IST = 330 * 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CLOSED = ['cancelled', 'rejected', 'failed', 'payment_failed'];

/** YYYY-MM-DD in Indian time. */
export const istDate = (d = new Date()) => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10);
/** Start of an Indian-time day (YYYY-MM-DD) as a Date. */
export const istDayStart = (ymd) => new Date(new Date(`${ymd}T00:00:00.000Z`).getTime() - IST);
export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const oid = (v) => (v && mongoose.isValidObjectId(String(v)) ? new mongoose.Types.ObjectId(String(v)) : null);
const dayLabel = (ymd) => `${Number(ymd.slice(8, 10))} ${MONTHS[Number(ymd.slice(5, 7)) - 1]}`;

/** The last `days` Indian-time days, oldest first, ending today. */
export function dayRange(days) {
    const today = istDayStart(istDate());
    const list = [];
    for (let i = days - 1; i >= 0; i -= 1) list.push(istDate(new Date(today.getTime() - i * DAY + 12 * 60 * 60 * 1000)));
    return { list, from: istDayStart(list[0]), to: new Date(), fromKey: list[0], toKey: list[list.length - 1] };
}

/** ₹ a campaign has spent on an Indian-time day. */
export async function spentOn(campaignId, date = istDate()) {
    const [row] = await AdDailyStat.aggregate([
        { $match: { campaign_id: campaignId, date } },
        { $group: { _id: null, spend: { $sum: '$spend' } } },
    ]);
    return round2(row?.spend);
}

/**
 * What a campaign is doing right now, for the panel:
 * active | scheduled | budget_reached | paused | ended
 */
export function effectiveStatus(c, now = new Date()) {
    if (c.status === 'ended' || (c.end_date && new Date(c.end_date) < now)) return 'ended';
    if (c.status === 'paused') return 'paused';
    if (c.start_date && new Date(c.start_date) > now) return 'scheduled';
    if (c.budget_exhausted_on === istDate(now)) return 'budget_reached';
    return 'active';
}

async function bumpStat(filter, inc, sellerId, session) {
    const update = { $inc: inc, $setOnInsert: { seller_id: sellerId } };
    const opts = { upsert: true, ...(session ? { session } : {}) };
    try {
        await AdDailyStat.updateOne(filter, update, opts);
    } catch (err) {
        // two upserts raced to create the same row: the second one now updates it
        if (err?.code === 11000 && !session) await AdDailyStat.updateOne(filter, update, opts);
        else throw err;
    }
}

// ───────────────────────────── Kafka handlers (topic oykloom.ads)

/** ad.impressions: sponsored products that were shown on one page. */
export async function recordImpressions(event) {
    const { items = [], served_at: servedAt } = event.data || {};
    const date = istDate(servedAt || event.occurredAt || new Date());
    const ids = [...new Set(items.map((i) => String(i.campaign_id)))].map(oid).filter(Boolean);
    if (!ids.length) return;
    const campaigns = await AdCampaign.find({ _id: { $in: ids } }, { seller_id: 1, product_ids: 1 }).lean();
    const byId = new Map(campaigns.map((c) => [String(c._id), c]));
    for (const item of items) {
        const c = byId.get(String(item.campaign_id));
        if (!c || !c.product_ids.includes(item.product_id)) continue; // unknown, or no longer in the campaign
        await bumpStat({ campaign_id: c._id, product_id: item.product_id, date }, { impressions: 1 }, c.seller_id);
    }
}

/**
 * ad.clicked: decide what the click costs and record it. The charge is the
 * auction's second price (what it took to beat the next ad), never more than
 * the bid when shown or the current bid, capped by what is left of that
 * day's budget; nothing when the campaign is paused or ended or the budget
 * is used up. Idempotent on click_id.
 */
export async function recordClick(event) {
    const d = event.data || {};
    if (!d.click_id || await AdClick.exists({ click_id: d.click_id })) return;

    const campaign = oid(d.campaign_id) ? await AdCampaign.findById(d.campaign_id).lean() : null;
    const productId = String(d.product_id || '');
    if (!campaign || !campaign.product_ids.includes(productId)) return; // nothing to charge it to

    const clickedAt = new Date(d.clicked_at || event.occurredAt || Date.now());
    const date = istDate(clickedAt);
    const bid = Number(d.bid) > 0 ? Number(d.bid) : campaign.cpc_bid;
    const price = Number(d.price) > 0 ? Math.min(Number(d.price), bid) : bid; // older tokens carry no price

    let charge = 0;
    let reason = null;
    const status = effectiveStatus(campaign, clickedAt);
    if (d.suspect) {
        // buyer-service flagged it (bot-like, burst, reused or misdirected token): kept, never charged.
        reason = 'invalid_click';
    } else if (status === 'paused' || status === 'ended' || status === 'scheduled') {
        reason = status === 'scheduled' ? 'paused' : status;
    } else {
        const left = round2(campaign.daily_budget - await spentOn(campaign._id, date));
        if (left <= 0) reason = 'budget';
        else charge = round2(Math.min(price, campaign.cpc_bid, left));
    }

    // GST on this click's charge, split by where the seller is (stored, so reports never guess).
    let gst = { cgst: 0, sgst: 0, igst: 0, total: 0, state_code: null };
    if (charge > 0) {
        const place = await sellerGstPlace(campaign.seller_id).catch(() => ({ intra: false, state_code: null }));
        const t = gstOn(charge, place.intra);
        gst = { cgst: t.cgst, sgst: t.sgst, igst: t.igst, total: t.gst, state_code: place.state_code || null };
    }

    const session = await mongoose.startSession();
    try {
        await session.withTransaction(async () => {
            await AdClick.create([{
                click_id: d.click_id,
                campaign_id: campaign._id,
                seller_id: campaign.seller_id,
                product_id: productId,
                placement: d.placement === 'category' ? 'category' : 'search',
                query: d.query ? String(d.query).slice(0, 100) : null,
                category_id: d.category_id ? String(d.category_id) : null,
                customer_id: d.customer_id ? String(d.customer_id) : null,
                anon_id: d.anon_id ? String(d.anon_id).slice(0, 80) : null,
                bid,
                price,
                charge,
                gst,
                not_charged_reason: reason,
                invalid_reason: d.suspect ? String(d.suspect).slice(0, 40) : null,
                date,
                clicked_at: clickedAt,
            }], { session });
            await bumpStat(
                { campaign_id: campaign._id, product_id: productId, date },
                d.suspect ? { invalid_clicks: 1 } : { clicks: 1, charged_clicks: charge > 0 ? 1 : 0, spend: charge },
                campaign.seller_id,
                session,
            );
        });
    } catch (err) {
        if (err?.code === 11000 && err?.keyPattern?.click_id) return; // redelivered click
        throw err;
    } finally {
        await session.endSession();
    }

    // Today's budget is (nearly) used up: buyer-service stops showing the
    // campaign once this reaches it through the catalog copy (about a minute).
    if (date === istDate() && campaign.budget_exhausted_on !== date) {
        const left = round2(campaign.daily_budget - await spentOn(campaign._id, date));
        if (left < 1) await AdCampaign.updateOne({ _id: campaign._id }, { budget_exhausted_on: date });
    }
}

// ───────────────────────────── ad quality (used by the auction)

const QUALITY = Object.freeze({ min: 0.7, max: 1.3, windowDays: 14, priorImpressions: 200, defaultCtr: 0.02 });

/**
 * Sets each campaign's quality_score from its click rate over the last 14
 * days compared with the marketplace average. Smoothed towards the average,
 * so a new campaign starts at 1 and a few lucky clicks don't swing it. Only
 * changed scores are written, so the buyer catalog copy isn't flooded.
 */
export async function refreshQualityScores() {
    const { fromKey, toKey } = dayRange(QUALITY.windowDays);
    const rows = await AdDailyStat.aggregate([
        { $match: { date: { $gte: fromKey, $lte: toKey } } },
        { $group: { _id: '$campaign_id', impressions: { $sum: '$impressions' }, clicks: { $sum: '$clicks' } } },
    ]);
    const total = rows.reduce((t, r) => ({ views: t.views + r.impressions, clicks: t.clicks + r.clicks }), { views: 0, clicks: 0 });
    const avgCtr = total.views >= 500 && total.clicks > 0 ? total.clicks / total.views : QUALITY.defaultCtr;
    const stats = new Map(rows.map((r) => [String(r._id), r]));
    const campaigns = await AdCampaign.find({ status: { $ne: 'ended' } }, { quality_score: 1 }).lean();
    const ops = [];
    for (const c of campaigns) {
        const r = stats.get(String(c._id)) || { impressions: 0, clicks: 0 };
        const ctr = (r.clicks + QUALITY.priorImpressions * avgCtr) / (r.impressions + QUALITY.priorImpressions);
        const score = round2(Math.min(QUALITY.max, Math.max(QUALITY.min, ctr / avgCtr)));
        if (Math.abs(score - (c.quality_score ?? 1)) >= 0.02) {
            ops.push({ updateOne: { filter: { _id: c._id }, update: { $set: { quality_score: score } } } });
        }
    }
    if (ops.length) await AdCampaign.bulkWrite(ops, { ordered: false });
    return { campaigns: campaigns.length, updated: ops.length, avg_ctr: avgCtr };
}

let qualityTimer = null;
/** Refreshes ad quality every ADS_QUALITY_INTERVAL_MS (30 min) on one instance. */
export function startAdsQualityJob() {
    if (qualityTimer) return;
    const intervalMs = Number(process.env.ADS_QUALITY_INTERVAL_MS) || 30 * 60 * 1000;
    const lease = createLease(mongoose.connection, 'seller-service:ads-quality', { ttlMs: intervalMs * 2 });
    const tick = async () => {
        try {
            if (mongoose.connection.readyState === 1 && await lease.acquire()) await refreshQualityScores();
        } catch (err) {
            console.warn(`[ads] quality refresh failed: ${err?.message || err}`);
        }
    };
    qualityTimer = setInterval(tick, intervalMs);
    qualityTimer.unref?.();
    setTimeout(tick, 20000).unref?.();
}

// ───────────────────────────── reporting

/** Daily stats rows for a seller between two YYYY-MM-DD keys. */
export function statsRows(sellerId, fromKey, toKey, extra = {}) {
    return AdDailyStat.find({ seller_id: sellerId, date: { $gte: fromKey, $lte: toKey }, ...extra }).lean();
}

/** Sums stats rows into { impressions, clicks, charged_clicks, spend } per key(row). */
export function sumBy(rows, keyOf) {
    const out = new Map();
    for (const r of rows) {
        const k = keyOf(r);
        const t = out.get(k) || { impressions: 0, clicks: 0, charged_clicks: 0, spend: 0 };
        t.impressions += r.impressions || 0;
        t.clicks += r.clicks || 0;
        t.charged_clicks += r.charged_clicks || 0;
        t.spend = round2(t.spend + (r.spend || 0));
        out.set(k, t);
    }
    return out;
}

export function withRates(t = {}) {
    const impressions = t.impressions || 0;
    const clicks = t.clicks || 0;
    const spend = round2(t.spend);
    return {
        impressions,
        clicks,
        charged_clicks: t.charged_clicks || 0,
        spend,
        // clicks can outnumber impressions when a lost page-view event or a reused page is clicked
        ctr: impressions ? Math.min(100, Math.round((clicks / impressions) * 1000) / 10) : 0,
        avg_cpc: t.charged_clicks ? round2(spend / t.charged_clicks) : 0,
        orders: t.orders || 0,
        sales: round2(t.sales),
        roas: spend > 0 && t.sales ? round2(t.sales / spend) : null,
    };
}

/** One point per day, filled with zeros. */
export function dailySeries(rows, days) {
    const byDay = sumBy(rows, (r) => r.date);
    return days.map((date) => ({ date, label: dayLabel(date), ...withRates(byDay.get(date)) }));
}

/**
 * Orders that followed an ad click: the same logged-in buyer ordered the
 * clicked product from this seller within ADS_LIMITS.attributionDays of the
 * click (the latest click gets the credit). Cancelled and rejected orders
 * don't count. Returns totals and per-campaign / per-product maps.
 */
export async function attributedOrders(sellerId, { from, to, campaignId } = {}) {
    const match = { seller_id: sellerId, clicked_at: { $gte: from, $lte: to }, customer_id: { $ne: null } };
    if (campaignId) match.campaign_id = campaignId;
    const clicks = await AdClick.find(match, { campaign_id: 1, product_id: 1, customer_id: 1, clicked_at: 1 }).lean();
    const empty = { orders: 0, sales: 0, byCampaign: new Map(), byProduct: new Map() };
    if (!clicks.length) return empty;

    const customers = [...new Set(clicks.map((c) => c.customer_id))].map(oid).filter(Boolean);
    const orders = await Order.find({
        customer_id: { $in: customers },
        createdAt: { $gte: from, $lte: new Date(to.getTime() + ADS_LIMITS.attributionDays * DAY) },
        status: { $nin: CLOSED },
    }, { customer_id: 1, createdAt: 1 }).lean();
    if (!orders.length) return empty;

    const lines = await OrderProduct.find(
        { order_id: { $in: orders.map((o) => o._id) }, sellerId },
        { order_id: 1, productId: 1, total: 1 },
    ).lean();
    const orderOf = new Map(orders.map((o) => [String(o._id), o]));

    const byCampaign = new Map();
    const byProduct = new Map();
    const allOrders = new Set();
    let sales = 0;
    const add = (map, key, orderId, value) => {
        const t = map.get(key) || { orders: new Set(), sales: 0 };
        t.orders.add(orderId);
        t.sales = round2(t.sales + value);
        map.set(key, t);
    };
    for (const line of lines) {
        const order = orderOf.get(String(line.order_id));
        if (!order) continue;
        const placed = new Date(order.createdAt).getTime();
        const click = clicks
            .filter((c) => c.customer_id === String(order.customer_id) && c.product_id === line.productId
                && new Date(c.clicked_at).getTime() <= placed && placed - new Date(c.clicked_at).getTime() <= ADS_LIMITS.attributionDays * DAY)
            .sort((a, b) => new Date(b.clicked_at) - new Date(a.clicked_at))[0];
        if (!click) continue;
        const orderId = String(order._id);
        const value = Number(line.total) || 0;
        allOrders.add(orderId);
        sales = round2(sales + value);
        add(byCampaign, String(click.campaign_id), orderId, value);
        add(byProduct, `${click.campaign_id}:${line.productId}`, orderId, value);
    }
    const flat = (m) => new Map([...m].map(([k, v]) => [k, { orders: v.orders.size, sales: v.sales }]));
    return { orders: allOrders.size, sales, byCampaign: flat(byCampaign), byProduct: flat(byProduct) };
}

/** Charged clicks not yet taken from a payout. */
export async function unbilledClicks(sellerId) {
    return AdClick.find({ seller_id: sellerId, charge: { $gt: 0 }, billed_payment_id: null }, { _id: 1, charge: 1 }).lean();
}

/** For the Payments page: last 30 days of ads, and what the next payout will take. */
export async function adsPaymentSummary(sellerId) {
    const since = new Date(Date.now() - 30 * DAY);
    const sid = oid(sellerId);
    const [recent, unbilled, active] = await Promise.all([
        AdClick.aggregate([
            { $match: { seller_id: sid, clicked_at: { $gte: since } } },
            { $group: { _id: null, spend: { $sum: '$charge' }, clicks: { $sum: 1 } } },
        ]),
        unbilledClicks(sid),
        AdCampaign.countDocuments({ seller_id: sid, status: 'active' }),
    ]);
    return {
        spend_30d: round2(recent[0]?.spend),
        clicks_30d: recent[0]?.clicks || 0,
        active_campaigns: active,
        unbilled: round2(unbilled.reduce((t, c) => t + c.charge, 0)),
    };
}
