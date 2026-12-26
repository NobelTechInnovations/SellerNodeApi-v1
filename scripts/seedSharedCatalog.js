/**
 * Loads Oykloom's shared items (scripts/data/grocery, see its README): which brands any shop may
 * sell, one card per everyday item and pack size, their photos, and a neutral drawing per
 * category for items without a photo.
 *
 *   npm run catalog:grocery                              dry run: counts per department, writes nothing
 *   npm run catalog:grocery -- --write                   brands and cards
 *   npm run catalog:grocery -- --photos --write          photos and drawings (after the cards)
 *   npm run catalog:grocery -- --photos --photo-dir DIR  photos already fetched are read from DIR, new ones are kept there
 *   npm run catalog:grocery -- --remove [--write]        takes out what it loaded and nobody uses
 *
 * Safe to run again: a card that is there is not made twice, one that staff changed stays as they
 * left it, an untouched one follows the list, and a brand staff judged keeps their answer.
 * Categories must exist (npm run catalog:taxonomy); a missing one is reported, never made.
 * No card gets an MRP: each shop types the one on its own pack.
 *
 * Everything it makes carries seed_tag, so --remove finds it again. The catalog change stream
 * sends every change to buyer-service as usual.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { restrictedGoods, restrictedText } from '@oykloom/events';
import { sniffType } from '@oykloom/events/storage';
import { TAXONOMY, ALIASES } from './data/taxonomy.js';
import Product from '../src/models/products/product.js';
import ProductDescription from '../src/models/products/productDescription.js';
import ProductImage from '../src/models/products/productImage.js';
import ProductMeta from '../src/models/products/productMeta.js';
import ProductPrice from '../src/models/products/productPrice.js';
import Category from '../src/models/products/category.js';
import OrderProduct from '../src/models/orders/orderProduct.js';
import Brand from '../src/models/shops/brand.js';
import BrandPermission from '../src/models/shops/brandPermission.js';
import ShopOffer from '../src/models/shops/shopOffer.js';
import { addSharedCard, updateSharedCard, ShopError } from '../src/services/shops/sharedCatalog.js';
import { brandKey, brandKinds, decideBrand } from '../src/services/catalog/brandRules.js';

export const SEED_TAG = 'oykloom-grocery-v1';
const DATA = fileURLToPath(new URL('./data/grocery/', import.meta.url));
const PHOTO_FOLDER = 'products/grocery';
const DRAWING_FOLDER = 'categories/drawings';

const plain = (s) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const norm = (s) => plain(s).replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const slug = (s) => norm(s).replace(/ /g, '-');
const sameItem = (title, size) => plain(`${title} ${size}`).replace(/[^\p{L}\p{N}.]+/gu, '');
const hash = (v, n = 16) => crypto.createHash('sha1').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex').slice(0, n);
const where = (p) => p.join(' ▸ ');
const readJson = (file) => JSON.parse(readFileSync(path.join(DATA, file), 'utf8'));

// ───────────── the files

/** → { brands: [{ name, kind, aliases, common_word }], cards: [{ key, path, brand, title, size, … }] } */
export function readList() {
    const cards = readdirSync(path.join(DATA, 'cards')).filter((f) => f.endsWith('.json')).sort().flatMap((file) => {
        const { department, section, items } = readJson(`cards/${file}`);
        return Object.entries(items).flatMap(([leaf, rows]) => rows.map((row) => ({ ...row, path: [department, section, leaf] })));
    });
    return { brands: readJson('brands.json'), cards };
}

/** → [{ path, svg }] */
export const readDrawings = () => readJson('drawings/index.json').map((d) => ({ path: d.path, svg: readFileSync(path.join(DATA, 'drawings', d.file), 'utf8') }));

/** EAN-8, UPC-A, EAN-13, ITF-14: the last digit follows from the others. */
function checkDigitOk(code) {
    if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
    const digits = [...code].map(Number);
    const last = digits.pop();
    const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 ? 1 : 3), 0);
    return (10 - (sum % 10)) % 10 === last;
}

// Collections whose photos may be used with a credit. A photo from anywhere else needs its own credit in the row.
const OPEN = {
    'images.openfoodfacts.org': ['Open Food Facts contributors', 'https://world.openfoodfacts.org/product/'],
    'images.openbeautyfacts.org': ['Open Beauty Facts contributors', 'https://world.openbeautyfacts.org/product/'],
    'images.openproductsfacts.org': ['Open Products Facts contributors', 'https://world.openproductsfacts.org/product/'],
    'images.openpetfoodfacts.org': ['Open Pet Food Facts contributors', 'https://world.openpetfoodfacts.org/product/'],
};
/** Whose photo it is, under which licence, and its page. null: not one we may use. */
function creditOf(row) {
    const url = URL.parse(row.photo || '');
    const open = url && OPEN[url.hostname];
    if (open) return { source: open[0], licence: 'CC BY-SA 3.0', page: open[1] + url.pathname.replace(/^\/images\/products\/|\/[^/]*$/g, '').replaceAll('/', '') };
    const own = row.photo_credit;
    return url?.hostname === 'upload.wikimedia.org' && own?.source && own.licence && own.page ? own : null;
}

/** Everything wrong with the files, in words. [] when they can be loaded. */
export function checkList({ brands, cards }) {
    const wrong = [];
    const kinds = new Map();
    for (const b of brands) {
        for (const name of [b.name, ...(b.aliases || [])]) {
            if (kinds.has(brandKey(name))) wrong.push(`brand “${name}” is there twice`);
            kinds.set(brandKey(name), b.kind);
        }
        if (!['open', 'authorised'].includes(b.kind)) wrong.push(`brand “${b.name}”: kind is open or authorised`);
    }
    const real = new Set();
    const walk = (node, up) => { const p = [...up, node.name]; real.add(where(p)); node.children.forEach((c) => walk(c, p)); };
    TAXONOMY.forEach((root) => walk(root, []));
    const keys = new Map(); const barcodes = new Map(); const items = new Map();
    for (const c of cards) {
        const say = (text) => wrong.push(`${c.key}: ${text}`);
        if (keys.has(c.key)) say('the key is there twice');
        keys.set(c.key, true);
        if (!c.title || c.title.length < 3) say('write the name');
        if (!c.size) say('write the size');
        const item = sameItem(c.title, c.size);
        if (items.has(item) && items.get(item) !== c.key) say(`the same name and size as ${items.get(item)}`);
        else items.set(item, c.key);
        if (!real.has(where(c.path))) say(`no category ${where(c.path)}`);
        if (c.brand === undefined || c.brand === '') say('write the brand, or null for none');
        else if (c.brand !== null) {
            const kind = kinds.get(brandKey(c.brand));
            if (!kind) say(`the brand “${c.brand}” is not in brands.json`);
            else if (kind !== 'open') say(`“${c.brand}” is only for authorised sellers`);
        }
        if (c.barcode !== undefined) {
            if (!checkDigitOk(String(c.barcode))) say(`barcode ${c.barcode} has a wrong check digit`);
            if (barcodes.has(c.barcode)) say(`barcode ${c.barcode} is also on ${barcodes.get(c.barcode)}`);
            barcodes.set(c.barcode, c.key);
        }
        if (c.photo !== undefined && !creditOf(c)) say('the photo is not from an open collection, or its credit is missing');
        if (c.mrp !== undefined && !c.mrp_source) say('an MRP needs mrp_source: where it was read');
        const found = restrictedGoods({ title: c.title, brand: c.brand, path: c.path });
        if (found.length) say(restrictedText(found).join(', '));
    }
    return wrong;
}

// ───────────── loading

/** (path of names) → the category's id, also under an older name (data/taxonomy.js ALIASES); null when it isn't there. */
async function categoryFinder() {
    const all = await Category.find({}, { name: 1, parent: 1 }).lean();
    const under = Map.groupBy(all, (c) => String(c.parent || ''));
    const known = new Map();
    return (names) => {
        const key = where(names);
        if (!known.has(key)) {
            let at = '';
            for (const name of names) {
                const here = under.get(at) || [];
                const found = here.find((c) => norm(c.name) === norm(name)) || here.find((c) => (ALIASES[name] || []).some((old) => norm(c.name) === norm(old)));
                at = found ? String(found._id) : null;
                if (!at) break;
            }
            known.set(key, at);
        }
        return known.get(key);
    };
}

/** What a card says now: when it differs from what was written, staff changed it. (An MRP they add is not in the list, so it doesn't count.) */
const written = (p) => hash([p.title, p.brand || null, Boolean(p.no_brand), p.pack_size, p.barcode || null, String(p.category_id), Boolean(p.loose), Boolean(p.starter), p.status]);
const rowHash = (c) => hash([c.title, c.brand, c.size, c.barcode ?? null, c.path, Boolean(c.loose), Boolean(c.starter), Boolean(c.draft)]);
const statusOf = (c) => (c.draft ? 'draft' : 'published');

async function loadBrands(brands, { write }) {
    const s = { new: 0, decided: 0, kept: 0 };
    const rows = await Brand.find({}, { key: 1, aliases: 1, kind: 1 }).lean();
    const owner = new Map(rows.flatMap((b) => [b.key, ...(b.aliases || [])].map((k) => [k, b])));
    for (const b of brands) {
        const before = owner.get(brandKey(b.name));
        if (before?.kind) { s.kept += 1; continue; }
        s[before ? 'decided' : 'new'] += 1;
        // A name that staff gave to another brand stays there.
        const aliases = (b.aliases || []).filter((a) => !owner.get(brandKey(a))?.kind);
        if (write) await decideBrand(b.name, { kind: b.kind, name: b.name, aliases, common_word: b.common_word, from: 'seed', seedTag: SEED_TAG });
    }
    return s;
}

const FIELDS = { product_id: 1, brand: 1, no_brand: 1, pack_size: 1, barcode: 1, category_id: 1, loose: 1, starter: 1, status: 1, seed_key: 1, seed_hash: 1, seed_row: 1, seed_photo: 1 };
/** Shared cards with their names. */
async function sharedNow(filter = {}) {
    const products = await Product.find({ catalog: 'shared', deleted_at: null, ...filter }, FIELDS).lean();
    const titles = new Map((await ProductDescription.find({ product_id: { $in: products.map((p) => p.product_id) } }, { product_id: 1, title: 1 }).lean()).map((t) => [t.product_id, t.title]));
    return products.map((p) => ({ ...p, title: titles.get(p.product_id) }));
}

const WORDS = {
    new: 'new', same: 'already there', updated: 'changed in the list', changed_by_staff: 'changed by staff, left alone', already_made: 'made by staff before',
    no_category: 'without a category here', brand_refused: 'of an authorised brand, left out', failed: 'failed',
};

/** → { brands: { new, decided, kept }, cards: { new, same, updated, … }, departments: { Grocery: { new, … } } } */
export async function seedCatalog({ brands, cards }, { write = false, log = console.log } = {}) {
    const wrong = checkList({ brands, cards }).filter((w) => !w.includes(': no category ')); // reported below, where they are missing here
    if (wrong.length) throw new Error(`The product files have mistakes:\n  ${wrong.join('\n  ')}`);

    const s = { brands: await loadBrands(brands, { write }), cards: Object.fromEntries([...Object.keys(WORDS), 'gone'].map((k) => [k, 0])), departments: {} };
    // In a dry run the list's own answer counts for a brand nobody has judged yet.
    const inList = new Map(brands.flatMap((b) => [b.name, ...(b.aliases || [])].map((n) => [brandKey(n), b.kind])));
    const judged = await brandKinds(cards.map((c) => c.brand));
    const kindOf = (name) => { const k = judged.get(name); return k === 'undecided' ? inList.get(brandKey(name)) : k; };

    const [find, now, taken] = await Promise.all([categoryFinder(), sharedNow(), Product.distinct('barcode', { barcode: { $ne: null } })]);
    const loaded = new Map(now.filter((p) => p.seed_key).map((p) => [p.seed_key, p]));
    const made = new Set(now.filter((p) => !p.seed_key).map((p) => sameItem(p.title, p.pack_size)));
    const barcodes = new Set(taken);
    const noCategory = new Map(); const refused = new Map();
    const more = (map, key) => map.set(key, (map.get(key) || 0) + 1);

    /** Loads one row → what happened to it. */
    async function load(c) {
        const categoryId = find(c.path);
        const p = loaded.get(c.key);
        if (p) {
            if (written(p) !== p.seed_hash) return 'changed_by_staff';
            const row = rowHash(c);
            if (row === p.seed_row) return 'same';
            if (!categoryId) { more(noCategory, where(c.path)); return 'no_category'; }
            if (write) {
                await updateSharedCard(p.product_id, {
                    title: c.title, brand: c.brand, no_brand: c.brand === null, pack_size: c.size, barcode: c.barcode ?? '', category_id: categoryId,
                    loose: Boolean(c.loose), starter: Boolean(c.starter), status: statusOf(c),
                });
                const [after] = await sharedNow({ seed_key: c.key });
                await Product.updateOne({ seed_key: c.key }, { $set: { seed_hash: written(after), seed_row: row } });
            }
            return 'updated';
        }
        if ((c.barcode && barcodes.has(c.barcode)) || made.has(sameItem(c.title, c.size))) return 'already_made';
        if (!categoryId) { more(noCategory, where(c.path)); return 'no_category'; }
        if (c.brand !== null && kindOf(c.brand) === 'authorised') { more(refused, c.brand); return 'brand_refused'; }
        if (write) {
            await addSharedCard({
                title: c.title, brand: c.brand, no_brand: c.brand === null, pack_size: c.size, barcode: c.barcode, category_id: categoryId,
                loose: Boolean(c.loose), starter: Boolean(c.starter), mrp: c.mrp, mrp_source: c.mrp_source,
            }, { status: statusOf(c), stamp: (card) => ({ seed_tag: SEED_TAG, seed_key: c.key, seed_hash: written(card), seed_row: rowHash(c) }) });
        }
        return 'new';
    }

    for (const c of cards) {
        let what;
        try {
            what = await load(c);
        } catch (err) {
            if (!(err instanceof ShopError) && err?.code !== 11000) throw err;
            log(`  ${c.key}: ${err.message}`);
            what = 'failed';
        }
        s.cards[what] += 1;
        const d = s.departments[c.path[0]] ||= {};
        d[what] = (d[what] || 0) + 1;
        if (write && what === 'new' && s.cards.new % 500 === 0) log(`  … ${s.cards.new} added`);
    }
    const listed = new Set(cards.map((c) => c.key));
    s.cards.gone = [...loaded.keys()].filter((k) => !listed.has(k)).length;

    const kinds = Map.groupBy(brands, (b) => b.kind);
    log(`Brands: ${kinds.get('open')?.length || 0} that any shop may sell, ${kinds.get('authorised')?.length || 0} only for authorised sellers `
        + `(${s.brands.new} new, ${s.brands.decided} judged now, ${s.brands.kept} already judged: kept).`);
    const width = Math.max(...Object.keys(s.departments).map((d) => d.length), 0);
    for (const [d, n] of Object.entries(s.departments).sort((a, b) => sum(b[1]) - sum(a[1]))) {
        log(`  ${d.padEnd(width)}  ${Object.entries(WORDS).filter(([k]) => n[k]).map(([k, word]) => `${n[k]} ${word}`).join(', ')}`);
    }
    if (noCategory.size) log(`Categories that are missing here (run npm run catalog:taxonomy first): ${[...noCategory].map(([p, n]) => `${p} (${n})`).join('; ')}`);
    if (refused.size) log(`Brands only for authorised sellers here: ${[...refused].map(([b, n]) => `${b} (${n})`).join(', ')}`);
    if (s.cards.gone) log(`${s.cards.gone} loaded earlier are no longer in the list. They stay; archive them in Admin ▸ Small shops, or use --remove.`);
    const count = (is) => cards.filter(is).length;
    log(`${write ? 'Done' : 'Dry run'}: ${s.cards.new} of ${cards.length} products ${write ? 'added' : 'would be added'}. In the list: ${count((c) => c.starter)} everyday items, `
        + `${count((c) => c.brand === null)} without a brand, ${count((c) => c.barcode)} with a barcode, ${count((c) => c.photo)} with a photo, ${count((c) => c.mrp)} with an MRP, ${count((c) => c.draft)} drafts for staff to check.`);
    return s;
}
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);

// ───────────── photos and drawings

let sharpLib;
async function decoder() {
    sharpLib ||= (await import('sharp')).default;
    sharpLib.concurrency(1); // small servers: one picture at a time
    return sharpLib;
}
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

/** The name a fetched photo has in --photo-dir. */
export const photoFile = (url) => new URL(url).pathname.replace(/^\/images\/products\//, '').replace(/^\//, '').replaceAll('/', '-');
/** The address changes with the picture: browsers keep a stored file for a year. */
const photoKey = (c) => `${PHOTO_FOLDER}/${c.key}-${hash(`${c.photo} ${c.turn || 0}`, 8)}.webp`;
const photoMark = (c) => `${c.photo}${c.turn ? `#${c.turn}` : ''}`;

async function download(url) {
    const res = await fetch(url, { headers: { 'user-agent': 'shared-catalogue-loader/1.0' }, redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > 5 * 1024 * 1024) throw new Error('bigger than 5 MB');
    return body;
}

/**
 * Stores each card's photo with us (never a link to somebody else's server), with its credit.
 * Not when staff put their own photo on the card, or took ours away.
 * → { todo, stored, kept, failed }
 */
export async function seedPhotos({ cards }, { write = false, log = console.log, media, photoDir = null, wait = 1000, limit = Infinity, fetchPhoto = download } = {}) {
    const s = { todo: 0, stored: 0, kept: 0, failed: 0 };
    const now = new Map((await sharedNow({ seed_tag: SEED_TAG })).map((p) => [p.seed_key, p]));
    const images = new Map((await ProductImage.find({ product_id: { $in: [...now.values()].map((p) => p.product_id) } }, { product_id: 1, thumbnail_image: 1 }).lean()).map((i) => [i.product_id, i.thumbnail_image]));
    const todo = [];
    for (const c of cards.filter((x) => x.photo)) {
        const p = now.get(c.key);
        if (!p || p.seed_photo === photoMark(c)) continue;
        const image = images.get(p.product_id) || null;
        const ours = image && media.keyFromUrl(image)?.startsWith(`${PHOTO_FOLDER}/`);
        if (p.seed_photo ? !ours : image) s.kept += 1; // staff's own photo, or they took ours away
        else todo.push([c, p, ours ? image : null]);
    }
    s.todo = Math.min(todo.length, limit);
    if (!write) { log(`Dry run: ${s.todo} photos would be stored${s.kept ? `, ${s.kept} left as staff have them` : ''}.`); return s; }

    const sharp = await decoder();
    if (photoDir) await fs.mkdir(photoDir, { recursive: true });
    let last = 0;
    let inARow = 0;
    async function bytes(c) {
        const file = photoDir && path.join(photoDir, photoFile(c.photo));
        const have = file && await fs.readFile(file).catch(() => null);
        if (have) return have;
        // One photo at a time, a second apart: the open collections are run by volunteers.
        await sleep(Math.max(0, last + wait - Date.now()));
        last = Date.now();
        const body = await fetchPhoto(c.photo);
        if (!['jpg', 'png', 'webp'].includes(sniffType(body))) throw new Error('not a picture');
        if (file) await fs.writeFile(file, body);
        return body;
    }
    for (const [c, p, old] of todo.slice(0, limit)) {
        try {
            const body = await sharp(await bytes(c)).rotate(c.turn || 0).resize(800, 800, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).webp({ quality: 82 }).toBuffer();
            const { url } = await media.put({ key: photoKey(c), body, contentType: 'image/webp' });
            await ProductImage.updateOne({ product_id: p.product_id }, { $set: { thumbnail_image: url, gallery_images: [url], credit: creditOf(c) } }, { upsert: true });
            await Product.updateOne({ product_id: p.product_id }, { $set: { seed_photo: photoMark(c) } });
            if (old && old !== url) await media.remove(media.keyFromUrl(old));
            s.stored += 1;
            inARow = 0;
            if (s.stored % 200 === 0) log(`  … ${s.stored} of ${s.todo} photos`);
        } catch (err) {
            s.failed += 1;
            inARow += 1;
            log(`  ${c.key}: ${err.message}`);
            if (inARow === 10) { log('Ten photos in a row failed: stopped. Run it again later, it goes on where it was.'); break; }
        }
    }
    log(`Photos: ${s.stored} stored, ${s.failed} failed, ${s.kept} left as staff have them.`);
    return s;
}

/** Gives categories the drawing that stands in for a missing photo, except where staff chose one. → { stored, same, kept, missing } */
export async function seedDrawings(drawings, { write = false, log = console.log, media } = {}) {
    const s = { stored: 0, same: 0, kept: 0, missing: 0 };
    const find = await categoryFinder();
    const sharp = write ? await decoder() : null;
    for (const d of drawings) {
        const id = find(d.path);
        if (!id) { s.missing += 1; continue; }
        const key = `${DRAWING_FOLDER}/${slug(d.path.join(' '))}-${hash(d.svg, 8)}.webp`;
        const { stand_in: now } = await Category.findById(id, { stand_in: 1 }).lean();
        const nowKey = now ? media.keyFromUrl(now) : null;
        if (nowKey === key) { s.same += 1; continue; }
        if (now && !nowKey?.startsWith(`${DRAWING_FOLDER}/`)) { s.kept += 1; continue; }
        if (write) {
            const body = await sharp(Buffer.from(d.svg)).resize(600, 600).webp({ quality: 85 }).toBuffer();
            const { url } = await media.put({ key, body, contentType: 'image/webp' });
            await Category.updateOne({ _id: id }, { $set: { stand_in: url } });
            if (nowKey) await media.remove(nowKey);
        }
        s.stored += 1;
    }
    log(`${write ? 'Drawings' : 'Dry run'}: ${s.stored} ${write ? 'stored' : 'drawings would be stored'}, ${s.same} already there, ${s.kept} categories keep the one staff chose${s.missing ? `, ${s.missing} categories are missing here` : ''}.`);
    return s;
}

// ───────────── taking it out again

/** Takes out what this script loaded: cards that no shop has, nobody ordered and staff didn't change; their brands; the drawings no item needs any more. → { cards, kept, brands, drawings } */
export async function removeCatalog({ write = false, log = console.log, media = null } = {}) {
    const s = { cards: 0, kept: 0, brands: 0, drawings: 0 };
    const now = await sharedNow({ seed_tag: SEED_TAG });
    const ids = now.map((p) => p.product_id);
    const used = new Set([...await ShopOffer.distinct('product_id', { product_id: { $in: ids } }), ...await OrderProduct.distinct('productId', { productId: { $in: ids } })]);
    const out = now.filter((p) => !used.has(p.product_id) && written(p) === p.seed_hash).map((p) => p.product_id);
    s.cards = out.length;
    s.kept = now.length - out.length;
    const outSet = new Set(out);
    const stillSold = new Set((await Product.find({ brand: { $nin: [null, ''] }, deleted_at: null }, { product_id: 1, brand: 1 }).lean()).filter((p) => !outSet.has(p.product_id)).map((p) => brandKey(p.brand)));
    const asked = new Set(await BrandPermission.distinct('brand_key'));
    const brands = (await Brand.find({ seed_tag: SEED_TAG, decided_by: null }).lean()).filter((b) => ![b.key, ...(b.aliases || [])].some((k) => stillSold.has(k) || asked.has(k)));
    s.brands = brands.length;
    const lived = await Category.find({ _id: { $in: await Product.distinct('category_id', { catalog: 'shared', deleted_at: null, product_id: { $nin: out } }) } }, { ancestors: 1 }).lean();
    const needed = new Set(lived.flatMap((c) => [c._id, ...(c.ancestors || [])].map(String))); // an item without a photo shows its category's drawing, or its section's
    const drawn = media ? (await Category.find({ stand_in: { $nin: [null, ''] } }, { stand_in: 1 }).lean()).filter((c) => !needed.has(String(c._id)) && media.keyFromUrl(c.stand_in)?.startsWith(`${DRAWING_FOLDER}/`)) : [];
    s.drawings = drawn.length;
    if (write) {
        for (let i = 0; i < out.length; i += 500) {
            const some = { product_id: { $in: out.slice(i, i + 500) } };
            if (media) for (const img of await ProductImage.find(some, { thumbnail_image: 1 }).lean()) {
                const key = media.keyFromUrl(img.thumbnail_image);
                if (key?.startsWith(`${PHOTO_FOLDER}/`)) await media.remove(key);
            }
            await Product.deleteMany(some); // first: a card without its details would be shown broken
            await Promise.all([ProductDescription, ProductMeta, ProductImage, ProductPrice].map((m) => m.deleteMany(some)));
        }
        await Brand.deleteMany({ _id: { $in: brands.map((b) => b._id) } });
        for (const c of drawn) {
            await Category.updateOne({ _id: c._id }, { $unset: { stand_in: 1 } });
            await media.remove(media.keyFromUrl(c.stand_in));
        }
    }
    log(`${write ? 'Removed' : 'Would remove'} ${s.cards} products, ${s.brands} brands and ${s.drawings} drawings. ${s.kept} products stay: a shop has them, somebody ordered them, or staff changed them.`);
    return s;
}

// ───────────── from the command line

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
    await import('dotenv/config');
    const has = (name) => process.argv.includes(name);
    const value = (name) => (has(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
    const write = has('--write');
    const uri = process.env.SELLER_DB_URI || process.env.MONGO_URI;
    if (!uri) { console.error('No database: set SELLER_DB_URI or MONGO_URI.'); process.exit(1); }
    await mongoose.connect(uri);
    const { host, name } = mongoose.connection;
    console.log(`Database: ${name} on ${host}`);
    let failed = 0;
    try {
        const { media } = await import('../src/utils/s3Service.js');
        if (has('--remove')) await removeCatalog({ write, media });
        else {
            const list = readList();
            const wrong = checkList(list);
            if (wrong.length) throw new Error(`The product files have mistakes:\n  ${wrong.join('\n  ')}`);
            if (has('--photos')) {
                await seedDrawings(readDrawings(), { write, media });
                failed = (await seedPhotos(list, { write, media, photoDir: value('--photo-dir'), limit: Number(value('--limit')) || Infinity })).failed;
            } else failed = (await seedCatalog(list, { write })).cards.failed;
        }
        if (!write) console.log('Nothing was written. Add --write to apply.');
    } finally {
        await mongoose.disconnect();
    }
    if (failed) process.exitCode = 1;
}
