import mongoose from 'mongoose';

/**
 * An order a partner has been told about (or will be): its sequence number for
 * the stock watermark and what was last sent.
 */
const partnerOrderSchema = new mongoose.Schema({
    link_id: { type: mongoose.Schema.Types.ObjectId, ref: 'PartnerLink', required: true },
    order_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    seq: { type: Number, required: true },
    items: [{ _id: false, seller_sku: String, qty: Number }],
    sent_status: { type: String, default: null },
    sent_at: { type: Date, default: null },
    sent_updated_at: { type: Date, default: null },
}, { timestamps: true });

partnerOrderSchema.index({ link_id: 1, order_id: 1 }, { unique: true });
partnerOrderSchema.index({ link_id: 1, seq: 1 });

export default mongoose.model('PartnerOrder', partnerOrderSchema);
