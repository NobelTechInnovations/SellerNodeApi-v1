import { createBreaker } from '@oykloom/events';
import AiSetting from '../../models/settings/aiSetting.js';
import { seal, open } from '../../modules/partner/tokens.js';

/**
 * Oykloom's language model, set up the way Oyklane's is (lib/ai.js there):
 *
 *   anthropic  Claude, through the Messages API
 *   nvidia     NVIDIA's hosted models, through their OpenAI-compatible API
 *
 * Staff choose the provider and enter the key in the admin panel (Settings ▸ AI);
 * nothing is read from the server's environment. The key is stored sealed; it reaches the
 * other services only sealed with SETTINGS_SECRET (shareAiKey, for the menu reader and the
 * support chat). Two jobs here use it: the listing check before a product
 * goes live (services/catalog/listingReview.js) and "Write with AI" in the seller
 * panel (services/ai/productCopy.js).
 */

export const PROVIDERS = Object.freeze({
    anthropic: {
        label: 'Claude (Anthropic)',
        url: 'https://api.anthropic.com/v1/messages',
        models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    },
    nvidia: {
        label: 'NVIDIA',
        url: 'https://integrate.api.nvidia.com/v1/chat/completions',
        models: ['nvidia/nemotron-3-ultra-550b-a55b'],
    },
});
const DEFAULT_MODEL = { anthropic: 'claude-opus-5-5', nvidia: 'nvidia/nemotron-3-ultra-550b-a55b' };
// On a safety decline these re-run on a fallback model inside the same call.
const SERVER_FALLBACK = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);

export class AiError extends Error {
    constructor(status, message, code = 'ai_failed') {
        super(message);
        this.status = status;
        this.code = code;
    }
}

let cached = { at: 0, doc: undefined };
const CACHE_MS = 30 * 1000;

async function settingsDoc() {
    if (cached.doc !== undefined && Date.now() - cached.at < CACHE_MS) return cached.doc;
    const doc = await AiSetting.findById('ai').lean();
    cached = { at: Date.now(), doc: doc || null };
    return cached.doc;
}

/** The working setup ({ provider, model, key, review, fill }), or null without a usable key. */
export async function aiSetup() {
    const s = await settingsDoc();
    if (!s?.key_sealed || !PROVIDERS[s.provider]) return null;
    let key;
    try {
        key = open(s.key_sealed);
    } catch {
        return null; // the server secret changed: staff enter the key again
    }
    return {
        provider: s.provider,
        model: s.model || DEFAULT_MODEL[s.provider],
        key,
        review: s.review_enabled !== false,
        fill: s.fill_enabled !== false,
    };
}

/** What the admin panel shows. Never the key. */
export async function aiSettingsView() {
    const s = await settingsDoc();
    const usable = Boolean(await aiSetup());
    return {
        provider: s?.provider || 'anthropic',
        model: s?.model || DEFAULT_MODEL[s?.provider || 'anthropic'],
        has_key: Boolean(s?.key_sealed),
        key_works: usable, // false when a key is stored but can't be opened any more
        review_enabled: s?.review_enabled !== false,
        fill_enabled: s?.fill_enabled !== false,
        updated_at: s?.updatedAt || null,
        providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, models: p.models, default_model: DEFAULT_MODEL[id] })),
    };
}

/** Saves what staff entered. A blank key keeps the stored one; clear_key removes it. */
export async function saveAiSettings(input = {}, staffId = null) {
    const provider = String(input.provider || '');
    if (!PROVIDERS[provider]) throw new AiError(400, 'Choose Claude (Anthropic) or NVIDIA.', 'invalid_provider');
    const model = String(input.model || '').trim() || DEFAULT_MODEL[provider];
    if (provider === 'anthropic' && !PROVIDERS.anthropic.models.includes(model)) {
        throw new AiError(400, `Choose one of: ${PROVIDERS.anthropic.models.join(', ')}.`, 'invalid_model');
    }
    if (provider === 'nvidia' && !/^[A-Za-z0-9._\-/:]{3,120}$/.test(model)) {
        throw new AiError(400, 'Enter the NVIDIA model name, for example nvidia/nemotron-3-ultra-550b-a55b.', 'invalid_model');
    }
    const update = {
        provider,
        model,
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
    }
    await AiSetting.updateOne({ _id: 'ai' }, { $set: update }, { upsert: true });
    cached = { at: 0, doc: undefined };
    return aiSettingsView();
}

async function failure(res) {
    const text = await res.text().catch(() => '');
    let detail = text.slice(0, 300);
    try {
        const j = JSON.parse(text);
        detail = j.error?.message || j.detail || j.message || detail;
    } catch { /* not JSON */ }
    const err = new AiError(502, `AI request failed (${res.status}): ${detail}`, res.status === 401 || res.status === 403 ? 'key_rejected' : 'ai_failed');
    err.upstream = res.status;
    return err;
}

/** The first JSON object in a model's answer (models sometimes wrap it in prose or a ``` fence). */
export function parseJsonObject(text) {
    const s = String(text || '');
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
        return JSON.parse(s.slice(start, end + 1));
    } catch {
        return null;
    }
}

// Photos go before the words (vision); a message without photos stays plain text.
const claudeContent = (prompt, images = []) => (images.length
    ? [...images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.media_type, data: img.data } })), { type: 'text', text: prompt }]
    : prompt);
// system: a string, or text blocks (a stable block can carry cache_control).
const systemText = (system) => (Array.isArray(system) ? system.map((b) => b.text).join('\n\n') : system);

const claude = createBreaker({ name: 'Claude', limitMs: 60_000 });
const nvidia = createBreaker({ name: 'NVIDIA', limitMs: 60_000 });

async function askClaude(ai, { system, prompt, images, schema, effort, maxTokens, timeoutMs }) {
    const fallback = SERVER_FALLBACK.has(ai.model);
    const headers = { 'content-type': 'application/json', 'x-api-key': ai.key, 'anthropic-version': '2026-10-21' };
    if (fallback) headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
    const body = {
        model: ai.model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: 'user', content: claudeContent(prompt, images) }],
        // The answer is held to the schema (structured outputs); effort keeps short jobs quick.
        output_config: { effort, format: { type: 'json_schema', schema } },
    };
    if (fallback) body.fallbacks = 'default';
    const res = await claude.run((signal) => fetch(PROVIDERS.anthropic.url, { method: 'POST', headers, body: JSON.stringify(body), signal }), timeoutMs);
    if (!res.ok) throw await failure(res);
    const msg = await res.json();
    if (msg.stop_reason === 'refusal') throw new AiError(422, 'The AI declined this request.', 'declined');
    if (msg.stop_reason === 'max_tokens') throw new AiError(502, 'The AI answer was cut off.', 'cut_off');
    // Thinking and fallback blocks carry no answer text.
    return (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
}

async function askNvidia(ai, { system, prompt, schema, maxTokens, timeoutMs }) {
    const body = {
        model: ai.model,
        messages: [
            { role: 'system', content: `${systemText(system)}\n\nAnswer with one JSON object only, no other text, matching this JSON Schema:\n${JSON.stringify(schema)}` },
            { role: 'user', content: prompt },
        ],
        max_tokens: Math.min(maxTokens, 4000),
        temperature: 0.3,
        top_p: 0.95,
        stream: false,
        // Answer straight away — no long reasoning trace first.
        chat_template_kwargs: { enable_thinking: false },
    };
    const send = (b) => nvidia.run((signal) => fetch(PROVIDERS.nvidia.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${ai.key}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(b),
        signal,
    }), timeoutMs);
    let res = await send(body);
    // A model that doesn't take the thinking switch: ask again without it.
    if (res.status === 400 || res.status === 422) {
        await res.text().catch(() => '');
        const { chat_template_kwargs, ...plain } = body; // eslint-disable-line no-unused-vars
        res = await send(plain);
    }
    if (!res.ok) throw await failure(res);
    const data = await res.json();
    return String(data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

/**
 * One JSON answer for a short job. `schema` is a JSON Schema (objects with
 * additionalProperties: false and every property required). `images`
 * ([{ media_type, data (base64) }]) reach Claude only; NVIDIA's model reads text.
 */
export async function completeJson({ system, prompt, images = [], schema, effort = 'low', maxTokens = 16000, timeoutMs = 60 * 1000, setup }) {
    const ai = setup || (await aiSetup());
    if (!ai) throw new AiError(503, 'AI isn’t set up on Oykloom yet.', 'not_configured');
    const args = { system, prompt, images, schema, effort, maxTokens, timeoutMs };
    let text;
    try {
        text = ai.provider === 'anthropic' ? await askClaude(ai, args) : await askNvidia(ai, args);
    } catch (err) {
        if (err instanceof AiError) throw err;
        throw new AiError(502, err.name === 'TimeoutError' ? 'The AI took too long to answer.' : `AI request failed: ${err.message}`, 'ai_failed');
    }
    const json = parseJsonObject(text);
    if (!json) throw new AiError(502, 'The AI answer could not be read.', 'unreadable');
    return json;
}
