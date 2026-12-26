import mongoose from 'mongoose';

/**
 * Who may sell a brand (services/catalog/brandRules.js).
 *   open        any shop may sell genuine packs: Lay's, Lifebuoy, Parle, Tata Salt
 *   authorised  only sellers whose paper staff approved: Nike, Adidas, Apple
 *   null        nobody has judged it yet; it counts as authorised until staff decide once
 * Staff decide in Admin ▸ Small shops ▸ Brands. Not copied to buyer-service.
 */
const brandSchema = new mongoose.Schema({
    key: { type: String, required: true, unique: true }, // brandKey(name): "Lays", "LAY'S" and "Lay's" are one brand
    name: { type: String, required: true, trim: true },  // the spelling buyers see
    aliases: { type: [String], default: [], index: true }, // keys of other names for it ("haldiram" for Haldiram's)
    kind: { type: String, enum: ['open', 'authorised', null], default: null, index: true },
    // An ordinary word too (Apple, Titan, Boat): not looked for in the titles of products without a brand.
    common_word: { type: Boolean, default: false },
    note: { type: String, default: '', trim: true },
    seen_from: { type: String, enum: ['seller', 'shop', 'partner', 'staff', 'seed'], default: 'staff' },
    decided_by: { type: String, default: null },
    decided_at: { type: Date, default: null },
    seed_tag: { type: String, default: undefined }, // set by scripts/seedSharedCatalog.js
}, { timestamps: true });

export default mongoose.model('Brand', brandSchema);
