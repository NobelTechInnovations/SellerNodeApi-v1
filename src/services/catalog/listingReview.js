import crypto from 'crypto';
import mongoose from 'mongoose';
import { createLease, sleep } from '@oykloom/events';
import Product from '../../models/products/product.js';
import ProductDescription from '../../models/products/productDescription.js';
import ProductImage from '../../models/products/productImage.js';
import ProductMeta from '../../models/products/productMeta.js';
import ProductPrice from '../../models/products/productPrice.js';
import ProductCombination from '../../models/products/productCombination.js';
import ProductVariation from '../../models/products/productVariation.js';
import ProductSellerSKU from '../../models/products/productSellerSku.js';
import Category from '../../models/products/category.js';
import CategoryAttribute from '../../models/products/categoryAttribute.js';
import '../../models/products/attribute.js'; // registers the model behind CategoryAttribute.attribute_id
import User from '../../models/users/user.js';
import SellerBusinessDetails from '../../models/users/sellerBusinessDetails.js';
import ListingCheck from '../../models/products/listingCheck.js';
import { aiSetup, completeJson } from '../ai/ai.js';
import { indexProductToAlgolia, removeProductFromAlgolia } from '../../utils/algoliaService.js';

/*
 * Automatic listing review. A product that goes "in-review" (a seller's save or
 * submit, or a partner app's upsert) is checked here instead of waiting for
 * Oykloom's team:
 *
 *   1. Rules: title, a photo, an open category, prices, the category's required
 *      attributes, no contact details or links, no "first copy" style wording.
 *      A broken rule sends the listing back to the seller with the reasons
 *      (status varification_failed, shown as "Needs fixing").
 *   2. Seller: a seller account that isn't approved yet holds the listing; it
 *      goes live by itself once Oykloom approves the seller.
 *   3. AI (when staff have set it up, Settings ▸ AI): a policy check for items
 *      that can't be sold, likely counterfeits, abuse or off-platform contact.
 *      A flag holds the listing for Oykloom's team; nothing is rejected by AI
 *      alone. If the AI is down, it is tried 3 times and then the rules decide.
 *   4. Everything else is published straight away.
 *
 * Staff can still approve, reject or suspend any listing in the admin panel;
 * a staff rejection is kept until the seller changes the listing.
 * Results live in ListingCheck (not on the product, which buyer-service copies).
 */

const TITLE_MIN = 5;
const TITLE_MAX = 200;
const AI_TRIES = 3;
const AI_RETRY_MS = 3 * 60 * 1000;

const COPY_WORDS = /\b(first[\s-]?copy|master[\s-]?copy|mirror[\s-]?copy|1\s*:\s*1\s+(?:copy|replica)|7a\s+(?:quality|copy)|aaa\s+replica|counterfeit|knock[\s-]?off)\b/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i;
const LINK = /\b(?:https?:\/\/|www\.)[^\s]+/i;
const PHONE_WITH_WORD = /\b(?:call|whats\s*app|phone|mobile|contact|tel)\b[^0-9+]{0,20}\+?\d[\d\s().-]{8,}\d/i;
const PHONE_INTL = /(?:^|[\s(])\+\d{1,3}[\s-]?\d[\d\s-]{7,13}\d\b/;

const toNumber = (v) => {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'object') v = v.$numberDecimal ?? v.toString(); // Decimal128 from .lean()
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

/** The visible text of the seller's HTML section. */
export function htmlText(html) {
    return String(html || '')
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/\s+/g, ' ')
        .trim();
}

const variantPairs = (variant) => {
    const v = variant instanceof Map ? Object.fromEntries(variant) : (variant || {});
    return Object.entries(v).map(([name, x]) => [name, String(x?.value ?? x ?? '')]);
};

/** Everything the review looks at, for one product. */
export async function loadListing(product) {
    const id = product.product_id;
    const [text, anyText, images, meta, price, combos, variation, link] = await Promise.all([
        ProductDescription.findOne({ product_id: id, language: 'en' }).lean(),
        ProductDescription.findOne({ product_id: id }).lean(),
        ProductImage.findOne({ product_id: id }).lean(),
        ProductMeta.findOne({ product_id: id }).lean(),
        ProductPrice.findOne({ product_id: id }).lean(),
        ProductCombination.find({ product_id: id }).lean(),
        ProductVariation.findOne({ product_id: id }).lean(),
        ProductSellerSKU.findOne({ product_id: id }).lean(),
    ]);

    // Category path, root → leaf, and the attributes mapped anywhere on it.
    const path = [];
    let category = product.category_id ? await Category.findById(product.category_id).lean() : null;
    for (let c = category, depth = 0; c && depth < 10; depth += 1) {
        path.unshift(c);
        c = c.parent ? await Category.findById(c.parent).lean() : null;
    }
    const mapped = path.length
        ? await CategoryAttribute.find({ category_id: { $in: path.map((c) => c._id) } }).populate('attribute_id').lean()
        : [];
    const required = new Map();
    for (const m of mapped) {
        const a = m.attribute_id;
        if (a && (a.isRequired || m.is_required)) required.set(String(a._id), a.name);
    }

    const [seller, business] = link ? await Promise.all([
        User.findById(link.seller_id).select('name status').lean(),
        SellerBusinessDetails.findOne({ seller_id: link.seller_id }).select('business_name currency').lean(),
    ]) : [null, null];

    return {
        product,
        title: String((text || anyText)?.title || '').trim(),
        description: String((text || anyText)?.description || '').trim(),
        html: htmlText((text || anyText)?.html_description),
        images: [images?.thumbnail_image, ...(images?.gallery_images || [])].filter((u) => typeof u === 'string' && u.trim()),
        category,
        path,
        required,
        attributes: (meta?.attributes || []).filter((a) => a?.name).map((a) => ({ id: a.attributeId ? String(a.attributeId) : null, name: String(a.name), value: String(a.value ?? '').trim() })),
        variationAttrs: (variation?.attributes || []).map((a) => ({ id: String(a.attributeId), name: a.name, values: (a.values || []).map((v) => v.value) })),
        mrp: toNumber(price?.mrp),
        selling: toNumber(price?.selling_price),
        combos: combos.map((c) => ({ pairs: variantPairs(c.variant), price: toNumber(c.price) })),
        hasMeta: Boolean(meta),
        seller: seller ? { id: String(seller._id), name: business?.business_name || seller.name || '', status: seller.status } : null,
        currency: business?.currency || '',
    };
}

/** A fingerprint of what the review judged: a changed listing is checked again. */
export function contentHash(l) {
    const data = [
        l.title, l.description, l.html, l.images, String(l.product.category_id || ''), l.product.brand || '', l.product.condition || '',
        l.attributes.map((a) => [a.name, a.value]).sort(),
        l.mrp, l.selling,
        l.combos.map((c) => [c.pairs.map((p) => p.join('=')).sort().join('|'), c.price]).sort(),
    ];
    return crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');
}

/** What the seller has to change. Empty when the rules pass. */
export function ruleProblems(l) {
    const fix = [];
    if (!l.title) fix.push('Add a product title.');
    else if (l.title.length < TITLE_MIN) fix.push('Make the title longer: name the product and its key detail.');
    else if (l.title.length > TITLE_MAX) fix.push(`Shorten the title to ${TITLE_MAX} characters or fewer.`);

    if (!l.images.length) fix.push('Add at least one product photo.');

    if (!l.category) fix.push('Choose a category.');
    else if (l.path.some((c) => c.status === 'inactive')) fix.push(`The category “${l.category.name}” is closed. Choose another category.`);

    if (!l.hasMeta) fix.push('Add the price and stock.');
    else if (l.combos.length) {
        if (!(l.mrp > 0)) fix.push('Enter the MRP.');
        else if (l.combos.some((c) => !(c.price > 0) || c.price > l.mrp)) fix.push('Give every variant a price above 0 and not more than the MRP.');
    } else if (!(l.mrp > 0) || !(l.selling > 0)) fix.push('Enter the selling price and MRP.');
    else if (l.selling > l.mrp) fix.push('The selling price can’t be more than the MRP.');

    if (l.required.size) {
        const filled = (id, name) => l.attributes.some((a) => (a.id === id || a.name.toLowerCase() === name.toLowerCase()) && a.value)
            || l.variationAttrs.some((a) => (a.id === id || String(a.name).toLowerCase() === name.toLowerCase()) && a.values.length)
            || l.combos.some((c) => c.pairs.some(([n, v]) => n.toLowerCase() === name.toLowerCase() && v));
        const missing = [...l.required].filter(([id, name]) => !filled(id, name)).map(([, name]) => name);
        if (missing.length) fix.push(`Fill in ${missing.join(', ')}.`);
    }

    const texts = [l.title, l.description, l.html, l.product.brand || '', ...l.attributes.map((a) => a.value)].join('\n');
    if (EMAIL.test(texts) || LINK.test(texts) || PHONE_WITH_WORD.test(texts) || PHONE_INTL.test(texts)) {
        fix.push('Remove phone numbers, email addresses and website links from the title, description and details. Buyers contact you through Oykloom.');
    }
    const copy = texts.match(COPY_WORDS);
    if (copy) fix.push(`Oykloom only sells genuine products. Remove “${copy[0]}” and list only items you have the right to sell.`);
    return fix;
}

const POLICY_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['ok', 'problems'],
    properties: {
        ok: { type: 'boolean' },
        problems: { type: 'array', items: { type: 'string' } },
    },
};

const POLICY_SYSTEM = [
    'You check product listings on Oykloom, an online marketplace, before they go live. Most listings are ordinary products and are fine: answer ok true for them.',
    'Answer ok false only when one of these is clearly true:',
    '- It sells something Oykloom does not allow: weapons, ammunition, explosives, drugs or drug equipment, prescription-only medicines, tobacco, vapes, alcohol, adult sexual products or content, live animals, wildlife parts, human body parts, hazardous chemicals, stolen goods, or fake documents or money.',
    '- It looks like a counterfeit or an unauthorised copy of a brand, for example a luxury brand at a price far below the real one, or "copy", "replica" or "inspired by" next to a brand name.',
    '- The text is hateful, sexual, violent or abusive.',
    '- It asks buyers to contact or pay the seller outside Oykloom.',
    '- The title, brand, category and description clearly describe different things, or it makes false claims such as curing illness.',
    'Do not flag style, grammar, short text or missing details. Write each problem as one short, plain sentence for Oykloom’s review team.',
].join('\n');

function listingFacts(l) {
    const money = (n) => (n === null ? '—' : `${n}${l.currency ? ` ${l.currency}` : ''}`);
    const variants = l.variationAttrs.length
        ? l.variationAttrs.map((a) => `${a.name}: ${a.values.join(', ')}`).join('; ')
        : '';
    return [
        `Title: ${l.title.slice(0, 300)}`,
        l.product.brand ? `Brand: ${String(l.product.brand).slice(0, 100)}` : 'Brand: (none given)',
        `Category: ${l.path.map((c) => c.name).join(' › ') || '(none)'}`,
        `Condition: ${l.product.condition || 'new'}`,
        `Price: ${money(l.combos.length ? Math.min(...l.combos.map((c) => c.price ?? Infinity)) : l.selling)} (MRP ${money(l.mrp)})`,
        variants ? `Variants: ${variants.slice(0, 500)}` : '',
        l.attributes.length ? `Details: ${l.attributes.map((a) => `${a.name}: ${a.value}`).join('; ').slice(0, 1000)}` : '',
        `Seller: ${String(l.seller?.name || '').slice(0, 100)}`,
        `Description:\n${l.description.slice(0, 4000) || '(none)'}`,
        l.html ? `Seller's page section:\n${l.html.slice(0, 3000)}` : '',
    ].filter(Boolean).join('\n');
}

/** passed | flagged (problems) | declined | error (message) */
async function aiVerdict(l, setup, logger) {
    try {
        const json = await completeJson({ system: POLICY_SYSTEM, prompt: listingFacts(l), schema: POLICY_SCHEMA, effort: 'low', setup, timeoutMs: 60 * 1000 });
        const problems = (Array.isArray(json.problems) ? json.problems : [])
            .map((p) => String(p || '').trim()).filter(Boolean).map((p) => p.slice(0, 300)).slice(0, 5);
        if (json.ok === true) return { state: 'passed' };
        return { state: 'flagged', problems: problems.length ? problems : ['The AI check found a possible problem but gave no reason.'] };
    } catch (err) {
        if (err.code === 'declined') return { state: 'declined', problems: ['The AI would not check this listing. Look at it yourself.'] };
        logger.warn(`[listing-review] AI check failed for ${l.product.product_id}: ${err.message}`);
        return { state: 'error', message: err.code === 'key_rejected' ? 'the AI key was not accepted (Settings ▸ AI)' : 'the AI service did not answer' };
    }
}

function syncSearch(product) {
    if (!process.env.ALGOLIA_APP_ID || !process.env.ALGOLIA_API_KEY) return;
    const job = product.status === 'published' ? indexProductToAlgolia(product) : removeProductFromAlgolia(product.product_id);
    Promise.resolve(job).catch((err) => console.warn(`[search-index] ${product.product_id}: ${err.message}`));
}

async function runReview(productId, { ai: aiMode = 'inline', logger = console } = {}) {
    const product = await Product.findOne({ product_id: productId, deleted_at: null }).lean();
    if (!product || product.status !== 'in-review') return null;
    const [listing, prior] = await Promise.all([loadListing(product), ListingCheck.findOne({ product_id: productId }).lean()]);
    const hash = contentHash(listing);
    const sameContent = prior?.hash === hash;
    const base = { hash, reasons: [], flags: [], hold: null, by: 'auto', note: '', staff_id: null, ai: 'off', ai_tries: 0 };
    const fix = ruleProblems(listing);

    let next = 'in-review';
    let check;
    let followUp = false;
    if (sameContent && prior.by === 'staff' && prior.result === 'fix') {
        // Sent again unchanged after Oykloom's team asked for changes.
        next = 'varification_failed';
        check = { ...base, result: 'fix', by: 'staff', note: prior.note, staff_id: prior.staff_id, reasons: [prior.note || 'Change the listing as Oykloom’s team asked, then send it again.'] };
    } else if (fix.length) {
        next = 'varification_failed';
        check = { ...base, result: 'fix', reasons: fix };
    } else if (listing.seller?.status !== 'active') {
        check = { ...base, result: 'held', hold: 'seller', flags: ['The seller account isn’t approved yet.'] };
    } else {
        const setup = await aiSetup();
        if (!setup || !setup.review) {
            next = 'published';
            check = { ...base, result: 'live' };
        } else if (sameContent && prior.by === 'auto' && ['flagged', 'declined'].includes(prior.ai)) {
            // The AI already flagged exactly this: no second call.
            check = { ...base, result: 'held', hold: 'ai', flags: prior.flags, ai: prior.ai };
        } else if (aiMode === 'background') {
            check = { ...base, result: 'waiting', ai: 'pending', ai_tries: sameContent ? prior.ai_tries || 0 : 0 };
            followUp = true;
        } else {
            const verdict = await aiVerdict(listing, setup, logger);
            const tries = (sameContent ? prior.ai_tries || 0 : 0) + 1;
            if (verdict.state === 'passed') {
                next = 'published';
                check = { ...base, result: 'live', ai: 'passed' };
            } else if (verdict.state === 'flagged' || verdict.state === 'declined') {
                check = { ...base, result: 'held', hold: 'ai', flags: verdict.problems, ai: verdict.state };
            } else if (tries < AI_TRIES) {
                check = { ...base, result: 'waiting', ai: 'error', ai_tries: tries, flags: [`AI check not done yet: ${verdict.message}.`] };
            } else {
                next = 'published';
                check = { ...base, result: 'live', ai: 'error', ai_tries: tries, flags: [`Published on the rules alone: ${verdict.message}.`] };
            }
        }
    }

    // Written only if nobody changed the product meanwhile; otherwise the next run checks the new version.
    const now = new Date();
    let contentAt = product.updatedAt;
    if (next !== 'in-review') {
        const res = await Product.updateOne(
            { _id: product._id, status: 'in-review', updatedAt: product.updatedAt },
            { $set: { status: next, updatedAt: now } },
            { timestamps: false },
        );
        if (!res.modifiedCount) return { status: 'in-review', stale: true };
        contentAt = now;
        syncSearch({ ...product, status: next, updatedAt: now });
    } else if (!(await Product.exists({ _id: product._id, status: 'in-review', updatedAt: product.updatedAt }))) {
        return { status: 'in-review', stale: true };
    }
    await ListingCheck.updateOne(
        { product_id: productId },
        { $set: { ...check, content_at: contentAt, checked_at: now } },
        { upsert: true },
    );
    if (next !== 'in-review') logger.log(`[listing-review] ${productId}: ${next}${check.reasons.length ? ` (${check.reasons.length} to fix)` : ''}`);
    return { status: next, check, followUp };
}

const running = new Set();

/**
 * Checks one in-review product now. ai: 'background' answers right after the rules
 * and runs the AI check just after (a seller's save shouldn't wait for it);
 * 'inline' waits for the AI. Returns { status, check } or null when there was
 * nothing to do (not in review, or already being checked).
 */
export async function reviewListing(productId, { ai = 'inline', logger = console } = {}) {
    if (!productId || running.has(productId)) return null;
    running.add(productId);
    let out;
    try {
        out = await runReview(productId, { ai, logger });
    } finally {
        running.delete(productId);
    }
    if (out?.followUp) {
        setImmediate(() => reviewListing(productId, { ai: 'inline', logger }).catch((err) => logger.warn(`[listing-review] ${productId}: ${err.message}`)));
    }
    return out;
}

/** reviewListing for a save handler: never throws, so a review problem can't fail a save. */
export async function reviewAfterSave(productId, logger = console) {
    try {
        return await reviewListing(productId, { ai: 'background', logger });
    } catch (err) {
        logger.warn(`[listing-review] ${productId}: ${err.message}`);
        return null;
    }
}

/** Every in-review product that needs a (new) check, oldest first. Returns how many were checked. */
export async function reviewDue({ limit = 20, logger = console, now = Date.now() } = {}) {
    const products = await Product.find({ status: 'in-review', deleted_at: null }, { product_id: 1, updatedAt: 1 })
        .sort({ updatedAt: 1 }).limit(2000).lean();
    if (!products.length) return 0;
    const checks = new Map((await ListingCheck.find({ product_id: { $in: products.map((p) => p.product_id) } }).lean())
        .map((c) => [c.product_id, c]));
    const due = [];
    const sellerHeld = [];
    for (const p of products) {
        const c = checks.get(p.product_id);
        if (!c || !c.content_at || +p.updatedAt > +c.content_at) due.push(p.product_id);
        else if (c.result === 'waiting' && now - +c.checked_at >= AI_RETRY_MS) due.push(p.product_id);
        else if (c.hold === 'seller') sellerHeld.push(p.product_id);
    }
    if (sellerHeld.length) {
        // Held until Oykloom approves the seller: only the newly approved ones are checked again.
        const links = await ProductSellerSKU.find({ product_id: { $in: sellerHeld } }, { product_id: 1, seller_id: 1 }).lean();
        const active = new Set((await User.find({ _id: { $in: links.map((l) => l.seller_id) }, status: 'active' }, { _id: 1 }).lean())
            .map((u) => String(u._id)));
        for (const l of links) if (active.has(String(l.seller_id))) due.push(l.product_id);
    }
    let checked = 0;
    for (const id of due.slice(0, limit)) {
        try {
            if (await reviewListing(id, { ai: 'inline', logger })) checked += 1;
        } catch (err) {
            logger.warn(`[listing-review] ${id}: ${err.message}`);
        }
    }
    return checked;
}

/** Runs reviewDue every LISTING_REVIEW_MS (default 20 s); one instance at a time. LISTING_REVIEW=off stops it. */
export function startListingReview({ logger = console } = {}) {
    if (String(process.env.LISTING_REVIEW || 'on').toLowerCase() === 'off') return { stop() {} };
    const every = Number(process.env.LISTING_REVIEW_MS || 20 * 1000);
    let stopped = false;
    (async () => {
        const lease = createLease(mongoose.connection, 'seller-service:listing-review', { ttlMs: 10 * 60 * 1000 });
        while (!stopped) {
            await sleep(every);
            if (stopped || mongoose.connection.readyState !== 1) continue;
            try {
                if (!(await lease.acquire())) continue;
                const n = await reviewDue({ logger });
                if (n) logger.log(`[listing-review] checked ${n} listing(s)`);
            } catch (err) {
                logger.warn(`[listing-review] run failed: ${err.message}`);
            } finally {
                await lease.release();
            }
        }
    })();
    return { stop() { stopped = true; } };
}

/** Records a staff decision so the automatic review respects it. */
export async function recordStaffDecision(productId, status, { note = '', staffId = null } = {}) {
    const product = await Product.findOne({ product_id: productId }).lean();
    if (!product) return;
    const listing = await loadListing(product);
    const result = status === 'published' ? 'live' : status === 'varification_failed' ? 'fix' : 'held';
    const cleanNote = String(note || '').trim().slice(0, 500);
    await ListingCheck.updateOne(
        { product_id: productId },
        {
            $set: {
                result,
                hold: result === 'held' ? 'staff' : null,
                reasons: result === 'fix' && cleanNote ? [cleanNote] : [],
                by: 'staff',
                note: cleanNote,
                staff_id: staffId ? String(staffId) : null,
                hash: contentHash(listing),
                content_at: product.updatedAt,
                checked_at: new Date(),
                ai_tries: 0,
            },
        },
        { upsert: true },
    );
}

/**
 * What the seller panel shows for a product's review: { state, message, reasons }.
 * state: fix (reasons to change) · checking (an answer comes within a minute) ·
 * seller (waits for the seller account's approval) · team (Oykloom's team looks).
 */
export function sellerView(status, check) {
    if (status === 'varification_failed') {
        const reasons = check?.reasons?.length ? check.reasons : (check?.note ? [check.note] : []);
        return { state: 'fix', message: reasons.length ? 'Fix these and save to go live:' : 'Oykloom’s team asked for changes to this listing.', reasons };
    }
    if (status === 'in-review') {
        if (check?.hold === 'seller') return { state: 'seller', message: 'Goes live when Oykloom approves your seller account.', reasons: [] };
        if (check?.hold === 'ai' || check?.hold === 'staff') return { state: 'team', message: 'Oykloom’s team is taking a closer look at this listing.', reasons: [] };
        return { state: 'checking', message: 'Checking your listing. It goes live in a minute if all is well.', reasons: [] };
    }
    return null;
}

/** ListingChecks for many products, by product_id. */
export async function checksFor(productIds) {
    if (!productIds?.length) return new Map();
    const rows = await ListingCheck.find({ product_id: { $in: productIds } }).lean();
    return new Map(rows.map((r) => [r.product_id, r]));
}
