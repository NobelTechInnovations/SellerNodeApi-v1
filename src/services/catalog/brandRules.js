import mongoose from 'mongoose';
import Brand from '../../models/shops/brand.js';
import BrandPermission from '../../models/shops/brandPermission.js';
import Product from '../../models/products/product.js';
import ProductSellerSKU from '../../models/products/productSellerSku.js';
import ListingCheck from '../../models/products/listingCheck.js';
import SellerBusinessDetails from '../../models/users/sellerBusinessDetails.js';
import { ShopError } from '../shops/shopError.js';

/*
 * The brand rule, in one place (owner, 25 Dec 2026):
 *
 *   1. Every product says one thing: its brand, or "This product has no brand"
 *      (a clay diya, loose vegetables). The tick is Product.no_brand, not a brand
 *      called "Generic".
 *   2. An open brand (Lay's, Lifebuoy) may be sold by any shop. An authorised one
 *      (Nike, Apple) only by sellers whose paper staff approved. A brand nobody has
 *      judged yet counts as authorised until staff decide, once.
 *   3. Shared cards (one Oykloom card, many shops) take an open brand or no brand.
 *   4. A seller's own listing: no paper for an open brand or no brand; for the rest
 *      the listing waits for staff (listingReview.js, hold 'brand').
 *   5. Clients that don't know the tick (partner apps, older pages) are never
 *      refused: nothing, "Generic" or "Generic Product" means no brand.
 */

/** "Lays", "LAY'S" and "Lay's" → "lays". Marks above Latin letters don't count; Indian vowel signs do. */
export function brandKey(name) {
    return String(name ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/&/g, 'and')
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
}

const NO_BRAND = new Set(['', 'generic', 'genericproduct', 'genericproducts', 'genericbrand', 'unbranded', 'nobrand', 'withoutbrand', 'none', 'na', 'nil', 'notapplicable']);
/** Nothing, "Generic", "Generic Product", "Unbranded", …: a product without a brand. */
export const isNoBrand = (name) => NO_BRAND.has(brandKey(name));

const cleanName = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
const TICK = 'This product has no brand';

/**
 * What a save says about the brand → { brand, no_brand }. Throws a ShopError at
 * the field for neither or both. no_brand not sent at all: an older client,
 * which is never refused.
 */
export function sayBrand({ brand, no_brand: tick } = {}) {
    const name = cleanName(brand);
    const none = isNoBrand(name);
    if (tick === undefined || tick === null) return none ? { brand: undefined, no_brand: true } : { brand: name, no_brand: false };
    const ticked = tick === true || tick === 'true';
    if (ticked && !none) throw new ShopError(`Choose one: remove the brand “${name}”, or take away the tick “${TICK}”.`, 400, 'no_brand');
    if (!ticked && none) throw new ShopError(`Write the brand, or tick “${TICK}”.`, 400, 'brand');
    return ticked ? { brand: undefined, no_brand: true } : { brand: name, no_brand: false };
}

/** sayBrand, with a known brand in its own spelling ("LAYS" → "Lay's"). */
export async function brandSaid(body) {
    const said = sayBrand(body);
    return said.no_brand ? said : { ...said, brand: (await judgeBrand(said.brand)).name };
}

const findBrand = (key) => (key ? Brand.findOne({ $or: [{ key }, { aliases: key }] }).lean() : null);

/** → { kind: 'none' | 'open' | 'authorised' | 'undecided', key, name (the brand's own spelling) } */
export async function judgeBrand(name) {
    if (isNoBrand(name)) return { kind: 'none', key: null, name: null };
    const key = brandKey(name);
    const b = await findBrand(key);
    return { kind: b?.kind || 'undecided', key: b?.key || key, name: b?.name || cleanName(name) };
}

/** The kinds of many brand names at once: Map(name as given → 'open' | 'authorised' | 'undecided' | 'none'). */
export async function brandKinds(names) {
    const list = [...new Set((names || []).filter(Boolean))];
    const keys = list.map(brandKey);
    const rows = keys.length ? await Brand.find({ $or: [{ key: { $in: keys } }, { aliases: { $in: keys } }] }, { key: 1, aliases: 1, kind: 1 }).lean() : [];
    const of = (k) => rows.find((b) => b.key === k || b.aliases?.includes(k))?.kind || 'undecided';
    return new Map(list.map((name) => [name, isNoBrand(name) ? 'none' : of(brandKey(name))]));
}

/** A brand somebody typed for the first time goes on the staff's list, once. */
export async function noteBrand(name, from = 'seller') {
    if (isNoBrand(name)) return;
    const key = brandKey(name);
    if (await Brand.exists({ $or: [{ key }, { aliases: key }] })) return;
    await Brand.updateOne({ key }, { $setOnInsert: { name: cleanName(name), kind: null, seen_from: from } }, { upsert: true })
        .catch((err) => { if (err?.code !== 11000) throw err; }); // two saves at once: one is enough
}

const sharedOf = (names) => ({ catalog: 'shared', deleted_at: null, brand: { $in: names } });
/** Every spelling of a brand found on products (products keep the name as text). */
async function spellings(brand) {
    const keys = new Set([brand.key, ...(brand.aliases || [])]);
    return (await Product.distinct('brand', { brand: { $nin: [null, ''] } })).filter((n) => keys.has(brandKey(n)));
}

/** Staff decide: open or authorised. Creates the brand when it is new. → the brand */
export async function decideBrand(name, { kind, name: spelling, aliases, note, common_word: commonWord, staffId = null, from = 'staff', seedTag, mustExist = false } = {}) {
    if (kind !== undefined && !['open', 'authorised'].includes(kind)) throw new ShopError('Choose: any shop may sell it, or only authorised sellers.', 400, 'kind');
    if (isNoBrand(name)) throw new ShopError('Write the brand name.', 400, 'name');
    const key = brandKey(name);
    const before = await findBrand(key);
    if (mustExist && !before) throw new ShopError('That brand isn’t on the list any more.', 404);
    const set = {};
    if (spelling !== undefined) {
        const next = cleanName(spelling);
        if (isNoBrand(next)) throw new ShopError('Write the brand name.', 400, 'name');
        set.name = next;
    } else if (!before) set.name = cleanName(name);
    if (aliases !== undefined) {
        const own = before?.key || key;
        const list = [...new Set((Array.isArray(aliases) ? aliases : String(aliases).split(',')).map(brandKey).filter((k) => k && k !== own))];
        const clash = list.length ? await Brand.findOne({ key: { $ne: own }, $or: [{ key: { $in: list } }, { aliases: { $in: list } }] }).lean() : null;
        // An unjudged entry under the other spelling is the same brand: it joins this one.
        if (clash && !(clash.kind === null && list.includes(clash.key))) throw new ShopError(`That other name already belongs to “${clash.name}”.`, 409, 'aliases');
        set.aliases = list;
    }
    if (note !== undefined) set.note = String(note || '').trim().slice(0, 300);
    if (commonWord !== undefined) set.common_word = Boolean(commonWord);
    if (kind) {
        if (kind === 'authorised' && before) {
            const cards = await Product.countDocuments({ ...sharedOf(await spellings(before)), status: 'published' });
            if (cards) throw new ShopError(`“${before.name}” has ${cards} shared item${cards === 1 ? '' : 's'} on sale. Archive ${cards === 1 ? 'it' : 'them'} first, then change the brand.`, 409, 'kind');
        }
        Object.assign(set, { kind, decided_by: staffId ? String(staffId) : null, decided_at: new Date() });
    }
    if (seedTag && !before) set.seed_tag = seedTag;
    const saved = await Brand.findOneAndUpdate({ key: before?.key || key }, { $set: set, $setOnInsert: { seen_from: from } }, { upsert: true, new: true, runValidators: true }).lean();
    if (set.aliases?.length) await Brand.deleteMany({ key: { $in: set.aliases }, kind: null });
    return brandView(saved);
}

const brandView = (b, more = {}) => ({
    key: b.key, name: b.name, kind: b.kind || 'undecided', aliases: b.aliases || [], note: b.note || '', common_word: Boolean(b.common_word),
    seen_from: b.seen_from, decided_at: b.decided_at || null, ...more,
});

/** Staff's list: kind open | authorised | undecided | all, with how many products use each. → { brands, total, page, limit, counts } */
export async function listBrands({ q = '', kind = 'all', page = 1, limit = 50 } = {}) {
    const filter = {};
    if (kind === 'undecided') filter.kind = null;
    else if (kind === 'open' || kind === 'authorised') filter.kind = kind;
    const term = brandKey(q);
    const byText = term ? { $or: [{ key: { $regex: term } }, { aliases: { $regex: term } }] } : {};
    const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const pg = Math.max(Number(page) || 1, 1);
    const [rows, total, perKind] = await Promise.all([
        Brand.find({ ...filter, ...byText }).sort(kind === 'undecided' ? { createdAt: 1 } : { key: 1 }).skip((pg - 1) * lim).limit(lim).lean(),
        Brand.countDocuments({ ...filter, ...byText }),
        Brand.aggregate([{ $group: { _id: '$kind', n: { $sum: 1 } } }]),
    ]);
    const used = await usage(rows);
    const n = (k) => perKind.find((r) => (r._id ?? null) === k)?.n || 0;
    return {
        brands: rows.map((b) => brandView(b, used.get(b.key))), total, page: pg, limit: lim,
        counts: { open: n('open'), authorised: n('authorised'), undecided: n(null), papers: await BrandPermission.countDocuments({ status: 'waiting' }) },
    };
}

/** key → { shared_items, listings, waiting }: products by brand, however the brand was typed; waiting = listings held for this brand. */
async function usage(rows) {
    const out = new Map(rows.map((b) => [b.key, { shared_items: 0, listings: 0, waiting: 0 }]));
    if (!rows.length) return out;
    const own = new Map(rows.flatMap((b) => [b.key, ...(b.aliases || [])].map((k) => [k, b.key])));
    const [groups, held] = await Promise.all([
        Product.aggregate([
            { $match: { deleted_at: null, brand: { $nin: [null, ''] } } },
            { $group: { _id: { brand: '$brand', shared: { $eq: ['$catalog', 'shared'] } }, n: { $sum: 1 } } },
        ]),
        ListingCheck.distinct('product_id', { hold: 'brand' }),
    ]);
    const waiting = held.length ? await Product.find({ product_id: { $in: held }, deleted_at: null }, { brand: 1 }).lean() : [];
    for (const p of waiting) {
        const key = own.get(brandKey(p.brand));
        if (key) out.get(key).waiting += 1;
    }
    for (const g of groups) {
        const key = own.get(brandKey(g._id.brand));
        if (key) out.get(key)[g._id.shared ? 'shared_items' : 'listings'] += g.n;
    }
    return out;
}

// ───────────── shared cards

/**
 * May a shared card have this brand? → { brand, no_brand, kind }. Throws when the
 * brand is authorised, and for staff also when nobody has judged it yet
 * (code 'brand_undecided': the page asks them to decide). A shop's suggestion with
 * a new brand waits for staff anyway, so it is taken and the brand goes on their list.
 */
export async function brandForSharedCard(say, { suggestion = false, title = '' } = {}) {
    const refuse = (name, field, more = '') => new ShopError(`“${name}” can be sold only by sellers who have the brand’s permission, so it can’t be a shared item for every shop.${more}`, 409, field);
    const b = await judgeBrand(say.no_brand ? null : say.brand);
    if (b.kind === 'authorised') throw refuse(b.name, 'brand');
    // The brand in the name, but not in the brand field.
    const named = await brandInTitle(title, b.key);
    if (named) throw refuse(named.name, 'title', ' Take the brand out of the name, or don’t add this item.');
    if (say.no_brand) return { ...say, kind: 'none' };
    if (b.kind === 'undecided') {
        if (!suggestion) throw new ShopError(`“${b.name}” is a new brand. Decide first: may any shop sell it, or only authorised sellers?`, 409, 'brand', { code: 'brand_undecided', brand: b.name });
        await noteBrand(b.name, 'shop');
    }
    return { brand: b.name, no_brand: false, kind: b.kind };
}

// ───────────── a seller's own listing

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "NIKE Air" names Nike; "laces for Nike shoes" is something else for sale. */
function titleNames(title, name) {
    const at = title.search(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(name).replace(/['’‘]/g, "['’‘]?")}(?![\\p{L}\\p{N}])`, 'iu'));
    return at >= 0 && !/\b(?:for|with|fits|like)\s+(?:\S+\s+){0,2}$/i.test(title.slice(0, at));
}

/** An authorised brand's name in the title of a listing that says something else, or null. */
async function brandInTitle(title, exceptKey = null) {
    if (!title) return null;
    const names = await Brand.find({ kind: 'authorised', common_word: { $ne: true }, key: { $ne: exceptKey } }, { key: 1, name: 1 }).lean();
    return names.find((b) => titleNames(title, b.name)) || null;
}

/**
 * Must this listing wait for staff because of its brand? → null, or
 * { key, name, state: 'no_paper' | 'waiting' | 'refused', note, text }.
 * allowed: brand keys this listing may use (on sale before the rule, or published by staff).
 */
export async function brandHold({ brand, title, sellerId, allowed = [] }) {
    const b = await judgeBrand(brand);
    if (b.kind === 'undecided') await noteBrand(b.name, 'seller');
    let held = ['authorised', 'undecided'].includes(b.kind) ? b : null;
    let inTitle = false;
    if (!held) {
        const named = await brandInTitle(title, b.key);
        if (named) { held = named; inTitle = true; }
    }
    if (!held || allowed.includes(held.key)) return null;
    const permission = sellerId ? await BrandPermission.findOne({ seller_id: sellerId, brand_key: held.key }).lean() : null;
    if (permission?.status === 'approved') return null;
    const state = permission?.status === 'refused' ? 'refused' : permission?.document_url ? 'waiting' : 'no_paper';
    const why = inTitle ? `The title names the brand “${held.name}”, but the listing doesn’t give it as its brand.`
        : b.kind === 'undecided' ? `“${held.name}” is a brand nobody has judged yet (Small shops ▸ Brands).`
            : `“${held.name}” is only for sellers with the brand’s permission.`;
    const paper = { no_paper: 'No paper from this seller yet.', waiting: 'The seller’s paper waits in Small shops ▸ Brands.', refused: 'The seller’s paper was refused.' }[state];
    return { key: held.key, name: held.name, state, note: permission?.note || '', text: `${why} ${paper}` };
}

/** A seller's paper for a brand (sent with a listing). An approved seller stays approved. → { status } */
export async function askPermission(sellerId, name, documentUrl) {
    const b = await judgeBrand(name);
    if (b.kind === 'none' || b.kind === 'open' || !documentUrl) return { status: null };
    await noteBrand(b.name, 'seller');
    const now = await BrandPermission.findOne({ seller_id: sellerId, brand_key: b.key }).lean();
    if (now?.status === 'approved' || (now && now.document_url === documentUrl)) return { status: now.status };
    const saved = await BrandPermission.findOneAndUpdate(
        { seller_id: sellerId, brand_key: b.key },
        { $set: { document_url: String(documentUrl), status: 'waiting', note: '', asked_at: new Date(), decided_at: null, decided_by: null } },
        { upsert: true, new: true },
    ).lean();
    return { status: saved.status };
}

/** Papers for staff, oldest first: who asks, for what, and how many of their listings wait on it. */
export async function listPermissions({ status = 'waiting', limit = 100 } = {}) {
    const rows = await BrandPermission.find(status && status !== 'all' ? { status } : {}).sort({ asked_at: status === 'waiting' ? 1 : -1 }).limit(Math.min(Number(limit) || 100, 500)).lean();
    if (!rows.length) return [];
    const sellerIds = [...new Set(rows.map((r) => String(r.seller_id)))].map((id) => new mongoose.Types.ObjectId(id));
    const [brands, shops, links] = await Promise.all([
        Brand.find({ key: { $in: rows.map((r) => r.brand_key) } }).lean(),
        SellerBusinessDetails.find({ seller_id: { $in: sellerIds } }, { seller_id: 1, business_name: 1 }).lean(),
        ProductSellerSKU.find({ seller_id: { $in: sellerIds } }, { seller_id: 1, product_id: 1 }).lean(),
    ]);
    const products = await Product.find({ product_id: { $in: links.map((l) => l.product_id) }, deleted_at: null, brand: { $nin: [null, ''] } }, { product_id: 1, brand: 1 }).lean();
    const brandOf = new Map(products.map((p) => [p.product_id, brandKey(p.brand)]));
    return rows.map((r) => {
        const b = brands.find((x) => x.key === r.brand_key);
        const keys = [r.brand_key, ...(b?.aliases || [])];
        return {
            id: String(r._id),
            seller_id: String(r.seller_id),
            shop: shops.find((s) => String(s.seller_id) === String(r.seller_id))?.business_name || null,
            brand: b?.name || r.brand_key,
            brand_kind: b?.kind || 'undecided',
            document_url: r.document_url,
            status: r.status,
            note: r.note,
            asked_at: r.asked_at,
            decided_at: r.decided_at,
            listings: links.filter((l) => String(l.seller_id) === String(r.seller_id) && keys.includes(brandOf.get(l.product_id))).length,
        };
    });
}

/** Sellers with listings of a brand: how many, how many of them wait for staff because of it, and the seller's permission. */
export async function brandSellers(key) {
    const brand = await findBrand(brandKey(key));
    if (!brand) throw new ShopError('That brand isn’t on the list any more.', 404);
    const ids = await Product.distinct('product_id', { catalog: { $ne: 'shared' }, deleted_at: null, brand: { $in: await spellings(brand) } });
    const [links, held] = await Promise.all([
        ProductSellerSKU.find({ product_id: { $in: ids } }, { seller_id: 1, product_id: 1 }).lean(),
        ListingCheck.distinct('product_id', { product_id: { $in: ids }, hold: 'brand' }),
    ]);
    const sellers = [...Map.groupBy(links, (l) => String(l.seller_id))];
    const [shops, papers] = await Promise.all([
        SellerBusinessDetails.find({ seller_id: { $in: sellers.map(([id]) => id) } }, { seller_id: 1, business_name: 1 }).lean(),
        BrandPermission.find({ brand_key: brand.key }, { seller_id: 1, status: 1 }).lean(),
    ]);
    const of = (rows, id) => rows.find((r) => String(r.seller_id) === id);
    return sellers.map(([id, own]) => ({
        seller_id: id,
        shop: of(shops, id)?.business_name || null,
        listings: own.length,
        waiting: own.filter((l) => held.includes(l.product_id)).length,
        permission: of(papers, id)?.status || null,
    })).sort((a, b) => b.waiting - a.waiting || b.listings - a.listings);
}

/**
 * Staff allow one seller for a brand without a file: its own maker, a paper seen in the shop or
 * by email. Why is written down. A brand nobody has judged becomes "authorised" with it.
 */
export async function allowSeller({ seller_id: sellerId, brand, note = '', staffId = null } = {}) {
    const b = await judgeBrand(brand);
    if (b.kind === 'none') throw new ShopError('Write the brand name.', 400, 'brand');
    if (b.kind === 'open') throw new ShopError(`Any shop may sell “${b.name}”: this seller needs no permission.`, 409, 'brand');
    if (!mongoose.isValidObjectId(sellerId) || !(await ProductSellerSKU.exists({ seller_id: sellerId }))) throw new ShopError('That seller has no listings.', 404, 'seller_id');
    const why = String(note || '').trim().slice(0, 500);
    if (why.length < 5) throw new ShopError('Write down why, for example: own brand, seen on the GST certificate.', 400, 'note');
    if (b.kind === 'undecided') await decideBrand(b.name, { kind: 'authorised', staffId });
    const saved = await BrandPermission.findOneAndUpdate(
        { seller_id: sellerId, brand_key: b.key },
        { $set: { status: 'approved', note: why, decided_by: staffId ? String(staffId) : null, decided_at: new Date() }, $setOnInsert: { asked_at: new Date() } },
        { upsert: true, new: true },
    ).lean();
    return { id: String(saved._id), status: saved.status };
}

/** Staff answer a paper. A refusal needs a reason: the seller reads it. */
export async function decidePermission(id, { status, note = '', staffId = null } = {}) {
    if (!['approved', 'refused'].includes(status)) throw new ShopError('Approve or refuse the paper.', 400, 'status');
    const reason = String(note || '').trim().slice(0, 500);
    if (status === 'refused' && reason.length < 5) throw new ShopError('Say why, so the seller knows what to send instead.', 400, 'note');
    const saved = mongoose.isValidObjectId(id)
        ? await BrandPermission.findByIdAndUpdate(id, { $set: { status, note: reason, decided_by: staffId ? String(staffId) : null, decided_at: new Date() } }, { new: true }).lean()
        : null;
    if (!saved) throw new ShopError('That paper isn’t there any more.', 404);
    return { id: String(saved._id), status: saved.status };
}

/**
 * For the brand field of a listing: names that start like q, and what the exact
 * whole text means for this seller. → { brands: [{ name, kind }], exact: { name, kind, needs_paper, permission, note } | null }
 */
export async function brandHints(q, sellerId = null) {
    const term = brandKey(q);
    if (isNoBrand(q)) return { brands: [], exact: null };
    const starts = { $regex: `^${term}` };
    const near = await Brand.find({ kind: { $ne: null }, $or: [{ key: starts }, { aliases: starts }] }, { key: 1, name: 1, kind: 1 }).sort({ key: 1 }).limit(12).lean();
    const exact = await judgeBrand(q);
    const permission = sellerId && ['authorised', 'undecided'].includes(exact.kind)
        ? await BrandPermission.findOne({ seller_id: sellerId, brand_key: exact.key }, { status: 1, note: 1 }).lean() : null;
    return {
        brands: near.map((b) => ({ name: b.name, kind: b.kind })),
        exact: {
            name: exact.name, kind: exact.kind,
            needs_paper: ['authorised', 'undecided'].includes(exact.kind) && permission?.status !== 'approved',
            permission: permission?.status || null, note: permission?.status === 'refused' ? permission.note : '',
        },
    };
}
