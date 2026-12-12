import mongoose from 'mongoose';

/**
 * A shop's offer for a shared generic item (Product.catalog 'shared'):
 * its own price (never above the card's MRP) and how many it has.
 *
 * One per shop and item. Published to buyer-service like the rest of the
 * catalog (collection 'shopoffers'), where Oykloom picks the shop for each
 * order: the nearest one that has the whole basket.
 *
 * stock goes down when an order takes it and back up when that order is
 * cancelled or rejected (orderEvents.js). confirmed_at is the last time the
 * shop said its stock was right; offers not confirmed for a while rank
 * lower and the shop is asked again.
 */
const shopOfferSchema = new mongoose.Schema({
    seller_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    product_id: { type: String, required: true, ref: 'Product' },
    price: { type: Number, required: true, min: 0 },
    mrp: { type: Number, default: null },        // the card's MRP when the price was set
    stock: { type: Number, default: 0, min: 0 },
    active: { type: Boolean, default: true },    // the shop's on/off switch for this item
    confirmed_at: { type: Date, default: Date.now },
    added_by: { type: String, enum: ['seller', 'admin'], default: 'seller' },
}, { timestamps: true });

shopOfferSchema.index({ seller_id: 1, product_id: 1 }, { unique: true });
shopOfferSchema.index({ product_id: 1, active: 1, stock: 1 });

export default mongoose.model('ShopOffer', shopOfferSchema);
