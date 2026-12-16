import mongoose from 'mongoose';

/*
 * 3XL and 4XL on every clothing size tag ("Size", "Clothing Size", "Top
 * Size"…) that already has XL or XXL, so
 * partner apps can map their XXXL and XXXXL variants (the variant picker lists
 * a tag's options) and sellers can list them too. It only adds options: none
 * is renamed or removed. It runs once at start (CATALOG_LETTER_SIZES=off to
 * stop) and by hand: `npm run catalog:letter-sizes` (dry run) or
 * `npm run catalog:letter-sizes -- --write`. An option already there as 3XL
 * or XXXL counts, and the unique (attributeId, name, value) index stops two
 * instances adding one twice. The catalog change stream copies the new
 * options to the shop as usual.
 */

export const LETTER_SIZE_TAG = 'oykloom-letter-sizes-v1';
const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Clothing only: diaper, pad, shoe, kids or pack sizes have their own scales.
const CLOTHING = /^((clothing|apparel|garment|top|bottom|shirt|t ?shirt|dress|kurta|mens?|womens?|unisex)\s+)?sizes?$/;
const isClothingSize = (name) => CLOTHING.test(String(name ?? '').toLowerCase().replace(/'/g, '').replace(/[^a-z0-9]+/g, ' ').trim());
const LETTERS = ['xl', 'xxl', '2xl'];
const EXTRA = [
    { value: '3XL', same: ['3xl', 'xxxl'] },
    { value: '4XL', same: ['4xl', 'xxxxl'] },
];
const duplicateOnly = (err) => err?.code === 11000
    || (Array.isArray(err?.writeErrors) && err.writeErrors.length > 0 && err.writeErrors.every((e) => (e.code ?? e.err?.code) === 11000));

/** [{ attribute, values: ['3XL', '4XL'] }] added (or, without write, that would be added). */
export async function ensureLetterSizes(db, { write = false } = {}) {
    const opts = db.collection('attributeoptions');
    const tags = (await db.collection('attributes').find({ name: /size/i }, { projection: { name: 1 } }).toArray())
        .filter((t) => isClothingSize(t.name));
    const added = [];
    for (const tag of tags) {
        const have = new Set((await opts.find({ attributeId: tag._id }, { projection: { value: 1 } }).toArray()).map((o) => norm(o.value)));
        if (!LETTERS.some((v) => have.has(v))) continue; // numeric sizes (28, 30…) or Free Size only
        const missing = EXTRA.filter((x) => !x.same.some((v) => have.has(v))).map((x) => x.value);
        if (!missing.length) continue;
        if (write) {
            const now = new Date();
            await opts.insertMany(
                missing.map((v) => ({ name: v, value: v, attributeId: tag._id, seed_tag: LETTER_SIZE_TAG, createdAt: now, updatedAt: now })),
                { ordered: false },
            ).catch((err) => { if (!duplicateOnly(err)) throw err; });
        }
        added.push({ attribute: tag.name, values: missing });
    }
    return added;
}

export function startLetterSizes({ logger = console } = {}) {
    if (String(process.env.CATALOG_LETTER_SIZES || 'on').toLowerCase() === 'off') return;
    const run = () => ensureLetterSizes(mongoose.connection.db, { write: true })
        .then((added) => added.forEach((a) => logger.log(`[catalog] added ${a.values.join(' and ')} to the "${a.attribute}" tag`)))
        .catch((err) => logger.warn(`[catalog] 3XL/4XL sizes not added: ${err.message}`));
    if (mongoose.connection.readyState === 1) run();
    else mongoose.connection.once('connected', run);
}
