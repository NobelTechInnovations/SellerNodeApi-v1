/**
 * Adds Oykloom's category tree (scripts/data/taxonomy.js) and the tags each
 * category asks for, merging with what is already there:
 *   - a category with the same name under the same parent is reused;
 *   - one with the same name elsewhere is moved into place (its products and
 *     subcategories move with it), unless --no-move;
 *   - failing both, one with an older name from ALIASES is taken over the same
 *     way and given the tree's name (the old one is kept in renamed_from, and
 *     --remove puts it back); more top-level ones move under the department;
 *   - top-level categories the tree doesn't cover are listed, never touched;
 *   - tags (attributes) are matched by name; missing options are added;
 *   - a link this seed made that the tree no longer has (the tag moved to
 *     subcategories) is removed; links made in the admin console are kept.
 * Nothing else is deleted. Everything it creates is tagged
 * seed_tag: oykloom-taxonomy-v1, so --remove can take it out again.
 *
 *   npm run catalog:taxonomy              (dry run: prints what would change)
 *   npm run catalog:taxonomy -- --write
 *   npm run catalog:taxonomy -- --remove --write
 *
 * The catalog change stream sends every change to buyer-service as usual.
 */
import { ATTRIBUTES, TAXONOMY, ALIASES } from './data/taxonomy.js';

export const SEED_TAG = 'oykloom-taxonomy-v1';
const slugify = (s) => s.toLowerCase().replace(/&/g, ' and ').replace(/'/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const norm = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/'/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const same = (a, b) => String(a ?? null) === String(b ?? null);

export async function seedTaxonomy(db, { write = false, move = true, ObjectId, log = console.log } = {}) {
    const cats = db.collection('categories');
    const attrs = db.collection('attributes');
    const opts = db.collection('attributeoptions');
    const maps = db.collection('categoryattributes');
    const now = new Date();
    const s = { created: 0, reused: 0, moved: 0, renamed: 0, flagged: 0, attributesCreated: 0, attributesReused: 0, options: 0, mappings: 0, unlinked: 0 };

    // every tag the tree uses must be defined, or its links would point at nothing
    const undefinedTags = [];
    const check = (node) => { for (const t of node.tags) if (!ATTRIBUTES[t.replace(/\*$/, '')]) undefinedTags.push(`${node.name}: ${t}`); node.children.forEach(check); };
    TAXONOMY.forEach(check);
    if (undefinedTags.length) throw new Error(`tags missing from ATTRIBUTES in scripts/data/taxonomy.js: ${undefinedTags.join(', ')}`);

    // ---- tags (attributes) and their options
    const existingAttrs = await attrs.find({}).toArray();
    const attrIdByName = new Map();
    for (const [name, def] of Object.entries(ATTRIBUTES)) {
        let attr = existingAttrs.find((a) => norm(a.name) === norm(name));
        if (attr) s.attributesReused += 1;
        else {
            attr = { _id: new ObjectId(), name, isRequired: false, type: def.type, seed_tag: SEED_TAG, createdAt: now, updatedAt: now };
            if (write) await attrs.insertOne(attr);
            s.attributesCreated += 1;
        }
        attrIdByName.set(name, attr._id);
        const have = new Set((await opts.find({ attributeId: attr._id }).toArray()).map((o) => norm(o.value)));
        const missing = def.options.filter((v) => !have.has(norm(v)));
        if (missing.length && write) {
            await opts.insertMany(missing.map((v) => ({
                _id: new ObjectId(), name: v, value: v, attributeId: attr._id, seed_tag: SEED_TAG, createdAt: now, updatedAt: now,
            })), { ordered: false }).catch((err) => { if (err.code !== 11000) throw err; });
        }
        s.options += missing.length;
    }

    // ---- categories
    const all = await cats.find({}).toArray();
    const bySlug = new Map(all.map((c) => [c.slug, c]));
    const byName = new Map();
    for (const c of all) {
        const k = norm(c.name);
        if (!byName.has(k)) byName.set(k, []);
        byName.get(k).push(c);
    }
    const placed = new Set();
    const treeName = new Map(); // id → the tree's name, for the leftover report

    const uniqueSlug = (name, parent) => {
        let slug = slugify(name);
        if (bySlug.has(slug) && parent) slug = `${parent.slug}-${slugify(name)}`;
        for (let i = 2; bySlug.has(slug); i += 1) slug = `${slugify(name)}-${i}`;
        return slug;
    };

    // Re-hang an existing category (and fix ancestors of its whole subtree).
    async function moveUnder(cat, parent, ancestors) {
        await cats.updateOne({ _id: cat._id }, { $set: { parent: parent ? parent._id : null, ancestors } });
        const queue = [{ id: cat._id, ancestors: [...ancestors, cat._id] }];
        while (queue.length) {
            const { id, ancestors: up } = queue.shift();
            for (const child of await cats.find({ parent: id }).toArray()) {
                await cats.updateOne({ _id: child._id }, { $set: { ancestors: up } });
                queue.push({ id: child._id, ancestors: [...up, child._id] });
            }
        }
    }

    // Give a taken-over category the tree's name.
    async function rename(cat, name) {
        if (norm(cat.name) === norm(name)) return cat;
        log(`rename "${cat.name}" to "${name}"`);
        if (write) await cats.updateOne({ _id: cat._id }, { $set: { name, renamed_from: cat.renamed_from || cat.name } });
        s.renamed += 1;
        return { ...cat, name };
    }

    async function place(node, parent, order) {
        const parentId = parent ? parent._id : null;
        const ancestors = parent ? [...(parent.ancestors || []), parent._id] : [];
        const where = parent ? `under "${parent.name}"` : 'at the top level';
        const free = (name) => (byName.get(norm(name)) || []).filter((c) => !placed.has(String(c._id)));
        const named = free(node.name);
        const aliased = (ALIASES[node.name] || []).flatMap(free);
        const notAncestor = (c) => !ancestors.some((a) => same(a, c._id));

        let cat = named.find((c) => same(c.parent, parentId));
        if (cat) s.reused += 1;
        if (!cat) {
            // an older name in the same place
            const old = aliased.find((c) => same(c.parent, parentId));
            if (old) { cat = await rename(old, node.name); s.reused += 1; }
        }
        if (!cat && move) {
            // same name elsewhere, never one of this node's own ancestors; an older name
            // only below the top level (a department never swallows a subcategory)
            const found = named.find(notAncestor) || (parent ? aliased.find(notAncestor) : null);
            if (found) {
                log(`move "${found.name}" ${where}`);
                if (write) await moveUnder(found, parent, ancestors);
                cat = await rename({ ...found, parent: parentId, ancestors }, node.name);
                s.moved += 1;
            }
        }
        if (!cat) {
            cat = {
                _id: new ObjectId(), name: node.name, slug: uniqueSlug(node.name, parent), status: 'active',
                parent: parentId, ancestors, image_gallery: [], sort_order: order, seed_tag: SEED_TAG, createdAt: now,
                ...(node.same_day_only ? { same_day_only: true } : {}),
            };
            if (write) await cats.insertOne(cat);
            bySlug.set(cat.slug, cat);
            s.created += 1;
        } else if (node.same_day_only && !cat.same_day_only) {
            log(`mark "${cat.name}" same-day only`);
            if (write) await cats.updateOne({ _id: cat._id }, { $set: { same_day_only: true } });
            s.flagged += 1;
        }
        placed.add(String(cat._id));
        treeName.set(String(cat._id), node.name);

        // more top-level categories with an older name of this department move under it
        if (!parent && move) {
            for (const extra of aliased.filter((c) => !c.parent && !placed.has(String(c._id)))) {
                log(`move "${extra.name}" under "${node.name}"`);
                if (write) await moveUnder(extra, cat, [cat._id]);
                placed.add(String(extra._id));
                s.moved += 1;
            }
        }

        for (const tag of node.tags) {
            const name = tag.replace(/\*$/, '');
            const required = tag.endsWith('*');
            const attributeId = attrIdByName.get(name);
            const mapping = await maps.findOne({ category_id: cat._id, attribute_id: attributeId });
            if (!mapping) {
                if (write) {
                    await maps.insertOne({
                        _id: new ObjectId(), category_id: cat._id, attribute_id: attributeId, is_required: required,
                        seed_tag: SEED_TAG, createdAt: now, updatedAt: now,
                    });
                }
                s.mappings += 1;
            } else if (mapping.seed_tag === SEED_TAG && Boolean(mapping.is_required) !== required && write) {
                await maps.updateOne({ _id: mapping._id }, { $set: { is_required: required, updatedAt: now } });
            }
        }
        // links this seed made earlier that the tree no longer has here
        const wanted = new Set(node.tags.map((t) => String(attrIdByName.get(t.replace(/\*$/, '')))));
        const stale = (await maps.find({ category_id: cat._id, seed_tag: SEED_TAG }).toArray()).filter((m) => !wanted.has(String(m.attribute_id)));
        if (stale.length && write) await maps.deleteMany({ _id: { $in: stale.map((m) => m._id) } });
        s.unlinked += stale.length;
        for (const [i, child] of node.children.entries()) await place(child, cat, i);
    }

    for (const [i, root] of TAXONOMY.entries()) await place(root, null, i);

    const left = all.filter((c) => !c.parent && !placed.has(String(c._id))).map((c) => `"${c.name}"`);
    if (left.length) log(`top-level categories not in the tree, left as they are: ${left.join(', ')}`);
    // older subcategories that stay where they are, under a category of the tree
    const kept = all.filter((c) => c.parent && !placed.has(String(c._id)) && treeName.has(String(c.parent)));
    if (kept.length) {
        const products = db.collection('products');
        const rows = await Promise.all(kept.map(async (c) => `"${c.name}" in "${treeName.get(String(c.parent))}" (${await products.countDocuments({ category_id: c._id })} products)`));
        log(`older subcategories kept as they are (rename or move them in the admin console if needed): ${rows.join(', ')}`);
    }

    log(`${write ? 'Done' : 'Dry run'}: categories ${s.created} new, ${s.reused} kept, ${s.moved} moved, ${s.renamed} renamed, ${s.flagged} marked same-day only; `
        + `tags ${s.attributesCreated} new, ${s.attributesReused} kept, ${s.options} new options; ${s.mappings} category-tag links, ${s.unlinked} old seed links removed.`);
    return s;
}

export async function removeTaxonomy(db, { write = false, log = console.log } = {}) {
    const cats = db.collection('categories');
    const products = db.collection('products');
    const s = { mappings: 0, categories: 0, keptCategories: 0, attributes: 0, keptAttributes: 0, renamed: 0 };

    s.mappings = await db.collection('categoryattributes').countDocuments({ seed_tag: SEED_TAG });
    if (write) await db.collection('categoryattributes').deleteMany({ seed_tag: SEED_TAG });

    // deepest first; keep any category that has products or a child we did not create
    const seeded = await cats.find({ seed_tag: SEED_TAG }).toArray();
    seeded.sort((a, b) => (b.ancestors?.length || 0) - (a.ancestors?.length || 0));
    const removed = new Set();
    for (const c of seeded) {
        const hasProducts = await products.countDocuments({ category_id: c._id }, { limit: 1 });
        const children = await cats.find({ parent: c._id }, { projection: { _id: 1 } }).toArray();
        const keepsChild = children.some((ch) => !removed.has(String(ch._id)));
        if (hasProducts || keepsChild) { s.keptCategories += 1; continue; }
        if (write) await cats.deleteOne({ _id: c._id });
        removed.add(String(c._id));
        s.categories += 1;
    }

    for (const a of await db.collection('attributes').find({ seed_tag: SEED_TAG }).toArray()) {
        const used = await db.collection('productmetas').countDocuments({ 'attributes.attributeId': a._id }, { limit: 1 })
            || await db.collection('productvariations').countDocuments({ 'attributes.attributeId': a._id }, { limit: 1 });
        if (used) { s.keptAttributes += 1; continue; }
        if (write) {
            await db.collection('attributeoptions').deleteMany({ attributeId: a._id });
            await db.collection('attributes').deleteOne({ _id: a._id });
        }
        s.attributes += 1;
    }
    // categories the seed renamed get their old names back
    for (const c of await cats.find({ renamed_from: { $exists: true } }).toArray()) {
        if (write) await cats.updateOne({ _id: c._id }, { $set: { name: c.renamed_from }, $unset: { renamed_from: '' } });
        s.renamed += 1;
    }
    log(`${write ? 'Removed' : 'Would remove'} ${s.categories} categories (${s.keptCategories} kept: in use), `
        + `${s.attributes} tags (${s.keptAttributes} kept: in use), ${s.mappings} category-tag links; ${s.renamed} old names restored.`);
    return s;
}

if (import.meta.url === `file://${process.argv[1]}`) {
    await import('dotenv/config');
    const { default: mongoose } = await import('mongoose');
    const uri = process.env.SELLER_DB_URI || process.env.MONGO_URI;
    const write = process.argv.includes('--write');
    await mongoose.connect(uri);
    const db = mongoose.connection.db;
    try {
        if (process.argv.includes('--remove')) await removeTaxonomy(db, { write });
        else await seedTaxonomy(db, { write, move: !process.argv.includes('--no-move'), ObjectId: mongoose.Types.ObjectId });
        if (!write) console.log('Nothing was written. Add --write to apply.');
    } finally {
        await mongoose.disconnect();
    }
}
