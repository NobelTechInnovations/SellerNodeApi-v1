import crypto from 'node:crypto';
import { AiError, AI_MODELS, AI_URLS, aiModels, askWith, googleServiceAccount, maskSecret } from '@oykloom/events';
import AiSetting from '../../models/settings/aiSetting.js';
import { seal, open } from '../../modules/partner/tokens.js';

/**
 * Oykloom's language model: what staff chose in the admin panel (Settings ▸ AI). Nothing is read
 * from the server's environment. Three companies, any of their models:
 *
 *   anthropic  Claude
 *   nvidia     the models at NVIDIA
 *   google     Gemini, with an API key or a service account's file
 *
 * Photos may be read by another company than words (photo_provider), with a key of its own; when one of
 * the two is away the other one answers. The keys are stored sealed; they reach the other services only sealed with SETTINGS_SECRET
 * (shareAiKey, for the menu reader and the support chat). The asking itself is the same for every
 * service (@oykloom/events ai.js). Two jobs here use it: the listing check before a product goes
 * live (services/catalog/listingReview.js) and "Write with AI" in the seller panel
 * (services/ai/productCopy.js).
 */

export { AiError };

const GEMINI = [AI_MODELS.google.text, 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
const COMPANIES = Object.freeze({
    anthropic: { label: 'Claude (Anthropic)', known: ['claude-opus-5-6', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-haiku-5-5'] },
    nvidia: {
        label: 'NVIDIA',
        known: [AI_MODELS.nvidia.text, AI_MODELS.nvidia.photo, 'nvidia/nemotron-3.5-lightning-30b-a3b', 'qwen/qwen4-35b-a3b', 'moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.3-flash', 'google/gemma-3-12b-it'],
        // can look at photos
        eyes: [AI_MODELS.nvidia.photo, 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'google/gemma-3-12b-it'],
    },
    google: { label: 'Google (Gemini)', known: GEMINI, eyes: GEMINI },
});
const CHOOSE = 'Choose Claude (Anthropic), NVIDIA or Google (Gemini).';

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

/** A stored key, or '' when there is none or the server secret changed (staff enter it again). */
function opened(sealed) {
    try {
        return sealed ? open(sealed) : '';
    } catch {
        return '';
    }
}

/** The working setup ({ provider, model, photoModel, key, photos?, review, fill }), or null without a usable key. */
export async function aiSetup() {
    const s = await settingsDoc();
    const other = s?.photo_provider;
    const c = s && aiModels({
        provider: s.provider,
        model: s.model,
        photo_model: other ? '' : s.photo_model,
        key: opened(s.key_sealed),
        photos: other ? { provider: other, model: s.photo_model, key: opened(s.photo_key_sealed) } : null,
    });
    return c && { ...c, review: s.review_enabled !== false, fill: s.fill_enabled !== false };
}

/** A key as staff see it: its last 4 characters, or the project of a service account, to tell it from another one. */
function keyEnd(key) {
    const account = googleServiceAccount(key);
    return account ? `project ${account.project_id}` : maskSecret(key);
}

/** What the admin panel shows. */
export async function aiSettingsView() {
    const s = await settingsDoc();
    const setup = await aiSetup();
    const provider = s?.provider || 'anthropic';
    const photoProvider = s?.photo_provider || '';
    const { text, photo } = AI_MODELS[photoProvider || provider];
    return {
        provider,
        model: s?.model || AI_MODELS[provider].text,
        photo_provider: photoProvider,
        photo_model: s?.photo_model || photo || (photoProvider ? text : ''),
        has_key: Boolean(s?.key_sealed),
        key_works: Boolean(setup), // false when a key is stored but can't be opened any more
        key_end: keyEnd(setup?.key),
        photo_has_key: Boolean(s?.photo_key_sealed),
        photo_key_works: Boolean(setup?.photos),
        photo_key_end: keyEnd(setup?.photos?.key),
        review_enabled: s?.review_enabled !== false,
        fill_enabled: s?.fill_enabled !== false,
        updated_at: s?.updatedAt || null,
        providers: Object.entries(COMPANIES).map(([id, p]) => ({ id, label: p.label, models: p.known, default_model: AI_MODELS[id].text, default_photo_model: AI_MODELS[id].photo })),
    };
}

/** The names of all models a company has today, to choose from; the ones known here when it doesn't say. */
export async function modelNames(provider) {
    const company = COMPANIES[provider];
    if (!company) throw new AiError(400, CHOOSE, 'invalid_provider');
    const setup = await aiSetup();
    const key = [setup, setup?.photos].find((c) => c?.provider === provider)?.key || '';
    if (provider === 'google' || (provider === 'anthropic' && !key)) return company.known; // Google’s own list names many that make pictures or sound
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

const badKey = (message) => new AiError(400, message, 'invalid_key');
/** How each company's keys begin. */
const looksLike = (key) => (key.startsWith('nvapi-') ? 'nvidia' : key.startsWith('sk-ant-') ? 'anthropic' : /^(AIza|AQ\.)/.test(key) ? 'google' : null);
const KEY_OF = { nvidia: 'That is an NVIDIA key. Choose NVIDIA as the provider.', anthropic: 'That is an Anthropic key. Choose Claude (Anthropic) as the provider.', google: 'That is a Google key. Choose Google (Gemini) as the provider.' };

/** A key as staff pasted it → what we keep, or a 400 that says what is wrong. Google's may be a service account's file, also in base64. */
function checkedKey(provider, pasted) {
    const key = String(pasted).trim();
    const file = provider === 'google' && (key.startsWith('{') ? key : key.length > 400 ? Buffer.from(key, 'base64').toString('utf8') : '');
    if (file) {
        const account = googleServiceAccount(file);
        try {
            crypto.createPrivateKey(account.private_key);
        } catch {
            throw badKey('That isn’t a whole service account file from Google Cloud. Paste all of it.');
        }
        return JSON.stringify({ project_id: account.project_id, client_email: account.client_email, private_key: account.private_key });
    }
    if (key.length < 20 || key.length > 400 || /\s/.test(key)) throw badKey('That doesn’t look like an API key. Paste the whole key.');
    const company = looksLike(key);
    if (company && company !== provider) throw badKey(KEY_OF[company]);
    return key;
}

/** What to store for one key: a new one, none (clear), or nothing to change. The saved one must belong to the same company. */
function keyUpdate(field, provider, pasted, clear, old, oldProvider) {
    if (typeof pasted === 'string' && pasted.trim()) return { [field]: seal(checkedKey(provider, pasted)) };
    if (clear) return { [field]: null };
    if (old?.[field] && oldProvider !== provider) throw badKey(`Paste the key for ${COMPANIES[provider].label} too: the saved one belongs to ${COMPANIES[oldProvider].label}.`);
    return {};
}

/**
 * Saves what staff entered. A blank key keeps the stored one; clear_key removes it. photo_provider: another company for
 * photos, which needs photo_key; '' or the same company: the one key does both.
 */
export async function saveAiSettings(input = {}, staffId = null) {
    const provider = String(input.provider || '');
    const old = await AiSetting.findById('ai').lean();
    const eyes = String(input.photo_provider ?? old?.photo_provider ?? '');
    const photoProvider = eyes === provider ? '' : eyes;
    if (!COMPANIES[provider] || (photoProvider && !COMPANIES[photoProvider])) throw new AiError(400, CHOOSE, 'invalid_provider');
    const update = {
        provider,
        photo_provider: photoProvider,
        model: modelName(input.model) || AI_MODELS[provider].text,
        photo_model: modelName(input.photo_model),
        review_enabled: input.review_enabled !== false,
        fill_enabled: input.fill_enabled !== false,
        updated_by: staffId ? String(staffId) : null,
    };
    Object.assign(update, keyUpdate('key_sealed', provider, input.key, input.clear_key === true, old, old?.provider));
    if (!photoProvider) update.photo_key_sealed = null;
    else {
        Object.assign(update, keyUpdate('photo_key_sealed', photoProvider, input.photo_key, false, old, old?.photo_provider));
        if (!update.photo_key_sealed && !old?.photo_key_sealed) throw badKey(`Paste the key for ${COMPANIES[photoProvider].label} too: it reads the photos.`);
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
