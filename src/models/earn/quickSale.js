import mongoose from 'mongoose';

/** What a small shop sold through Quick Order (quick-service's quick.sale): the current amounts, the newest message wins. */
const quickSaleSchema = new mongoose.Schema({
    order_number: { type: String, required: true, unique: true },
    seller_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    v: { type: Number, required: true },
    state: { type: String, enum: ['paid', 'delivered', 'off'], required: true }, // off: the shop has its things again
    amount: Number, commission: Number, gst: Number, net: Number,
    back: Number, // what tickets gave back out of it; the amounts above are without it
    ticket_open: Boolean,
    paid_at: Date, delivered_at: Date, tickets_until: Date, at: Date,
    payment_id: { type: mongoose.Schema.Types.ObjectId, ref: 'SellerPayment', default: null }, // the payout it is in
}, { timestamps: true });
quickSaleSchema.index({ seller_id: 1, paid_at: -1 });
quickSaleSchema.index({ payment_id: 1, state: 1 });

export default mongoose.model('QuickSale', quickSaleSchema);
