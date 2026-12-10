import mongoose from 'mongoose';
import Category from '../../models/products/category.js';
import CategoryAttribute from '../../models/products/categoryAttribute.js';
import AttributeOption from '../../models/products/attributeOption.js';
import '../../models/products/attribute.js'; // registers the model behind CategoryAttribute.attribute_id
import { aiSetup, completeJson, AiError } from './ai.js';
import { media } from '../../utils/s3Service.js';

/*
 * "Write with AI" in the seller panel, as Oyklane's product page does it
 * (modules/products/ai.js there): from what the seller has typed, the AI
 * writes the title, description, search-engine title and summary, search
 * keywords, and the category's details (attributes). The seller sees every
 * suggestion in the form and saves it themselves.
 */

const LIMIT_PER_HOUR = 120; // a "Fill with AI" is two requests: the category, then the words
const uses = new Map(); // seller id → timestamps of the last hour's requests (this instance)

function throttle(sellerId) {
    const now = Date.now();
    const recent = (uses.get(sellerId) || []).filter((t) => now - t < 60 * 60 * 1000);
    if (recent.length >= LIMIT_PER_HOUR) throw new AiError(429, 'That’s a lot of AI help for one hour. Try again a little later.', 'too_many');
    recent.push(now);
    uses.set(sellerId, recent);
}

const plain = (html) => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();

// ─────────────────────────────── photos

const PHOTOS_PER_REQUEST = 2;
const PHOTO_MAX_BYTES = Math.floor(4.5 * 1024 * 1024); // under the API's 5 MB per image

/** Stored photo addresses from the request: strings, or { storedUrl | url }. */
const photoUrls = (images) => (Array.isArray(images) ? images : [])
    .map((x) => (typeof x === 'string' ? x : x?.storedUrl || x?.url || ''))
    .filter((u) => typeof u === 'string' && u.length < 2000)
    .slice(0, 7);

/** The image type from the file's first bytes (the API checks it matches the data). */
function imageType(buf) {
    if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) return 'image/png';
    if (buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
    if (buf.length > 6 && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return 'image/gif';
    return null;
}

/**
 * The seller's first photos for the AI to look at, read from Oykloom's own
 * storage only (an address anywhere else is skipped). Claude only: NVIDIA's
 * model here reads text.
 */
async function productPhotos(setup, urls, logger) {
    if (setup.provider !== 'anthropic') return [];
    const photos = [];
    for (const url of urls) {
        if (photos.length >= PHOTOS_PER_REQUEST) break;
        const key = media.keyFromUrl(url);
        const buf = key ? await media.read(key, { maxBytes: PHOTO_MAX_BYTES }) : null;
        const type = buf ? imageType(buf) : null;
        if (!type) {
            logger.warn?.(`[ai] photo skipped (not ours, missing, too big or not an image): ${String(url).slice(0, 120)}`);
            continue;
        }
        photos.push({ media_type: type, data: buf.toString('base64') });
    }
    return photos;
}

/**
 * One answer with the photos; if the API refuses a photo (400), once more
 * without them. prompt(n) words the request for n photos.
 */
async function askWithPhotos({ prompt, photos, logger, ...args }) {
    try {
        return { json: await completeJson({ ...args, prompt: prompt(photos.length), images: photos }), used: photos.length };
    } catch (err) {
        if (!photos.length || err.upstream !== 400) throw err;
        logger.warn?.(`[ai] photo refused, asking again without it: ${err.message}`);
        return { json: await completeJson({ ...args, prompt: prompt(0), images: [] }), used: 0 };
    }
}

// ─────────────────────────────── category

const CATEGORY_LIMIT = 600; // a bigger catalogue is narrowed by the product's words first
let leafCache = { at: 0, leaves: null };

/** Every category a seller can list in (no sub-categories, active up to the top), with its path. */
async function leafCategories() {
    if (leafCache.leaves && Date.now() - leafCache.at < 5 * 60 * 1000) return leafCache.leaves;
    const all = await Category.find({}, { name: 1, parent: 1, status: 1 }).lean();
    const byId = new Map(all.map((c) => [String(c._id), c]));
    const parents = new Set(all.filter((c) => c.parent).map((c) => String(c.parent)));
    const leaves = [];
    for (const c of all) {
        if (parents.has(String(c._id))) continue;
        const path = [];
        let ok = true;
        for (let x = c, depth = 0; x; depth += 1) {
            if (x.status === 'inactive' || depth >= 10) { ok = false; break; }
            path.unshift({ id: String(x._id), name: x.name });
            if (!x.parent) break;
            x = byId.get(String(x.parent));
            if (!x) ok = false;
        }
        if (ok) leaves.push({ id: String(c._id), path, label: path.map((p) => p.name).join(' › ') });
    }
    leaves.sort((a, b) => a.label.localeCompare(b.label));
    leafCache = { at: Date.now(), leaves };
    return leaves;
}

const words = (text) => new Set((String(text).toLowerCase().match(/[a-z0-9]{3,}/g) || []).map((w) => w.replace(/s$/, '')));

function narrow(leaves, text) {
    if (leaves.length <= CATEGORY_LIMIT) return leaves;
    const wanted = words(text);
    const score = (leaf) => [...words(leaf.label)].filter((w) => wanted.has(w)).length;
    return leaves.map((leaf, i) => ({ leaf, i, s: score(leaf) }))
        .sort((a, b) => b.s - a.s || a.i - b.i)
        .slice(0, CATEGORY_LIMIT)
        .sort((a, b) => a.i - b.i)
        .map((x) => x.leaf);
}

const CATEGORY_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['choice', 'others'],
    properties: {
        choice: { type: 'integer' },
        others: { type: 'array', items: { type: 'integer' } },
    },
};

const CATEGORY_RULES = [
    'You sort products into the categories of Oykloom, an online marketplace in India.',
    'Read the product name, the seller’s words and the photos when there are any. A photo shows what the product really is: trust it over a vague name.',
    'choice: the number of the one category in the list that fits best. Pick the most specific match. Use 0 only when no category fits at all.',
    'others: up to two other numbers that could also fit, best first, or an empty list.',
].join('\n');

/**
 * "Fill with AI", first step: the category for a new product, from its photos and name.
 * input: { title, description, images: [stored photo URL] }
 * Returns { category, others, photos_used }; category and each of others is
 * { id, name, path: [{ id, name }] } (category null when nothing fits).
 */
export async function suggestCategory(sellerId, input = {}, { logger = console } = {}) {
    const setup = await aiSetup();
    if (!setup?.fill) throw new AiError(503, 'Writing with AI isn’t switched on for Oykloom yet.', 'not_configured');
    const title = String(input.title || '').trim().slice(0, 300);
    const description = plain(input.description).slice(0, 1500);
    const urls = photoUrls(input.images);
    if (!title && !description && !urls.length) throw new AiError(400, 'Add a photo or type the product name first.', 'too_little');
    throttle(String(sellerId));

    const all = await leafCategories();
    if (!all.length) throw new AiError(409, 'There are no categories to choose from yet.', 'no_categories');
    const list = narrow(all, `${title} ${description}`);
    const photos = await productPhotos(setup, urls, logger);
    // The rules and the list stay the same from product to product: cached.
    const system = [
        { type: 'text', text: CATEGORY_RULES },
        { type: 'text', text: `Categories:\n${list.map((c, i) => `${i + 1}. ${c.label}`).join('\n')}`, cache_control: { type: 'ephemeral' } },
    ];
    const prompt = (n) => [
        `Product name: ${title || '(not given)'}`,
        description ? `What the seller wrote:\n${description}` : '',
        n ? `Photos of the product: ${n} (attached).` : '',
    ].filter(Boolean).join('\n\n');

    let answer;
    try {
        answer = await askWithPhotos({ system, prompt, photos, schema: CATEGORY_SCHEMA, effort: 'low', setup, timeoutMs: 45 * 1000, logger });
    } catch (err) {
        logger.warn(`[ai-category] ${err.message}`);
        if (err.code === 'declined') throw new AiError(422, 'The AI couldn’t place this product. Choose the category yourself.', 'declined');
        throw new AiError(502, 'The AI couldn’t choose a category just now. Choose it yourself or try again.', 'ai_failed');
    }
    const pick = (n) => (Number.isInteger(n) && n >= 1 && n <= list.length ? list[n - 1] : null);
    const view = (leaf) => ({ id: leaf.id, name: leaf.path.at(-1).name, path: leaf.path.map((p) => ({ ...p })) });
    const best = pick(answer.json.choice);
    const others = [];
    for (const n of Array.isArray(answer.json.others) ? answer.json.others : []) {
        const leaf = pick(n);
        if (leaf && leaf !== best && !others.includes(leaf)) others.push(leaf);
    }
    return { category: best ? view(best) : null, others: others.slice(0, 2).map(view), photos_used: answer.used };
}

// ─────────────────────────────── words and details

/** Category path (root → leaf) and the attributes mapped on it, with their options. */
async function categoryFacts(categoryId) {
    if (!mongoose.isValidObjectId(categoryId)) return { path: [], attributes: [] };
    const path = [];
    for (let c = await Category.findById(categoryId).lean(), depth = 0; c && depth < 10; depth += 1) {
        path.unshift(c);
        c = c.parent ? await Category.findById(c.parent).lean() : null;
    }
    if (!path.length) return { path, attributes: [] };
    const mapped = await CategoryAttribute.find({ category_id: { $in: path.map((c) => c._id) } }).populate('attribute_id').lean();
    const byId = new Map();
    for (const m of mapped) {
        const a = m.attribute_id;
        if (!a) continue;
        const prev = byId.get(String(a._id));
        byId.set(String(a._id), { id: String(a._id), name: a.name, type: a.type || 'meta', required: Boolean(a.isRequired || m.is_required || prev?.required) });
    }
    const attributes = [...byId.values()];
    const options = await AttributeOption.find({ attributeId: { $in: attributes.map((a) => a.id) } }).lean();
    for (const a of attributes) {
        a.options = options.filter((o) => String(o.attributeId) === a.id).map((o) => ({ id: String(o._id), name: o.name, value: o.value }));
    }
    return { path, attributes };
}

const SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['title', 'description', 'meta_title', 'meta_description', 'keywords', 'attributes'],
    properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        meta_title: { type: 'string' },
        meta_description: { type: 'string' },
        keywords: { type: 'array', items: { type: 'string' } },
        attributes: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['name', 'value'],
                properties: { name: { type: 'string' }, value: { type: 'string' } },
            },
        },
    },
};

const SYSTEM = [
    'You write product listings for Oykloom, an online marketplace. Write simple, clear English that a shopper on a phone can read in seconds.',
    'Use only facts that are given or plainly true of this kind of product. Never invent specifications, materials, sizes, certifications, prices, discounts, offers or delivery promises.',
    'Photos may come with the request: use what they plainly show (the kind of product, colour, pattern, shape, words printed on it or its pack), and nothing they cannot show.',
    'No contact details, links, emojis, ALL CAPS words, or promotional words such as best, sale, offer or free. Never mention AI.',
    'title: brand (if given), what the product is, and its key detail such as model, size, colour, quantity or pack size; 40 to 150 characters.',
    'description: plain text, no markdown. One or two opening sentences, then a blank line, then 4 to 6 short lines that each start with "• " for the key features. 60 to 160 words.',
    'meta_title: the page title search engines show, up to 60 characters.',
    'meta_description: the summary search engines show, one sentence, up to 155 characters.',
    'keywords: 6 to 12 lowercase words or short phrases shoppers would search for this product with, no brand-name stuffing.',
    'attributes: only for the details listed under "Details to fill". Give a value only when the product facts make it clear. When options are listed, the value must be exactly one of those options. Leave out any detail you are not sure of.',
].join('\n');

function cleanText(text, max) {
    return String(text || '')
        .replace(/^["'“”]+|["'“”]+$/g, '')
        .replace(/\*\*(.*?)\*\*/g, '$1')
        .replace(/^#+\s*/gm, '')
        .replace(/^[ \t]*[-*][ \t]+/gm, '• ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .slice(0, max);
}
const oneLine = (text, max) => cleanText(text, 1000).replace(/\s+/g, ' ').slice(0, max).trim();

/** Is "Write with AI" on? */
export async function copyAvailable() {
    const setup = await aiSetup();
    return Boolean(setup?.fill);
}

/**
 * input: { title, description, html_description, brand, category_id, attributes: [{ attribute_id, name, value }], images: [stored photo URL] }
 * Returns { title, description, meta_title, meta_description, keywords, attributes: [{ attribute_id, name, value, option_id }], photos_used }.
 */
export async function writeProductCopy(sellerId, input = {}, { logger = console } = {}) {
    const setup = await aiSetup();
    if (!setup?.fill) throw new AiError(503, 'Writing with AI isn’t switched on for Oykloom yet.', 'not_configured');
    const title = String(input.title || '').trim();
    const description = plain(input.description).slice(0, 4000);
    const urls = photoUrls(input.images);
    if (!title && !description && !urls.length) throw new AiError(400, 'Add a photo or type the product name first.', 'too_little');
    throttle(String(sellerId));
    const photos = await productPhotos(setup, urls, logger);
    if (!title && !description && !photos.length) throw new AiError(400, 'Type the product name or a few words about it first.', 'too_little');

    const { path, attributes } = await categoryFacts(input.category_id);
    const given = (Array.isArray(input.attributes) ? input.attributes : [])
        .filter((a) => a && a.name && String(a.value ?? '').trim())
        .map((a) => `${String(a.name).slice(0, 60)}: ${String(a.value).slice(0, 100)}`);
    const toFill = attributes.slice(0, 40).map((a) => `- ${a.name}${a.required ? ' (required)' : ''}${a.options.length ? `: one of ${a.options.slice(0, 60).map((o) => o.value || o.name).join(' | ')}` : ''}`);

    const prompt = (n) => [
        `Product name: ${title.slice(0, 300) || '(not given)'}`,
        n ? `Photos of the product: ${n} (attached). Write from them where the words are short.` : '',
        input.brand ? `Brand: ${String(input.brand).slice(0, 100)}` : '',
        path.length ? `Category: ${path.map((c) => c.name).join(' › ')}` : '',
        given.length ? `Details the seller gave: ${given.join('; ')}` : '',
        `What the seller wrote:\n${description || '(nothing yet)'}`,
        input.html_description ? `More from the seller:\n${plain(input.html_description).slice(0, 2000)}` : '',
        toFill.length ? `Details to fill:\n${toFill.join('\n')}` : 'Details to fill: (none, answer with an empty attributes list)',
    ].filter(Boolean).join('\n\n');

    let json;
    let used = 0;
    try {
        ({ json, used } = await askWithPhotos({ system: SYSTEM, prompt, photos, schema: SCHEMA, effort: 'low', setup, timeoutMs: 60 * 1000, logger }));
    } catch (err) {
        logger.warn(`[ai-write] ${err.message}`);
        if (err.status === 429 || err.code === 'too_little') throw err;
        if (err.code === 'declined') throw new AiError(422, 'The AI couldn’t write for this product. Write it yourself.', 'declined');
        throw new AiError(502, 'The AI couldn’t write that just now. Try again in a moment.', 'ai_failed');
    }

    // Details: matched to the category's attributes; values with options must be one of them.
    const byName = new Map(attributes.map((a) => [a.name.toLowerCase(), a]));
    const filled = [];
    for (const row of Array.isArray(json.attributes) ? json.attributes : []) {
        const a = byName.get(String(row?.name || '').trim().toLowerCase());
        const value = String(row?.value || '').trim();
        if (!a || !value || filled.some((f) => f.attribute_id === a.id)) continue;
        if (a.options.length) {
            const o = a.options.find((x) => [x.value, x.name].some((v) => String(v).toLowerCase() === value.toLowerCase()));
            if (o) filled.push({ attribute_id: a.id, name: a.name, value: o.value, option_id: o.id });
        } else {
            filled.push({ attribute_id: a.id, name: a.name, value: value.slice(0, 100), option_id: null });
        }
    }

    const keywords = [...new Set((Array.isArray(json.keywords) ? json.keywords : [])
        .map((k) => String(k || '').replace(/[#,]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 40))
        .filter(Boolean))].slice(0, 12);

    const out = {
        title: oneLine(json.title, 200),
        description: cleanText(json.description, 5000),
        meta_title: oneLine(json.meta_title, 70),
        meta_description: oneLine(json.meta_description, 160),
        keywords,
        attributes: filled,
        photos_used: used,
    };
    if (!out.title && !out.description) throw new AiError(502, 'The AI came back empty. Try again.', 'empty');
    return out;
}
