import sanitizeHtml from 'sanitize-html';
import { findContactDetails, findAbuse } from '@oykloom/events';

/*
 * The Product story: rich content a seller builds in the seller panel's story
 * editor (headings, text, lists, photos, two- and three-column layouts,
 * notes, tables). The product page shows it as its own section.
 *
 * It is sanitised here, on the server, before it is saved: no scripts,
 * frames, forms, embedded media or event handlers, no links that leave
 * Oykloom, only https photos, and no styles beyond text alignment, so it can
 * never break the page around it. Contact details and abusive words are
 * refused, as in product listings. Only the seller panel writes it: the
 * partner API (Oyklane and other channels) never does, so imported products
 * start without one.
 */

export const STORY_LIMITS = Object.freeze({ maxChars: 60000, maxImages: 30, maxTextChars: 20000 });

/** Layout classes the editor uses; the website styles exactly these. */
export const STORY_CLASSES = Object.freeze(['cols-2', 'cols-3', 'center', 'note', 'story-banner', 'story-split', 'story-caption']);

const TAGS = [
    'h2', 'h3', 'h4', 'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'small', 'sub', 'sup', 'mark',
    'ul', 'ol', 'li', 'blockquote', 'a', 'img', 'figure', 'figcaption', 'div', 'section', 'span',
    'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
];
// Dropped together with everything inside them.
const DROP_WITH_CONTENT = [
    'script', 'style', 'textarea', 'option', 'noscript', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
    'template', 'svg', 'math', 'select', 'button', 'title', 'head', 'canvas', 'video', 'audio', 'form', 'input', 'link', 'meta', 'base',
];

const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
function mediaOrigin() {
    try { return new URL(process.env.MEDIA_PUBLIC_URL || process.env.S3_PUBLIC_URL || '').origin; } catch { return null; }
}

/** An image address the page may load: https, or this server's own media and local test servers. */
export function photoAllowed(src) {
    let u;
    try { u = new URL(String(src || '')); } catch { return false; }
    if (u.username || u.password) return false;
    if (u.protocol === 'https:') return true;
    if (u.protocol !== 'http:') return false;
    return u.origin === mediaOrigin() || (process.env.NODE_ENV !== 'production' && localHosts.has(u.hostname));
}

const number = (v, max) => {
    const n = parseInt(String(v || ''), 10);
    return Number.isFinite(n) && n > 0 && n <= max ? String(n) : null;
};

/** Plain text of story HTML (for the checks and the character count). */
export function storyText(html) {
    return sanitizeHtml(String(html || ''), { allowedTags: [], allowedAttributes: {}, nonTextTags: DROP_WITH_CONTENT })
        .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
        .replace(/\s+/g, ' ').trim();
}

/**
 * Cleans story HTML. → { html, removed: ['2 scripts', …] } (what was taken
 * out, in words the seller understands; empty when nothing was).
 */
export function sanitizeStory(input) {
    const removed = { blocks: 0, tags: new Set(), handlers: 0, styles: 0, links: 0, photos: 0, classes: 0 };
    const html = sanitizeHtml(String(input || ''), {
        allowedTags: TAGS,
        allowedAttributes: {
            '*': ['class', 'style'],
            a: ['href', 'title'],
            img: ['src', 'alt', 'width', 'height', 'title'],
            td: ['colspan', 'rowspan'],
            th: ['colspan', 'rowspan', 'scope'],
            ol: ['start'],
        },
        allowedClasses: { '*': [...STORY_CLASSES] },
        allowedStyles: { '*': { 'text-align': [/^(left|right|center|justify)$/] } },
        allowedSchemes: ['https', 'http'],
        allowedSchemesByTag: { img: ['https', 'http'], a: ['https', 'http'] },
        allowProtocolRelative: false,
        nonTextTags: DROP_WITH_CONTENT,
        nestingLimit: 30,
        onOpenTag(name, attribs) {
            const tag = String(name || '').toLowerCase();
            if (!TAGS.includes(tag)) {
                if (DROP_WITH_CONTENT.includes(tag)) removed.blocks += 1;
                removed.tags.add(tag);
            }
            for (const [key, value] of Object.entries(attribs || {})) {
                const k = key.toLowerCase();
                if (k.startsWith('on')) removed.handlers += 1;
                else if (k === 'style' && !/^\s*(text-align\s*:\s*(left|right|center|justify)\s*;?\s*)?$/i.test(String(value))) removed.styles += 1;
                else if (k === 'class' && String(value).split(/\s+/).some((c) => c && !STORY_CLASSES.includes(c))) removed.classes += 1;
            }
        },
        transformTags: {
            // Links stay on Oykloom: an address on this site ("/gspin/…") is kept, any other becomes plain text.
            a: (tagName, attribs) => {
                const href = String(attribs.href || '').trim();
                if (/^\/(?!\/)/.test(href) && !/[\s"'<>\\]/.test(href)) return { tagName: 'a', attribs: { href, ...(attribs.title ? { title: attribs.title } : {}) } };
                if (href) removed.links += 1;
                return { tagName: 'span', attribs: {} };
            },
            img: (tagName, attribs) => {
                if (!photoAllowed(attribs.src)) {
                    removed.photos += 1;
                    return { tagName: 'img', attribs: {} }; // dropped by exclusiveFilter
                }
                const out = { src: attribs.src, alt: String(attribs.alt || '').slice(0, 200) };
                const w = number(attribs.width, 4000);
                const h = number(attribs.height, 4000);
                if (w) out.width = w;
                if (h) out.height = h;
                if (attribs.class) out.class = attribs.class;
                return { tagName: 'img', attribs: out };
            },
        },
        exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs.src,
    }).trim();

    const said = [];
    if (removed.blocks) said.push(`${removed.blocks} script, frame or embedded item${removed.blocks === 1 ? '' : 's'}`);
    const other = [...removed.tags].filter((t) => !DROP_WITH_CONTENT.includes(t));
    if (other.length) said.push(`unsupported tags (${other.slice(0, 6).map((t) => `<${t}>`).join(', ')})`);
    if (removed.handlers) said.push(`${removed.handlers} event handler${removed.handlers === 1 ? '' : 's'} (on…=)`);
    if (removed.styles) said.push('styles other than text alignment');
    if (removed.classes) said.push('classes the page does not use');
    if (removed.links) said.push(`${removed.links} link${removed.links === 1 ? '' : 's'} to other sites (the text is kept)`);
    if (removed.photos) said.push(`${removed.photos} photo${removed.photos === 1 ? '' : 's'} not on https`);
    return { html, removed: said };
}

/**
 * Cleans and checks a story before it is saved.
 * → { ok: true, html, text_chars, images, removed } or { ok: false, message }
 */
export function prepareStory(input) {
    const raw = String(input ?? '');
    if (raw.length > STORY_LIMITS.maxChars * 2) return { ok: false, message: `Keep the story under ${STORY_LIMITS.maxChars.toLocaleString('en-IN')} characters` };
    const { html, removed } = sanitizeStory(raw);
    if (html.length > STORY_LIMITS.maxChars) return { ok: false, message: `Keep the story under ${STORY_LIMITS.maxChars.toLocaleString('en-IN')} characters of HTML` };
    const text = storyText(html);
    if (text.length > STORY_LIMITS.maxTextChars) return { ok: false, message: `Keep the story text under ${STORY_LIMITS.maxTextChars.toLocaleString('en-IN')} characters` };
    const images = (html.match(/<img\b/gi) || []).length;
    if (images > STORY_LIMITS.maxImages) return { ok: false, message: `Use at most ${STORY_LIMITS.maxImages} photos (this story has ${images})` };
    const alts = [...html.matchAll(/\balt="([^"]*)"/g)].map((m) => m[1]).join(' ');
    const contact = findContactDetails(`${text} ${alts}`);
    if (contact.length) {
        const what = { phone: 'a phone number', email: 'an email address', link: 'a web address', contact: 'a way to contact you outside Oykloom' };
        return { ok: false, message: `Take out ${contact.map((c) => `${what[c.code]} ("${c.text.slice(0, 40)}")`).join(' and ')}. Buyers contact sellers only through Oykloom.` };
    }
    const abuse = findAbuse(`${text} ${alts}`);
    if (abuse.length) return { ok: false, message: 'Take out abusive or offensive words.' };
    return { ok: true, html, text_chars: text.length, images, removed };
}
