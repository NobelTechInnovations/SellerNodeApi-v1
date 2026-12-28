import { AiError, AI_MODELS, AI_URLS, aiModels, askWith, maskSecret } from '@oykloom/events';
import AiSetting from '../../models/settings/aiSetting.js';
import { seal, open } from '../../modules/partner/tokens.js';

/**
 * Oykloom's language model: what staff chose in the admin panel (Settings ▸ AI). Nothing is read
 * from the server's environment. Two companies, any of their models:
 *
 *   anthropic  Claude
 *   nvidia     the models at NVIDIA
 *
 * The key is stored sealed; it reaches the other services only sealed with SETTINGS_SECRET
 * (shareAiKey, for the menu reader and the support chat). The asking itself is the same for every
 * service (@oykloom/events ai.js). Two jobs here use it: the listing check before a product goes
 * live (services/catalog/listingReview.js) and "Write with AI" in the seller panel
 * (services/ai/productCopy.js).
 */

export { AiError };

const COMPANIES = Object.freeze({
    anthropic: { label: 'Claude (Anthropic)', known: ['claude-opus-5-6', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-haiku-5-5'] },
    nvidia: {
        label: 'NVIDIA',
        known: [AI_MODELS.nvidia.text, AI_MODELS.nvidia.photo, 'nvidia/nemotron-3.5-lightning-30b-a3b', 'qwen/qwen4-35b-a3b', 'moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.3-flash', 'google/gemma-3-12b-it'],
        // can look at photos
        eyes: [AI_MODELS.nvidia.photo, 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'google/gemma-3-12b-it'],
    },
});

/** What to try when a chosen model can't be used: NVIDIA lets each account use only some of its models, and doesn't say which. */
export const modelsToTry = (provider, job) => COMPANIES[provider]?.[job === 'photos' ? 'eyes' : 'known'] || [];

let cached = { at: 0, doc: undefined };
const CACHE_MS = 30 * 1000;

async function settingsDoc() {
    if (cached.doc !== undefined && Date.now() - cached.at < CACHE_MS) return cached.doc;
    const doc = await AiSetting.findById('ai').lean();
    cached = { at: Date.now(), doc: doc || null };
    return cached.doc;
}

/** The working setup ({ provider, model, photoModel, key, review, fill }), or null without a usable key. */
export async function aiSetup() {
    const s = await settingsDoc();
    if (!s?.key_sealed) return null;
    let key;
    try {
        key = open(s.key_sealed);
    } catch {
        return null; // the server secret changed: staff enter the key again
    }
    const c = aiModels({ provider: s.provider, model: s.model, photo_model: s.photo_model, key });
    return c && { ...c, review: s.review_enabled !== false, fill: s.fill_enabled !== false };
}

/** What the admin panel shows. Of the key only its last 4 characters, to tell it from another one. */
export async function aiSettingsView() {
    const s = await settingsDoc();
    const setup = await aiSetup();
    const provider = s?.provider || 'anthropic';
    return {
        provider,
        model: s?.model || AI_MODELS[provider].text,
        photo_model: s?.photo_model || AI_MODELS[provider].photo,
        has_key: Boolean(s?.key_sealed),
        key_works: Boolean(setup), // false when a key is stored but can't be opened any more
        key_end: maskSecret(setup?.key),
        review_enabled: s?.review_enabled !== false,
        fill_enabled: s?.fill_enabled !== false,
        updated_at: s?.updatedAt || null,
        providers: Object.entries(COMPANIES).map(([id, p]) => ({ id, label: p.label, models: p.known, default_model: AI_MODELS[id].text, default_photo_model: AI_MODELS[id].photo })),
    };
}

/** The names of all models a company has today, to choose from; the ones known here when it doesn't say. */
export async function modelNames(provider) {
    const company = COMPANIES[provider];
    if (!company) throw new AiError(400, 'Choose Claude (Anthropic) or NVIDIA.', 'invalid_provider');
    const setup = await aiSetup();
    const key = setup?.provider === provider ? setup.key : '';
    if (provider === 'anthropic' && !key) return company.known;
    try {
        const url = provider === 'nvidia' ? AI_URLS.nvidia.replace('chat/completions', 'models') : `${AI_URLS.anthropic.replace('messages', 'models')}?limit=200`;
        const headers = provider === 'nvidia' ? {} : { 'x-api-key': key, 'anthropic-version': '2026-10-21' };
        // no breaker: asked only when staff open the AI page, and the names known here stand in
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
        const names = res.ok ? ((await res.json()).data || []).map((m) => m.id).filter((id) => typeof id === 'string') : [];
        return names.length ? [...new Set(names)].sort() : company.known;
    } catch {
        return company.known;
    }
}

/** A model's name as staff typed it: any name counts, empty = the usual one. */
function modelName(value) {
    const name = String(value || '').trim();
    if (name.length > 200 || /\s/.test(name)) throw new AiError(400, 'A model name has no spaces. Copy it from the company’s website.', 'invalid_model');
    return name;
}

/** Saves what staff entered. A blank key keeps the stored one; clear_key removes it. */
export async function saveAiSettings(input = {}, staffId = null) {
    const provider = String(input.provider || '');
    if (!COMPANIES[provider]) throw new AiError(400, 'Choose Claude (Anthropic) or NVIDIA.', 'invalid_provider');
    const update = {
        provider,
        model: modelName(input.model) || AI_MODELS[provider].text,
        photo_model: modelName(input.photo_model),
        review_enabled: input.review_enabled !== false,
        fill_enabled: input.fill_enabled !== false,
        updated_by: staffId ? String(staffId) : null,
    };
    const key = typeof input.key === 'string' ? input.key.trim() : '';
    if (key) {
        if (key.length < 20 || key.length > 400 || /\s/.test(key)) throw new AiError(400, 'That doesn’t look like an API key. Paste the whole key.', 'invalid_key');
        if (provider === 'anthropic' && key.startsWith('nvapi-')) throw new AiError(400, 'That is an NVIDIA key. Choose NVIDIA as the provider.', 'invalid_key');
        if (provider === 'nvidia' && key.startsWith('sk-ant-')) throw new AiError(400, 'That is an Anthropic key. Choose Claude (Anthropic) as the provider.', 'invalid_key');
        update.key_sealed = seal(key);
    } else if (input.clear_key === true) {
        update.key_sealed = null;
    } else {
        const old = await AiSetting.findById('ai').lean();
        if (old?.key_sealed && old.provider !== provider) throw new AiError(400, `Paste the key for ${COMPANIES[provider].label} too: the saved one belongs to ${COMPANIES[old.provider].label}.`, 'invalid_key');
    }
    await AiSetting.updateOne({ _id: 'ai' }, { $set: update }, { upsert: true });
    cached = { at: 0, doc: undefined };
    return aiSettingsView();
}

/**
 * One JSON answer for a short job. `schema` is a JSON Schema (objects with
 * additionalProperties: false and every property required). `images`
 * ([{ media_type, data (base64) }]) go to the model for photos.
 */
export async function completeJson({ effort = 'low', timeoutMs = 60 * 1000, setup, ...question }) {
    const ai = setup || (await aiSetup());
    if (!ai) throw new AiError(503, 'AI isn’t set up on Oykloom yet.', 'not_configured');
    try {
        return await askWith(ai, { ...question, effort, timeoutMs });
    } catch (err) {
        if (err instanceof AiError) throw err;
        throw Object.assign(new AiError(502, err.name === 'TimeoutError' ? 'The AI took too long to answer.' : `AI request failed: ${err.message}`, 'ai_failed'), { away: err.away });
    }
}
