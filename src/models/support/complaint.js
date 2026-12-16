import mongoose from 'mongoose';
import { COMPLAINT_STATUSES, COMPLAINT_CATEGORIES } from '@oykloom/events';

const { Schema } = mongoose;

/**
 * Staff queue of buyer complaints (grievances). Filed on the shop
 * (buyer-service, complaint.filed); staff replies go back as complaint.updated.
 * Notes marked internal never reach the buyer.
 */
const complaintSchema = new Schema({
    reference: { type: String, required: true, unique: true },
    customer_id: { type: String, index: true },
    customer_name: String,
    customer_phone: String,
    customer_email: String,
    order_number: { type: String, default: null, index: true },
    seller_id: { type: Schema.Types.ObjectId, default: null }, // from the order, when there is one
    category: { type: String, enum: Object.keys(COMPLAINT_CATEGORIES), default: 'other' },
    subject: String,
    details: String,
    status: { type: String, enum: COMPLAINT_STATUSES, default: 'open', index: true },
    filed_at: Date,
    ack_due: { type: Date, index: true },
    resolve_due: { type: Date, index: true },
    acknowledged_at: Date,
    resolved_at: Date,
    resolution: String,
    outcome: { type: String, enum: ['upheld', 'rejected', null], default: null }, // set when decided
    assigned_to: { id: String, name: String },
    // { from: 'buyer'|'staff'|'seller', text, internal, by, by_name, at, event_id (buyer replies) }
    notes: [{ _id: false, from: String, text: String, internal: Boolean, by: String, by_name: String, at: Date, event_id: String }],
}, { timestamps: true, collection: 'complaints' });

complaintSchema.index({ status: 1, resolve_due: 1 });

export default mongoose.models.Complaint || mongoose.model('Complaint', complaintSchema);
