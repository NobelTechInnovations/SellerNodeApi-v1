/**
 * Removes the testing sellers and everything they own, keeping only the
 * final sellers (by default only Laxmira; 13 Dec 2026).
 *
 * Reads only unless --write is given. Run it in this order:
 *
 *   1. SELLER_DB_URI=… node scripts/removeTestSellers.js
 *        Dry run: finds the sellers to keep by name and prints their exact ids,
 *        emails and product counts, then what would be deleted.
 *   2. SELLER_DB_URI=… node scripts/removeTestSellers.js --keep-ids <id>,<id> --write
 *        Deletes. --keep-ids must repeat the ids from step 1, so nothing is
 *        deleted for a seller you did not see. Every document is saved first
 *        (EJSON, one file per collection) under --backup-dir.
 *
 * Options
 *   --keep "Laxmira"           names of the sellers to keep, comma-separated (business name or seller name, any case)
 *   --keep-ids <id>,<id>       the exact ids to keep; required with --write
 *   --orders                   also delete the removed sellers' orders (seller DB, and buyer / driver DB below)
 *   --orphans                  also delete products that belong to no seller (shared Oykloom items are never touched)
 *   --backup-dir <dir>         default ~/oykloom-backups/remove-test-sellers-<time>
 *   --restore <dir> --write    puts a backup back (the dry run of --restore only counts it)
 *
 * Optional, for data other services own:
 *   BUYER_DB_URI   carts, wishlists and reviews of removed products; buyer orders and payments with --orders
 *   DRIVER_DB_URI  delivery jobs of removed orders, with --orders (driver wallet history is kept)
 *
 * Not touched: staff and admin accounts (admins), buyer accounts (customers),
 * categories and tags, Oykloom's shared items (catalog "shared"), driver accounts.
 * The buyer catalog copy, listing cards and the search index follow the seller
 * DB by themselves (change stream → Kafka → buyer-service) while seller-service
 * and buyer-service run.
 *
 * The backup holds phone numbers, addresses and bank details: keep it private.
 */
import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';

const { ObjectId, BSON } = mongoose.mongo;
const { EJSON } = BSON;

export const KEEP_DEFAULT = ['Laxmira'];

const escape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const both = (ids) => [...ids.map((i) => new ObjectId(String(i))), ...ids.map(String)];
const oids = (ids) => ids.map((i) => new ObjectId(String(i)));

/** Each keeper name → exactly one seller, or an error that lists what was found. */
export async function findKeepers(db, names) {
    const keepers = [];
    const problems = [];
    for (const raw of names) {
        const name = String(raw).trim();
        if (!name) continue;
        const exact = new RegExp(`^\\s*${escape(name)}\\s*$`, 'i');
        const [biz, users] = await Promise.all([
            db.collection('sellerbusinessdetails').find({ business_name: exact }, { projection: { seller_id: 1 } }).toArray(),
            db.collection('users').find({ name: exact }, { projection: { _id: 1 } }).toArray(),
        ]);
        const ids = [...new Set([...biz.map((b) => String(b.seller_id)), ...users.map((u) => String(u._id))])];
        const found = ids.length ? await db.collection('users').find({ _id: { $in: oids(ids) } }, { projection: { name: 1, email: 1, phone: 1 } }).toArray() : [];
        if (found.length === 1) {
            keepers.push({ wanted: name, _id: found[0]._id, name: found[0].name || null, email: found[0].email || null, phone: found[0].phone || null });
            continue;
        }
        if (found.length > 1) {
            problems.push(`"${name}" matches ${found.length} sellers: ${found.map((u) => `${u._id} (${u.name || '-'}, ${u.phone || '-'})`).join('; ')}. Pass the right one with --keep-ids.`);
            continue;
        }
        const like = new RegExp(escape(name), 'i');
        const near = await db.collection('sellerbusinessdetails').find({ business_name: like }, { projection: { seller_id: 1, business_name: 1 } }).limit(10).toArray();
        problems.push(`"${name}" matches no seller.${near.length ? ` Similar: ${near.map((b) => `${b.business_name} (${b.seller_id})`).join('; ')}` : ''}`);
    }
    return { keepers, problems };
}

/**
 * What would be deleted, as steps { db, coll, filter, count }. Nothing is written.
 * dbs: { seller, buyer?, driver? } (mongodb Db objects)
 */
export async function planRemoval(dbs, { keepNames = KEEP_DEFAULT, keepIds = null, orders = false, orphans = false } = {}) {
    const sdb = dbs.seller;
    const { keepers, problems } = await findKeepers(sdb, keepNames);
    if (keepIds) {
        const given = [...new Set(keepIds.map(String))].sort();
        const found = keepers.map((k) => String(k._id)).sort();
        if (problems.length || given.join() !== found.join()) {
            problems.push(`--keep-ids ${given.join(',')} does not match the sellers found by name (${found.join(',') || 'none'}).`);
        }
    }
    const keepSet = new Set(keepers.map((k) => String(k._id)));
    const skus = await sdb.collection('productsellerskus').find({}, { projection: { product_id: 1, seller_id: 1 } }).toArray();
    const productsOf = new Map();
    for (const s of skus) {
        const k = String(s.seller_id);
        if (!productsOf.has(k)) productsOf.set(k, new Set());
        productsOf.get(k).add(s.product_id);
    }
    for (const k of keepers) k.products = productsOf.get(String(k._id))?.size || 0;

    const allSellers = await sdb.collection('users').find({}, { projection: { name: 1, phone: 1 } }).toArray();
    const removeSellers = allSellers.filter((u) => !keepSet.has(String(u._id)));
    const S = removeSellers.map((u) => String(u._id));
    const bizNames = new Map((await sdb.collection('sellerbusinessdetails').find({ seller_id: { $in: oids(S) } }, { projection: { seller_id: 1, business_name: 1 } }).toArray())
        .map((b) => [String(b.seller_id), b.business_name]));

    // A product shared with a kept seller stays.
    const keptProducts = new Set([...keepSet].flatMap((k) => [...(productsOf.get(k) || [])]));
    const P = new Set();
    for (const sid of S) for (const p of productsOf.get(sid) || []) if (!keptProducts.has(p)) P.add(p);
    const linked = new Set(skus.map((s) => s.product_id));
    const orphanIds = (await sdb.collection('products').find({ catalog: { $ne: 'shared' } }, { projection: { product_id: 1 } }).toArray())
        .map((p) => p.product_id).filter((id) => id && !linked.has(id));
    if (orphans) for (const id of orphanIds) P.add(id);
    const pids = [...P];
    const sids = both(S);

    const steps = [];
    const add = async (db, name, coll, filter, note) => {
        if (!dbs[db]) return;
        steps.push({ db, coll, filter, note, count: await dbs[db].collection(coll).countDocuments(filter) });
    };
    const byProduct = { product_id: { $in: pids } };
    const bySellerOrProduct = { $or: [{ seller_id: { $in: sids } }, { product_id: { $in: pids } }] };

    // Orders first (they point at sellers and products), then products, then sellers.
    let orderNumbers = [];
    let sellerOrderIds = [];
    if (orders) {
        const os_ = await sdb.collection('orders').find({ seller_id: { $in: sids } }, { projection: { _id: 1, order_number: 1 } }).toArray();
        sellerOrderIds = os_.map((o) => o._id);
        orderNumbers = os_.map((o) => o.order_number);
        await add('seller', 'seller', 'orderproducts', { $or: [{ order_id: { $in: sellerOrderIds } }, { sellerId: { $in: sids } }] });
        await add('seller', 'seller', 'ordercustomers', { orderId: { $in: sellerOrderIds } });
        await add('seller', 'seller', 'ordervendors', { sellerId: { $in: sids } });
        await add('seller', 'seller', 'partnerorders', { order_id: { $in: sellerOrderIds } });
        await add('seller', 'seller', 'driverorders', { order_number: { $in: orderNumbers } });
        await add('seller', 'seller', 'complaints', { $or: [{ seller_id: { $in: sids } }, { order_number: { $in: orderNumbers } }] });
        await add('seller', 'seller', 'orders', { _id: { $in: sellerOrderIds } });
    }
    for (const coll of ['productprices', 'productmetas', 'productcombinations', 'productimages', 'productdescriptions', 'productvariations', 'listingchecks']) {
        await add('seller', 'seller', coll, byProduct);
    }
    for (const coll of ['productbids', 'partnerlistings', 'adclicks', 'addailystats']) await add('seller', 'seller', coll, bySellerOrProduct);
    await add('seller', 'seller', 'productsellerskus', bySellerOrProduct);
    await add('seller', 'seller', 'products', { product_id: { $in: pids }, catalog: { $ne: 'shared' } });
    await add('seller', 'seller', 'shopoffers', { seller_id: { $in: sids } }, 'their prices and stock on shared items');
    for (const coll of ['shop_misses', 'adcampaigns', 'partnercodes', 'partnerlinks', 'sellercharges', 'sellerpayments', 'sellerpaymentsummaries',
        'sellercategories', 'serviceablezones', 'sellerwarehouses', 'sellerbankdetails', 'sellerbusinessdetails', 'userevents']) {
        await add('seller', 'seller', coll, { seller_id: { $in: sids } });
    }
    await add('seller', 'seller', 'supportqueries', { sellerId: { $in: sids } });
    await add('seller', 'seller', 'users', { _id: { $in: oids(S) } });

    // Buyer DB: only references to what is removed. Accounts stay.
    if (dbs.buyer) {
        await add('buyer', 'buyer', 'cartitems', { productId: { $in: pids } }, 'removed products in carts');
        await add('buyer', 'buyer', 'wishlists', { productId: { $in: pids } }, 'removed products in wishlists');
        await add('buyer', 'buyer', 'product_reviews', { product_id: { $in: pids } }, 'reviews of removed products');
        if (orders) {
            const bos = await dbs.buyer.collection('buyer_orders').find({ $or: [{ seller_id: { $in: sids } }, { order_number: { $in: orderNumbers } }] }, { projection: { _id: 1, order_number: 1 } }).toArray();
            const boIds = bos.map((o) => o._id);
            orderNumbers = [...new Set([...orderNumbers, ...bos.map((o) => o.order_number)])];
            // A payment is removed only when every order it paid for is removed.
            const removedSet = new Set(boIds.map(String));
            const pays = await dbs.buyer.collection('payments').find({ order_ids: { $in: boIds } }, { projection: { order_ids: 1 } }).toArray();
            const payIds = pays.filter((p) => (p.order_ids || []).every((id) => removedSet.has(String(id)))).map((p) => p._id);
            await add('buyer', 'buyer', 'payments', { _id: { $in: payIds } }, 'payments only for removed orders');
            await add('buyer', 'buyer', 'complaints', { order_number: { $in: orderNumbers } });
            await add('buyer', 'buyer', 'buyer_orders', { _id: { $in: boIds } });
        }
    }
    // Driver DB: delivery jobs of removed orders. Driver accounts and wallet history stay.
    let walletKept = 0;
    if (dbs.driver && orders) {
        const jobs = await dbs.driver.collection('driverorders').find({ customerOrderId: { $in: orderNumbers } }, { projection: { _id: 1 } }).toArray();
        const jobIds = jobs.map((j) => j._id);
        for (const coll of ['driverorderactions', 'driverorderdeliveries', 'driverratings']) await add('driver', 'driver', coll, { orderId: { $in: jobIds } });
        await add('driver', 'driver', 'driverorders', { _id: { $in: jobIds } });
        walletKept = await dbs.driver.collection('driverwallethistories').countDocuments({ orderId: { $in: jobIds } });
    }

    const keptOrders = await sdb.collection('orders').countDocuments({ seller_id: { $in: both([...keepSet]) } });
    const untouched = {
        admins: await sdb.collection('admins').countDocuments({}),
        buyer_customers: dbs.buyer ? await dbs.buyer.collection('customers').countDocuments({}) : null,
        shared_items: await sdb.collection('products').countDocuments({ catalog: 'shared' }),
        kept_sellers_orders: keptOrders,
        orders_of_removed_sellers: orders ? 0 : await sdb.collection('orders').countDocuments({ seller_id: { $in: sids } }),
        orphan_products_kept: orphans ? 0 : orphanIds.length,
        driver_wallet_entries_kept: walletKept,
    };
    const buyerCopy = dbs.buyer ? {
        products: await dbs.buyer.collection('products').countDocuments({ product_id: { $in: pids } }),
        cards: await dbs.buyer.collection('product_cards').countDocuments({ _id: { $in: pids } }),
    } : null;

    return {
        problems,
        keepers,
        sellers: removeSellers.map((u) => ({ _id: String(u._id), name: bizNames.get(String(u._id)) || u.name || '(no name)', products: productsOf.get(String(u._id))?.size || 0 })),
        productIds: pids,
        orders: orders ? sellerOrderIds.length : 0,
        steps,
        untouched,
        buyerCopy,
    };
}

export function report(plan, { write = false, log = console.log } = {}) {
    log(`\nSellers to keep (${plan.keepers.length}):`);
    for (const k of plan.keepers) log(`  ${k.wanted}: id ${k._id}, name ${k.name || '-'}, email ${k.email || '-'}, phone ${k.phone || '-'}, products ${k.products}`);
    if (plan.problems.length) {
        log('\nCannot continue:');
        for (const p of plan.problems) log(`  - ${p}`);
        return;
    }
    log(`\nTo delete: ${plan.sellers.length} sellers, ${plan.productIds.length} products, ${plan.orders} orders`);
    for (const s of plan.sellers) log(`  - ${s.name} (${s._id}), ${s.products} products`);
    log('\nDocuments, by database and collection:');
    for (const st of plan.steps) if (st.count) log(`  ${st.db}.${st.coll}: ${st.count}${st.note ? `  (${st.note})` : ''}`);
    const total = plan.steps.reduce((t, s) => t + s.count, 0);
    log(`  total: ${total}`);
    const u = plan.untouched;
    log('\nKept:');
    log(`  staff and admin accounts: ${u.admins} (not touched)`);
    log(`  buyer accounts: ${u.buyer_customers == null ? 'not touched (BUYER_DB_URI not set)' : `${u.buyer_customers} (not touched)`}`);
    log(`  Oykloom shared items: ${u.shared_items}; categories and tags: not touched`);
    log(`  orders of the kept sellers: ${u.kept_sellers_orders}`);
    if (u.orders_of_removed_sellers) log(`  orders of removed sellers: ${u.orders_of_removed_sellers} (add --orders to delete them)`);
    if (u.orphan_products_kept) log(`  products with no seller: ${u.orphan_products_kept} (add --orphans to delete them)`);
    if (u.driver_wallet_entries_kept) log(`  driver wallet entries for removed orders: ${u.driver_wallet_entries_kept} (kept: driver money)`);
    if (plan.buyerCopy) log(`\nBuyer catalog copy: ${plan.buyerCopy.products} products and ${plan.buyerCopy.cards} listing cards follow the seller DB by themselves, and so does the search index.`);
    else log('\nThe buyer catalog copy, listing cards and search index follow the seller DB by themselves (seller-service and buyer-service must be running).');
    if (!write) log(`\nDry run: nothing deleted. To delete, run again with: --keep-ids ${plan.keepers.map((k) => k._id).join(',')} --write`);
}

/** Saves every document the plan deletes, one EJSON file per collection. */
export async function backup(plan, dbs, dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const files = [];
    for (const st of plan.steps) {
        if (!st.count) continue;
        const docs = await dbs[st.db].collection(st.coll).find(st.filter).toArray();
        const file = path.join(dir, `${st.db}.${st.coll}.json`);
        fs.writeFileSync(file, EJSON.stringify(docs, { relaxed: false }), { mode: 0o600 });
        files.push({ db: st.db, coll: st.coll, count: docs.length, file: path.basename(file) });
    }
    const manifest = { made_at: new Date().toISOString(), keepers: plan.keepers.map((k) => ({ _id: String(k._id), name: k.name })), files };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    return manifest;
}

/** Deletes, in plan order. Returns deleted counts. */
export async function apply(plan, dbs) {
    const done = [];
    for (const st of plan.steps) {
        if (!st.count) continue;
        const r = await dbs[st.db].collection(st.coll).deleteMany(st.filter);
        done.push({ db: st.db, coll: st.coll, deleted: r.deletedCount });
    }
    return done;
}

/** Puts a backup back (documents already there are skipped). */
export async function restore(dir, dbs, { write = false } = {}) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const out = [];
    for (const f of [...manifest.files].reverse()) { // sellers before their products, products before orders
        if (!dbs[f.db]) { out.push({ ...f, skipped: `${f.db.toUpperCase()}_DB_URI not set` }); continue; }
        const docs = EJSON.parse(fs.readFileSync(path.join(dir, f.file), 'utf8'), { relaxed: false });
        if (!write) { out.push({ ...f, would_restore: docs.length }); continue; }
        let restored = 0;
        for (let i = 0; i < docs.length; i += 500) {
            const r = await dbs[f.db].collection(f.coll).bulkWrite(
                docs.slice(i, i + 500).map((d) => ({ replaceOne: { filter: { _id: d._id }, replacement: d, upsert: true } })), { ordered: false });
            restored += (r.upsertedCount || 0) + (r.modifiedCount || 0);
        }
        out.push({ ...f, restored });
    }
    return out;
}

const arg = (name) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : null;
};

if (import.meta.url === `file://${process.argv[1]}`) {
    const uri = process.env.SELLER_DB_URI || process.env.MONGO_URI;
    if (!uri) { console.error('SELLER_DB_URI (or MONGO_URI) is not set'); process.exit(1); }
    const write = process.argv.includes('--write');
    const conns = [];
    const open = async (u, label) => {
        const c = await mongoose.createConnection(u).asPromise();
        conns.push(c);
        console.log(`${label}: database "${c.name}" on ${c.host}`);
        return c.db;
    };
    let code = 0;
    try {
        const dbs = { seller: await open(uri, 'Seller DB') };
        if (process.env.BUYER_DB_URI) dbs.buyer = await open(process.env.BUYER_DB_URI, 'Buyer DB');
        if (process.env.DRIVER_DB_URI) dbs.driver = await open(process.env.DRIVER_DB_URI, 'Driver DB');
        const restoreDir = arg('--restore');
        if (restoreDir) {
            const r = await restore(restoreDir, dbs, { write });
            for (const f of r) console.log(`  ${f.db}.${f.coll}: ${f.restored ?? f.would_restore ?? f.skipped}`);
            if (!write) console.log('Dry run: nothing restored. Add --write to restore.');
        } else {
            const keepNames = (arg('--keep') || KEEP_DEFAULT.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
            const keepIds = arg('--keep-ids') ? arg('--keep-ids').split(',').map((s) => s.trim()).filter(Boolean) : null;
            if (keepIds && keepIds.some((id) => !ObjectId.isValid(id))) throw new Error('--keep-ids must be seller ids');
            const plan = await planRemoval(dbs, { keepNames, keepIds, orders: process.argv.includes('--orders'), orphans: process.argv.includes('--orphans') });
            report(plan, { write });
            if (plan.problems.length) code = 2;
            else if (write) {
                if (!keepIds) throw new Error('--write needs --keep-ids with the ids shown by the dry run');
                if (plan.keepers.length !== keepNames.length) throw new Error('Every --keep name must match one seller');
                const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
                const dir = arg('--backup-dir') || path.join(os.homedir(), 'oykloom-backups', `remove-test-sellers-${stamp}`);
                const manifest = await backup(plan, dbs, dir);
                console.log(`\nBackup: ${manifest.files.reduce((t, f) => t + f.count, 0)} documents in ${dir}`);
                const done = await apply(plan, dbs);
                console.log(`Deleted: ${done.reduce((t, d) => t + d.deleted, 0)} documents.`);
                for (const d of done) console.log(`  ${d.db}.${d.coll}: ${d.deleted}`);
                console.log(`To undo: node scripts/removeTestSellers.js --restore ${dir} --write`);
            }
        }
    } catch (err) {
        console.error(err.message);
        code = 1;
    } finally {
        await Promise.all(conns.map((c) => c.close().catch(() => {})));
    }
    process.exit(code);
}
