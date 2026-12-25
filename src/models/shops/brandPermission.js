import mongoose from 'mongoose';

/**
 * One seller's paper for one brand that isn't open: an invoice or a letter from
 * the brand. Staff look at it once; every listing of that brand by that seller
 * follows (services/catalog/brandRules.js). Papers are private.
 */
const brandPermissionSchema = new mongoose.Schema({
    seller_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    brand_key: { type: String, required: true },
    document_url: { type: String, default: '' },
    status: { type: String, enum: ['waiting', 'approved', 'refused'], default: 'waiting', index: true },
    note: { type: String, default: '', trim: true }, // why it was refused, shown to the seller
    asked_at: { type: Date, default: Date.now },
    decided_by: { type: String, default: null },
    decided_at: { type: Date, default: null },
}, { timestamps: true });

brandPermissionSchema.index({ seller_id: 1, brand_key: 1 }, { unique: true });

export default mongoose.model('BrandPermission', brandPermissionSchema);
