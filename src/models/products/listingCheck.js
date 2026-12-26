import mongoose from 'mongoose';

/*
 * The automatic check behind every listing that goes "in-review"
 * (services/catalog/listingReview.js), and staff decisions on it. Kept out of
 * the products collection on purpose: products are published to buyer-service
 * whole, and these notes are for the seller and Oykloom's team only.
 */
const listingCheckSchema = new mongoose.Schema({
    product_id: { type: String, required: true, unique: true },
    // live: published · passed: every check passed, goes live at ready_at · fix: back to
    // the seller (reasons) · held: waits for staff or the seller's approval (hold) ·
    // waiting: the AI check hasn't answered yet
    result: { type: String, enum: ['live', 'passed', 'fix', 'held', 'waiting'], required: true },
    // off: passed, but staff publish everything (Settings ▸ Review)
    // restricted: tobacco, alcohol or medicine (the fixed rule in @oykloom/events restrictedGoods.js)
    // brand: only for sellers with the brand's permission, or a brand nobody has judged yet (brandRules.js)
    hold: { type: String, enum: ['seller', 'ai', 'staff', 'off', 'restricted', 'brand', null], default: null },
    // Restricted kinds this listing may sell: approved by staff, or on sale before the rule. null: not looked at yet.
    allowed: { type: [String], default: null },
    // Brands (their keys) this listing may use: published by staff, or on sale before the brand rule. null: not looked at yet.
    brands_allowed: { type: [String], default: null },
    // The brand a held listing waits for: state no_paper | waiting | refused
    brand_wait: { type: new mongoose.Schema({ key: String, name: String, state: String }, { _id: false }), default: null },
    reasons: { type: [String], default: [] }, // what the seller must change
    // Better with, fine without: { code, text }, shown to the seller.
    warnings: { type: [new mongoose.Schema({ code: String, text: String }, { _id: false })], default: [] },
    submitted_at: { type: Date, default: null }, // first sent for review; the review time counts from here
    ready_at: { type: Date, default: null }, // when a product that passed goes live
    live_at: { type: Date, default: null }, // first went live; changes after that aren't made to wait
    flags: { type: [String], default: [] }, // why Oykloom's team should look (staff only)
    ai: { type: String, enum: ['passed', 'flagged', 'declined', 'error', 'off', 'pending'], default: 'off' },
    ai_tries: { type: Number, default: 0 },
    by: { type: String, enum: ['auto', 'staff'], default: 'auto' },
    note: { type: String, default: '' }, // a staff member's reason, shown to the seller
    staff_id: { type: String, default: null },
    hash: { type: String, default: null }, // what was checked: title, text, photos, prices, attributes
    content_at: { type: Date, default: null }, // the product's updatedAt when it was checked
    checked_at: { type: Date, default: null },
}, { timestamps: true });

export default mongoose.model('ListingCheck', listingCheckSchema);
