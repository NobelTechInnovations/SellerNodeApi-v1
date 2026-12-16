import crypto from 'crypto';
import mongoose from 'mongoose';
import { restrictedGoods, restrictedText } from '@oykloom/events';
import Product from '../../models/products/product.js';
import ProductDescription from '../../models/products/productDescription.js';
import ProductImage from '../../models/products/productImage.js';
import ProductPrice from '../../models/products/productPrice.js';
import ProductMeta from '../../models/products/productMeta.js';
import Category from '../../models/products/category.js';
import ShopOffer from '../../models/shops/shopOffer.js';

/**
 * Shared generic items: Oykloom keeps ONE card per item (Parle-G 70 g), and
 * small shops sell it by adding it to their shop with their own price (at
 * most the MRP) and quantity. No shop owns the card or edits it.
 *
 * Staff create and publish cards (Admin ▸ Shared catalog). A shop can
 * suggest a missing item; it waits as an 'in-review' card until staff
 * publish it.
 */

export class ShopError extends Error {
    constructor(message, status = 400, field = null) {
        super(message);
        this.status = status;
        this.field = field;
    }
}

const text = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const money = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
};
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BARCODE = /^\d{8,14}$/;
const dec = (v) => (v == null ? null : parseFloat(v.toString()));

function slugify(s) {
    return String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_-]+/g, '-').slice(0, 80) || 'item';
}

async function uniqueSlug(title) {
    const base = slugify(title);
    let slug = base;
    for (let n = 1; await Product.exists({ slug }); n += 1) slug = `${base}-${n}`;
    return slug;
}

/** Checks a card's fields. partial: only what is present (edits). */
async function cardInput(body = {}, { partial = false } = {}) {
    const out = {};
    const need = (k) => !partial || body[k] !== undefined;
    if (need('title')) {
        out.title = text(body.title);
        if (out.title.length < 3) throw new ShopError('Write the item name (at least 3 letters)', 400, 'title');
    }
    if (body.brand !== undefined) out.brand = text(body.brand, 80) || undefined;
    if (need('pack_size')) {
        out.pack_size = text(body.pack_size, 40);
        if (!out.pack_size) throw new ShopError('Write the pack size, like "70 g" or "1 L"', 400, 'pack_size');
    }
    if (need('mrp')) {
        out.mrp = money(body.mrp);
        if (!(out.mrp > 0) || out.mrp > 1000000) throw new ShopError('Enter the MRP printed on the pack', 400, 'mrp');
    }
    if (body.barcode !== undefined && body.barcode !== null && body.barcode !== '') {
        out.barcode = String(body.barcode).replace(/\s+/g, '');
        if (!BARCODE.test(out.barcode)) throw new ShopError('A barcode is the 8 to 14 digit number under the bars', 400, 'barcode');
    } else if (body.barcode === '' || body.barcode === null) {
        out.barcode = null;
    }
    if (need('category_id')) {
        if (!mongoose.isValidObjectId(body.category_id)) throw new ShopError('Choose a category', 400, 'category_id');
        const cat = await Category.findOne({ _id: body.category_id }, { _id: 1 }).lean();
        if (!cat) throw new ShopError('That category does not exist', 400, 'category_id');
        out.category_id = cat._id;
    }
    if (body.image_url !== undefined) {
        const url = text(body.image_url, 1000);
        if (url && !/^(https?:\/\/|\/media\/)/i.test(url)) throw new ShopError('The photo must be a link (https://… or an uploaded photo)', 400, 'image_url');
        out.image_url = url || null;
    }
    if (body.description !== undefined) out.description = text(body.description, 2000);
    if (body.weight_g !== undefined && body.weight_g !== null && body.weight_g !== '') {
        out.weight_g = Number(body.weight_g);
        if (!(out.weight_g > 0) || out.weight_g > 100000) throw new ShopError('Weight is in grams, 1 to 100000', 400, 'weight_g');
    }
    return out;
}

async function barcodeFree(barcode, exceptProductId = null) {
    if (!barcode) return;
    const clash = await Product.findOne({ barcode, ...(exceptProductId ? { product_id: { $ne: exceptProductId } } : {}) }, { product_id: 1 }).lean();
    if (clash) throw new ShopError(`Another item already has barcode ${barcode} (${clash.product_id})`, 409, 'barcode');
}

/**
 * Creates a shared card. status: 'published' (staff) or 'in-review' (a
 * shop's suggestion, published later by staff). → the card
 */
export async function createSharedCard(body, { status = 'published', requestedBy = null } = {}) {
    const input = await cardInput(body);
    await barcodeFree(input.barcode);
    const slug = await uniqueSlug(`${input.title} ${input.pack_size}`);
    const product = await Product.create({
        catalog: 'shared',
        type: 'simple',
        condition: 'new',
        status,
        brand: input.brand,
        category_id: input.category_id,
        barcode: input.barcode || undefined,
        pack_size: input.pack_size,
        slug,
        slug_hash: crypto.createHash('md5').update(slug + Date.now() + crypto.randomBytes(4).toString('hex')).digest('hex'),
    });
    const id = product.product_id;
    try {
        await Promise.all([
            ProductDescription.create({ product_id: id, title: input.title, description: input.description || '', language: 'en' }),
            // The card's price is its MRP; what a buyer pays is a shop's offer.
            ProductPrice.create({ product_id: id, mrp: input.mrp, selling_price: input.mrp }),
            ProductMeta.create({
                product_id: id,
                stock: 0, // stock lives in each shop's offer
                weight: input.weight_g || undefined,
                has_variations: false,
                attributes: [{ name: 'Pack size', value: input.pack_size }],
            }),
            input.image_url ? ProductImage.create({ product_id: id, thumbnail_image: input.image_url, gallery_images: [input.image_url] }) : null,
        ]);
        if (requestedBy) await Product.collection.updateOne({ _id: product._id }, { $set: { requested_by: new mongoose.Types.ObjectId(String(requestedBy)) } });
    } catch (err) {
        await Promise.allSettled([
            Product.deleteOne({ _id: product._id }),
            ProductDescription.deleteMany({ product_id: id }),
            ProductPrice.deleteMany({ product_id: id }),
            ProductMeta.deleteMany({ product_id: id }),
            ProductImage.deleteMany({ product_id: id }),
        ]);
        throw err;
    }
    return (await sharedCards({ ids: [id] }))[0];
}

/** Staff edit a card. A lower MRP pulls every shop price above it down to it. */
export async function updateSharedCard(productId, body) {
    const product = await Product.findOne({ product_id: productId, catalog: 'shared' });
    if (!product) throw new ShopError('Shared item not found', 404);
    const input = await cardInput(body, { partial: true });
    if (input.barcode !== undefined) await barcodeFree(input.barcode, productId);
    if (body.status !== undefined) {
        if (!['published', 'in-review', 'archived', 'draft'].includes(body.status)) throw new ShopError('status must be published, in-review, draft or archived');
        product.status = body.status;
    }
    if (input.brand !== undefined) product.brand = input.brand;
    if (input.category_id) product.category_id = input.category_id;
    if (input.barcode !== undefined) product.barcode = input.barcode || undefined;
    if (input.pack_size) product.pack_size = input.pack_size;
    await product.save();
    const ops = [];
    if (input.title || input.description !== undefined) {
        ops.push(ProductDescription.updateOne({ product_id: productId }, { $set: { ...(input.title ? { title: input.title } : {}), ...(input.description !== undefined ? { description: input.description } : {}) } }, { upsert: true }));
    }
    if (input.mrp) {
        ops.push(ProductPrice.updateOne({ product_id: productId }, { $set: { mrp: input.mrp, selling_price: input.mrp } }, { upsert: true }));
        ops.push(ShopOffer.updateMany({ product_id: productId }, [{ $set: { mrp: input.mrp, price: { $min: ['$price', input.mrp] } } }]));
    }
    if (input.weight_g !== undefined || input.pack_size) {
        ops.push(ProductMeta.updateOne({ product_id: productId }, { $set: {
            ...(input.weight_g !== undefined ? { weight: input.weight_g } : {}),
            ...(input.pack_size ? { attributes: [{ name: 'Pack size', value: input.pack_size }] } : {}),
        } }, { upsert: true }));
    }
    if (input.image_url !== undefined) {
        ops.push(input.image_url
            ? ProductImage.updateOne({ product_id: productId }, { $set: { thumbnail_image: input.image_url, gallery_images: [input.image_url] } }, { upsert: true })
            : ProductImage.deleteMany({ product_id: productId }));
    }
    await Promise.all(ops);
    return (await sharedCards({ ids: [productId] }))[0];
}

/**
 * Cards as both panels show them, newest first.
 *   q: name, brand or barcode; barcode: exact; status: one status or 'all'
 *   sellerId: adds my_offer for that shop
 */
export async function sharedCards({ q = '', barcode = null, status = 'published', categoryId = null, ids = null, sellerId = null, page = 1, limit = 30 } = {}) {
    const filter = { catalog: 'shared', deleted_at: null };
    if (ids) filter.product_id = { $in: ids };
    else if (status && status !== 'all') filter.status = status;
    if (categoryId && mongoose.isValidObjectId(categoryId)) {
        const kids = await Category.find({ $or: [{ _id: categoryId }, { ancestors: categoryId }] }, { _id: 1 }).lean();
        filter.category_id = { $in: kids.map((c) => c._id) };
    }
    if (barcode) filter.barcode = String(barcode).replace(/\s+/g, '');
    const term = text(q, 60);
    if (term && !barcode) {
        if (BARCODE.test(term)) filter.barcode = term;
        else {
            const re = new RegExp(escapeRe(term), 'i');
            const titled = await ProductDescription.find({ title: re }, { product_id: 1 }).limit(500).lean();
            filter.$or = [{ product_id: { $in: titled.map((t) => t.product_id) } }, { brand: re }];
        }
    }
    const lim = Math.min(Math.max(Number(limit) || 30, 1), 100);
    const pg = Math.max(Number(page) || 1, 1);
    const [products, total] = await Promise.all([
        Product.find(filter, { product_id: 1, brand: 1, pack_size: 1, barcode: 1, category_id: 1, status: 1, createdAt: 1, slug: 1, requested_by: 1 })
            .sort({ createdAt: -1 }).skip(ids ? 0 : (pg - 1) * lim).limit(ids ? 0 : lim).lean(),
        ids ? Promise.resolve(null) : Product.countDocuments(filter),
    ]);
    const pids = products.map((p) => p.product_id);
    const [titles, prices, images, counts, mine, cats] = await Promise.all([
        ProductDescription.find({ product_id: { $in: pids } }, { product_id: 1, title: 1 }).lean(),
        ProductPrice.find({ product_id: { $in: pids } }, { product_id: 1, mrp: 1 }).lean(),
        ProductImage.find({ product_id: { $in: pids } }, { product_id: 1, thumbnail_image: 1 }).lean(),
        ShopOffer.aggregate([
            { $match: { product_id: { $in: pids } } },
            { $group: { _id: '$product_id', shops: { $sum: 1 }, in_stock: { $sum: { $cond: [{ $and: ['$active', { $gt: ['$stock', 0] }] }, 1, 0] } } } },
        ]),
        sellerId ? ShopOffer.find({ seller_id: sellerId, product_id: { $in: pids } }).lean() : [],
        sellerId ? [] : Category.find({ _id: { $in: products.map((p) => p.category_id).filter(Boolean) } }, { name: 1 }).lean(),
    ]);
    const categoryName = new Map(cats.map((x) => [String(x._id), x.name]));
    const by = (rows) => new Map(rows.map((r) => [r.product_id ?? r._id, r]));
    const t = by(titles); const pr = by(prices); const im = by(images); const c = by(counts); const my = by(mine);
    const cards = products.map((p) => ({
        product_id: p.product_id,
        title: t.get(p.product_id)?.title || p.product_id,
        brand: p.brand || null,
        pack_size: p.pack_size || null,
        mrp: dec(pr.get(p.product_id)?.mrp),
        barcode: p.barcode || null,
        image: im.get(p.product_id)?.thumbnail_image || null,
        category_id: p.category_id || null,
        status: p.status,
        slug: p.slug,
        suggested_by_shop: Boolean(p.requested_by),
        shops: c.get(p.product_id)?.shops || 0,
        in_stock_shops: c.get(p.product_id)?.in_stock || 0,
        // For staff, before they publish a suggestion: tobacco, alcohol or medicine.
        restricted: sellerId ? undefined : restrictedText(restrictedGoods({ title: t.get(p.product_id)?.title, brand: p.brand, path: [categoryName.get(String(p.category_id))] })),
        my_offer: sellerId ? offerView(my.get(p.product_id)) : undefined,
    }));
    if (ids) return cards;
    return { cards, total, page: pg, limit: lim };
}

export function offerView(o) {
    if (!o) return null;
    return {
        product_id: o.product_id,
        price: o.price,
        mrp: o.mrp,
        stock: o.stock,
        active: o.active,
        confirmed_at: o.confirmed_at,
        updated_at: o.updatedAt,
    };
}

async function liveCard(productId) {
    const p = await Product.findOne({ product_id: productId, catalog: 'shared' }, { product_id: 1, status: 1 }).lean();
    if (!p) throw new ShopError("That item is not in Oykloom's shared list", 404);
    if (p.status !== 'published') throw new ShopError('That item is waiting for Oykloom to check it', 409);
    const price = await ProductPrice.findOne({ product_id: productId }, { mrp: 1 }).lean();
    return { mrp: dec(price?.mrp) };
}

function checkPrice(price, mrp) {
    const n = money(price);
    if (!(n > 0)) throw new ShopError('Enter your selling price', 400, 'price');
    if (mrp != null && n > mrp) throw new ShopError(`Price can't be more than the MRP (₹${mrp})`, 400, 'price');
    return n;
}

function checkStock(stock) {
    const n = Number(stock);
    if (!Number.isInteger(n) || n < 0 || n > 100000) throw new ShopError('Quantity must be a whole number, 0 or more', 400, 'stock');
    return n;
}

/** A shop adds a shared item (or staff add it for the shop). Price defaults to MRP. */
export async function addOffer(sellerId, { product_id: productId, price, stock = 0 } = {}, { by = 'seller' } = {}) {
    const { mrp } = await liveCard(productId);
    const doc = {
        price: price === undefined || price === null || price === '' ? mrp : checkPrice(price, mrp),
        mrp,
        stock: checkStock(stock ?? 0),
        active: true,
        confirmed_at: new Date(),
    };
    if (!(doc.price > 0)) throw new ShopError('This item has no MRP yet; ask Oykloom to add it', 409);
    const offer = await ShopOffer.findOneAndUpdate(
        { seller_id: sellerId, product_id: productId },
        { $set: doc, $setOnInsert: { added_by: by } },
        { upsert: true, new: true, runValidators: true },
    ).lean();
    return offerView(offer);
}

/** Adds many at once (staff's starter list, or a shop ticking items). → { added, skipped: [{ product_id, error }] } */
export async function addOffers(sellerId, items = [], { by = 'seller' } = {}) {
    if (!Array.isArray(items) || !items.length) throw new ShopError('Choose at least one item');
    if (items.length > 300) throw new ShopError('At most 300 items at a time');
    let added = 0;
    const skipped = [];
    for (const it of items) {
        const item = typeof it === 'string' ? { product_id: it } : (it || {});
        try {
            const existing = await ShopOffer.exists({ seller_id: sellerId, product_id: item.product_id });
            if (existing && item.price === undefined && item.stock === undefined) { skipped.push({ product_id: item.product_id, error: 'Already in the shop' }); continue; }
            await addOffer(sellerId, item, { by });
            added += 1;
        } catch (err) {
            skipped.push({ product_id: item.product_id || null, error: err.message });
        }
    }
    return { added, skipped };
}

/**
 * The shop changes one item: price, stock (set), add (+/- to stock),
 * active (on/off). Any change confirms the stock.
 */
export async function updateOffer(sellerId, productId, body = {}) {
    const offer = await ShopOffer.findOne({ seller_id: sellerId, product_id: productId });
    if (!offer) throw new ShopError('That item is not in your shop', 404);
    if (body.price !== undefined) {
        const { mrp } = await liveCard(productId).catch(() => ({ mrp: offer.mrp }));
        offer.price = checkPrice(body.price, mrp);
        offer.mrp = mrp;
    }
    if (body.active !== undefined) offer.active = body.active === true || body.active === 'true';
    if (body.stock !== undefined) offer.stock = checkStock(body.stock);
    offer.confirmed_at = new Date();
    await offer.save();
    if (body.add !== undefined && body.stock === undefined) {
        const delta = Number(body.add);
        if (!Number.isInteger(delta) || Math.abs(delta) > 100000) throw new ShopError('add must be a whole number', 400, 'add');
        // Atomic and never below 0 (an order may take stock at the same moment).
        const next = await ShopOffer.findOneAndUpdate(
            { _id: offer._id },
            [{ $set: { stock: { $max: [0, { $add: ['$stock', delta] }] } } }],
            { new: true },
        ).lean();
        return offerView(next);
    }
    return offerView(offer.toObject());
}

export async function removeOffer(sellerId, productId) {
    const r = await ShopOffer.deleteOne({ seller_id: sellerId, product_id: productId });
    if (!r.deletedCount) throw new ShopError('That item is not in your shop', 404);
    return { removed: true };
}

/** "My stock is right": confirms every item (or the ones listed). */
export async function confirmOffers(sellerId, productIds = null) {
    const filter = { seller_id: sellerId, ...(Array.isArray(productIds) && productIds.length ? { product_id: { $in: productIds } } : {}) };
    const r = await ShopOffer.updateMany(filter, { $set: { confirmed_at: new Date() } });
    return { confirmed: r.modifiedCount };
}

export const STALE_DAYS = 7;

/**
 * The shop's items with their cards. filter: all | out (0 or off) | low
 * (1–5) | stale (not confirmed for STALE_DAYS) → { items, counts }
 */
export async function shopItems(sellerId, { filter = 'all', q = '' } = {}) {
    const offers = await ShopOffer.find({ seller_id: sellerId }).sort({ updatedAt: -1 }).lean();
    const staleBefore = Date.now() - STALE_DAYS * 86400e3;
    const isStale = (o) => !o.confirmed_at || new Date(o.confirmed_at).getTime() < staleBefore;
    const isOut = (o) => !o.active || o.stock <= 0;
    const isLow = (o) => o.active && o.stock > 0 && o.stock <= 5;
    const counts = { all: offers.length, out: offers.filter(isOut).length, low: offers.filter(isLow).length, stale: offers.filter(isStale).length };
    const pick = { out: isOut, low: isLow, stale: isStale }[filter];
    const list = pick ? offers.filter(pick) : offers;
    const cards = list.length ? await sharedCards({ ids: list.map((o) => o.product_id) }) : [];
    const cardOf = new Map(cards.map((c) => [c.product_id, c]));
    const term = text(q, 60).toLowerCase();
    const items = list
        .map((o) => ({ ...offerView(o), stale: isStale(o), card: cardOf.get(o.product_id) || null }))
        .filter((i) => !term || [i.card?.title, i.card?.brand, i.card?.barcode].some((v) => String(v || '').toLowerCase().includes(term)));
    return { items, counts, stale_days: STALE_DAYS };
}
