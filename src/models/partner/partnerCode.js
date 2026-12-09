import mongoose from 'mongoose';

/** A one-time authorization code (10 minutes), bound to its redirect address and PKCE challenge. */
const partnerCodeSchema = new mongoose.Schema({
    code_hash: { type: String, required: true, unique: true },
    client_id: { type: String, required: true },
    seller_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    redirect_uri: { type: String, required: true },
    code_challenge: { type: String, required: true },
    expires_at: { type: Date, required: true },
    used_at: { type: Date, default: null },
}, { timestamps: true });

partnerCodeSchema.index({ expires_at: 1 }, { expireAfterSeconds: 3600 });

export default mongoose.model('PartnerCode', partnerCodeSchema);
