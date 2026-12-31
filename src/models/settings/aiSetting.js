import mongoose from 'mongoose';

/*
 * Oykloom's AI provider, entered by staff in the admin panel (Settings ▸ AI).
 * One document. The key is stored sealed (AES-256-GCM, modules/partner/tokens.js)
 * and is never sent back to any panel, only its last 4 characters.
 */
const aiSettingSchema = new mongoose.Schema({
    _id: { type: String, default: 'ai' },
    provider: { type: String, enum: ['anthropic', 'nvidia', 'google'], default: 'anthropic' },
    model: { type: String, trim: true, default: '' }, // any name the company knows
    photo_model: { type: String, trim: true, default: '' }, // the one that looks at photos; empty = the usual one (@oykloom/events AI_MODELS)
    key_sealed: { type: String, default: null },
    // Another company that reads the photos (photo_model is then one of its models), with its own key; '' = the same company.
    photo_provider: { type: String, enum: ['', 'anthropic', 'nvidia', 'google'], default: '' },
    photo_key_sealed: { type: String, default: null },
    review_enabled: { type: Boolean, default: true }, // AI policy check before a listing goes live
    fill_enabled: { type: Boolean, default: true }, // "Write with AI" in the seller panel
    updated_by: { type: String, default: null },
}, { timestamps: true, collection: 'ai_settings' });

export default mongoose.model('AiSetting', aiSettingSchema);
