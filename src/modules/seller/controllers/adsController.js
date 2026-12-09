import mongoose from 'mongoose';
import AdCampaign from '../../../models/ads/adCampaign.js';
import Product from '../../../models/products/product.js';
import Titles from '../../../models/products/productDescription.js';
import Images from '../../../models/products/productImage.js';
import ProductMeta from '../../../models/products/productMeta.js';
import ProductCombination from '../../../models/products/productCombination.js';
import ProductPrice from '../../../models/products/productPrice.js';
import ProductSellerSKU from '../../../models/products/productSellerSku.js';
import Category from '../../../models/products/category.js';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';
import {
    ADS_LIMITS, istDate, round2, dayRange, spentOn, effectiveStatus,
    statsRows, sumBy, withRates, dailySeries, attributedOrders, unbilledClicks,
} from '../../../services/ads/adsService.js';

/*
 * Sponsored listings, seller panel (/v1/seller/ads). A campaign promotes some
 * of the seller's own products at the top of matching search results and
 * category pages on the buyer website; the seller pays per click, never more
 * than the CPC bid and never past the daily budget. Every handler scopes by
 * req.user._id.
 */

const RANGES = [7, 30, 90];
const PLACEMENTS = ['search', 'category'];
const STATUS_TEXT = {
    'in-review': 'Waiting for approval',
    draft: 'Draft, not submitted',
    varification_failed: 'Rejected in review',
    suspended: 'Suspended by Oykloom',
    archived: 'Archived',
};

const toNumber = (v) => {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'object') v = v.$numberDecimal ?? v.toString(); // Decimal128
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};
const sellerOf = (req) => new mongoose.Types.ObjectId(String(req.user._id));

class InputError extends Error {}

/** Title, picture, price, stock and "is it showing" for some of the seller's products. */
async function productCards(ids) {
    const list = [...new Set(ids)];
    if (!list.length) return new Map();
    const [products, titles, images, metas, combos, prices] = await Promise.all([
        Product.find({ product_id: { $in: list } }, { product_id: 1, status: 1, deleted_at: 1, category_id: 1 }).lean(),
        Titles.find({ product_id: { $in: list } }, { product_id: 1, title: 1, language: 1 }).lean(),
        Images.find({ product_id: { $in: list } }, { product_id: 1, thumbnail_image: 1, gallery_images: 1 }).lean(),
        ProductMeta.find({ product_id: { $in: list } }, { product_id: 1, stock: 1 }).lean(),
        ProductCombination.find({ product_id: { $in: list } }, { product_id: 1, stock: 1, price: 1 }).lean(),
        ProductPrice.find({ product_id: { $in: list } }, { product_id: 1, selling_price: 1 }).lean(),
    ]);
    const productOf = new Map(products.map((p) => [p.product_id, p]));
    const imageOf = new Map(images.map((i) => [i.product_id, i]));
    const metaOf = new Map(metas.map((m) => [m.product_id, m]));
    const priceOf = new Map(prices.map((p) => [p.product_id, p]));

    const out = new Map();
    for (const id of list) {
        const p = productOf.get(id);
        const t = titles.filter((x) => x.product_id === id);
        const variants = combos.filter((c) => c.product_id === id);
        const stock = variants.length
            ? variants.reduce((n, c) => n + (Number(c.stock) || 0), 0)
            : Number(metaOf.get(id)?.stock) || 0;
        const variantPrices = variants.map((c) => toNumber(c.price)).filter((n) => n !== null);
        const price = variantPrices.length ? Math.min(...variantPrices) : toNumber(priceOf.get(id)?.selling_price);
        const img = imageOf.get(id);

        let reason = null;
        if (!p || p.deleted_at) reason = 'Product deleted';
        else if (p.status !== 'published') reason = STATUS_TEXT[p.status] || 'Not live';
        else if (stock <= 0) reason = 'Out of stock';

        out.set(id, {
            product_id: id,
            title: (t.find((d) => d.language === 'en') || t[0])?.title || 'Untitled product',
            thumbnail: img?.thumbnail_image || img?.gallery_images?.[0] || null,
            status: p?.status || 'deleted',
            category_id: p?.category_id ? String(p.category_id) : null,
            price,
            stock,
            has_variants: variants.length > 0,
            serving: !reason,
            not_serving_reason: reason,
        });
    }
    return out;
}

/** Checks and normalises a campaign body. partial: only the fields sent. */
async function readCampaign(body, sellerId, { partial = false, current = null } = {}) {
    const has = (k) => body[k] !== undefined;
    const out = {};

    if (!partial || has('name')) {
        const name = String(body.name ?? '').trim();
        if (!name) throw new InputError('Give the campaign a name');
        if (name.length > 80) throw new InputError('Keep the name under 80 characters');
        out.name = name;
    }

    if (!partial || has('product_ids')) {
        const ids = Array.isArray(body.product_ids) ? [...new Set(body.product_ids.map((x) => String(x).trim()).filter(Boolean))] : [];
        if (!ids.length) throw new InputError('Pick at least one product to promote');
        if (ids.length > ADS_LIMITS.maxProducts) throw new InputError(`A campaign can promote up to ${ADS_LIMITS.maxProducts} products`);
        const owned = await ProductSellerSKU.find({ seller_id: sellerId, product_id: { $in: ids } }, { product_id: 1 }).lean();
        const ownedIds = new Set(owned.map((o) => o.product_id));
        if (ids.some((id) => !ownedIds.has(id))) throw new InputError('You can only promote your own products');
        const gone = await Product.find({ product_id: { $in: ids }, $or: [{ deleted_at: { $ne: null } }, { status: 'archived' }] }, { product_id: 1 }).lean();
        if (gone.length) throw new InputError('Archived or deleted products cannot be promoted. Remove them from the list.');
        out.product_ids = ids;
    }

    if (!partial || has('placements')) {
        const list = Array.isArray(body.placements) ? [...new Set(body.placements)].filter((x) => PLACEMENTS.includes(x)) : [];
        if (!list.length) throw new InputError('Choose where the ads show: search results, category pages or both');
        out.placements = list;
    }

    if (!partial || has('keywords')) {
        const raw = Array.isArray(body.keywords) ? body.keywords : String(body.keywords || '').split(',');
        const words = [...new Set(raw.map((k) => String(k).trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean))];
        if (words.length > ADS_LIMITS.maxKeywords) throw new InputError(`Use up to ${ADS_LIMITS.maxKeywords} keywords`);
        const bad = words.find((k) => k.length < 2 || k.length > 40);
        if (bad) throw new InputError(`Keywords must be 2 to 40 characters ("${bad.slice(0, 40)}")`);
        out.keywords = words;
    }

    const cpc = has('cpc_bid') || !partial ? round2(body.cpc_bid) : current?.cpc_bid;
    if (!partial || has('cpc_bid')) {
        if (!(cpc >= ADS_LIMITS.minCpc && cpc <= ADS_LIMITS.maxCpc)) {
            throw new InputError(`Cost per click must be between ₹${ADS_LIMITS.minCpc} and ₹${ADS_LIMITS.maxCpc}`);
        }
        out.cpc_bid = cpc;
    }

    if (!partial || has('daily_budget') || has('cpc_bid')) {
        const budget = has('daily_budget') || !partial ? round2(body.daily_budget) : current?.daily_budget;
        if (!(budget >= ADS_LIMITS.minDailyBudget && budget <= ADS_LIMITS.maxDailyBudget)) {
            throw new InputError(`Daily budget must be between ₹${ADS_LIMITS.minDailyBudget} and ₹${ADS_LIMITS.maxDailyBudget.toLocaleString('en-IN')}`);
        }
        if (budget < cpc) throw new InputError('The daily budget must be at least one click (the cost per click)');
        if (!partial || has('daily_budget')) out.daily_budget = budget;
    }

    if (!partial || has('start_date') || has('end_date')) {
        const when = (v) => {
            if (v === null || v === '') return null;
            const d = new Date(v);
            if (Number.isNaN(d.getTime())) throw new InputError('Dates must be valid');
            return d;
        };
        const start = has('start_date') ? when(body.start_date) || new Date() : current?.start_date || new Date();
        const end = has('end_date') ? when(body.end_date) : current?.end_date || null;
        if (end && end <= start) throw new InputError('The end date must be after the start date');
        if (end && end <= new Date()) throw new InputError('The end date must be in the future');
        if (!partial || has('start_date')) out.start_date = start;
        if (!partial || has('end_date')) out.end_date = end;
    }

    return out;
}

const campaignRow = (c, extra = {}) => ({
    _id: c._id,
    name: c.name,
    status: c.status,
    effective_status: effectiveStatus(c),
    product_ids: c.product_ids,
    placements: c.placements,
    keywords: c.keywords,
    cpc_bid: c.cpc_bid,
    daily_budget: c.daily_budget,
    start_date: c.start_date,
    end_date: c.end_date,
    ended_at: c.ended_at || null,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    ...extra,
});

async function ownCampaign(req, res) {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
        sendError(res, 'Campaign not found', null, 404);
        return null;
    }
    const c = await AdCampaign.findOne({ _id: id, seller_id: sellerOf(req) }).lean();
    if (!c) sendError(res, 'Campaign not found', null, 404);
    return c;
}

const fail = (res, err, what) => {
    if (err instanceof InputError) return sendError(res, err.message, null, 400);
    console.error(`ads ${what}:`, err);
    return sendError(res, `Could not ${what}`, err.message, 500);
};

// ───────────────────────────── overview

/** GET /ads/overview?days=7|30|90 — totals, daily chart, every campaign with its numbers. */
export const getAdsOverview = async (req, res) => {
    try {
        const sellerId = sellerOf(req);
        const days = RANGES.includes(Number(req.query.days)) ? Number(req.query.days) : 30;
        const range = dayRange(days);
        const today = istDate();

        const [campaigns, rows, attribution, todayRows, unbilled] = await Promise.all([
            AdCampaign.find({ seller_id: sellerId }).sort({ createdAt: -1 }).lean(),
            statsRows(sellerId, range.fromKey, range.toKey),
            attributedOrders(sellerId, { from: range.from, to: range.to }),
            statsRows(sellerId, today, today),
            unbilledClicks(sellerId),
        ]);
        const cards = await productCards(campaigns.flatMap((c) => c.product_ids));

        const all = sumBy(rows, () => 'all').get('all');
        const byCampaign = sumBy(rows, (r) => String(r.campaign_id));
        const todayByCampaign = sumBy(todayRows, (r) => String(r.campaign_id));
        const running = campaigns.filter((c) => ['active', 'budget_reached'].includes(effectiveStatus(c)));

        return sendSuccess(res, 'Ads overview', {
            range: { days, from: range.fromKey, to: range.toKey },
            totals: withRates({ ...all, orders: attribution.orders, sales: attribution.sales }),
            today: {
                spend: round2(todayRows.reduce((t, r) => t + (r.spend || 0), 0)),
                budget: round2(running.reduce((t, c) => t + c.daily_budget, 0)),
            },
            series: dailySeries(rows, range.list),
            campaigns: campaigns.map((c) => {
                const id = String(c._id);
                const live = c.product_ids.filter((p) => cards.get(p)?.serving).length;
                return campaignRow(c, {
                    products_total: c.product_ids.length,
                    products_live: live,
                    spend_today: round2(todayByCampaign.get(id)?.spend),
                    stats: withRates({ ...byCampaign.get(id), ...attribution.byCampaign.get(id) }),
                    preview: c.product_ids.slice(0, 3).map((p) => cards.get(p)?.thumbnail).filter(Boolean),
                });
            }),
            unbilled: round2(unbilled.reduce((t, c) => t + c.charge, 0)),
            limits: ADS_LIMITS,
        });
    } catch (err) {
        return fail(res, err, 'load your ads');
    }
};

// ───────────────────────────── one campaign

/** GET /ads/campaigns/:id?days= — the campaign, its products with numbers and why any are not showing. */
export const getCampaign = async (req, res) => {
    try {
        const c = await ownCampaign(req, res);
        if (!c) return;
        const days = RANGES.includes(Number(req.query.days)) ? Number(req.query.days) : 30;
        const range = dayRange(days);
        const sellerId = sellerOf(req);

        const [rows, attribution, cards, spendToday] = await Promise.all([
            statsRows(sellerId, range.fromKey, range.toKey, { campaign_id: c._id }),
            attributedOrders(sellerId, { from: range.from, to: range.to, campaignId: c._id }),
            productCards(c.product_ids),
            spentOn(c._id),
        ]);
        const byProduct = sumBy(rows, (r) => r.product_id);
        const all = sumBy(rows, () => 'all').get('all');

        return sendSuccess(res, 'Campaign', {
            range: { days, from: range.fromKey, to: range.toKey },
            campaign: campaignRow(c, {
                spend_today: spendToday,
                budget_left_today: Math.max(0, round2(c.daily_budget - spendToday)),
                stats: withRates({ ...all, ...attribution.byCampaign.get(String(c._id)) }),
            }),
            series: dailySeries(rows, range.list),
            products: c.product_ids.map((pid) => ({
                ...cards.get(pid),
                stats: withRates({ ...byProduct.get(pid), ...attribution.byProduct.get(`${c._id}:${pid}`) }),
            })),
            limits: ADS_LIMITS,
        });
    } catch (err) {
        return fail(res, err, 'load the campaign');
    }
};

// ───────────────────────────── create / edit / status

export const createCampaign = async (req, res) => {
    try {
        const sellerId = sellerOf(req);
        const data = await readCampaign(req.body || {}, sellerId);
        const c = await AdCampaign.create({ ...data, seller_id: sellerId, status: 'active' });
        return sendSuccess(res, 'Campaign created. Your products start showing as Sponsored within about a minute.', campaignRow(c.toObject()), 201);
    } catch (err) {
        return fail(res, err, 'create the campaign');
    }
};

export const updateCampaign = async (req, res) => {
    try {
        const c = await ownCampaign(req, res);
        if (!c) return;
        if (c.status === 'ended') return sendError(res, 'This campaign has ended and can no longer be changed. Create a new one instead.', null, 409);

        const data = await readCampaign(req.body || {}, c.seller_id, { partial: true, current: c });
        if (!Object.keys(data).length) return sendError(res, 'Nothing to change', null, 400);

        const update = { $set: data };
        // A bigger budget brings a campaign that ran out today back for the rest of the day.
        if (c.budget_exhausted_on === istDate() && data.daily_budget !== undefined) {
            const spent = await spentOn(c._id);
            if (data.daily_budget - spent >= 1) update.$set.budget_exhausted_on = null;
        }
        const saved = await AdCampaign.findOneAndUpdate({ _id: c._id, seller_id: c.seller_id }, update, { new: true }).lean();
        return sendSuccess(res, 'Campaign saved. Changes reach the marketplace within about a minute.', campaignRow(saved));
    } catch (err) {
        return fail(res, err, 'save the campaign');
    }
};

/** PATCH /ads/campaigns/:id/status { status: active | paused | ended } — ending is final. */
export const setCampaignStatus = async (req, res) => {
    try {
        const c = await ownCampaign(req, res);
        if (!c) return;
        const { status } = req.body || {};
        if (!['active', 'paused', 'ended'].includes(status)) return sendError(res, 'Status must be active, paused or ended', null, 400);
        if (c.status === 'ended') return sendError(res, 'This campaign has already ended', null, 409);
        if (status === c.status) return sendSuccess(res, 'No change', campaignRow(c));
        if (status === 'active' && c.end_date && new Date(c.end_date) <= new Date()) {
            return sendError(res, 'The end date has passed. Change the end date before resuming.', null, 409);
        }

        const set = { status };
        if (status === 'ended') set.ended_at = new Date();
        const saved = await AdCampaign.findOneAndUpdate(
            { _id: c._id, seller_id: c.seller_id, status: { $ne: 'ended' } },
            { $set: set },
            { new: true },
        ).lean();
        if (!saved) return sendError(res, 'This campaign has already ended', null, 409);
        const message = {
            active: 'Campaign resumed. Your products show again within about a minute.',
            paused: 'Campaign paused. Ads stop within about a minute; clicks after that are not charged.',
            ended: 'Campaign ended.',
        }[status];
        return sendSuccess(res, message, campaignRow(saved));
    } catch (err) {
        return fail(res, err, 'change the campaign status');
    }
};

// ───────────────────────────── bid suggestion

/**
 * GET /ads/suggest-cpc?product_ids=a,b — what other sellers bid on running
 * campaigns in the same categories (or anywhere, if none), so the seller has
 * a real reference point. Falls back to a starting value when nobody is
 * advertising yet.
 */
export const suggestCpc = async (req, res) => {
    try {
        const sellerId = sellerOf(req);
        const ids = String(req.query.product_ids || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, ADS_LIMITS.maxProducts);
        const own = ids.length
            ? await Product.find({ product_id: { $in: ids } }, { category_id: 1 }).lean()
            : [];
        const categoryIds = [...new Set(own.map((p) => String(p.category_id || '')).filter((x) => mongoose.isValidObjectId(x)))];

        const now = new Date();
        const running = (await AdCampaign.find(
            { seller_id: { $ne: sellerId }, status: 'active', start_date: { $lte: now }, $or: [{ end_date: null }, { end_date: { $gt: now } }] },
            { product_ids: 1, cpc_bid: 1 },
        ).lean());

        let basis = 'default';
        let bids = [];
        if (running.length && categoryIds.length) {
            const inCategory = await Product.find(
                { product_id: { $in: running.flatMap((c) => c.product_ids) }, category_id: { $in: categoryIds } },
                { product_id: 1 },
            ).lean();
            const set = new Set(inCategory.map((p) => p.product_id));
            bids = running.filter((c) => c.product_ids.some((p) => set.has(p))).map((c) => c.cpc_bid);
            if (bids.length) basis = 'category';
        }
        if (!bids.length && running.length) {
            bids = running.map((c) => c.cpc_bid);
            basis = 'marketplace';
        }

        const clamp = (n) => Math.min(ADS_LIMITS.maxCpc, Math.max(ADS_LIMITS.minCpc, n));
        bids.sort((a, b) => a - b);
        const median = bids.length ? bids[Math.floor(bids.length / 2)] : null;
        const categories = categoryIds.length ? await Category.find({ _id: { $in: categoryIds } }, { name: 1 }).lean() : [];

        return sendSuccess(res, 'Suggested cost per click', {
            basis,
            suggested: median === null ? 5 : clamp(Math.ceil(median)),
            low: bids.length ? bids[0] : null,
            high: bids.length ? bids[bids.length - 1] : null,
            competing_campaigns: bids.length,
            categories: categories.map((c) => c.name),
            limits: ADS_LIMITS,
        });
    } catch (err) {
        return fail(res, err, 'suggest a bid');
    }
};
