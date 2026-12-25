import mongoose from 'mongoose';
import crypto from 'crypto';
import slugify from 'slugify';
import Product from '../../../models/products/product.js';
import Images from '../../../models/products/productImage.js';
import Titles from '../../../models/products/productDescription.js';
import ProductSellerSKU from '../../../models/products/productSellerSku.js';
import Category from '../../../models/products/category.js';
import CategoryAttribute from '../../../models/products/categoryAttribute.js';
import AttributeOption from '../../../models/products/attributeOption.js';
import ProductMeta from '../../../models/products/productMeta.js';
import ProductVariation from '../../../models/products/productVariation.js';

// The seller's optional HTML section ("From the seller" on the product page). Stored as
// typed: every page that shows it must sanitize it (the website does, in RichHtml).
const HTML_DESCRIPTION_MAX = 60000;
const htmlDescriptionOf = (v) => (typeof v === 'string' ? v.trim() : '');

// Search and SEO text: the page title and summary search engines show, and the
// keywords Oykloom's search matches on (meta_details).
const META_TITLE_MAX = 70;
const META_DESCRIPTION_MAX = 160;
const metaText = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const keywordsOf = (v) => {
    const list = Array.isArray(v) ? v : (typeof v === 'string' ? v.split(',') : []);
    const seen = new Set();
    const out = [];
    for (const k of list) {
        const word = String(k || '').replace(/[#,]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 40);
        if (word && !seen.has(word)) {
            seen.add(word);
            out.push(word);
        }
    }
    return out.slice(0, 20);
};
const metaFieldsOf = (title, current = {}) => ({
    meta_title: title.meta_title === undefined ? (current.meta_title || '') : metaText(title.meta_title, META_TITLE_MAX),
    meta_description: title.meta_description === undefined ? (current.meta_description || '') : metaText(title.meta_description, META_DESCRIPTION_MAX),
    meta_details: title.meta_details === undefined ? (current.meta_details || []) : keywordsOf(title.meta_details),
});
import ProductCombination from '../../../models/products/productCombination.js';
import ProductPrice from '../../../models/products/productPrice.js';
import SellerCategory from '../../../models/products/sellerCategory.js';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';
import { reviewAfterSave, sellerView, checksFor, whenLive } from '../../../services/catalog/listingReview.js';
import ListingCheck from '../../../models/products/listingCheck.js';
import { brandSaid, isNoBrand, askPermission } from '../../../services/catalog/brandRules.js';
import { ShopError } from '../../../services/shops/shopError.js';

/*
 * Seller products. Rules that hold for every handler here:
 *   - a seller only ever sees or changes products linked to them in ProductSellerSKU;
 *   - a seller submits for review, archives, or edits; the review itself is automatic
 *     (services/catalog/listingReview.js) and Oykloom's team can still approve, reject
 *     or suspend. Content edits (title, photos, category, attributes, variants) on a
 *     live product are checked again; price and stock changes stay live.
 */

const STATUSES = ['published', 'in-review', 'draft', 'varification_failed', 'suspended', 'archived'];
const LOW_STOCK = 5; // units: at or below this the panel warns "low stock"

const toNumber = (v) => {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'object') v = v.$numberDecimal ?? v.toString(); // Decimal128, or its JSON form
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};
const dec = (v) => mongoose.Types.Decimal128.fromString(String(v));
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The seller's own, not-deleted product, or null after answering 404. */
async function ownProduct(req, res, productId = req.params.product_id) {
    const sellerId = req.user?._id;
    if (!sellerId) {
        sendError(res, 'Unauthorized', null, 401);
        return null;
    }
    const link = await ProductSellerSKU.findOne({ seller_id: sellerId, product_id: productId }).lean();
    // Shared items (one Oykloom card, many shops) are edited only by staff; shops change their offer in My shop.
    const product = link ? await Product.findOne({ product_id: productId, deleted_at: null, catalog: { $ne: 'shared' } }) : null;
    if (!product) {
        sendError(res, 'Product not found', null, 404);
        return null;
    }
    return { product, link };
}

async function generateUniqueSlug(title) {
    const baseSlug = slugify(title, { lower: true, strict: true }) || 'product';
    let slug = baseSlug;
    let count = 1;
    while (await Product.exists({ slug })) {
        slug = `${baseSlug}_${count}`;
        count += 1;
    }
    return slug;
}
const generateSlugHash = (slug) => crypto.createHash('md5').update(slug + Date.now()).digest('hex');

/** What a save says once the automatic review has answered. */
function savedMessage(status, check) {
    if (status === 'published') return 'Saved. Your product is live.';
    if (status === 'varification_failed') return 'Saved. Fix the points shown before it can go live.';
    if (status === 'in-review') {
        if (check?.hold === 'seller') return 'Saved. It goes live once your seller account is approved.';
        if (check?.hold) return 'Saved. Oykloom’s team is taking a closer look.';
        if (check?.result === 'passed' && check.ready_at) return `Saved. Every check passed: it goes live by itself ${whenLive(check.ready_at)}.`;
        return 'Saved. Checking your listing now.';
    }
    return 'Saved';
}

/** A save's brand, or null after answering 400 at the field (brandRules.js: one brand, or the tick "no brand"). */
async function brandOf(res, body) {
    try {
        return await brandSaid(body);
    } catch (err) {
        if (!(err instanceof ShopError)) throw err;
        sendError(res, err.message, { field: err.field }, err.status);
        return null;
    }
}

/** Runs the automatic review after a save that left the product in review. */
async function reviewed(product) {
    if (product.status !== 'in-review') {
        const last = await ListingCheck.findOne({ product_id: product.product_id }).lean();
        return { status: product.status, review: sellerView(product.status, last), check: null };
    }
    const out = await reviewAfterSave(product.product_id);
    const status = out?.status || product.status;
    const check = out?.check || await ListingCheck.findOne({ product_id: product.product_id }).lean();
    if (status !== product.status) product.status = status;
    return { status, review: sellerView(status, check), check };
}

/** Status after a content edit: drafts/fixes go to review, live ones back to review. */
function statusAfterContentEdit(current) {
    if (current === 'archived' || current === 'suspended') return current; // stays hidden until the seller (archived) or Oykloom (suspended) acts
    return 'in-review';
}

// ───────────────────────────── create (step 1: title, photos, category)

export const createProduct = async (req, res) => {
    let session;
    try {
        const input = typeof req.body.product === 'string' ? JSON.parse(req.body.product) : (req.body.product || {});
        const title = typeof req.body.title === 'string' ? JSON.parse(req.body.title) : req.body.title;
        const images = (Array.isArray(req.body.images) ? req.body.images : []).filter((u) => typeof u === 'string' && u.trim());

        if (!title?.title?.trim()) return sendError(res, 'Enter a product title', null, 400);
        if (htmlDescriptionOf(title.html_description).length > HTML_DESCRIPTION_MAX) {
            return sendError(res, `Keep the HTML description under ${HTML_DESCRIPTION_MAX.toLocaleString('en-IN')} characters`, null, 400);
        }
        if (!mongoose.isValidObjectId(input.category_id)) return sendError(res, 'Choose a category', null, 400);
        const category = await Category.findById(input.category_id).lean();
        if (!category) return sendError(res, 'Category not found', null, 400);
        // The panel asks for the brand in step 2 (details); a brand sent here follows the same rule.
        const saysBrand = input.no_brand !== undefined || (typeof input.brand === 'string' && input.brand.trim());
        const said = saysBrand ? await brandOf(res, input) : {};
        if (!said) return;

        session = await mongoose.startSession();
        session.startTransaction();

        const slug = await generateUniqueSlug(title.title.trim());
        // Only these fields come from the seller: a new listing always starts as a draft.
        const [created] = await Product.create([{
            category_id: category._id,
            brand: said.brand,
            no_brand: said.no_brand,
            condition: ['new', 'used', 'refurbished'].includes(input.condition) ? input.condition : 'new',
            status: 'draft',
            slug,
            slug_hash: generateSlugHash(slug),
        }], { session });

        await Images.create([{ product_id: created.product_id, thumbnail_image: images[0] || null, gallery_images: images.slice(1) }], { session });
        await Titles.create([{ product_id: created.product_id, title: title.title.trim(), description: title.description || '', html_description: htmlDescriptionOf(title.html_description), ...metaFieldsOf(title), language: 'en' }], { session });
        await ProductSellerSKU.create([{ product_id: created.product_id, seller_id: req.user._id, product: created._id }], { session });
        await SellerCategory.updateOne(
            { seller_id: req.user._id, category_id: category._id },
            { $setOnInsert: { status: 'active', is_deleted: false } },
            { upsert: true, session },
        );

        await session.commitTransaction();
        return sendSuccess(res, 'Product created successfully', {
            product: { _id: created._id, product_id: created.product_id, unified_sku: created.unified_sku },
        });
    } catch (err) {
        if (session?.inTransaction()) await session.abortTransaction();
        console.error('createProduct:', err);
        return sendError(res, 'Failed to create product', err.message, 422);
    } finally {
        await session?.endSession();
    }
};

// ───────────────────────────── list

/** Price, stock and variant summary for a page of products. */
async function inventorySummaries(productIds) {
    const [metas, prices, combos] = await Promise.all([
        ProductMeta.find({ product_id: { $in: productIds } }, { product_id: 1, stock: 1, has_variations: 1 }).lean(),
        ProductPrice.find({ product_id: { $in: productIds } }, { product_id: 1, mrp: 1, selling_price: 1 }).lean(),
        ProductCombination.find({ product_id: { $in: productIds } }, { product_id: 1, price: 1, stock: 1 }).lean(),
    ]);
    const out = new Map();
    for (const id of productIds) {
        const meta = metas.find((m) => m.product_id === id);
        const price = prices.find((p) => p.product_id === id);
        const variants = combos.filter((c) => c.product_id === id);
        const variable = variants.length > 0 || Boolean(meta?.has_variations);
        const stock = variable ? variants.reduce((s, c) => s + (c.stock || 0), 0) : (meta ? meta.stock || 0 : null);
        const variantPrices = variants.map((c) => toNumber(c.price)).filter((n) => n !== null);
        out.set(id, {
            complete: Boolean(meta) && (variable ? variants.length > 0 : Boolean(price)),
            variable,
            mrp: toNumber(price?.mrp),
            selling_price: variable ? (variantPrices.length ? Math.min(...variantPrices) : null) : toNumber(price?.selling_price),
            price_max: variable && variantPrices.length ? Math.max(...variantPrices) : null,
            stock,
            variants: variants.length,
            variants_in_stock: variable ? variants.filter((c) => (c.stock || 0) > 0).length : null,
        });
    }
    return out;
}

export const getAllProducts = async (req, res) => {
    try {
        const sellerId = req.user?._id;
        if (!sellerId) return sendError(res, 'Unauthorized', null, 401);

        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
        const status = STATUSES.includes(req.query.status) ? req.query.status : null;
        const q = String(req.query.q || '').trim().slice(0, 80);
        const category = mongoose.isValidObjectId(req.query.category) ? new mongoose.Types.ObjectId(req.query.category) : null;
        const stockFilter = ['in', 'low', 'out'].includes(req.query.stock) ? req.query.stock : null;
        const sort = { oldest: { createdAt: 1 }, updated: { updatedAt: -1 } }[req.query.sort] || { createdAt: -1 };

        const links = await ProductSellerSKU.find({ seller_id: sellerId }, { product_id: 1, snapzo_sku: 1 }).lean();
        const ids = links.map((l) => l.product_id);
        const skuOf = new Map(links.map((l) => [l.product_id, l.snapzo_sku || null]));
        const base = { product_id: { $in: ids }, deleted_at: null };

        // Tab counts cover the whole catalogue, whatever the filters.
        const counts = Object.fromEntries([['all', 0], ...STATUSES.map((s) => [s, 0])]);
        for (const c of await Product.aggregate([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }])) {
            counts[c._id] = c.n;
            counts.all += c.n;
        }

        const filter = { ...base };
        if (status) filter.status = status;
        if (category) filter.category_id = category;
        if (q) {
            const rx = new RegExp(escapeRegex(q), 'i');
            const byTitle = await Titles.distinct('product_id', { product_id: { $in: ids }, title: rx });
            const bySku = links.filter((l) => rx.test(l.snapzo_sku || '')).map((l) => l.product_id);
            filter.$or = [{ product_id: { $in: [...byTitle, ...bySku] } }, { product_id: rx }, { unified_sku: rx }, { brand: rx }];
        }
        if (stockFilter) {
            const candidates = await Product.distinct('product_id', filter);
            const inv = await inventorySummaries(candidates);
            const keep = candidates.filter((id) => {
                const s = inv.get(id);
                if (!s?.complete) return false;
                if (stockFilter === 'out') return s.stock === 0;
                if (stockFilter === 'low') return s.stock > 0 && s.stock <= LOW_STOCK;
                return s.stock > 0;
            });
            filter.product_id = { $in: keep };
        }

        const total = await Product.countDocuments(filter);
        const products = await Product.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).lean();
        const pageIds = products.map((p) => p.product_id);

        const [descriptions, images, inventory, categories, checks] = await Promise.all([
            Titles.find({ product_id: { $in: pageIds } }, { product_id: 1, title: 1, language: 1 }).lean(),
            Images.find({ product_id: { $in: pageIds } }, { product_id: 1, thumbnail_image: 1, gallery_images: 1 }).lean(),
            inventorySummaries(pageIds),
            Category.find({ _id: { $in: await Product.distinct('category_id', base) } }, { name: 1 }).sort({ name: 1 }).lean(),
            checksFor(pageIds),
        ]);
        const catName = new Map(categories.map((c) => [String(c._id), c.name]));

        const rows = products.map((p) => {
            const desc = descriptions.find((d) => d.product_id === p.product_id && d.language === 'en')
                || descriptions.find((d) => d.product_id === p.product_id);
            const img = images.find((i) => i.product_id === p.product_id);
            const inv = inventory.get(p.product_id) || {};
            const cat = p.category_id ? { _id: p.category_id, name: catName.get(String(p.category_id)) || null } : null;
            const thumbnail = img?.thumbnail_image || img?.gallery_images?.[0] || null;
            return {
                _id: p._id,
                product_id: p.product_id,
                unified_sku: p.unified_sku,
                snapzo_sku: skuOf.get(p.product_id),
                status: p.status,
                review: sellerView(p.status, checks.get(p.product_id)),
                type: inv.variable ? 'variable' : (p.type || 'simple'),
                brand: p.brand || null,
                condition: p.condition,
                createdAt: p.createdAt,
                updatedAt: p.updatedAt,
                title: desc?.title || null,
                thumbnail,
                image_count: (img?.thumbnail_image ? 1 : 0) + (img?.gallery_images?.length || 0),
                category: cat,
                complete: Boolean(inv.complete),
                price: { mrp: inv.mrp ?? null, selling_price: inv.selling_price ?? null, max: inv.price_max ?? null },
                stock: inv.complete ? inv.stock : null,
                low_stock: Boolean(inv.complete && inv.stock > 0 && inv.stock <= LOW_STOCK),
                variants: inv.variants || 0,
                variants_in_stock: inv.variants_in_stock,
                // older panel code reads these shapes
                category_id: cat,
                descriptions: desc ? [{ title: desc.title }] : [],
                images: thumbnail ? [{ thumbnail_image: thumbnail }] : [],
            };
        });

        return sendSuccess(res, 'Products retrieved successfully', {
            products: rows,
            counts,
            categories,
            lowStockThreshold: LOW_STOCK,
            pagination: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) },
        });
    } catch (err) {
        console.error('getAllProducts:', err);
        return sendError(res, 'Failed to retrieve products', err.message, 500);
    }
};

// ───────────────────────────── stock (Inventory menu)

const INVENTORY_SORTS = {
    stock_asc: (a, b) => a.stock - b.stock || a.title.localeCompare(b.title),
    stock_desc: (a, b) => b.stock - a.stock || a.title.localeCompare(b.title),
    title: (a, b) => a.title.localeCompare(b.title) || a.stock - b.stock,
    updated: (a, b) => new Date(b.updatedAt) - new Date(a.updatedAt),
};

/**
 * GET /v1/seller/product/inventory?q&stock=out|low|in&status&sort&page&limit
 * One row per thing a buyer can order: a simple product, or each variant of a
 * variable one. Archived listings are left out unless status=archived is
 * asked for; listings without price and stock yet are only counted.
 */
export const getInventory = async (req, res) => {
    try {
        const sellerId = req.user?._id;
        if (!sellerId) return sendError(res, 'Unauthorized', null, 401);

        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));
        const status = STATUSES.includes(req.query.status) ? req.query.status : null;
        const q = String(req.query.q || '').trim().slice(0, 80).toLowerCase();
        const stockFilter = ['in', 'low', 'out'].includes(req.query.stock) ? req.query.stock : null;
        const sortBy = INVENTORY_SORTS[req.query.sort] ? req.query.sort : 'stock_asc';

        const links = await ProductSellerSKU.find({ seller_id: sellerId }, { product_id: 1, snapzo_sku: 1 }).lean();
        const skuOf = new Map(links.map((l) => [l.product_id, l.snapzo_sku || null]));
        const products = await Product.find(
            { product_id: { $in: links.map((l) => l.product_id) }, deleted_at: null, status: status || { $ne: 'archived' } },
            { product_id: 1, status: 1, unified_sku: 1, category_id: 1, updatedAt: 1 },
        ).lean();
        const ids = products.map((p) => p.product_id);

        const [metas, prices, combos, titles, images, categories] = await Promise.all([
            ProductMeta.find({ product_id: { $in: ids } }, { product_id: 1, stock: 1, has_variations: 1 }).lean(),
            ProductPrice.find({ product_id: { $in: ids } }, { product_id: 1, mrp: 1, selling_price: 1 }).lean(),
            ProductCombination.find({ product_id: { $in: ids } }, { product_id: 1, variant: 1, price: 1, stock: 1, sku: 1, imageUrl: 1, updatedAt: 1 }).lean(),
            Titles.find({ product_id: { $in: ids } }, { product_id: 1, title: 1, language: 1 }).lean(),
            Images.find({ product_id: { $in: ids } }, { product_id: 1, thumbnail_image: 1, gallery_images: 1 }).lean(),
            Category.find({ _id: { $in: [...new Set(products.map((p) => String(p.category_id)).filter((x) => mongoose.isValidObjectId(x)))] } }, { name: 1 }).lean(),
        ]);
        const by = (list) => {
            const m = new Map();
            for (const x of list) {
                if (!m.has(x.product_id)) m.set(x.product_id, []);
                m.get(x.product_id).push(x);
            }
            return m;
        };
        const metaOf = new Map(metas.map((m) => [m.product_id, m]));
        const priceOf = new Map(prices.map((p) => [p.product_id, p]));
        const combosOf = by(combos);
        const titlesOf = by(titles);
        const imageOf = new Map(images.map((i) => [i.product_id, i]));
        const catName = new Map(categories.map((c) => [String(c._id), c.name]));

        const rows = [];
        let incomplete = 0;
        for (const p of products) {
            const t = titlesOf.get(p.product_id) || [];
            const title = (t.find((d) => d.language === 'en') || t[0])?.title || 'Untitled product';
            const img = imageOf.get(p.product_id);
            const thumbnail = img?.thumbnail_image || img?.gallery_images?.[0] || null;
            const price = priceOf.get(p.product_id);
            const base = {
                product_id: p.product_id,
                title,
                status: p.status,
                category: catName.get(String(p.category_id)) || null,
                mrp: toNumber(price?.mrp),
            };
            const variants = combosOf.get(p.product_id) || [];
            if (variants.length) {
                for (const c of variants) {
                    const variant = Object.fromEntries(Object.entries(c.variant || {}).map(([k, v]) => [k, v?.value ?? v]));
                    rows.push({
                        ...base,
                        key: `${p.product_id}:${c._id}`,
                        combination_id: c._id,
                        variant,
                        variant_label: Object.values(variant).join(' · '),
                        sku: c.sku || null,
                        price: toNumber(c.price),
                        stock: c.stock || 0,
                        thumbnail: c.imageUrl?.[0] || thumbnail,
                        updatedAt: c.updatedAt || p.updatedAt,
                    });
                }
            } else if (metaOf.get(p.product_id) && price) {
                rows.push({
                    ...base,
                    key: p.product_id,
                    combination_id: null,
                    variant: null,
                    variant_label: null,
                    sku: skuOf.get(p.product_id) || p.unified_sku || null,
                    price: toNumber(price.selling_price),
                    stock: metaOf.get(p.product_id).stock || 0,
                    thumbnail,
                    updatedAt: p.updatedAt,
                });
            } else {
                incomplete += 1;
            }
        }

        const isLow = (r) => r.stock > 0 && r.stock <= LOW_STOCK;
        const summary = {
            skus: rows.length,
            units: rows.reduce((n, r) => n + r.stock, 0),
            out_of_stock: rows.filter((r) => r.stock === 0).length,
            low_stock: rows.filter(isLow).length,
            live_out_of_stock: rows.filter((r) => r.stock === 0 && r.status === 'published').length,
            stock_value: Math.round(rows.reduce((n, r) => n + (r.price || 0) * r.stock, 0) * 100) / 100,
            incomplete,
        };

        let list = rows;
        if (q) {
            list = list.filter((r) => [r.title, r.sku, r.product_id, r.variant_label, r.category]
                .some((v) => v && String(v).toLowerCase().includes(q)));
        }
        if (stockFilter === 'out') list = list.filter((r) => r.stock === 0);
        else if (stockFilter === 'low') list = list.filter(isLow);
        else if (stockFilter === 'in') list = list.filter((r) => r.stock > 0);
        list.sort(INVENTORY_SORTS[sortBy]);

        const total = list.length;
        return sendSuccess(res, 'Inventory retrieved', {
            rows: list.slice((page - 1) * limit, page * limit).map((r) => ({ ...r, low_stock: isLow(r) })),
            summary,
            lowStockThreshold: LOW_STOCK,
            pagination: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) },
        });
    } catch (err) {
        console.error('getInventory:', err);
        return sendError(res, 'Failed to load your stock', err.message, 500);
    }
};

// ───────────────────────────── read one

export const getProduct = async (req, res) => {
    try {
        const own = await ownProduct(req, res);
        if (!own) return;
        const p = own.product;

        const [images, description, category, check] = await Promise.all([
            Images.findOne({ product_id: p.product_id }).lean(),
            Titles.findOne({ product_id: p.product_id, language: 'en' }).lean(),
            p.category_id ? Category.findById(p.category_id).lean() : null,
            ListingCheck.findOne({ product_id: p.product_id }).lean(),
        ]);

        // Category path (root → leaf) and every attribute mapped anywhere on it, with options.
        const hierarchy = [];
        let current = category;
        while (current?.parent) {
            const parent = await Category.findById(current.parent).lean();
            if (!parent) break;
            hierarchy.unshift(parent);
            current = parent;
        }
        if (category) hierarchy.push(category);

        const mapped = await CategoryAttribute.find({ category_id: { $in: hierarchy.map((c) => c._id) } }).populate('attribute_id').lean();
        // A tag is required when the attribute itself says so or any category on the path marks it required.
        const requiredIds = new Set(mapped.filter((m) => m.attribute_id && m.is_required).map((m) => String(m.attribute_id._id)));
        const attributes = [...new Map(mapped.filter((m) => m.attribute_id).map((m) => [String(m.attribute_id._id), m.attribute_id])).values()]
            .map((a) => ({ ...a, isRequired: Boolean(a.isRequired) || requiredIds.has(String(a._id)) }));
        const options = await AttributeOption.find({ attributeId: { $in: attributes.map((a) => a._id) } }).lean();

        return sendSuccess(res, 'Product retrieved successfully', {
            product: {
                _id: p._id,
                product_id: p.product_id,
                unified_sku: p.unified_sku,
                status: p.status,
                review: sellerView(p.status, check),
                brand: p.brand || null,
                condition: p.condition,
                title: description?.title || null,
                meta_title: description?.meta_title || '',
                meta_description: description?.meta_description || '',
                meta_details: description?.meta_details || [],
                description: description?.description || '',
                html_description: description?.html_description || '',
                thumbnail_image: images?.thumbnail_image || null,
                gallery_images: images?.gallery_images || [],
                category,
                category_id: category ? { _id: category._id, name: category.name } : null,
                category_hierarchy: hierarchy,
                attributes: attributes.map((a) => ({ ...a, options: options.filter((o) => String(o.attributeId) === String(a._id)) })),
            },
        });
    } catch (err) {
        console.error('getProduct:', err);
        return sendError(res, 'Failed to retrieve product', err.message, 500);
    }
};

export const getProductDetails = async (req, res) => {
    try {
        const own = await ownProduct(req, res);
        if (!own) return;
        const product = own.product.toObject();
        const productId = product.product_id;

        const [meta, price, images, descriptions, variations, combinations, category, check] = await Promise.all([
            ProductMeta.findOne({ product_id: productId }).lean(),
            ProductPrice.findOne({ product_id: productId }).lean(),
            Images.findOne({ product_id: productId }).lean(),
            Titles.find({ product_id: productId }).lean(),
            ProductVariation.findOne({ product_id: productId }).lean(),
            ProductCombination.find({ product_id: productId }).sort({ createdAt: 1 }).lean(),
            product.category_id ? Category.findById(product.category_id).lean() : null,
            ListingCheck.findOne({ product_id: productId }).lean(),
        ]);

        const path = [];
        let current = category;
        while (current) {
            path.unshift({ _id: current._id, name: current.name });
            current = current.parent ? await Category.findById(current.parent, { name: 1, parent: 1 }).lean() : null;
        }

        return sendSuccess(res, 'Product details retrieved successfully', {
            product: {
                ...product,
                no_brand: isNoBrand(product.brand), // also for older listings: nothing or "Generic Product"
                review: sellerView(product.status, check),
                type: combinations.length ? 'variable' : (product.type || 'simple'),
                category_id: category ? { _id: category._id, name: category.name } : null,
                category_path: path,
                snapzo_sku: own.link.snapzo_sku || null,
                meta: meta || {},
                price: price
                    ? { mrp: toNumber(price.mrp), selling_price: toNumber(price.selling_price), wdrp: toNumber(price.wdrp) }
                    : {},
                images: images || {},
                descriptions: descriptions || [],
                variations: variations || null,
                combinations: combinations.map((c) => ({ ...c, price: toNumber(c.price) })),
                low_stock_threshold: LOW_STOCK,
            },
        });
    } catch (err) {
        console.error('getProductDetails:', err);
        return sendError(res, 'Failed to retrieve product details', err.message, 500);
    }
};

// ───────────────────────────── edit (title, description, photos, brand)

export const updateProduct = async (req, res) => {
    let session;
    try {
        const own = await ownProduct(req, res);
        if (!own) return;
        const { product: input = {}, title, images } = req.body;
        const productId = own.product.product_id;

        const current = await Titles.findOne({ product_id: productId, language: 'en' }).lean();
        const currentImages = await Images.findOne({ product_id: productId }).lean();
        const update = {};
        let contentChanged = false;
        let brandTold = false; // the tick is new, the brand isn't: saved without a new review

        if (typeof input.brand === 'string' || input.no_brand !== undefined) {
            const said = await brandOf(res, { brand: input.brand, no_brand: input.no_brand });
            if (!said) return;
            Object.assign(update, { brand: said.brand, no_brand: said.no_brand });
            // "Generic Product" and the tick say the same thing.
            contentChanged = (said.brand || '') !== (isNoBrand(own.product.brand) ? '' : own.product.brand);
            brandTold = said.no_brand !== own.product.no_brand;
        }
        if (['new', 'used', 'refurbished'].includes(input.condition) && input.condition !== own.product.condition) {
            update.condition = input.condition;
            contentChanged = true;
        }

        let titleUpdate = null;
        if (title) {
            const nextTitle = String(title.title ?? current?.title ?? '').trim();
            if (!nextTitle) return sendError(res, 'Enter a product title', null, 400);
            const nextDescription = String(title.description ?? current?.description ?? '');
            const nextHtml = title.html_description === undefined ? (current?.html_description || '') : htmlDescriptionOf(title.html_description);
            if (nextHtml.length > HTML_DESCRIPTION_MAX) return sendError(res, `Keep the HTML description under ${HTML_DESCRIPTION_MAX.toLocaleString('en-IN')} characters`, null, 400);
            const nextMeta = metaFieldsOf(title, current || {});
            const metaChanged = nextMeta.meta_title !== (current?.meta_title || '')
                || nextMeta.meta_description !== (current?.meta_description || '')
                || JSON.stringify(nextMeta.meta_details) !== JSON.stringify(current?.meta_details || []);
            if (nextTitle !== current?.title || nextDescription !== (current?.description || '') || nextHtml !== (current?.html_description || '') || metaChanged) {
                titleUpdate = { title: nextTitle, description: nextDescription, html_description: nextHtml, ...nextMeta, language: 'en' };
                contentChanged = true;
            }
        }

        let imagesUpdate = null;
        if (Array.isArray(images)) {
            const list = images.filter((u) => typeof u === 'string' && u.trim());
            if (list.length === 0) return sendError(res, 'Keep at least one photo', null, 400);
            const before = [currentImages?.thumbnail_image, ...(currentImages?.gallery_images || [])].filter(Boolean);
            if (JSON.stringify(list) !== JSON.stringify(before)) {
                imagesUpdate = { thumbnail_image: list[0], gallery_images: list.slice(1) };
                contentChanged = true;
            }
        }

        if (!contentChanged) {
            if (brandTold) await Product.updateOne({ product_id: productId }, update.brand ? { $set: update } : { $set: { no_brand: true }, $unset: { brand: 1 } });
            return sendSuccess(res, 'Nothing to update', { product: { product_id: productId, status: own.product.status } });
        }

        session = await mongoose.startSession();
        session.startTransaction();
        if (titleUpdate) await Titles.findOneAndUpdate({ product_id: productId, language: 'en' }, titleUpdate, { upsert: true, session });
        if (imagesUpdate) await Images.findOneAndUpdate({ product_id: productId }, imagesUpdate, { upsert: true, session });
        Object.assign(own.product, update);
        // A draft stays a draft until its details are saved (step 2 submits it).
        if (own.product.status !== 'draft') own.product.status = statusAfterContentEdit(own.product.status);
        await own.product.save({ session });
        await session.commitTransaction();
        const after = await reviewed(own.product);
        return sendSuccess(res, own.product.status === 'draft' ? 'Product updated' : savedMessage(after.status, after.check), {
            product: { product_id: productId, status: after.status, review: after.review },
        });
    } catch (err) {
        if (session?.inTransaction()) await session.abortTransaction();
        console.error('updateProduct:', err);
        return sendError(res, 'Failed to update product', err.message, 500);
    } finally {
        await session?.endSession();
    }
};

// ───────────────────────────── details (category, attributes, price, stock, variants)

const variantKey = (variant) => Object.keys(variant || {}).sort()
    .map((k) => `${k}=${variant[k]?.value ?? variant[k]}`).join('|');

function validDetails(body) {
    const { pricing = {}, stock, hasVariations, variations } = body;
    const mrp = toNumber(pricing.mrp);
    const selling = toNumber(pricing.selling_price);
    if (mrp === null || mrp <= 0) return 'Enter the MRP';
    if (!hasVariations) {
        if (selling === null || selling <= 0) return 'Enter the selling price';
        if (selling > mrp) return 'Selling price can’t be more than the MRP';
        const units = toNumber(stock);
        if (units === null || units < 0 || !Number.isInteger(units)) return 'Stock must be a whole number, 0 or more';
    } else {
        const combos = variations?.combinations || [];
        if (!combos.length) return 'Add at least one variant';
        for (const c of combos) {
            const p = toNumber(c.price);
            const s = toNumber(c.stock);
            if (p === null || p <= 0) return 'Every variant needs a price';
            if (p > mrp) return 'A variant price can’t be more than the MRP';
            if (s === null || s < 0 || !Number.isInteger(s)) return 'Every variant needs a stock count (0 or more)';
        }
    }
    return null;
}

export const updateProductDetails = async (req, res) => {
    let session;
    try {
        const own = await ownProduct(req, res, req.params.product_id || req.body.productId);
        if (!own) return;
        const product = own.product;
        const productId = product.product_id;
        const { categoryId, attributes, pricing = {}, stock, weight, hasVariations, variations, no_brand: noBrand } = req.body;

        const invalid = validDetails(req.body);
        if (invalid) return sendError(res, invalid, null, 400);
        // Nothing about the brand (older clients): it stays as it is.
        const said = noBrand !== undefined || req.body.brand?.name ? await brandOf(res, { brand: req.body.brand?.name, no_brand: noBrand }) : {};
        if (!said) return;
        const brand = req.body.brand || said.no_brand !== undefined ? { ...req.body.brand, name: said.brand || '' } : undefined;

        // What changes decides the status: price and stock stay live, anything else is reviewed.
        const [meta, existingCombos] = await Promise.all([
            ProductMeta.findOne({ product_id: productId }).lean(),
            ProductCombination.find({ product_id: productId }).lean(),
        ]);
        const nextCategory = mongoose.isValidObjectId(categoryId) ? String(categoryId) : String(product.category_id || '');
        const attrsKey = (list) => JSON.stringify((list || []).map((a) => [a.name, String(a.value ?? '')]).sort());
        const brandKey = (b) => JSON.stringify([isNoBrand(b?.name) ? '' : b.name, b?.manufacturer || '', b?.packer || '']);
        const variantSet = (list) => JSON.stringify((list || []).map((c) => variantKey(c.variant instanceof Map ? Object.fromEntries(c.variant) : c.variant)).sort());
        const contentChanged = !meta
            || nextCategory !== String(product.category_id || '')
            || attrsKey(attributes) !== attrsKey(meta.attributes)
            || brandKey(brand) !== brandKey(meta.brand_details)
            || (toNumber(weight) ?? null) !== (meta.weight ?? null)
            || Boolean(hasVariations) !== Boolean(meta.has_variations)
            || (hasVariations && variantSet(variations?.combinations) !== variantSet(existingCombos));

        // An unchanged brand keeps its authorisation document unless a new one is sent.
        const brandDetails = brand ? {
            name: brand.name,
            manufacturer: brand.manufacturer || '',
            packer: brand.packer || '',
            documentUrl: brand.name
                ? brand.documentUrl || (meta?.brand_details?.name === brand.name ? meta?.brand_details?.documentUrl : undefined)
                : undefined,
        } : meta?.brand_details || {};

        session = await mongoose.startSession();
        session.startTransaction();

        if (mongoose.isValidObjectId(categoryId)) product.category_id = categoryId;
        product.type = hasVariations ? 'variable' : 'simple';
        if (said.no_brand !== undefined) Object.assign(product, { brand: said.brand, no_brand: said.no_brand });

        await ProductMeta.findOneAndUpdate(
            { product_id: productId },
            {
                weight: toNumber(weight),
                stock: hasVariations ? 0 : toNumber(stock),
                brand_details: brandDetails,
                has_variations: Boolean(hasVariations),
                attributes: Array.isArray(attributes) ? attributes.filter((a) => a?.name) : [],
            },
            { upsert: true, session, runValidators: true },
        );

        const priceDoc = { mrp: dec(toNumber(pricing.mrp)) };
        if (!hasVariations) priceDoc.selling_price = dec(toNumber(pricing.selling_price));
        else if (toNumber(pricing.selling_price)) priceDoc.selling_price = dec(toNumber(pricing.selling_price));
        else {
            const min = Math.min(...variations.combinations.map((c) => toNumber(c.price)));
            priceDoc.selling_price = dec(min);
        }
        if (toNumber(pricing.wdrp)) priceDoc.wdrp = dec(toNumber(pricing.wdrp));
        await ProductPrice.findOneAndUpdate({ product_id: productId }, priceDoc, { upsert: true, session });

        if (!hasVariations) {
            await ProductVariation.deleteOne({ product_id: productId }, { session });
            await ProductCombination.deleteMany({ product_id: productId }, { session });
        } else {
            await ProductVariation.findOneAndUpdate(
                { product_id: productId },
                { attributes: variations.attributes || [] },
                { upsert: true, session, runValidators: true },
            );
            // Keep each surviving variant's id and SKU (carts and orders point at them).
            const byKey = new Map(existingCombos.map((c) => [variantKey(c.variant), c]));
            const keep = new Set();
            for (const combo of variations.combinations) {
                const key = variantKey(combo.variant);
                const existing = byKey.get(key);
                const doc = {
                    variant: combo.variant,
                    price: dec(toNumber(combo.price)),
                    stock: toNumber(combo.stock),
                    imageUrl: Array.isArray(combo.imageUrl) ? combo.imageUrl : (combo.imageUrl ? [combo.imageUrl] : (existing?.imageUrl || [])),
                };
                if (existing) {
                    keep.add(String(existing._id));
                    await ProductCombination.updateOne({ _id: existing._id }, doc, { session });
                } else {
                    const [created] = await ProductCombination.create([{
                        ...doc,
                        product_id: productId,
                        sku: `${product.unified_sku}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
                    }], { session });
                    keep.add(String(created._id));
                }
            }
            await ProductCombination.deleteMany({ product_id: productId, _id: { $nin: [...keep] } }, { session });
        }

        if (product.status === 'draft' || product.status === 'varification_failed') product.status = 'in-review';
        else if (contentChanged) product.status = statusAfterContentEdit(product.status);
        await product.save({ session });
        await SellerCategory.updateOne(
            { seller_id: req.user._id, category_id: product.category_id },
            { $setOnInsert: { status: 'active', is_deleted: false } },
            { upsert: true, session },
        );

        await session.commitTransaction();
        // A new paper for the brand goes to staff once (Small shops ▸ Brands); the review says it waits.
        if (said.brand && brand?.documentUrl) await askPermission(req.user._id, said.brand, brand.documentUrl);
        const after = await reviewed(product);

        return sendSuccess(res, savedMessage(after.status, after.check), {
            product_id: productId,
            status: after.status,
            review: after.review,
            product_type: hasVariations ? 'variable' : 'simple',
            has_variations: Boolean(hasVariations),
        });
    } catch (err) {
        if (session?.inTransaction()) await session.abortTransaction();
        console.error('updateProductDetails:', err);
        return sendError(res, 'Failed to update product details', err.message, 500);
    } finally {
        await session?.endSession();
    }
};

// ───────────────────────────── quick price & stock (stays live)

/**
 * PATCH /v1/seller/product/:product_id/inventory
 * { mrp?, selling_price?, stock? }                      simple product
 * { mrp?, combinations: [{ _id, price?, stock? }] }     variable product
 */
export const updateInventory = async (req, res) => {
    let session;
    try {
        const own = await ownProduct(req, res);
        if (!own) return;
        const productId = own.product.product_id;
        const [price, combos] = await Promise.all([
            ProductPrice.findOne({ product_id: productId }).lean(),
            ProductCombination.find({ product_id: productId }).lean(),
        ]);
        if (!price && !combos.length) return sendError(res, 'Add this product’s details first', null, 400);

        const mrp = req.body.mrp === undefined ? toNumber(price?.mrp) : toNumber(req.body.mrp);
        if (mrp === null || mrp <= 0) return sendError(res, 'Enter the MRP', null, 400);

        session = await mongoose.startSession();
        session.startTransaction();

        if (combos.length) {
            const changes = Array.isArray(req.body.combinations) ? req.body.combinations : [];
            for (const change of changes) {
                const combo = combos.find((c) => String(c._id) === String(change._id));
                if (!combo) throw Object.assign(new Error('Unknown variant'), { status: 400 });
                const set = {};
                if (change.price !== undefined) {
                    const p = toNumber(change.price);
                    if (p === null || p <= 0) throw Object.assign(new Error('Every variant needs a price'), { status: 400 });
                    if (p > mrp) throw Object.assign(new Error('A variant price can’t be more than the MRP'), { status: 400 });
                    set.price = dec(p);
                }
                if (change.stock !== undefined) {
                    const s = toNumber(change.stock);
                    if (s === null || s < 0 || !Number.isInteger(s)) throw Object.assign(new Error('Stock must be a whole number, 0 or more'), { status: 400 });
                    set.stock = s;
                }
                if (Object.keys(set).length) await ProductCombination.updateOne({ _id: combo._id }, set, { session });
            }
            const after = await ProductCombination.find({ product_id: productId }, { price: 1 }, { session }).lean();
            const priceSet = { mrp: dec(mrp), selling_price: dec(Math.min(...after.map((c) => toNumber(c.price)))) };
            await ProductPrice.findOneAndUpdate({ product_id: productId }, priceSet, { upsert: true, session });
        } else {
            const selling = req.body.selling_price === undefined ? toNumber(price?.selling_price) : toNumber(req.body.selling_price);
            if (selling === null || selling <= 0) throw Object.assign(new Error('Enter the selling price'), { status: 400 });
            if (selling > mrp) throw Object.assign(new Error('Selling price can’t be more than the MRP'), { status: 400 });
            await ProductPrice.updateOne({ product_id: productId }, { mrp: dec(mrp), selling_price: dec(selling) }, { session });
            if (req.body.stock !== undefined) {
                const s = toNumber(req.body.stock);
                if (s === null || s < 0 || !Number.isInteger(s)) throw Object.assign(new Error('Stock must be a whole number, 0 or more'), { status: 400 });
                await ProductMeta.updateOne({ product_id: productId }, { stock: s }, { session });
            }
        }
        await Product.updateOne({ _id: own.product._id }, { updatedAt: new Date() }, { session });
        await session.commitTransaction();

        const summary = (await inventorySummaries([productId])).get(productId);
        return sendSuccess(res, 'Price and stock updated', {
            product_id: productId,
            price: { mrp: summary.mrp, selling_price: summary.selling_price, max: summary.price_max },
            stock: summary.stock,
            low_stock: summary.stock > 0 && summary.stock <= LOW_STOCK,
            variants_in_stock: summary.variants_in_stock,
        });
    } catch (err) {
        if (session?.inTransaction()) await session.abortTransaction();
        if (err.status === 400) return sendError(res, err.message, null, 400);
        console.error('updateInventory:', err);
        return sendError(res, 'Failed to update price and stock', err.message, 500);
    } finally {
        await session?.endSession();
    }
};

// ───────────────────────────── status (archive, submit for review) and delete

// What a seller may do; publishing and suspending belong to Oykloom's review team.
const SELLER_STATUS_MOVES = {
    archived: ['published', 'in-review', 'draft', 'varification_failed'],
    'in-review': ['draft', 'varification_failed', 'archived'],
};

export const updateProductStatus = async (req, res) => {
    try {
        const { status } = req.body;
        const allowedFrom = SELLER_STATUS_MOVES[status];
        if (!allowedFrom) return sendError(res, 'You can archive a product or send it for review', null, 400);

        const own = await ownProduct(req, res);
        if (!own) return;
        const product = own.product;
        if (!allowedFrom.includes(product.status)) {
            const why = product.status === 'suspended'
                ? 'Oykloom suspended this product. Raise a support ticket to have it reviewed.'
                : `A product that is ${product.status.replace('_', ' ')} can’t be moved to ${status}`;
            return sendError(res, why, null, 409);
        }
        if (status === 'in-review') {
            const [meta, price, combos] = await Promise.all([
                ProductMeta.exists({ product_id: product.product_id }),
                ProductPrice.exists({ product_id: product.product_id }),
                ProductCombination.exists({ product_id: product.product_id }),
            ]);
            if (!meta || (!price && !combos)) return sendError(res, 'Add price and stock before sending this product for review', null, 400);
        }
        product.status = status;
        await product.save();
        if (status === 'archived') return sendSuccess(res, 'Product archived', { product_id: product.product_id, status });
        const after = await reviewed(product);
        return sendSuccess(res, savedMessage(after.status, after.check).replace(/^Saved\. ?/, '') || 'Sent for review', {
            product_id: product.product_id,
            status: after.status,
            review: after.review,
        });
    } catch (err) {
        console.error('updateProductStatus:', err);
        return sendError(res, 'Failed to update product status', err.message, 500);
    }
};

// Delete = soft delete, for listings that never went live or are already archived.
export const deleteProduct = async (req, res) => {
    try {
        const own = await ownProduct(req, res);
        if (!own) return;
        const product = own.product;
        if (!['draft', 'varification_failed', 'archived'].includes(product.status)) {
            return sendError(res, 'Archive this product before deleting it', null, 409);
        }
        product.deleted_at = new Date();
        await product.save();
        return sendSuccess(res, 'Product deleted', { product_id: product.product_id });
    } catch (err) {
        console.error('deleteProduct:', err);
        return sendError(res, 'Failed to delete product', err.message, 500);
    }
};
