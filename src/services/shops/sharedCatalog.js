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
import { ShopError } from './shopError.js';
import { sayBrand, isNoBrand, brandForSharedCard, brandKinds } from '../catalog/brandRules.js';

/**
 * Shared generic items: Oykloom keeps ONE card per item (Parle-G 70 g), and
 * small shops sell it by adding it to their shop with their own price (at
 * most the MRP) and quantity. No shop owns the card or edits it.
 *
 * The MRP is what is printed on the pack. A card has one only when we know it
 * from a source we can name (mrp_source); otherwise each shop types the MRP of
 * its own pack. Loose goods (onions, a clay diya) have no MRP at all.
 *
 * Staff create and publish cards (Admin ▸ Shared catalog). A shop can
 * suggest a missing item; it waits as an 'in-review' card until staff
 * publish it.
 */

export { ShopError };

const text = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const money = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
};
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BARCODE = /^\d{8,14}$/;
const dec = (v) => (v == null ? null : parseFloat(v.toString()));
const yes = (v) => v === true || v === 'true';
const given = (v) => v !== undefined && v !== null && v !== '';
const rupees = (n) => `₹${n}`;

function slugify(s) {
    return String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_-]+/g, '-').slice(0, 80) || 'item';
}

async function uniqueSlug(title) {
    const base = slugify(title);
    let slug = base;
    for (let n = 1; await Product.exists({ slug }); n += 1) slug = `${base}-${n}`;
    return slug;
}

const LOOSE_NO_MRP = 'Loose goods have no MRP: leave it empty, or take away the tick “Sold loose”';
function checkMrp(v, message = 'Type the MRP printed on your pack') {
    const n = money(v);
    if (!(n > 0) || n > 1000000) throw new ShopError(message, 400, 'mrp');
    return n;
}

/** Checks a card's fields. partial: only what is present (edits). */
async function cardInput(body = {}, { partial = false } = {}) {
    const out = {};
    const need = (k) => !partial || body[k] !== undefined;
    if (need('title')) {
        out.title = text(body.title);
        if (out.title.length < 3) throw new ShopError('Write the item name (at least 3 letters)', 400, 'title');
    }
    // A new card always says its brand or "no brand"; an edit only when it touches either.
    if (!partial || body.brand !== undefined || body.no_brand !== undefined) Object.assign(out, sayBrand(body));
    if (need('pack_size')) {
        out.pack_size = text(body.pack_size, 40);
        if (!out.pack_size) throw new ShopError('Write the pack size, like "70 g" or "1 L"', 400, 'pack_size');
    }
    if (body.loose !== undefined) out.loose = yes(body.loose);
    if (body.mrp !== undefined) out.mrp = given(body.mrp) ? checkMrp(body.mrp, 'Enter the MRP printed on the pack, or leave it empty') : null;
    if (out.loose && out.mrp) throw new ShopError(LOOSE_NO_MRP, 400, 'mrp');
    if (body.starter !== undefined) out.starter = yes(body.starter);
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
        const c = body.photo_credit;
        out.photo_credit = url && c?.source ? { source: text(c.source, 80), licence: text(c.licence, 80), page: /^https:\/\//i.test(c.page || '') ? text(c.page, 500) : undefined } : null;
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

/** Creates a shared card (addSharedCard). → the card */
export async function createSharedCard(body, options) {
    return (await sharedCards({ ids: [await addSharedCard(body, options)] }))[0];
}

/**
 * Writes a new card. status: 'published' (staff), 'draft', or 'in-review' (a shop's
 * suggestion, published later by staff). stamp: more fields for the product, made from
 * what is written (scripts/seedSharedCatalog.js). → its product_id
 */
export async function addSharedCard(body, { status = 'published', requestedBy = null, stamp = null } = {}) {
    const input = await cardInput(body);
    const said = await brandForSharedCard(input, { suggestion: status !== 'published', title: input.title });
    await barcodeFree(input.barcode);
    const slug = await uniqueSlug(`${input.title} ${input.pack_size}`);
    const fields = {
        status,
        brand: said.brand,
        no_brand: said.no_brand,
        category_id: input.category_id,
        barcode: input.barcode || undefined,
        pack_size: input.pack_size,
        loose: input.loose || undefined,
        starter: input.starter || undefined,
    };
    const product = await Product.create({
        catalog: 'shared',
        type: 'simple',
        condition: 'new',
        ...fields,
        ...stamp?.({ title: input.title, ...fields }),
        mrp_source: input.mrp ? text(body.mrp_source, 300) || (requestedBy ? 'Typed by a shop from its pack' : 'Typed by staff') : undefined,
        slug,
        slug_hash: crypto.createHash('md5').update(slug + Date.now() + crypto.randomBytes(4).toString('hex')).digest('hex'),
    });
    const id = product.product_id;
    try {
        await Promise.all([
            ProductDescription.create({ product_id: id, title: input.title, description: input.description || '', language: 'en' }),
            // The card's price is its MRP (none: no row); what a buyer pays is a shop's offer.
            input.mrp ? ProductPrice.create({ product_id: id, mrp: input.mrp, selling_price: input.mrp }) : null,
            ProductMeta.create({
                product_id: id,
                stock: 0, // stock lives in each shop's offer
                weight: input.weight_g || undefined,
                has_variations: false,
                attributes: [{ name: 'Pack size', value: input.pack_size }],
            }),
            input.image_url ? ProductImage.create({ product_id: id, thumbnail_image: input.image_url, gallery_images: [input.image_url], credit: input.photo_credit || undefined }) : null,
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
    } finally {
        forgetNames();
    }
    return id;
}

/**
 * Staff edit a card. An MRP put on it counts for every shop: prices above it come
 * down to it. An MRP taken off (mrp: null) leaves each shop the one it has.
 */
export async function updateSharedCard(productId, body) {
    const product = await Product.findOne({ product_id: productId, catalog: 'shared' });
    if (!product) throw new ShopError('Shared item not found', 404);
    const input = await cardInput(body, { partial: true });
    const [price, photo] = await Promise.all([
        ProductPrice.findOne({ product_id: productId }, { mrp: 1 }).lean(),
        ProductImage.findOne({ product_id: productId }, { thumbnail_image: 1 }).lean(),
    ]);
    const oldMrp = dec(price?.mrp);
    if (input.loose !== undefined) product.loose = input.loose || undefined;
    if (product.loose && input.mrp) throw new ShopError(LOOSE_NO_MRP, 400, 'mrp');
    if (product.loose && oldMrp) input.mrp = null;
    if (input.mrp !== undefined && input.mrp !== oldMrp) product.mrp_source = input.mrp ? text(body.mrp_source, 300) || 'Typed by staff' : undefined;
    else if (oldMrp && given(body.mrp_source)) product.mrp_source = text(body.mrp_source, 300);
    if (input.starter !== undefined) product.starter = input.starter || undefined;
    if (input.barcode !== undefined) await barcodeFree(input.barcode, productId);
    if (body.status !== undefined) {
        if (!['published', 'in-review', 'archived', 'draft'].includes(body.status)) throw new ShopError('status must be published, in-review, draft or archived');
        product.status = body.status;
    }
    if (input.no_brand !== undefined || input.title || (body.status !== undefined && product.status === 'published')) {
        const say = input.no_brand !== undefined ? input : sayBrand({ brand: product.brand });
        const title = input.title || (await ProductDescription.findOne({ product_id: productId }, { title: 1 }).lean())?.title;
        const said = await brandForSharedCard(say, { suggestion: product.status !== 'published', title });
        product.brand = said.brand;
        product.no_brand = said.no_brand;
    }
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
        ops.push(ShopOffer.updateMany({ product_id: productId }, [{ $set: { mrp: input.mrp, price: { $min: ['$price', input.mrp] }, mrp_odd: false } }]));
    } else if (input.mrp === null) ops.push(ProductPrice.deleteMany({ product_id: productId }));
    if (input.loose) ops.push(ShopOffer.updateMany({ product_id: productId }, { $set: { mrp: null, mrp_odd: false } }));
    if (input.weight_g !== undefined || input.pack_size) {
        ops.push(ProductMeta.updateOne({ product_id: productId }, { $set: {
            ...(input.weight_g !== undefined ? { weight: input.weight_g } : {}),
            ...(input.pack_size ? { attributes: [{ name: 'Pack size', value: input.pack_size }] } : {}),
        } }, { upsert: true }));
    }
    // The same photo again keeps its credit; a new one brings its own, or has none.
    if (input.image_url !== undefined && input.image_url !== (photo?.thumbnail_image || null)) {
        const credit = input.photo_credit;
        ops.push(input.image_url
            ? ProductImage.updateOne({ product_id: productId }, { $set: { thumbnail_image: input.image_url, gallery_images: [input.image_url], ...(credit ? { credit } : {}) }, ...(credit ? {} : { $unset: { credit: 1 } }) }, { upsert: true })
            : ProductImage.deleteMany({ product_id: productId }));
    }
    await Promise.all(ops);
    forgetNames();
    return (await sharedCards({ ids: [productId] }))[0];
}

/** "1 kg" → 1000, "6 x 70 g" → 420, "10 pcs" → 10: packs of one item from small to large. */
function sizeOf(pack) {
    const m = /(?:(\d+)\s*[x×]\s*)?(\d+(?:\.\d+)?)\s*(kg|l|ltr|litre)?\b/i.exec(String(pack || ''));
    return m ? Number(m[1] || 1) * Number(m[2]) * (m[3] ? 1000 : 1) : 0;
}

/** (words) → is every word somewhere in this card's name or brand? "lays masala" finds "Lay's Magic Masala". */
function finder(term) {
    const words = term.split(' ').map((w) => new RegExp(escapeRe(w).replace(/['’‘]/g, "['’‘]?").replace(/s$/i, "['’‘]?s"), 'i'));
    return (c) => words.every((w) => w.test(`${c.title} ${c.brand || ''}`));
}

// Searching and sorting look at the names of all cards: read once a minute, and again after a change here.
let names = null;
const forgetNames = () => { names = null; };
/** → Map(product_id → { title, brand, size }) */
function cardNames() {
    if (names && names.until > Date.now()) return names.cards;
    const cards = (async () => {
        const all = await Product.find({ catalog: 'shared', deleted_at: null }, { product_id: 1, brand: 1, pack_size: 1 }).lean();
        const titled = new Map((await ProductDescription.find({ product_id: { $in: all.map((p) => p.product_id) } }, { product_id: 1, title: 1 }).lean()).map((t) => [t.product_id, t.title]));
        return new Map(all.map((p) => [p.product_id, { title: titled.get(p.product_id) || '', brand: p.brand || '', size: sizeOf(p.pack_size) }]));
    })();
    const mine = { until: Date.now() + 60 * 1000, cards };
    names = mine;
    cards.catch(() => { if (names === mine) names = null; });
    return cards;
}

/** (category) → the neutral drawing for its items without a photo: its own, or the nearest one above. */
async function drawingFinder(categories) {
    const above = await Category.find({ _id: { $in: categories.filter((c) => !c.stand_in).flatMap((c) => c.ancestors || []) } }, { stand_in: 1 }).lean();
    const has = new Map(above.map((c) => [String(c._id), c.stand_in]));
    return (c) => c?.stand_in || (c?.ancestors || []).map((id) => has.get(String(id))).findLast(Boolean) || null;
}

/** The middle of a list of numbers, or null. */
function middleOf(list) {
    if (!list.length) return null;
    const s = [...list].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : money((s[m - 1] + s[m]) / 2);
}

/**
 * Cards as both panels show them.
 *   q: name, brand or barcode; barcode: exact; status: one status or 'all'
 *   sellerId: adds my_offer for that shop; hideMine: without the items it has
 *   starter: only everyday items; photo 'none': without a photo
 *   mrp 'odd': a shop typed an MRP far from the others; 'none': no MRP on a packed card
 *   sort: 'new' (newest first), 'title' (names in order, small packs first) or 'everyday' (the same, everyday items on top)
 */
export async function sharedCards({
    q = '', barcode = null, status = 'published', categoryId = null, ids = null, sellerId = null, hideMine = false,
    starter = false, photo = null, mrp = null, sort = 'new', page = 1, limit = 30,
} = {}) {
    const filter = { catalog: 'shared', deleted_at: null };
    const only = []; // conditions on product_id, several may apply
    if (ids) only.push({ $in: ids });
    else if (status && status !== 'all') filter.status = status;
    if (categoryId && mongoose.isValidObjectId(categoryId)) {
        const kids = await Category.find({ $or: [{ _id: categoryId }, { ancestors: categoryId }] }, { _id: 1 }).lean();
        filter.category_id = { $in: kids.map((c) => c._id) };
    }
    if (yes(starter) || starter === '1') filter.starter = true;
    if (sellerId && hideMine) only.push({ $nin: await ShopOffer.distinct('product_id', { seller_id: sellerId }) });
    if (mrp === 'odd') only.push({ $in: await ShopOffer.distinct('product_id', { mrp_odd: true }) });
    if (photo === 'none' || mrp === 'none') {
        const all = await Product.distinct('product_id', { catalog: 'shared', deleted_at: null });
        if (photo === 'none') only.push({ $nin: await ProductImage.distinct('product_id', { product_id: { $in: all }, thumbnail_image: { $nin: [null, ''] } }) });
        if (mrp === 'none') {
            filter.loose = { $ne: true };
            only.push({ $nin: await ProductPrice.distinct('product_id', { product_id: { $in: all } }) });
        }
    }
    if (barcode) filter.barcode = String(barcode).replace(/\s+/g, '');
    const term = text(q, 60);
    if (term && !barcode) {
        if (BARCODE.test(term)) filter.barcode = term;
        else {
            const found = finder(term);
            only.push({ $in: [...await cardNames()].filter(([, c]) => found(c)).map(([id]) => id) });
        }
    }
    if (only.length) filter.$and = only.map((c) => ({ product_id: c }));
    const lim = Math.min(Math.max(Number(limit) || 30, 1), 100);
    const pg = Math.max(Number(page) || 1, 1);
    let order = null;
    if (!ids && ['title', 'everyday'].includes(sort)) {
        const all = await Product.find(filter, { product_id: 1, starter: 1 }).lean();
        let known = await cardNames();
        if (all.some((p) => !known.has(p.product_id))) { forgetNames(); known = await cardNames(); }
        const late = (p) => (sort === 'everyday' && !p.starter ? 1 : 0);
        order = all.map((p) => ({ id: p.product_id, late: late(p), title: '', size: 0, ...known.get(p.product_id) }))
            .sort((a, b) => a.late - b.late || a.title.localeCompare(b.title, 'en', { sensitivity: 'base', numeric: true }) || a.size - b.size)
            .map((x) => x.id);
    }
    const shown = order && order.slice((pg - 1) * lim, pg * lim);
    const [products, total] = await Promise.all([
        Product.find(shown ? { product_id: { $in: shown } } : filter, {
            product_id: 1, brand: 1, pack_size: 1, barcode: 1, category_id: 1, status: 1, createdAt: 1, slug: 1, requested_by: 1, loose: 1, mrp_source: 1, starter: 1,
        }).sort({ createdAt: -1 }).skip(ids || shown ? 0 : (pg - 1) * lim).limit(ids || shown ? 0 : lim).lean(),
        order ? order.length : ids ? null : Product.countDocuments(filter),
    ]);
    if (shown) products.sort((a, b) => shown.indexOf(a.product_id) - shown.indexOf(b.product_id));
    const pids = products.map((p) => p.product_id);
    const [titles, prices, images, offers, mine, cats] = await Promise.all([
        ProductDescription.find({ product_id: { $in: pids } }, { product_id: 1, title: 1 }).lean(),
        ProductPrice.find({ product_id: { $in: pids } }, { product_id: 1, mrp: 1 }).lean(),
        ProductImage.find({ product_id: { $in: pids } }, { product_id: 1, thumbnail_image: 1, credit: 1 }).lean(),
        ShopOffer.find({ product_id: { $in: pids } }, { product_id: 1, seller_id: 1, mrp: 1, mrp_odd: 1, active: 1, stock: 1, price: 1 }).lean(),
        sellerId ? ShopOffer.find({ seller_id: sellerId, product_id: { $in: pids } }).lean() : [],
        Category.find({ _id: { $in: products.map((p) => p.category_id).filter(Boolean) } }, { name: 1, stand_in: 1, ancestors: 1 }).lean(),
    ]);
    const drawingOf = await drawingFinder(cats);
    const categoryOf = new Map(cats.map((x) => [String(x._id), x]));
    const kinds = sellerId ? new Map() : await brandKinds(products.map((p) => p.brand));
    const by = (rows) => new Map(rows.map((r) => [r.product_id, r]));
    const t = by(titles); const pr = by(prices); const im = by(images); const my = by(mine);
    const sold = Map.groupBy(offers, (o) => o.product_id);
    const cards = products.map((p) => {
        const shops = sold.get(p.product_id) || [];
        const cardMrp = p.loose ? null : dec(pr.get(p.product_id)?.mrp);
        const category = categoryOf.get(String(p.category_id))?.name || null;
        const image = im.get(p.product_id)?.thumbnail_image || null;
        return {
            product_id: p.product_id,
            title: t.get(p.product_id)?.title || p.product_id,
            brand: p.brand || null,
            no_brand: isNoBrand(p.brand),
            pack_size: p.pack_size || null,
            loose: Boolean(p.loose),
            mrp: cardMrp,
            needs_mrp: !p.loose && cardMrp === null, // each shop types the MRP of its own pack
            mrp_typed: !p.loose && cardMrp === null ? typedBy(shops, sellerId) : null,
            barcode: p.barcode || null,
            image,
            drawing: image ? null : drawingOf(categoryOf.get(String(p.category_id))), // stands in for the missing photo
            photo_credit: im.get(p.product_id)?.credit || null,
            category_id: p.category_id || null,
            category,
            status: p.status,
            slug: p.slug,
            starter: Boolean(p.starter),
            shops: shops.length,
            in_stock_shops: shops.filter((o) => o.active && o.stock > 0 && o.price > 0).length,
            ...(sellerId ? { my_offer: offerView(my.get(p.product_id)) } : {
                // For staff.
                brand_kind: kinds.get(p.brand) || 'none',
                mrp_source: p.mrp_source || null,
                odd_mrps: shops.filter((o) => o.mrp_odd).length,
                suggested_by_shop: Boolean(p.requested_by),
                // Before they publish a suggestion: tobacco, alcohol or medicine.
                restricted: restrictedText(restrictedGoods({ title: t.get(p.product_id)?.title, brand: p.brand, path: [category] })),
            }),
        };
    });
    if (ids) return cards;
    return { cards, total, page: pg, limit: lim };
}

/** The everyday items of these categories and everything under them. → product ids */
export async function everydayItems(categoryIds = []) {
    const ids = categoryIds.filter(mongoose.isValidObjectId);
    const all = await Category.distinct('_id', { $or: [{ _id: { $in: ids } }, { ancestors: { $in: ids } }] });
    return Product.distinct('product_id', { catalog: 'shared', deleted_at: null, status: 'published', starter: true, category_id: { $in: all } });
}

/** What shops typed as this pack's MRP, without the ones staff still have to look at → { low, middle, high, shops } or null */
function typedBy(offers, exceptSeller = null) {
    const list = offers.filter((o) => o.mrp > 0 && !o.mrp_odd && String(o.seller_id) !== String(exceptSeller)).map((o) => o.mrp);
    return list.length ? { low: Math.min(...list), middle: middleOf(list), high: Math.max(...list), shops: list.length } : null;
}

/**
 * The categories a shop can browse: only those with published items. A card's own
 * category sits under its parent ("Snacks & Namkeen" ▸ "Chips & Crisps").
 * → [{ id, name, image, items, everyday, mine, children: [the same] }]
 */
export async function shopCategories(sellerId = null) {
    const cards = await Product.find({ catalog: 'shared', deleted_at: null, status: 'published' }, { product_id: 1, category_id: 1, starter: 1 }).lean();
    const mine = new Set(sellerId ? await ShopOffer.distinct('product_id', { seller_id: sellerId }) : []);
    const count = new Map();
    for (const c of cards) {
        const n = count.get(String(c.category_id)) || { items: 0, everyday: 0, mine: 0 };
        n.items += 1;
        n.everyday += c.starter ? 1 : 0;
        n.mine += mine.has(c.product_id) ? 1 : 0;
        count.set(String(c.category_id), n);
    }
    const own = await Category.find({ _id: { $in: [...count.keys()].filter(mongoose.isValidObjectId) } }, { name: 1, parent: 1, ancestors: 1, image: 1, stand_in: 1, sort_order: 1 }).lean();
    const above = await Category.find({ _id: { $in: own.flatMap((c) => c.ancestors || []) } }, { name: 1, ancestors: 1, image: 1, stand_in: 1, sort_order: 1 }).lean();
    const drawingOf = await drawingFinder([...own, ...above]);
    const picture = (c) => c.image || drawingOf(c);
    const aboveOf = new Map(above.map((c) => [String(c._id), c]));
    const groups = new Map();
    for (const c of own) {
        const parent = c.parent && aboveOf.get(String(c.parent));
        const g = parent || c;
        const root = aboveOf.get(String((c.ancestors || [])[0])) || g;
        if (!groups.has(String(g._id))) {
            groups.set(String(g._id), { id: String(g._id), name: g.name, image: picture(g), items: 0, everyday: 0, mine: 0, children: [], order: [root.sort_order || 0, g.sort_order || 0] });
        }
        const at = groups.get(String(g._id));
        const n = count.get(String(c._id));
        at.items += n.items;
        at.everyday += n.everyday;
        at.mine += n.mine;
        if (parent) at.children.push({ id: String(c._id), name: c.name, image: picture(c), ...n, order: [c.sort_order || 0] });
    }
    const inOrder = (a, b) => a.order.reduce((d, x, i) => d || x - b.order[i], 0) || a.name.localeCompare(b.name);
    const clean = ({ order, ...c }) => c;
    return [...groups.values()].sort(inOrder).map((g) => {
        const children = g.children.sort(inOrder).map(clean);
        return clean({ ...g, image: g.image || children.find((c) => c.image)?.image || null, children });
    });
}

/** Every department, for suggesting an item of a kind the list doesn't have yet: staff put it in the right category. */
export async function departments() {
    const roots = await Category.find({ parent: null, status: { $ne: 'inactive' } }, { name: 1 }).sort({ sort_order: 1, name: 1 }).lean();
    return roots.map((c) => ({ id: String(c._id), name: c.name }));
}

export function offerView(o) {
    if (!o) return null;
    return {
        product_id: o.product_id,
        price: o.price,
        mrp: o.mrp,
        needs_price: !(o.price > 0), // in the shop, but not on sale before it has a price
        mrp_odd: Boolean(o.mrp_odd),
        stock: o.stock,
        active: o.active,
        confirmed_at: o.confirmed_at,
        updated_at: o.updatedAt,
    };
}

/** A card's status, whether it is loose, and its MRP (null: none on the card). */
async function cardNumbers(productId) {
    const [p, price] = await Promise.all([
        Product.findOne({ product_id: productId, catalog: 'shared' }, { product_id: 1, status: 1, loose: 1 }).lean(),
        ProductPrice.findOne({ product_id: productId }, { mrp: 1 }).lean(),
    ]);
    return p && { status: p.status, loose: Boolean(p.loose), mrp: p.loose ? null : dec(price?.mrp) };
}

async function liveCard(productId) {
    const card = await cardNumbers(productId);
    if (!card) throw new ShopError("That item is not in Oykloom's shared list", 404);
    if (card.status !== 'published') throw new ShopError('That item is waiting for Oykloom to check it', 409);
    return card;
}

function checkPrice(price, mrp) {
    const n = money(price);
    if (!(n > 0)) throw new ShopError('Enter your selling price', 400, 'price');
    if (mrp != null && n > mrp) throw new ShopError(`Price can't be more than the MRP (${rupees(mrp)})`, 400, 'price');
    return n;
}

function checkStock(stock) {
    const n = Number(stock);
    if (!Number.isInteger(n) || n < 0 || n > 100000) throw new ShopError('Quantity must be a whole number, 0 or more', 400, 'stock');
    return n;
}

export const AT_ONCE = 300; // items in one addOffers
const FAR = 0.3; // an MRP this much above or below the other shops' middle one is worth a second look
/** Is this MRP far from what the other shops typed? Asks the shop to check its pack first (code 'check_mrp'); once it did → true. */
async function farFromOthers(sellerId, productId, mrp, checked) {
    const others = typedBy(await ShopOffer.find({ product_id: productId, seller_id: { $ne: sellerId }, mrp: { $gt: 0 } }, { mrp: 1, mrp_odd: 1, seller_id: 1 }).lean());
    if (!others || Math.abs(mrp - others.middle) <= others.middle * FAR) return false;
    if (!checked) {
        throw new ShopError(
            `Other shops typed an MRP of ${others.low === others.high ? '' : 'about '}${rupees(others.middle)} for this item, you typed ${rupees(mrp)}. Check your pack. If it really says ${rupees(mrp)}, confirm it.`,
            409, 'mrp', { code: 'check_mrp', middle: others.middle },
        );
    }
    return true;
}

/**
 * The price and MRP a shop's item gets from what the shop typed (and what it had: now).
 * Nothing typed yet → price 0: in the shop, not on sale.
 */
async function offerNumbers(sellerId, productId, card, body, now = {}) {
    let { mrp } = card;
    let odd = false;
    if (!card.loose && mrp === null) {
        mrp = now.mrp ?? null;
        odd = Boolean(now.mrp_odd);
        if (given(body.mrp)) {
            const typed = checkMrp(body.mrp);
            if (typed !== mrp) odd = await farFromOthers(sellerId, productId, typed, yes(body.mrp_checked));
            mrp = typed;
        }
        if (mrp === null && given(body.price)) throw new ShopError('Type the MRP printed on your pack', 400, 'mrp');
    }
    let price;
    if (given(body.price)) price = checkPrice(body.price, mrp);
    else if (now.price > 0) price = checkPrice(now.price, mrp);
    else price = mrp ?? 0;
    return { price, mrp, mrp_odd: odd };
}

/**
 * A shop adds a shared item (or staff add it for the shop): { price, stock }, and mrp when the
 * card has none (mrp_checked: true after the shop looked at its pack again). Price defaults to the MRP.
 */
export async function addOffer(sellerId, { product_id: productId, stock = 0, ...body } = {}, { by = 'seller' } = {}) {
    const card = await liveCard(productId);
    const doc = {
        ...await offerNumbers(sellerId, productId, card, body),
        stock: checkStock(stock ?? 0),
        active: true,
        confirmed_at: new Date(),
    };
    const offer = await ShopOffer.findOneAndUpdate(
        { seller_id: sellerId, product_id: productId },
        { $set: doc, $setOnInsert: { added_by: by } },
        { upsert: true, new: true, runValidators: true },
    ).lean();
    return offerView(offer);
}

/**
 * Adds many at once (staff's starter list, or a shop ticking items), with or without
 * price and quantity. → { added, skipped: [{ product_id, error, field, code, … }] }
 */
export async function addOffers(sellerId, items = [], { by = 'seller' } = {}) {
    if (!Array.isArray(items) || !items.length) throw new ShopError('Choose at least one item');
    if (items.length > AT_ONCE) throw new ShopError(`At most ${AT_ONCE} items at a time`);
    let added = 0;
    const skipped = [];
    const have = new Set(await ShopOffer.distinct('product_id', { seller_id: sellerId, product_id: { $in: items.map((it) => String(it?.product_id ?? it)) } }));
    for (const it of items) {
        const item = typeof it === 'string' ? { product_id: it } : (it || {});
        try {
            // Ticked again without any number: the shop keeps the price and quantity it has.
            if (have.has(item.product_id) && !given(item.price) && !given(item.mrp) && !Number(item.stock)) { skipped.push({ product_id: item.product_id, code: 'have', error: 'Already in the shop' }); continue; }
            await addOffer(sellerId, item, { by });
            added += 1;
        } catch (err) {
            if (!(err instanceof ShopError)) throw err;
            skipped.push({ product_id: item.product_id || null, error: err.message, field: err.field || undefined, ...err.more });
        }
    }
    return { added, skipped };
}

/**
 * The shop changes one item: price, mrp (when the card has none), stock (set),
 * add (+/- to stock), active (on/off). Any change confirms the stock.
 * Staff may also say that an odd MRP is right: mrp_ok.
 */
export async function updateOffer(sellerId, productId, body = {}, { by = 'seller' } = {}) {
    const offer = await ShopOffer.findOne({ seller_id: sellerId, product_id: productId });
    if (!offer) throw new ShopError('That item is not in your shop', 404);
    if (body.price !== undefined || given(body.mrp)) {
        if (!given(body.price) && !given(body.mrp)) throw new ShopError('Enter your selling price', 400, 'price');
        const card = await cardNumbers(productId) || { loose: false, mrp: offer.mrp };
        offer.set(await offerNumbers(sellerId, productId, card, body, { price: offer.price, mrp: offer.mrp, mrp_odd: offer.mrp_odd }));
    }
    if (by === 'admin' && yes(body.mrp_ok)) offer.mrp_odd = false;
    if (body.active !== undefined) offer.active = yes(body.active);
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
 * The shop's items with their cards, the last changed first. filter: all | price (none
 * yet; by category and name, as on a shelf) | out (0 or off) | low (1–5) | stale (not
 * confirmed for STALE_DAYS) → { items, counts }
 */
export async function shopItems(sellerId, { filter = 'all', q = '' } = {}) {
    const offers = await ShopOffer.find({ seller_id: sellerId }).sort({ updatedAt: -1 }).lean();
    const staleBefore = Date.now() - STALE_DAYS * 86400e3;
    const unpriced = (o) => !(o.price > 0);
    const isStale = (o) => !unpriced(o) && (!o.confirmed_at || new Date(o.confirmed_at).getTime() < staleBefore);
    const isOut = (o) => !unpriced(o) && (!o.active || o.stock <= 0);
    const isLow = (o) => !unpriced(o) && o.active && o.stock > 0 && o.stock <= 5;
    const picks = { price: unpriced, out: isOut, low: isLow, stale: isStale };
    const counts = { all: offers.length, ...Object.fromEntries(Object.entries(picks).map(([k, is]) => [k, offers.filter(is).length])) };
    const pick = picks[filter];
    const list = pick ? offers.filter(pick) : offers;
    const cards = list.length ? await sharedCards({ ids: list.map((o) => o.product_id) }) : [];
    const cardOf = new Map(cards.map((c) => [c.product_id, c]));
    const term = text(q, 60);
    const found = finder(term);
    const items = list
        .map((o) => ({ ...offerView(o), stale: isStale(o), card: cardOf.get(o.product_id) || null }))
        .filter((i) => !term || (i.card && (i.card.barcode === term || found(i.card))));
    if (filter === 'price') {
        const by = (i, key) => String(i.card?.[key] || '');
        items.sort((a, b) => by(a, 'category').localeCompare(by(b, 'category')) || by(a, 'title').localeCompare(by(b, 'title'))
            || sizeOf(by(a, 'pack_size')) - sizeOf(by(b, 'pack_size')));
    }
    return { items, counts, stale_days: STALE_DAYS };
}
