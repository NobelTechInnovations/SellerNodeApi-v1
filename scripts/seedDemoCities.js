/**
 * Demo shops and products in Jaipur, Delhi and Mumbai, for testing location-based shopping.
 *
 *   node scripts/seedDemoCities.js            dry run: prints what it would add
 *   node scripts/seedDemoCities.js --write    adds / refreshes them (safe to run again)
 *   node scripts/seedDemoCities.js --remove   deletes everything it added (--remove --write to apply)
 *
 * Writes the seller database only (SELLER_DB_URI). A running seller-service passes the
 * changes to buyer-service through the catalog change feed (buyers see them within a
 * minute or so). Every document carries seed_tag "oykloom-demo" so it can be removed cleanly.
 */
export const SEED_TAG = 'oykloom-demo';

// [lat, lng], radius in km. Products: [title, brand, mrp, price, stock]
export const DEMO_CITIES = [
    {
        city: 'Jaipur', pincode: '302001',
        shops: [
            { key: 'jaipur-1', name: 'Pink City Fresh Mart', address: 'C-Scheme, Jaipur', pincode: '302001', at: [26.9065, 75.8000], km: 8,
                products: [['Ghewar 500 g', 'Pink City Sweets', 420, 380, 30], ['Bajra Atta 1 kg', 'Pink City Fresh', 70, 62, 80], ['Pyaaz Kachori (6 pcs)', 'Pink City Sweets', 150, 130, 40], ['Toned Milk 1 L', 'Pink City Fresh', 66, 64, 120], ['Fresh Paneer 200 g', 'Pink City Fresh', 95, 88, 60]] },
            { key: 'jaipur-2', name: 'Malviya Nagar Daily Needs', address: 'Malviya Nagar, Jaipur', pincode: '302017', at: [26.8530, 75.8050], km: 8,
                products: [['Tomato 1 kg', 'Daily Needs', 40, 34, 100], ['Onion 1 kg', 'Daily Needs', 45, 39, 100], ['Basmati Rice 5 kg', 'Daily Needs', 650, 589, 25], ['Kesar Mango 1 kg', 'Daily Needs', 180, 160, 35], ['Brown Bread 400 g', 'Daily Needs', 55, 50, 40]] },
        ],
    },
    {
        city: 'Delhi', pincode: '110001',
        shops: [
            { key: 'delhi-1', name: 'Connaught Place Grocers', address: 'Connaught Place, New Delhi', pincode: '110001', at: [28.6315, 77.2167], km: 8,
                products: [['Chole Kulche Kit', 'CP Grocers', 160, 140, 30], ['Toned Milk 1 L', 'CP Grocers', 66, 64, 120], ['Fresh Paneer 200 g', 'CP Grocers', 95, 89, 60], ['Banana 1 dozen', 'CP Grocers', 70, 60, 80], ['Basmati Rice 5 kg', 'CP Grocers', 640, 599, 25]] },
            { key: 'delhi-2', name: 'Lajpat Nagar Fresh', address: 'Lajpat Nagar, New Delhi', pincode: '110024', at: [28.5677, 77.2433], km: 6,
                products: [['Tomato 1 kg', 'Lajpat Fresh', 42, 36, 100], ['Potato 1 kg', 'Lajpat Fresh', 35, 30, 100], ['Apple Shimla 1 kg', 'Lajpat Fresh', 220, 199, 40], ['Brown Bread 400 g', 'Lajpat Fresh', 55, 49, 40], ['Curd 400 g', 'Lajpat Fresh', 45, 42, 60]] },
        ],
    },
    {
        city: 'Mumbai', pincode: '400053',
        shops: [
            { key: 'mumbai-1', name: 'Andheri Fresh Basket', address: 'Andheri West, Mumbai', pincode: '400053', at: [19.1197, 72.8468], km: 8,
                products: [['Alphonso Mango 1 kg', 'Andheri Fresh', 650, 560, 30], ['Vada Pav Kit', 'Andheri Fresh', 120, 99, 40], ['Toned Milk 1 L', 'Andheri Fresh', 66, 64, 120], ['Banana 1 dozen', 'Andheri Fresh', 72, 64, 80], ['Fresh Paneer 200 g', 'Andheri Fresh', 98, 90, 60]] },
            { key: 'mumbai-2', name: 'Dadar Kirana', address: 'Dadar West, Mumbai', pincode: '400028', at: [19.0178, 72.8478], km: 6,
                products: [['Tomato 1 kg', 'Dadar Kirana', 44, 38, 100], ['Onion 1 kg', 'Dadar Kirana', 46, 40, 100], ['Poha 1 kg', 'Dadar Kirana', 90, 79, 50], ['Kokum Sharbat 750 ml', 'Dadar Kirana', 180, 160, 30], ['Brown Bread 400 g', 'Dadar Kirana', 55, 50, 40]] },
        ],
    },
];

/** Points to try as a buyer: [lat, lng] and which demo shops should deliver same-day there. */
export const DEMO_BUYER_POINTS = {
    jaipur: { at: [26.9124, 75.7873], shops: ['jaipur-1', 'jaipur-2'] },     // Jaipur centre (both zones)
    nearJaipur: { at: [26.8242, 75.8122], shops: ['jaipur-2'] },             // Sanganer side, ~10 km out
    delhi: { at: [28.6304, 77.2177], shops: ['delhi-1'] },                   // Rajiv Chowk, Connaught Place
    farFromJaipur: { at: [27.1650, 75.7220], shops: [] },                    // Chomu, ~30 km: standard delivery only
};

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// With the category tree seeded (seedTaxonomy.js), each demo item goes to its
// own Grocery leaf; without it, everything uses one generic category.
const LEAF_FOR = [
    [/ghewar/i, 'Ghewar & Festive Sweets'], [/atta/i, 'Atta & Flours'], [/kachori/i, 'Ready to Eat'],
    [/milk/i, 'Milk'], [/paneer/i, 'Paneer & Tofu'], [/curd/i, 'Curd & Yogurt'], [/bread/i, 'Bread & Buns'],
    [/tomato|onion|potato/i, 'Fresh Vegetables'], [/mango|banana|apple/i, 'Fresh Fruits'],
    [/rice/i, 'Rice & Rice Products'], [/poha/i, 'Poha & Daliya'], [/\bkit\b/i, 'Ready to Cook'], [/sharbat/i, 'Syrups & Sharbat'],
];
/** "Toned Milk 1 L" → "1 L", "Banana 1 dozen" → "1 dozen", "(6 pcs)" → "6 pcs". */
const packSize = (title) => (title.match(/(\d+(?:\.\d+)?\s?(?:kg|g|l|ml|pcs|dozen))\b/i)?.[1] || '').replace(/\s+/, ' ');

/** db: a MongoDB driver Db for the seller database. bson: { ObjectId, Decimal128 } from that driver. */
export async function seedDemoCities(db, { write = false, bson, log = console.log } = {}) {
    const { ObjectId, Decimal128 } = bson;
    const col = (n) => db.collection(n);
    const now = new Date();
    const summary = { shops: 0, products: 0 };

    let category = await col('categories').findOne({ status: 'active', name: { $regex: /fruit|vegetable|grocery|fresh|dairy/i } });
    if (!category && write) {
        await col('categories').updateOne({ seed_tag: SEED_TAG, slug: 'demo-daily-essentials' },
            { $setOnInsert: { _id: new ObjectId(), name: 'Daily Essentials', slug: 'demo-daily-essentials', status: 'active', parent: null, seed_tag: SEED_TAG, createdAt: now }, $set: { updatedAt: now } }, { upsert: true });
        category = await col('categories').findOne({ seed_tag: SEED_TAG, slug: 'demo-daily-essentials' });
    }

    const leafCache = new Map();
    const leafFor = async (title) => {
        const leaf = LEAF_FOR.find(([re]) => re.test(title))?.[1];
        if (!leaf) return category;
        if (!leafCache.has(leaf)) leafCache.set(leaf, await col('categories').findOne({ name: leaf, status: 'active' }));
        return leafCache.get(leaf) || category;
    };
    const packAttr = await col('attributes').findOne({ name: { $regex: /^pack size$/i } });

    let n = 0;
    for (const city of DEMO_CITIES) {
        for (const shop of city.shops) {
            n += 1;
            const phone = `70000${String(1000 + n).padStart(5, '0')}`;
            log(`${write ? '+' : '~'} ${city.city}: ${shop.name} (${shop.km} km zone) with ${shop.products.length} products`);
            summary.shops += 1;
            summary.products += shop.products.length;
            if (!write) continue;

            await col('users').updateOne({ seed_key: `seller:${shop.key}` }, {
                $setOnInsert: { _id: new ObjectId(), phone, createdAt: now },
                $set: { name: shop.name, email: `demo.${shop.key}@example.com`, status: 'active', profile_complete: true, seed_tag: SEED_TAG, updatedAt: now },
            }, { upsert: true });
            const seller = await col('users').findOne({ seed_key: `seller:${shop.key}` });
            const point = { type: 'Point', coordinates: [shop.at[1], shop.at[0]] };
            await col('sellerbusinessdetails').updateOne({ seller_id: seller._id }, {
                $set: { seller_id: seller._id, business_name: shop.name, store_name: shop.name, business_address: shop.address, city: city.city, pincode: shop.pincode, location: point, seed_tag: SEED_TAG, updatedAt: now },
                $setOnInsert: { createdAt: now },
            }, { upsert: true });
            await col('serviceablezones').updateOne({ seller_id: seller._id }, {
                $set: { seller_id: seller._id, seller_info: { name: shop.name, business_address: shop.address, pincode: shop.pincode }, location: point, radius: shop.km * 1000, is_active: true, status: 'active', seed_tag: SEED_TAG, updatedAt: now },
                $setOnInsert: { createdAt: now },
            }, { upsert: true });

            for (const [i, [title, brand, mrp, price, stock]] of shop.products.entries()) {
                const pid = `DEMO-${shop.key.toUpperCase()}-${String(i + 1).padStart(2, '0')}`;
                const leaf = await leafFor(title);
                await col('products').updateOne({ product_id: pid }, {
                    $setOnInsert: { _id: new ObjectId(), product_id: pid, createdAt: now },
                    $set: { unified_sku: `U-${pid}`, slug: `${slugify(title)}-${pid.toLowerCase()}`, slug_hash: pid.toLowerCase().replace(/-/g, ''), brand, status: 'published', type: 'simple', condition: 'new', category_id: leaf?._id ?? null, deleted_at: null, seed_tag: SEED_TAG, updatedAt: now },
                }, { upsert: true });
                const product = await col('products').findOne({ product_id: pid }, { projection: { _id: 1 } });
                const set = (c, doc) => col(c).updateOne({ product_id: pid }, { $set: { product_id: pid, ...doc, seed_tag: SEED_TAG, updatedAt: now }, $setOnInsert: { createdAt: now } }, { upsert: true });
                await set('productdescriptions', { title, description: `${title} from ${shop.name}, ${city.city}. Demo listing for testing.` });
                await set('productprices', { mrp: Decimal128.fromString(mrp.toFixed(2)), selling_price: Decimal128.fromString(price.toFixed(2)) });
                const size = packSize(title);
                await set('productmetas', { stock, attributes: size ? [{ attributeId: packAttr?._id ?? null, name: 'Pack Size', value: size }] : [] });
                await set('productsellerskus', { product: product._id, seller_id: seller._id, snapzo_sku: `SNPZ-${pid}` });
            }
        }
    }
    log(`${write ? 'Seeded' : 'Would seed'} ${summary.shops} shops and ${summary.products} products${category ? ` (category: ${category.name})` : ''}.`);
    return summary;
}

export async function removeDemoCities(db, { write = false, log = console.log } = {}) {
    const collections = ['users', 'sellerbusinessdetails', 'serviceablezones', 'products', 'productdescriptions', 'productprices', 'productmetas', 'productsellerskus', 'categories', 'adcampaigns'];
    let total = 0;
    for (const c of collections) {
        const count = await db.collection(c).countDocuments({ seed_tag: SEED_TAG });
        if (!count) continue;
        total += count;
        log(`${write ? '-' : '~'} ${c}: ${count}`);
        if (write) await db.collection(c).deleteMany({ seed_tag: SEED_TAG });
    }
    log(`${write ? 'Removed' : 'Would remove'} ${total} demo documents.`);
    return total;
}

// CLI
if (import.meta.url === `file://${process.argv[1]}`) {
    const { default: mongoose } = await import('mongoose');
    await import('dotenv/config');
    const uri = process.env.SELLER_DB_URI || process.env.MONGO_URI;
    if (!uri) { console.error('SELLER_DB_URI (or MONGO_URI) is not set'); process.exit(1); }
    const write = process.argv.includes('--write');
    await mongoose.connect(uri);
    const db = mongoose.connection.db;
    try {
        if (process.argv.includes('--remove')) await removeDemoCities(db, { write });
        else await seedDemoCities(db, { write, bson: mongoose.mongo });
        if (!write) console.log('Dry run. Add --write to apply.');
    } finally {
        await mongoose.disconnect();
    }
}
