import mongoose from 'mongoose';
import crypto from 'crypto';
import slugify from 'slugify';
import Product from '../../models/products/product.js';
import Images from '../../models/products/productImage.js';
import Titles from '../../models/products/productDescription.js';
import ProductSellerSKU from '../../models/products/productSellerSku.js';
import Category from '../../models/products/category.js';
import CategoryAttribute from '../../models/products/categoryAttribute.js';
import Attribute from '../../models/products/attribute.js';
import AttributeOption from '../../models/products/attributeOption.js';
import ProductMeta from '../../models/products/productMeta.js';
import ProductVariation from '../../models/products/productVariation.js';
import ProductCombination from '../../models/products/productCombination.js';
import ProductPrice from '../../models/products/productPrice.js';
import SellerCategory from '../../models/products/sellerCategory.js';
import ServiceableZone from '../../models/admin/ServiceableZone.js';
import PartnerListing from '../../models/partner/partnerListing.js';
import { PartnerError } from './oauth.js';
import { ensureSeqs, pendingBySku } from './orders.js';
import { reviewAfterSave, checksFor, sellerView } from '../../services/catalog/listingReview.js';
import { brandSaid } from '../../services/catalog/brandRules.js';

/** What the partner app shows for a listing Oykloom sent back: the review's reasons in one line. */
export const reasonOf = (check) => {
    const list = check?.reasons?.length ? check.reasons : (check?.note ? [check.note] : []);
    return list.length ? list.join(' ').slice(0, 500) : null;
};

/**
 * The review as the partner app gets it: the same states, reasons and warnings
 * the seller panel shows ({ state, message, reasons, warnings, live_at }), or
 * null when there is nothing to say (docs/PARTNER_API.md).
 */
export const reviewOf = (status, check) => sellerView(status, check);

/** What was last told about a listing's review: a webhook goes out when this changes. */
export const reviewMark = (review) => (review
    ? [review.state, review.live_at ? new Date(review.live_at).toISOString() : '', review.reasons.length, review.warnings.map((w) => w.code).join(',')].join('|')
    : null);

/*
 * Products a partner app lists for a seller. They follow the same rules as the
 * seller panel: a new product, or a content change on a live one, goes to
 * Oykloom's review; price and stock changes stay live. Stock is set by
 * /inventory (it knows which orders the partner has already counted).
 */

const dec = (n) => mongoose.Types.Decimal128.fromString(String(n));
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const sha = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const variantKey = (variant) => Object.keys(variant || {}).sort().map((k) => `${k}=${variant[k]?.value ?? variant[k]}`).join('|');
const MAX_IMAGES = 10;
const HTML_MAX = 60000;

// ───────────────────────────── categories

let treeCache = null;

/** Attributes for a category: every one mapped anywhere on its path, with options. */
function attributesOf(cat, byId, mappings, attrs, options) {
    const path = [];
    for (let c = cat; c; c = c.parent ? byId.get(String(c.parent)) : null) path.unshift(c);
    const ids = new Set(path.map((c) => String(c._id)));
    const mine = mappings.filter((m) => ids.has(String(m.category_id)));
    const required = new Set(mine.filter((m) => m.is_required).map((m) => String(m.attribute_id)));
    const seen = new Set();
    const out = [];
    for (const m of mine) {
        const id = String(m.attribute_id);
        const a = attrs.get(id);
        if (!a || seen.has(id)) continue;
        seen.add(id);
        const opts = options.filter((o) => String(o.attributeId) === id).map((o) => ({ id: String(o._id), value: o.value }));
        out.push({ id, name: a.name, required: Boolean(a.isRequired) || required.has(id), type: opts.length ? 'option' : 'text', options: opts });
    }
    return { path: path.map((c) => c.name), attributes: out };
}

/** GET /v1/partner/categories — the whole active tree; attributes on leaves. Cached 10 minutes. */
export async function categoryTree({ fresh = false } = {}) {
    if (!fresh && treeCache && treeCache.at > Date.now() - 10 * 60 * 1000) return treeCache.value;
    const [cats, mappings, attrList, options] = await Promise.all([
        Category.find({ status: 'active' }).lean(),
        CategoryAttribute.find({}).lean(),
        Attribute.find({}).lean(),
        AttributeOption.find({}).lean(),
    ]);
    const byId = new Map(cats.map((c) => [String(c._id), c]));
    const attrs = new Map(attrList.map((a) => [String(a._id), a]));
    const hasChild = new Set(cats.filter((c) => c.parent).map((c) => String(c.parent)));
    const categories = cats.map((c) => {
        const leaf = !hasChild.has(String(c._id));
        const { path, attributes } = attributesOf(c, byId, mappings, attrs, options);
        return {
            id: String(c._id),
            name: c.name,
            parent_id: c.parent ? String(c.parent) : null,
            path,
            leaf,
            same_day_only: Boolean(c.same_day_only),
            aliases: Array.isArray(c.aliases) ? c.aliases : [],
            attributes: leaf ? attributes : [],
        };
    });
    const version = sha([cats.length, attrList.length, options.length, mappings.length,
        Math.max(0, ...cats.map((c) => +new Date(c.updatedAt || c.createdAt || 0)))]).slice(0, 12);
    treeCache = { at: Date.now(), value: { version, categories } };
    return treeCache.value;
}

export const _resetCategoryCache = () => { treeCache = null; };

// ───────────────────────────── validation

function fail(errors) {
    throw new PartnerError(422, 'invalid_product', errors[0].message, { errors });
}

function checkBody(body) {
    const errors = [];
    const err = (field, code, message) => errors.push({ field, code, message });
    const text = (v) => (typeof v === 'string' ? v.trim() : '');
    if (!text(body.title)) err('title', 'required', 'Add a title.');
    if (text(body.title).length > 300) err('title', 'too_long', 'Keep the title under 300 characters.');
    if (String(body.description_html || '').length > HTML_MAX) err('description_html', 'too_long', 'Keep the HTML description under 60,000 characters.');
    if (!mongoose.isValidObjectId(body.category_id)) err('category_id', 'required', 'Choose a category.');
    if (!text(body.manufacturer)) err('manufacturer', 'required', 'Add the manufacturer.');
    if (!text(body.packer)) err('packer', 'required', 'Add the packer.');
    const images = Array.isArray(body.images) ? body.images : [];
    if (!images.length) err('images', 'required', 'Add at least one photo.');
    if (images.length > MAX_IMAGES) err('images', 'too_many', `Up to ${MAX_IMAGES} photos.`);
    if (images.some((u) => typeof u !== 'string' || !/^https:\/\/\S+$/.test(u))) err('images', 'https_only', 'Photos must be https addresses.');
    const variants = Array.isArray(body.variants) ? body.variants : [];
    if (!variants.length) err('variants', 'required', 'Add at least one variant.');
    const skus = new Set();
    variants.forEach((v, i) => {
        const f = `variants[${i}]`;
        const sku = text(v?.seller_sku);
        if (!sku) err(`${f}.seller_sku`, 'required', 'Every variant needs a SKU.');
        else if (skus.has(sku)) err(`${f}.seller_sku`, 'duplicate_sku', `The SKU ${sku} is used twice.`);
        skus.add(sku);
        if (!text(v?.external_id)) err(`${f}.external_id`, 'required', 'Every variant needs its id.');
        const price = num(v?.price);
        const mrp = num(v?.mrp);
        const stock = num(v?.stock);
        const weight = num(v?.packed_weight_g);
        if (!(price > 0)) err(`${f}.price`, 'required', 'Every variant needs a price.');
        if (!(mrp > 0) || mrp < price) err(`${f}.mrp`, 'invalid', 'MRP must be at least the price.');
        if (!Number.isInteger(stock) || stock < 0) err(`${f}.stock`, 'invalid', 'Stock must be a whole number, 0 or more.');
        if (!(weight > 0) || weight > 100000) err(`${f}.packed_weight_g`, 'required', 'Every variant needs a packed weight in grams.');
        if (v?.options && !Array.isArray(v.options)) err(`${f}.options`, 'invalid', 'Options must be a list.');
    });
    if (variants.length > 1 && variants.some((v) => !(v.options || []).length)) err('variants', 'options_required', 'With more than one variant, each needs its options.');
    if (errors.length) fail(errors);
}

// ───────────────────────────── upsert

async function uniqueSlug(title) {
    const base = slugify(title, { lower: true, strict: true }) || 'product';
    let slug = base;
    for (let n = 1; await Product.exists({ slug }); n += 1) slug = `${base}_${n}`;
    return slug;
}

/*
 * New products are made one at a time: the slug and the PROD-year-number SKU
 * are worked out from what is already saved, so two made at once (a batch)
 * would get the same ones. A clash with a save elsewhere is tried again.
 */
let creating = Promise.resolve();
function oneAtATime(fn) {
    const run = creating.then(fn, fn);
    creating = run.catch(() => {});
    return run;
}

async function createProduct(title, category, said) {
    for (let attempt = 0; ; attempt += 1) {
        const slug = await uniqueSlug(title);
        try {
            return await Product.create({
                category_id: category._id,
                brand: said.brand,
                no_brand: said.no_brand,
                condition: 'new',
                status: 'draft',
                slug,
                slug_hash: crypto.createHash('md5').update(slug + Date.now() + crypto.randomBytes(4).toString('hex')).digest('hex'),
            });
        } catch (err) {
            if (err?.code !== 11000 || attempt >= 2) throw err;
        }
    }
}

const listingQuery = (link, externalId) => ({ seller_id: link.seller_id, client_id: link.client_id, external_id: String(externalId) });

export const productUrl = (p) => {
    const site = process.env.BUYER_SITE_URL || process.env.SHOP_URL;
    return site && p ? `${site.replace(/\/$/, '')}/gspin/${p.product_id}/${p.slug}` : null;
};

/** PUT /v1/partner/seller/products/:externalId */
export async function upsertProduct(link, externalId, body = {}) {
    checkBody(body);
    const category = await Category.findOne({ _id: body.category_id, status: 'active' }).lean();
    if (!category) fail([{ field: 'category_id', code: 'unknown_category', message: 'That category doesn’t exist on Oykloom.' }]);
    if (await Category.exists({ parent: category._id, status: 'active' })) {
        fail([{ field: 'category_id', code: 'not_leaf', message: 'Choose the most specific category.' }]);
    }
    if (category.same_day_only && !(await ServiceableZone.exists({ seller_id: link.seller_id }))) {
        fail([{ field: 'category_id', code: 'no_delivery_zone', message: 'Set your same-day delivery area on Oykloom to sell in this category.' }]);
    }

    const tree = await categoryTree();
    const attrs = tree.categories.find((c) => c.id === String(category._id))?.attributes || [];
    const attrById = new Map(attrs.map((a) => [a.id, a]));

    // Product attributes: known ones only, values from their options or as typed.
    const metaAttributes = [];
    for (const a of Array.isArray(body.attributes) ? body.attributes : []) {
        const attr = attrById.get(String(a?.attribute_id));
        if (!attr) continue;
        const opt = a.option_id ? attr.options.find((o) => o.id === String(a.option_id)) : null;
        const value = opt ? opt.value : (typeof a.value === 'string' || typeof a.value === 'number' ? String(a.value).trim() : '');
        if (!value) continue;
        metaAttributes.push({ attributeId: attr.id, name: attr.name, value, optionId: opt ? opt.id : undefined });
    }

    // Variant options must be real options of this category's attributes.
    const variants = body.variants.map((v, i) => {
        const variant = {};
        for (const o of v.options || []) {
            const attr = attrById.get(String(o?.attribute_id));
            const opt = attr?.options.find((x) => x.id === String(o?.option_id));
            if (!attr || !opt) fail([{ field: `variants[${i}].options`, code: 'unknown_option', message: 'A variant option isn’t one of this category’s options.' }]);
            variant[attr.name] = { attributeId: attr.id, optionId: opt.id, value: opt.value };
        }
        return { ...v, seller_sku: String(v.seller_sku).trim(), external_id: String(v.external_id), variant };
    });
    const variable = variants.length > 1 || Object.keys(variants[0].variant).length > 0;
    const keys = new Set(variants.map((v) => variantKey(v.variant)));
    if (keys.size !== variants.length) fail([{ field: 'variants', code: 'duplicate_variant', message: 'Two variants have the same options.' }]);

    const filled = new Set([...metaAttributes.map((a) => a.attributeId), ...variants.flatMap((v) => Object.values(v.variant).map((x) => x.attributeId))]);
    const missing = attrs.filter((a) => a.required && !filled.has(a.id)).map((a) => ({ attribute_id: a.id, name: a.name }));

    // A SKU belongs to one product of this seller.
    const clash = await PartnerListing.findOne({
        seller_id: link.seller_id,
        external_id: { $ne: String(externalId) },
        'variants.seller_sku': { $in: variants.map((v) => v.seller_sku) },
    }).lean();
    if (clash) throw new PartnerError(409, 'duplicate_sku', 'Another of your products already uses one of these SKUs.');

    let listing = await PartnerListing.findOne(listingQuery(link, externalId));
    let product = listing ? await Product.findOne({ product_id: listing.product_id, deleted_at: null }) : null;
    const created = !product;
    const title = body.title.trim();
    // Partner apps don't know the "no brand" tick and are never refused: nothing or "Generic"
    // means no brand; a brand that needs permission waits for staff (listingReview.js).
    const said = await brandSaid({ brand: body.brand });
    if (!product) {
        product = await oneAtATime(() => createProduct(title, category, said));
        await ProductSellerSKU.create({ product_id: product.product_id, seller_id: link.seller_id, product: product._id });
    }
    const productId = product.product_id;

    const content = {
        title,
        description: String(body.description || ''),
        html: String(body.description_html || ''),
        brand: String(body.brand || ''),
        manufacturer: body.manufacturer.trim(),
        packer: body.packer.trim(),
        category: String(category._id),
        images: body.images,
        attributes: metaAttributes.map((a) => [a.attributeId, a.value]).sort(),
        variants: [...keys].sort(),
        weights: variants.map((v) => num(v.packed_weight_g)),
    };
    const contentHash = sha(content);
    const contentChanged = created || !listing || listing.content_hash !== contentHash;

    await Images.updateOne({ product_id: productId }, { thumbnail_image: body.images[0], gallery_images: body.images.slice(1) }, { upsert: true });
    await Titles.updateOne(
        { product_id: productId, language: 'en' },
        { title, description: content.description, html_description: content.html },
        { upsert: true },
    );

    const oldMeta = await ProductMeta.findOne({ product_id: productId }).lean();
    const known = new Map((listing?.variants || []).map((v) => [v.external_id, v]));
    const mrp = Math.max(...variants.map((v) => num(v.mrp)));
    const selling = Math.min(...variants.map((v) => num(v.price)));
    const metaSet = {
        weight: Math.max(...variants.map((v) => num(v.packed_weight_g))),
        brand_details: { name: said.brand || '', manufacturer: content.manufacturer, packer: content.packer },
        has_variations: variable,
        attributes: metaAttributes,
    };
    const mapping = [];
    if (!variable) {
        const v = variants[0];
        // Stock is only set here for a new product; after that /inventory owns it.
        const fresh = !oldMeta || oldMeta.has_variations || !known.has(v.external_id);
        await ProductMeta.updateOne({ product_id: productId }, { ...metaSet, ...(fresh ? { stock: num(v.stock) } : {}) }, { upsert: true });
        await ProductVariation.deleteOne({ product_id: productId });
        await ProductCombination.deleteMany({ product_id: productId });
        mapping.push({ external_id: v.external_id, seller_sku: v.seller_sku, combination_id: null, sku: null });
    } else {
        await ProductMeta.updateOne({ product_id: productId }, { ...metaSet, stock: 0 }, { upsert: true });
        const groups = new Map();
        for (const v of variants) {
            for (const [name, x] of Object.entries(v.variant)) {
                if (!groups.has(x.attributeId)) groups.set(x.attributeId, { attributeId: x.attributeId, name, values: [] });
                const g = groups.get(x.attributeId);
                if (!g.values.some((y) => y.optionId === x.optionId)) g.values.push({ optionId: x.optionId, value: x.value });
            }
        }
        await ProductVariation.updateOne({ product_id: productId }, { attributes: [...groups.values()] }, { upsert: true, runValidators: true });
        const existing = await ProductCombination.find({ product_id: productId }).lean();
        const byId = new Map(existing.map((c) => [String(c._id), c]));
        const byKey = new Map(existing.map((c) => [variantKey(c.variant instanceof Map ? Object.fromEntries(c.variant) : c.variant), c]));
        const keep = [];
        for (const v of variants) {
            const prior = known.get(v.external_id);
            const combo = (prior?.combination_id && byId.get(String(prior.combination_id))) || byKey.get(variantKey(v.variant));
            if (combo) {
                await ProductCombination.updateOne({ _id: combo._id }, { variant: v.variant, price: dec(num(v.price)) });
                keep.push(combo._id);
                mapping.push({ external_id: v.external_id, seller_sku: v.seller_sku, combination_id: combo._id, sku: combo.sku });
            } else {
                const sku = `${product.unified_sku}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
                const made = await ProductCombination.create({ product_id: productId, variant: v.variant, price: dec(num(v.price)), stock: num(v.stock), sku });
                keep.push(made._id);
                mapping.push({ external_id: v.external_id, seller_sku: v.seller_sku, combination_id: made._id, sku });
            }
        }
        await ProductCombination.deleteMany({ product_id: productId, _id: { $nin: keep } });
    }
    await ProductPrice.updateOne({ product_id: productId }, { mrp: dec(mrp), selling_price: dec(selling) }, { upsert: true });

    // Status, as for the seller's own edits.
    const wasArchivedByUs = listing?.archived_by_partner && product.status === 'archived';
    let status = product.status;
    if (body.active === false) {
        if (status !== 'suspended') status = 'archived';
    } else if (missing.length && (created || ['draft', 'varification_failed'].includes(status) || wasArchivedByUs)) {
        status = 'draft';
    } else if (created || wasArchivedByUs || ['draft', 'varification_failed'].includes(status)) {
        status = missing.length ? 'draft' : 'in-review';
    } else if (contentChanged && !['archived', 'suspended'].includes(status)) {
        status = 'in-review';
    }
    product.status = status;
    product.category_id = category._id;
    product.brand = said.brand;
    product.no_brand = said.no_brand;
    product.type = variable ? 'variable' : 'simple';
    product.updatedAt = new Date();
    await product.save();
    await SellerCategory.updateOne(
        { seller_id: link.seller_id, category_id: category._id },
        { $setOnInsert: { status: 'active', is_deleted: false } },
        { upsert: true },
    );
    // Reviewed automatically, as the seller's own saves are (services/catalog/listingReview.js).
    let reason = null;
    let check = null;
    if (status === 'in-review') {
        const out = await reviewAfterSave(productId);
        if (out?.status) status = out.status;
        check = out?.check || null;
        if (status === 'varification_failed') reason = reasonOf(check);
    }
    if (!check) check = (await checksFor([productId])).get(productId) || null;
    const review = reviewOf(status, check);

    listing = await PartnerListing.findOneAndUpdate(
        listingQuery(link, externalId),
        { product_id: productId, variants: mapping, content_hash: contentHash, last_status: status, last_review: reviewMark(review), archived_by_partner: body.active === false },
        { upsert: true, new: true },
    );
    return {
        product_id: productId,
        status,
        reason,
        review,
        variants: mapping.map((m) => ({ external_id: m.external_id, seller_sku: m.seller_sku, combination_id: m.combination_id ? String(m.combination_id) : null })),
        missing,
        url: productUrl(product),
    };
}

export const BATCH_MAX = 50;
const BATCH_WORKERS = 4;
const BATCH_BUDGET_MS = 40_000; // the gateway gives a call 60 seconds

const itemError = (externalId, status, code, message, extra = {}) => ({ external_id: externalId, ok: false, error: { status, code, message, ...extra } });

/**
 * POST /v1/partner/seller/products/batch { products: [{ external_id, ...the PUT body }] }
 * Up to 50 products in one call, saved four at a time, each exactly as the
 * PUT saves it. One product's problem doesn't stop the others: every product
 * gets its own result, in the order sent. Products not reached in time come
 * back as try_again (status 503), to send again.
 */
export async function upsertBatch(link, body = {}, { clock = Date.now } = {}) {
    const items = Array.isArray(body.products) ? body.products : null;
    if (!items || !items.length || items.length > BATCH_MAX) {
        throw new PartnerError(422, 'invalid_request', `Send 1 to ${BATCH_MAX} products.`);
    }
    const started = clock();
    const results = new Array(items.length);
    const ids = new Set();
    const skuOwner = new Map();
    items.forEach((p, i) => {
        const raw = p?.external_id;
        const id = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
        if (!id || id.length > 200) {
            results[i] = itemError(id || null, 422, 'invalid_request', 'Every product needs its external_id.');
            return;
        }
        if (ids.has(id)) {
            results[i] = itemError(id, 422, 'duplicate_external_id', 'This product is in the batch twice.');
            return;
        }
        ids.add(id);
        // Saved side by side, two products of the batch must not share a SKU.
        const skus = (Array.isArray(p.variants) ? p.variants : []).map((v) => (typeof v?.seller_sku === 'string' ? v.seller_sku.trim() : '')).filter(Boolean);
        const clash = skus.find((s) => skuOwner.has(s));
        if (clash) {
            results[i] = itemError(id, 409, 'duplicate_sku', `The SKU ${clash} is used by another product in this batch.`);
            return;
        }
        for (const s of skus) skuOwner.set(s, id);
    });
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next;
            next += 1;
            if (results[i]) continue;
            const { external_id: raw, ...product } = items[i];
            const id = String(raw).trim();
            if (clock() - started > BATCH_BUDGET_MS) {
                results[i] = itemError(id, 503, 'try_again', 'Not saved yet: send this product again.');
                continue;
            }
            try {
                results[i] = { external_id: id, ok: true, ...(await upsertProduct(link, id, product)) };
            } catch (err) {
                if (err instanceof PartnerError) results[i] = itemError(id, err.status, err.code, err.message, err.extra);
                else {
                    console.error('[partner batch]', err);
                    results[i] = itemError(id, 500, 'server_error', 'Something went wrong on Oykloom. Send this product again.');
                }
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(BATCH_WORKERS, items.length) }, worker));
    const saved = results.filter((r) => r.ok).length;
    return { saved, failed: results.length - saved, results };
}

/** DELETE /v1/partner/seller/products/:externalId — archive (Oykloom keeps the record). */
export async function archiveProduct(link, externalId) {
    const listing = await PartnerListing.findOne(listingQuery(link, externalId));
    if (!listing) throw new PartnerError(404, 'not_found', 'No such product.');
    const product = await Product.findOne({ product_id: listing.product_id, deleted_at: null });
    if (product && product.status !== 'suspended') {
        product.status = 'archived';
        await product.save();
    }
    listing.archived_by_partner = true;
    listing.last_status = product?.status || 'archived';
    await listing.save();
    return { product_id: listing.product_id, status: listing.last_status };
}

/** GET /v1/partner/seller/products?updated_after=&cursor= — review results. */
export async function listProducts(link, { updated_after, cursor, limit } = {}) {
    const n = Math.min(Math.max(Number(limit) || 100, 1), 200);
    const q = { seller_id: link.seller_id, client_id: link.client_id };
    if (cursor && mongoose.isValidObjectId(cursor)) q._id = { $gt: cursor };
    const listings = await PartnerListing.find(q).sort({ _id: 1 }).limit(n).lean();
    const products = await Product.find({ product_id: { $in: listings.map((l) => l.product_id) } }, { product_id: 1, status: 1, slug: 1, updatedAt: 1 }).lean();
    const byId = new Map(products.map((p) => [p.product_id, p]));
    const checks = await checksFor(products.map((p) => p.product_id));
    const since = updated_after ? new Date(updated_after) : null;
    // A review can move on (checked, goes live at…) without the product itself changing.
    const changedAt = (p) => (p ? new Date(Math.max(+p.updatedAt, +(checks.get(p.product_id)?.checked_at || 0))) : null);
    const rows = listings
        .map((l) => ({ l, p: byId.get(l.product_id) }))
        .filter(({ p }) => !since || !p || changedAt(p) > since)
        .map(({ l, p }) => ({
            external_id: l.external_id,
            product_id: l.product_id,
            status: p?.status || 'archived',
            reason: p?.status === 'varification_failed' ? reasonOf(checks.get(p.product_id)) : null,
            review: p ? reviewOf(p.status, checks.get(p.product_id)) : null,
            url: productUrl(p),
            updated_at: changedAt(p) || l.updatedAt,
        }));
    return { products: rows, next_cursor: listings.length === n ? String(listings[listings.length - 1]._id) : null };
}

/** POST /v1/partner/seller/inventory { orders_seen_seq, items: [{ seller_sku, stock }] } */
export async function setStock(link, body = {}) {
    const seen = Number(body.orders_seen_seq ?? 0);
    const items = Array.isArray(body.items) ? body.items : [];
    if (!Number.isInteger(seen) || seen < 0) throw new PartnerError(422, 'invalid_request', 'orders_seen_seq must be a whole number.');
    if (!items.length || items.length > 500) throw new PartnerError(422, 'invalid_request', 'Send 1 to 500 items.');
    for (const it of items) {
        if (typeof it?.seller_sku !== 'string' || !Number.isInteger(it?.stock) || it.stock < 0) {
            throw new PartnerError(422, 'invalid_request', 'Each item needs a seller_sku and a whole stock count, 0 or more.');
        }
    }
    await ensureSeqs(link);
    const pending = await pendingBySku(link, seen);
    const skus = items.map((i) => i.seller_sku);
    const listings = await PartnerListing.find({ seller_id: link.seller_id, client_id: link.client_id, 'variants.seller_sku': { $in: skus } }).lean();
    const where = new Map();
    for (const l of listings) for (const v of l.variants) where.set(v.seller_sku, { product_id: l.product_id, combination_id: v.combination_id });
    const results = [];
    const touched = new Set();
    for (const it of items) {
        const at = where.get(it.seller_sku);
        if (!at) {
            results.push({ seller_sku: it.seller_sku, ok: false, error: 'unknown_sku' });
            continue;
        }
        const stock = Math.max(0, it.stock - (pending.get(it.seller_sku) || 0));
        if (at.combination_id) await ProductCombination.updateOne({ _id: at.combination_id }, { stock });
        else await ProductMeta.updateOne({ product_id: at.product_id }, { stock });
        touched.add(at.product_id);
        results.push({ seller_sku: it.seller_sku, ok: true, stock });
    }
    if (touched.size) await Product.updateMany({ product_id: { $in: [...touched] } }, { updatedAt: new Date() });
    return { updated: results.filter((r) => r.ok).length, results };
}
