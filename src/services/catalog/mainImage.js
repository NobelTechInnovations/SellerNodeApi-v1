import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import ProductImage from '../../models/products/productImage.js';
import Product from '../../models/products/product.js';
import { media } from '../../utils/s3Service.js';

/*
 * The main photo, as search results need it: is the background white, how big
 * is it, can it be opened at all? Sellers are only warned about a background
 * that isn't white (nothing is refused for it), but products with a white main
 * photo rank higher in search, like on other marketplaces.
 *
 * The answer is kept next to the photo (productimages.main_check, with the
 * address it was made for), so it reaches buyer-service with the catalog and
 * a changed photo is checked again. The seller panel runs the same test in the
 * browser while uploading (web/seller-panel/app/utils/whiteBackground.js): keep
 * the two in step.
 */

const MAX_BYTES = 12 * 1024 * 1024;

// The white-background rule, the same one Oyklane uses (its modules/oykloom/main-image.js),
// so a seller gets one answer on both sides: the photo at 96 × 96, the outer 4 pixels
// on every side, at least 78% of them nearly white. A product may touch one side.
const EDGE = 96;
const RING = 4;
const WHITE_FROM = 243; // of 255, for red, green and blue
const WHITE_SHARE = 0.78;

let sharpLib;
/** The image decoder; null when this machine has no build of it (then nothing is judged). */
async function decoder() {
    if (sharpLib === undefined) {
        sharpLib = await import('sharp').then((m) => {
            // Small servers: one photo at a time, nothing kept in memory afterwards.
            m.default.concurrency(1);
            m.default.cache(false);
            return m.default;
        }).catch((err) => {
            console.warn(`[main-image] photos can’t be checked here: ${err.message.split('\n')[0]}`);
            return null;
        });
    }
    return sharpLib;
}

// ─────────────────────────────── reading the file

const closed = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) closed.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]]) closed.addSubnet(ip, bits, 'ipv6');
const isPublic = (address) => {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return isPublic(mapped[1]);
    const family = net.isIP(address);
    return family !== 0 && !closed.check(address, family === 6 ? 'ipv6' : 'ipv4');
};

// Checked when the connection is made, so a name can't point somewhere private in between.
function publicLookup(hostname, options, cb) {
    dns.lookup(hostname, { ...options, all: true }, (err, list) => {
        if (err) return cb(err);
        const ok = list.filter((a) => isPublic(a.address));
        if (!ok.length) return cb(new Error('not a public address'));
        return options.all ? cb(null, ok) : cb(null, ok[0].address, ok[0].family);
    });
}

/** One request, to a public https address only: { body }, { next: redirect address } or null. */
function getOnce(url) {
    return new Promise((resolve) => {
        let u;
        try { u = new URL(url); } catch { resolve(null); return; }
        const host = u.hostname.replace(/^\[|\]$/g, '');
        if (u.protocol !== 'https:' || u.username || (net.isIP(host) && !isPublic(host))) { resolve(null); return; }
        const req = https.get(u, { lookup: publicLookup, timeout: 8000, headers: { accept: 'image/*', 'user-agent': 'photo-check/1.0' } }, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
                res.destroy();
                try { resolve({ next: new URL(res.headers.location, u).href }); } catch { resolve(null); }
                return;
            }
            if (res.statusCode !== 200 || Number(res.headers['content-length'] || 0) > MAX_BYTES) { res.destroy(); resolve(null); return; }
            const chunks = [];
            let size = 0;
            res.on('data', (d) => {
                size += d.length;
                if (size > MAX_BYTES) { res.destroy(); resolve(null); } else chunks.push(d);
            });
            res.on('end', () => resolve({ body: Buffer.concat(chunks, size) }));
            res.on('error', () => resolve(null));
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', () => resolve(null));
        setTimeout(() => req.destroy(new Error('timeout')), 15000).unref();
    });
}

/** A photo on someone else's storage (partner apps keep theirs). Every hop is held to the same rule. */
async function fetchPublic(url) {
    let at = url;
    for (let hop = 0; hop < 4; hop += 1) {
        const res = await getOnce(at);
        if (!res) return null;
        if (res.body) return res.body;
        at = res.next;
    }
    return null;
}

let readPhoto = null;
/** Tests hand over the bytes instead of the network. */
export const _setPhotoReader = (fn) => { readPhoto = fn; };

async function load(url) {
    if (readPhoto) return readPhoto(url);
    const key = media.keyFromUrl(url);
    return key ? media.read(key, { maxBytes: MAX_BYTES }) : fetchPublic(url);
}

// ─────────────────────────────── judging it

/** How much of the photo's outer edge is (nearly) white, 0..1. pixels: w × h, `channels` values each. */
export function whiteEdge(pixels, w, h, channels = 3) {
    let white = 0;
    let total = 0;
    for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
            if (x >= RING && x < w - RING && y >= RING && y < h - RING) continue;
            const i = (y * w + x) * channels;
            const low = channels < 3 ? pixels[i] : Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
            total += 1;
            if (low >= WHITE_FROM) white += 1;
        }
    }
    return total ? white / total : 0;
}

/** { width, height, white, share, look } for an image file; null when it isn't one we can open. */
export async function analysePhoto(buf) {
    const sharp = await decoder();
    if (!sharp || !buf?.length) return null;
    try {
        const input = () => sharp(buf, { limitInputPixels: 80e6, failOn: 'none' });
        const meta = await input().metadata();
        const turned = (meta.orientation || 1) >= 5;
        const { data, info } = await input().rotate().flatten({ background: '#ffffff' }).resize(EDGE, EDGE, { fit: 'fill' })
            .toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
        const share = whiteEdge(data, info.width, info.height, info.channels);
        // A small fingerprint of the picture, to spot the same product listed twice.
        const tiny = await input().rotate().flatten({ background: '#ffffff' }).resize(9, 8, { fit: 'fill' }).greyscale().raw().toBuffer();
        let bits = '';
        for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) bits += tiny[y * 9 + x] > tiny[y * 9 + x + 1] ? '1' : '0';
        return {
            width: turned ? meta.height : meta.width,
            height: turned ? meta.width : meta.height,
            white: share >= WHITE_SHARE,
            share: Math.round(share * 100) / 100,
            look: BigInt(`0b${bits}`).toString(16).padStart(16, '0'),
        };
    } catch {
        return null;
    }
}

/** A small JPEG of the photo for the AI check: { media_type, data } or null. */
export async function photoForAi(url) {
    const sharp = await decoder();
    const buf = sharp ? await load(url) : null;
    if (!buf) return null;
    try {
        const out = await sharp(buf, { limitInputPixels: 80e6, failOn: 'none' }).rotate().resize(640, 640, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 80 }).toBuffer();
        return { media_type: 'image/jpeg', data: out.toString('base64') };
    } catch {
        return null;
    }
}

const RETRY_MS = 2 * 60 * 1000;

const addressOf = (images) => (typeof images?.thumbnail_image === 'string' && images.thumbnail_image.trim() ? images.thumbnail_image : '');

/** Is the answer at hand, or quick to get (a photo on our own storage)? Saves don't wait for anyone else's server. */
export function photoIsQuick(images) {
    const url = addressOf(images);
    return !url || Boolean(readPhoto) || images.main_check?.url === url || Boolean(media.keyFromUrl(url.trim()));
}

/**
 * The check of a product's main photo, from the saved answer when the photo is
 * the same: { url, white, width, height, look, error, tries }, or null (no photo,
 * or this machine can't judge photos). error: "unreadable" (the file is not an
 * image) or "unreachable" (it could not be fetched; tried again later).
 */
export async function checkMainPhoto(images) {
    const url = addressOf(images);
    if (!url || !(await decoder())) return null;
    const saved = images.main_check?.url === url ? images.main_check : null;
    if (saved && saved.error !== 'unreachable') return saved;
    if (saved && saved.tries < 2 && Date.now() - +new Date(saved.checked_at) < RETRY_MS) return saved;

    const buf = await load(url.trim());
    const seen = buf ? await analysePhoto(buf) : null;
    const check = seen
        ? { url, ...seen, error: null, tries: 0, checked_at: new Date() }
        : { url, white: null, error: buf ? 'unreadable' : 'unreachable', tries: (saved?.tries || 0) + 1, checked_at: new Date() };
    // Only if the photo is still this one.
    await ProductImage.updateOne({ _id: images._id, thumbnail_image: images.thumbnail_image }, { $set: { main_check: check } });
    return check;
}

/** Live products whose main photo hasn't been judged yet (everything listed before this check). onChecked(productId, check) after each; returns how many were looked at. */
export async function checkPhotosDue({ limit = 10, onChecked = null, logger = console } = {}) {
    if (!(await decoder())) return 0;
    const rows = await ProductImage.find({
        thumbnail_image: { $nin: [null, ''] },
        $expr: { $ne: ['$main_check.url', '$thumbnail_image'] },
    }).limit(200).lean();
    if (!rows.length) return 0;
    const live = new Set((await Product.find({ product_id: { $in: rows.map((r) => r.product_id) }, status: 'published', deleted_at: null }, { product_id: 1 }).lean()).map((p) => p.product_id));
    let done = 0;
    for (const r of rows) {
        if (done >= limit) break;
        if (!live.has(r.product_id)) continue;
        done += 1;
        try {
            const check = await checkMainPhoto(r);
            if (check && onChecked) await onChecked(r.product_id, check);
        } catch (err) {
            logger.warn(`[main-image] ${r.product_id}: ${err.message}`);
        }
    }
    return done;
}
