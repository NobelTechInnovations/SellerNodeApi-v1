import mongoose from 'mongoose';

/** A product a partner manages for a seller: the partner's ids and SKUs → Oykloom's product and variants. */
const partnerListingSchema = new mongoose.Schema({
    client_id: { type: String, required: true },
    seller_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    external_id: { type: String, required: true },
    product_id: { type: String, required: true, index: true },
    variants: [{
        _id: false,
        external_id: String,
        seller_sku: String,
        combination_id: { type: mongoose.Schema.Types.ObjectId, default: null }, // null: a simple product
        sku: String, // Oykloom's own variant SKU (combination sku) or null
    }],
    content_hash: { type: String, default: null },
    last_status: { type: String, default: null }, // for product.status_changed webhooks
    last_review: { type: String, default: null }, // the review last told about (products.js reviewMark)
    archived_by_partner: { type: Boolean, default: false },
}, { timestamps: true });

partnerListingSchema.index({ seller_id: 1, client_id: 1, external_id: 1 }, { unique: true });
partnerListingSchema.index({ seller_id: 1, 'variants.seller_sku': 1 });

export default mongoose.model('PartnerListing', partnerListingSchema);
