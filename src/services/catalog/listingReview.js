import crypto from 'crypto';
import mongoose from 'mongoose';
import { createLease, sleep, restrictedGoods, restrictedText } from '@oykloom/events';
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
import { reviewSettings } from '../settings/reviewSettings.js';
import { checkMainPhoto, checkPhotosDue, photoForAi, photoIsQuick } from './mainImage.js';
import { brandHold } from './brandRules.js';
import Brand from '../../models/shops/brand.js';
import BrandPermission from '../../models/shops/brandPermission.js';

/*
 * Automatic listing review. A product that goes "in-review" (a seller's save or
 * submit, or a partner app's upsert, such as Oyklane's) is checked here instead
 * of waiting for Oykloom's team:
 *
 *   1. Rules: title, a photo, an open category, prices, the category's required
 *      attributes, no contact details or links, no "first copy" style wording.
 *      A broken rule sends the listing back to the seller with the reasons
 *      (status varification_failed, shown as "Needs fixing").
 *   2. Quality, for a product that has never been live: a title and description
 *      that say enough, a main photo that opens and is big enough, not the same
 *      product listed twice. A missing detail holds it the same way. Smaller
 *      points (a main photo that isn't on white, few photos) are warnings: shown
 *      to the seller, never a reason to hold.
 *   3. Seller: a seller account that isn't approved yet holds the listing; it
 *      goes live by itself once the seller is approved (sellers/sellerReview.js).
 *   4. Tobacco, alcohol and medicines: a fixed rule (restrictedGoods in
 *      @oykloom/events) holds the listing for Oykloom's team, with or without AI.
 *      Once staff approve it, or if it was on sale before the rule, later changes
 *      go straight back unless it turns into another restricted kind.
 *   5. Brand: a brand that isn't open to every shop holds the listing until staff
 *      approve the seller's paper for it, once (brandRules.js). What was on sale
 *      before the rule stays on sale.
 *   6. AI (when staff have set it up, Settings ▸ AI): a policy check for items
 *      that can't be sold, likely counterfeits, abuse, off-platform contact or a
 *      photo of something else. A flag holds the listing for Oykloom's team;
 *      nothing is rejected by AI alone. If the AI is down, it is tried 3 times
 *      and then the rules decide.
 *   7. Everything else goes live by itself. A new product waits out the review
 *      time first (Settings ▸ Review, 30 minutes, counted from when it was sent,
 *      or sent again after changes were asked for), so it never appears the
 *      instant it is sent and staff can look; a change to a product that was
 *      already live goes straight back.
 *
 * Staff can still approve, reject or suspend any listing in the admin panel;
 * a staff rejection is kept until the seller changes the listing. Shared items
 * (one Oykloom card, many shops) are staff's alone and never come here.
 * Results live in ListingCheck (not on the product, which buyer-service copies).
 */

const TITLE_MIN = 5;
const TITLE_MAX = 200;
const NEW_TITLE_MIN = 8; // and two words: "Aloo 1kg" says enough, "Saree" doesn't
const TEXT_MIN = 30; // characters of description a new product needs (or three filled details)
const PHOTO_MIN = 300; // px on the longest side
const PHOTO_GOOD = 800;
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
        imageDoc: images || null,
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

/** Tobacco, alcohol or medicine in a loaded listing (restrictedGoods in @oykloom/events). */
const restrictedIn = (l) => restrictedGoods({
    title: l.title,
    brand: l.product.brand,
    description: `${l.description} ${l.html}`,
    path: l.path.map((c) => c.name),
    options: l.variationAttrs,
});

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

/**
 * Is it good enough to show? Returns { fix, warnings }. `fix` only matters for
 * a product that has never been live: a listing that already sells is not
 * taken off sale for a short description.
 */
export function qualityPoints(l, { photo = null, twin = null } = {}) {
    const fix = [];
    const warnings = [];
    const warn = (code, text) => warnings.push({ code, text });

    if (l.title.length >= TITLE_MIN && (l.title.length < NEW_TITLE_MIN || l.title.split(/\s+/).length < 2)) {
        fix.push('Say more in the title: what it is, the brand or material, and the size or colour.');
    }
    const words = `${l.description} ${l.html}`.trim();
    if (words.length < TEXT_MIN && l.attributes.filter((a) => a.value).length < 3) fix.push('Write a description: what it is made of, the size, and what the buyer gets.');
    else if (words.length < 120) warn('short_description', 'Write a little more in the description. Buyers look for material, size, care and what is in the box.');

    if (photo) {
        const side = Math.max(photo.width || 0, photo.height || 0);
        if (photo.error === 'unreadable') fix.push('The main photo can’t be opened. Upload it again as a JPG, PNG or WebP.');
        else if (photo.error) {
            if (photo.tries >= 2) fix.push('The main photo can’t be loaded from its address. Upload it again.');
            else warn('main_image_unreachable', 'The main photo didn’t load when we checked it. Make sure it opens.');
        } else if (side && side < PHOTO_MIN) fix.push(`The main photo is too small (${photo.width} × ${photo.height}). Use one of at least 1000 × 1000 pixels.`);
        else if (side && side < PHOTO_GOOD) warn('main_image_small', `The main photo is ${photo.width} × ${photo.height}. With at least 1000 × 1000 pixels buyers can zoom in.`);
        if (photo.white === false) warn('main_image_not_white', 'The main photo isn’t on a white background. The product still goes live, but photos on white show higher in search.');
    }
    if (l.images.length === 1) warn('few_photos', 'Add 2 or 3 more photos: the back, a close-up, and the product in use.');
    if (twin) fix.push(`This looks the same as your product “${twin.title}” (${twin.product_id}). Change that one, or give this one its own title and photos.`);
    return { fix, warnings };
}

const sameText = (a, b) => String(a || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() === String(b || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Another product of this seller with the same title and the same main picture, or null. */
async function findTwin(l, photo) {
    if (!l.seller || !l.title || !l.images[0]) return null;
    const links = await ProductSellerSKU.find({ seller_id: l.seller.id, product_id: { $ne: l.product.product_id } }, { product_id: 1 }).lean();
    if (!links.length) return null;
    const pictures = [{ thumbnail_image: l.images[0] }, ...(photo?.look ? [{ 'main_check.look': photo.look }] : [])];
    const same = await ProductImage.find({ product_id: { $in: links.map((x) => x.product_id) }, $or: pictures }, { product_id: 1 }).limit(50).lean();
    if (!same.length) return null;
    const titles = await ProductDescription.find({ product_id: { $in: same.map((x) => x.product_id) } }, { product_id: 1, title: 1 }).lean();
    const twin = titles.find((t) => sameText(t.title, l.title));
    // Only one that is on sale or on its way there; of two sent together, the first one stands.
    const other = twin && await Product.findOne({ product_id: twin.product_id, deleted_at: null, status: { $in: ['published', 'in-review'] } }, { product_id: 1, createdAt: 1, status: 1 }).lean();
    if (!other) return null;
    const later = +other.createdAt - +l.product.createdAt || (other.product_id > l.product.product_id ? 1 : -1);
    if (other.status === 'in-review' && later > 0) return null;
    return { product_id: twin.product_id, title: twin.title };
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
    '- A photo is attached and it clearly shows something else than the title says, or no product at all.',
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
        // Claude also looks at the main photo (NVIDIA's model here reads text only).
        const photo = setup.provider === 'anthropic' && l.images[0] ? await photoForAi(l.images[0]).catch(() => null) : null;
        const ask = (images) => completeJson({
            system: POLICY_SYSTEM,
            prompt: images.length ? `${listingFacts(l)}\n\nThe attached photo is the main photo.` : listingFacts(l),
            ...(images.length ? { images } : {}),
            schema: POLICY_SCHEMA,
            effort: 'low',
            setup,
            timeoutMs: 60 * 1000,
        });
        let json;
        try {
            json = await ask(photo ? [photo] : []);
        } catch (err) {
            if (!photo || err.upstream !== 400) throw err;
            json = await ask([]); // the API refused the photo: the words alone
        }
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

async function runReview(productId, { ai: aiMode = 'inline', logger = console } = {}) {
    const product = await Product.findOne({ product_id: productId, deleted_at: null, catalog: { $ne: 'shared' } }).lean();
    if (!product || product.status !== 'in-review') return null;
    const [listing, prior, settings] = await Promise.all([loadListing(product), ListingCheck.findOne({ product_id: productId }).lean(), reviewSettings()]);
    const hash = contentHash(listing);
    const sameContent = prior?.hash === hash;
    const now = new Date();
    const wasLive = Boolean(prior?.live_at || prior?.result === 'live');
    // Sent back once: the review time starts again when it comes back.
    const submittedAt = (prior?.result !== 'fix' && prior?.submitted_at) || now;
    const readyAt = wasLive ? now : new Date(+submittedAt + settings.listing_review_minutes * 60 * 1000);

    // The photo is checked after the rules: no point in loading it for a listing without a price.
    // A save doesn't wait for a photo on someone else's server: that follows right after.
    const broken = ruleProblems(listing);
    const photoLater = !broken.length && aiMode === 'background' && !photoIsQuick(listing.imageDoc);
    const photo = broken.length || photoLater ? null : await checkMainPhoto(listing.imageDoc).catch((err) => { logger.warn(`[listing-review] ${productId}: photo not checked (${err.message})`); return null; });
    const quality = qualityPoints(listing, { photo, twin: broken.length || wasLive ? null : await findTwin(listing, photo) });
    const fix = wasLive ? [...broken] : [...broken, ...quality.fix];
    const allowed = prior?.allowed || [];
    const restricted = restrictedIn(listing).filter((g) => !allowed.includes(g.code));
    // On sale since before the brand rule and not noted yet (noteBrandsOnSale): the brand it has is fine.
    const beforeRule = wasLive && !prior?.brands_allowed;
    let brand = await brandHold({ brand: product.brand, title: listing.title, sellerId: listing.seller?.id, allowed: prior?.brands_allowed || [] });
    const brandsAllowed = beforeRule ? (brand ? [brand.key] : []) : prior?.brands_allowed || [];
    if (beforeRule) brand = null;
    if (brand?.state === 'refused') fix.push(`Oykloom didn’t accept your paper for the brand “${brand.name}”${brand.note ? `: ${brand.note}` : ''}. Send another paper, or take this listing away.`.replace(/\.\. /, '. '));
    const base = {
        hash, allowed, brands_allowed: brandsAllowed, brand_wait: null, reasons: [], warnings: quality.warnings, flags: [], hold: null, by: 'auto', note: '', staff_id: null,
        ai: 'off', ai_tries: 0, submitted_at: submittedAt, ready_at: null,
    };

    let next = 'in-review';
    let check;
    let followUp = false;
    /** Every check passed: live now, at the end of the review time, or when staff say so. */
    const pass = (more) => {
        if (!settings.listing_auto_publish) {
            check = { ...base, ...more, result: 'held', hold: 'off', flags: ['Every check passed. Publishing by itself is off (Settings ▸ Review).', ...(more.flags || [])] };
        } else if (now < readyAt) {
            check = { ...base, ...more, result: 'passed', ready_at: readyAt };
        } else {
            next = 'published';
            check = { ...base, ...more, result: 'live', live_at: prior?.live_at || now };
        }
    };
    if (sameContent && prior.by === 'staff' && prior.result === 'fix') {
        // Sent again unchanged after Oykloom's team asked for changes.
        next = 'varification_failed';
        check = { ...base, result: 'fix', by: 'staff', note: prior.note, staff_id: prior.staff_id, reasons: [prior.note || 'Change the listing as Oykloom’s team asked, then send it again.'] };
    } else if (fix.length) {
        next = 'varification_failed';
        check = { ...base, result: 'fix', reasons: fix, ...(brand ? { brand_wait: { key: brand.key, name: brand.name, state: brand.state } } : {}) };
    } else if (photoLater) {
        check = { ...base, result: 'waiting', ai: 'pending', ai_tries: sameContent ? prior.ai_tries || 0 : 0 };
        followUp = true;
    } else if (listing.seller?.status !== 'active') {
        check = { ...base, result: 'held', hold: 'seller', flags: ['The seller account isn’t approved yet.'] };
    } else if (restricted.length) {
        check = { ...base, result: 'held', hold: 'restricted', flags: restrictedText(restricted) };
    } else if (brand) {
        check = { ...base, result: 'held', hold: 'brand', flags: [brand.text], brand_wait: { key: brand.key, name: brand.name, state: brand.state } };
    } else {
        const setup = await aiSetup();
        if (!setup || !setup.review) {
            pass({});
        } else if (sameContent && prior.by === 'auto' && prior.ai === 'passed') {
            pass({ ai: 'passed' }); // asked already, nothing changed since
        } else if (sameContent && prior.by === 'auto' && prior.ai === 'error' && ['passed', 'live'].includes(prior.result)) {
            pass({ ai: 'error', ai_tries: prior.ai_tries, flags: prior.flags }); // the AI was down 3 times: the rules decided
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
                pass({ ai: 'passed' });
            } else if (verdict.state === 'flagged' || verdict.state === 'declined') {
                check = { ...base, result: 'held', hold: 'ai', flags: verdict.problems, ai: verdict.state };
            } else if (tries < AI_TRIES) {
                check = { ...base, result: 'waiting', ai: 'error', ai_tries: tries, flags: [`AI check not done yet: ${verdict.message}.`] };
            } else {
                pass({ ai: 'error', ai_tries: tries, flags: [`Passed on the rules alone: ${verdict.message}.`] });
            }
        }
    }

    // Written only if nobody changed the product meanwhile; otherwise the next run checks the new version.
    let contentAt = product.updatedAt;
    if (next !== 'in-review') {
        const res = await Product.updateOne(
            { _id: product._id, status: 'in-review', updatedAt: product.updatedAt },
            { $set: { status: next, updatedAt: now } },
            { timestamps: false },
        );
        if (!res.modifiedCount) return { status: 'in-review', stale: true };
        contentAt = now;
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

// The second half of a save's review (photo, AI), a few at a time: a partner app can send 50 products at once.
const waiting = [];
let working = 0;
function workOn(logger) {
    while (working < 3 && waiting.length) {
        const id = waiting.shift();
        working += 1;
        reviewListing(id, { ai: 'inline', logger })
            .catch((err) => logger.warn(`[listing-review] ${id}: ${err.message}`))
            .finally(() => { working -= 1; workOn(logger); });
    }
}
function reviewLater(productId, logger) {
    if (!waiting.includes(productId)) waiting.push(productId);
    setImmediate(() => workOn(logger));
}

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
    if (out?.followUp) reviewLater(productId, logger);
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
    const products = await Product.find({ status: 'in-review', deleted_at: null, catalog: { $ne: 'shared' } }, { product_id: 1, updatedAt: 1 })
        .sort({ updatedAt: 1 }).limit(2000).lean();
    if (!products.length) return 0;
    const checks = new Map((await ListingCheck.find({ product_id: { $in: products.map((p) => p.product_id) } }).lean())
        .map((c) => [c.product_id, c]));
    const { listing_auto_publish: auto } = await reviewSettings();
    const due = [];
    const sellerHeld = [];
    const brandHeld = [];
    for (const p of products) {
        const c = checks.get(p.product_id);
        if (!c || !c.content_at || +p.updatedAt > +c.content_at) due.push(p.product_id);
        else if (c.result === 'waiting' && now - +c.checked_at >= AI_RETRY_MS) due.push(p.product_id);
        else if (c.result === 'passed' && (!c.ready_at || now >= +c.ready_at || !auto)) due.push(p.product_id); // the review time is over
        else if (c.hold === 'off' && auto) due.push(p.product_id);
        else if (c.hold === 'seller') sellerHeld.push(p.product_id);
        else if (c.hold === 'brand') brandHeld.push([p.product_id, c]);
    }
    if (brandHeld.length) {
        // Held for a brand: checked again once staff judged the brand or answered a paper for it.
        const keys = [...new Set(brandHeld.map(([, c]) => c.brand_wait?.key).filter(Boolean))];
        const [brands, papers] = await Promise.all([
            Brand.find({ $or: [{ key: { $in: keys } }, { aliases: { $in: keys } }] }, { key: 1, aliases: 1, updatedAt: 1 }).lean(),
            BrandPermission.find({ brand_key: { $in: keys } }, { brand_key: 1, updatedAt: 1 }).lean(),
        ]);
        for (const [id, c] of brandHeld) {
            const k = c.brand_wait?.key;
            const changed = [...brands.filter((b) => b.key === k || b.aliases?.includes(k)), ...papers.filter((x) => x.brand_key === k)];
            if (!k || changed.some((x) => +x.updatedAt > +c.checked_at)) due.push(id);
        }
    }
    if (sellerHeld.length) {
        // Held until the seller is approved: only the newly approved ones are checked again.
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

/**
 * Products that were live before the review time existed: their next change is
 * checked straight away, like any product that has been live. Returns how many were marked.
 */
export async function markLiveProducts({ logger = console } = {}) {
    const seen = new Set((await ListingCheck.find({ live_at: { $ne: null } }, { product_id: 1 }).lean()).map((c) => c.product_id));
    const live = (await Product.find({ status: 'published', deleted_at: null, catalog: { $ne: 'shared' } }, { product_id: 1, updatedAt: 1 }).lean()).filter((p) => !seen.has(p.product_id));
    const now = new Date();
    for (let i = 0; i < live.length; i += 500) {
        await ListingCheck.bulkWrite(live.slice(i, i + 500).map((p) => ({
            updateOne: {
                filter: { product_id: p.product_id },
                update: { $set: { live_at: now }, $setOnInsert: { result: 'live', by: 'auto', content_at: p.updatedAt, checked_at: now, submitted_at: now } },
                upsert: true,
            },
        })));
    }
    if (live.length) logger.log(`[listing-review] ${live.length} live product(s) marked`);
    return live.length;
}

/**
 * Tobacco, alcohol and medicines that were on sale before the fixed rule stay on
 * sale: each is noted once, with a flag for staff to look at. Returns how many were found.
 */
export async function noteRestrictedOnSale({ logger = console } = {}) {
    const todo = (await ListingCheck.find({ live_at: { $ne: null }, allowed: null }, { product_id: 1 }).lean()).map((c) => c.product_id);
    let found = 0;
    for (const id of todo) {
        const product = await Product.findOne({ product_id: id, status: 'published', deleted_at: null, catalog: { $ne: 'shared' } }).lean();
        if (!product) continue;
        const goods = restrictedIn(await loadListing(product));
        if (goods.length) found += 1;
        await ListingCheck.updateOne({ product_id: id, allowed: null }, {
            $set: { allowed: goods.map((g) => g.code), ...(goods.length ? { flags: restrictedText(goods).map((t) => `${t} (on sale before this was checked)`) } : {}) },
        });
    }
    if (found) logger.log(`[listing-review] ${found} product(s) on sale look like tobacco, alcohol or medicine: staff see them in Products`);
    return found;
}

/**
 * Products that were on sale before the brand rule stay on sale: each keeps the
 * brand it has, and a brand nobody has judged goes on the staff's list once.
 * Returns how many had a brand that would have waited.
 */
export async function noteBrandsOnSale({ logger = console } = {}) {
    const todo = (await ListingCheck.find({ live_at: { $ne: null }, brands_allowed: null }, { product_id: 1 }).lean()).map((c) => c.product_id);
    let found = 0;
    for (const id of todo) {
        const [product, text] = await Promise.all([
            Product.findOne({ product_id: id, deleted_at: null, catalog: { $ne: 'shared' } }, { brand: 1 }).lean(),
            ProductDescription.findOne({ product_id: id }, { title: 1 }).lean(),
        ]);
        if (!product) continue;
        const brand = await brandHold({ brand: product.brand, title: text?.title });
        if (brand) found += 1;
        await ListingCheck.updateOne({ product_id: id, brands_allowed: null }, { $set: { brands_allowed: brand ? [brand.key] : [] } });
    }
    if (found) logger.log(`[listing-review] ${found} product(s) on sale have a brand to judge: Small shops ▸ Brands`);
    return found;
}

/** The warnings of a product that is already live, once its photo has been looked at. */
async function refreshWarnings(productId, photo) {
    const product = await Product.findOne({ product_id: productId, deleted_at: null, catalog: { $ne: 'shared' } }).lean();
    if (!product) return;
    const { warnings } = qualityPoints(await loadListing(product), { photo });
    await ListingCheck.updateOne({ product_id: productId }, { $set: { warnings } });
}

/** Runs reviewDue every LISTING_REVIEW_MS (default 20 s); one instance at a time. LISTING_REVIEW=off stops it. */
export function startListingReview({ logger = console } = {}) {
    if (String(process.env.LISTING_REVIEW || 'on').toLowerCase() === 'off') return { stop() {} };
    const every = Number(process.env.LISTING_REVIEW_MS || 20 * 1000);
    let stopped = false;
    let marked = false;
    let photosAt = 0;
    (async () => {
        const lease = createLease(mongoose.connection, 'seller-service:listing-review', { ttlMs: 10 * 60 * 1000 });
        while (!stopped) {
            await sleep(every);
            if (stopped || mongoose.connection.readyState !== 1) continue;
            try {
                if (!(await lease.acquire())) continue;
                if (!marked) { marked = true; await markLiveProducts({ logger }); await noteRestrictedOnSale({ logger }); await noteBrandsOnSale({ logger }); }
                const n = await reviewDue({ logger });
                if (n) logger.log(`[listing-review] checked ${n} listing(s)`);
                // Main photos of products listed before the photo check, a few at a time.
                if (Date.now() >= photosAt) {
                    const photos = await checkPhotosDue({ logger, onChecked: refreshWarnings });
                    photosAt = Date.now() + (photos ? 0 : 5 * 60 * 1000);
                    if (photos) logger.log(`[listing-review] looked at ${photos} main photo(s)`);
                }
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
    const prior = await ListingCheck.findOne({ product_id: productId }, { allowed: 1, brands_allowed: 1 }).lean();
    const result = status === 'published' ? 'live' : status === 'varification_failed' ? 'fix' : 'held';
    const cleanNote = String(note || '').trim().slice(0, 500);
    const now = new Date();
    if (result === 'live') await ListingCheck.updateOne({ product_id: productId, live_at: null }, { $set: { live_at: now } });
    // Staff put it on sale: they allow the restricted kinds it has now.
    const allowed = result === 'live' ? [...new Set([...(prior?.allowed || []), ...restrictedIn(listing).map((g) => g.code)])] : null;
    // And the brand it has, for this listing only.
    const brand = result === 'live' ? await brandHold({ brand: product.brand, title: listing.title, sellerId: listing.seller?.id }) : null;
    const brandsAllowed = [...new Set([...(prior?.brands_allowed || []), ...(brand ? [brand.key] : [])])];
    await ListingCheck.updateOne(
        { product_id: productId },
        {
            $setOnInsert: { submitted_at: now, ...(result === 'live' ? { live_at: now } : {}) },
            $set: {
                ready_at: null,
                result,
                ...(allowed ? { allowed, brands_allowed: brandsAllowed, brand_wait: null, flags: [] } : {}),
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

/** "at about 6:45 pm", or with the day when that isn't today (India time). */
export function whenLive(readyAt, now = new Date()) {
    const at = new Date(readyAt);
    const zone = { timeZone: 'Asia/Kolkata' };
    const day = (d) => d.toLocaleDateString('en-IN', { ...zone, day: 'numeric', month: 'short' });
    const time = at.toLocaleTimeString('en-IN', { ...zone, hour: 'numeric', minute: '2-digit' });
    return day(at) === day(now) ? `at about ${time}` : `on ${day(at)} at about ${time}`;
}

/**
 * What the seller panel and partner apps show for a product's review:
 * { state, message, reasons, warnings, live_at } or null when there is nothing to say.
 *   fix        the seller has to change the listing (reasons)
 *   checking   an answer comes within a minute
 *   scheduled  every check passed; goes live by itself at live_at
 *   seller     waits for the seller account's approval
 *   team       Oykloom's team looks
 *   live       on sale; only there when there are warnings
 */
export function sellerView(status, check) {
    const warnings = (check?.warnings || []).map(({ code, text }) => ({ code, text }));
    const view = (state, message, more = {}) => ({ state, message, reasons: [], warnings, live_at: null, ...more });
    if (status === 'varification_failed') {
        const reasons = check?.reasons?.length ? check.reasons : (check?.note ? [check.note] : []);
        return view('fix', reasons.length ? 'Change these and save. Then it goes live by itself:' : 'Oykloom’s team asked for changes to this listing.', { reasons });
    }
    if (status === 'in-review') {
        if (check?.hold === 'seller') return view('seller', 'Goes live once your seller account is approved.');
        if (check?.hold === 'off') return view('team', 'Every check passed. Oykloom’s team puts it live after a look.');
        if (check?.hold === 'restricted') return view('team', 'Oykloom’s team looks at tobacco, alcohol and medicines before they go on sale. You don’t need to do anything.');
        if (check?.hold === 'brand') {
            const name = check.brand_wait?.name || '';
            return view('team', check.brand_wait?.state === 'waiting'
                ? `Oykloom’s team is checking your paper for the brand “${name}”. You don’t need to do anything.`
                : `“${name}” can be sold only by sellers who have the brand’s permission. Add the brand’s paper (an invoice or a letter) on the Edit page. Oykloom’s team then checks it.`);
        }
        if (check?.hold) return view('team', 'Oykloom’s team is taking a closer look at this listing.');
        if (check?.result === 'passed' && check.ready_at) {
            return view('scheduled', `Checked and in order. It goes live by itself ${whenLive(check.ready_at)}.`, { live_at: check.ready_at });
        }
        return view('checking', 'Checking your listing now.');
    }
    if (status === 'published' && warnings.length) return view('live', 'On sale. This would help it sell:');
    return null;
}

/** ListingChecks for many products, by product_id. */
export async function checksFor(productIds) {
    if (!productIds?.length) return new Map();
    const rows = await ListingCheck.find({ product_id: { $in: productIds } }).lean();
    return new Map(rows.map((r) => [r.product_id, r]));
}
