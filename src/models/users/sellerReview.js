import mongoose from 'mongoose';

/*
 * Why a seller account is approved, waiting or held: the automatic check
 * (services/sellers/sellerReview.js) and staff decisions. One per seller.
 *   approved  the account is active
 *   details   the seller has to add or correct something (reasons)
 *   staff     Oykloom's team has to look (flags)
 *   refused   staff rejected, suspended or banned the account (note)
 */
const sellerReviewSchema = new mongoose.Schema({
    seller_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    result: { type: String, enum: ['approved', 'details', 'staff', 'refused'], required: true, index: true },
    reasons: { type: [{ _id: false, code: String, step: String, text: String }], default: [] }, // for the seller
    flags: { type: [String], default: [] }, // for staff only
    by: { type: String, enum: ['auto', 'staff'], default: 'auto' },
    note: { type: String, default: '' }, // what staff wrote; the seller sees it
    asked: { type: String, default: '' }, // what staff last asked for: once the seller answers, staff look again
    staff_id: { type: String, default: null },
    hash: { type: String, default: null }, // the details that were checked
    submitted_at: { type: Date, default: null }, // first time every detail was there
    decided_at: { type: Date, default: null },
    checked_at: { type: Date, default: null },
    told: { type: String, default: null }, // what the seller was last emailed about
}, { timestamps: true });

export default mongoose.model('SellerReview', sellerReviewSchema);
