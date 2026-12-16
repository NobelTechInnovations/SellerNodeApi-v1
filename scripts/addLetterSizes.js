/**
 * Adds 3XL and 4XL to every clothing size tag that already has XL or XXL (see
 * src/services/catalog/letterSizes.js; seller-service also does this once at
 * start unless CATALOG_LETTER_SIZES=off).
 *
 *   npm run catalog:letter-sizes              (dry run: prints what would change)
 *   npm run catalog:letter-sizes -- --write
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { ensureLetterSizes } from '../src/services/catalog/letterSizes.js';

const uri = process.env.SELLER_DB_URI || process.env.MONGO_URI;
if (!uri) {
    console.error('Set SELLER_DB_URI (or MONGO_URI) first.');
    process.exit(1);
}
const write = process.argv.includes('--write');
await mongoose.connect(uri);
try {
    const added = await ensureLetterSizes(mongoose.connection.db, { write });
    if (!added.length) console.log('Every clothing size tag with XL or XXL already has 3XL and 4XL.');
    for (const a of added) console.log(`${write ? 'Added' : 'Would add'} ${a.values.join(' and ')} to "${a.attribute}"`);
    if (!write && added.length) console.log('Nothing was written. Add --write to apply.');
} finally {
    await mongoose.disconnect();
}
