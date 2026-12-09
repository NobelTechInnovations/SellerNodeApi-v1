import mongoose from 'mongoose';
import Category from '../../models/products/category.js';
import CategoryAttribute from '../../models/products/categoryAttribute.js';
import AttributeOption from '../../models/products/attributeOption.js';
import '../../models/products/attribute.js'; // registers the model behind CategoryAttribute.attribute_id
import { aiSetup, completeJson, AiError } from './ai.js';

/*
 * "Write with AI" in the seller panel, as Oyklane's product page does it
 * (modules/products/ai.js there): from what the seller has typed, the AI
 * writes the title, description, search-engine title and summary, search
 * keywords, and the category's details (attributes). The seller sees every
 * suggestion in the form and saves it themselves.
 */

const LIMIT_PER_HOUR = 60;
const uses = new Map(); // seller id → timestamps of the last hour's requests (this instance)

function throttle(sellerId) {
    const now = Date.now();
    const recent = (uses.get(sellerId) || []).filter((t) => now - t < 60 * 60 * 1000);
    if (recent.length >= LIMIT_PER_HOUR) throw new AiError(429, 'That’s a lot of AI help for one hour. Try again a little later.', 'too_many');
    recent.push(now);
    uses.set(sellerId, recent);
}

const plain = (html) => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();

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
 * input: { title, description, html_description, brand, category_id, attributes: [{ attribute_id, name, value }] }
 * Returns { title, description, meta_title, meta_description, keywords, attributes: [{ attribute_id, name, value, option_id }] }.
 */
export async function writeProductCopy(sellerId, input = {}, { logger = console } = {}) {
    const setup = await aiSetup();
    if (!setup?.fill) throw new AiError(503, 'Writing with AI isn’t switched on for Oykloom yet.', 'not_configured');
    const title = String(input.title || '').trim();
    const description = plain(input.description).slice(0, 4000);
    if (!title && !description) throw new AiError(400, 'Type the product name or a few words about it first.', 'too_little');
    throttle(String(sellerId));

    const { path, attributes } = await categoryFacts(input.category_id);
    const given = (Array.isArray(input.attributes) ? input.attributes : [])
        .filter((a) => a && a.name && String(a.value ?? '').trim())
        .map((a) => `${String(a.name).slice(0, 60)}: ${String(a.value).slice(0, 100)}`);
    const toFill = attributes.slice(0, 40).map((a) => `- ${a.name}${a.required ? ' (required)' : ''}${a.options.length ? `: one of ${a.options.slice(0, 60).map((o) => o.value || o.name).join(' | ')}` : ''}`);

    const prompt = [
        `Product name: ${title.slice(0, 300) || '(not given)'}`,
        input.brand ? `Brand: ${String(input.brand).slice(0, 100)}` : '',
        path.length ? `Category: ${path.map((c) => c.name).join(' › ')}` : '',
        given.length ? `Details the seller gave: ${given.join('; ')}` : '',
        `What the seller wrote:\n${description || '(nothing yet)'}`,
        input.html_description ? `More from the seller:\n${plain(input.html_description).slice(0, 2000)}` : '',
        toFill.length ? `Details to fill:\n${toFill.join('\n')}` : 'Details to fill: (none, answer with an empty attributes list)',
    ].filter(Boolean).join('\n\n');

    let json;
    try {
        json = await completeJson({ system: SYSTEM, prompt, schema: SCHEMA, effort: 'low', setup, timeoutMs: 60 * 1000 });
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
    };
    if (!out.title && !out.description) throw new AiError(502, 'The AI came back empty. Try again.', 'empty');
    return out;
}
