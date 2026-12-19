import { aiSettingsView, saveAiSettings, aiSetup, completeJson } from '../../../services/ai/ai.js';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';
import { shareAiKey } from '../../../services/settings/platformSettings.js';

// Settings ▸ AI in the admin panel: the provider and key behind the automatic
// listing check and "Write with AI". The key is write-only: it is never returned.

/** GET /v1/admin/settings/ai */
export const getAiSettings = async (req, res) => {
    try {
        return sendSuccess(res, 'AI settings', { settings: await aiSettingsView() });
    } catch (err) {
        console.error('getAiSettings:', err);
        return sendError(res, 'Could not load the AI settings', null, 500);
    }
};

/** PUT /v1/admin/settings/ai { provider, model, key?, clear_key?, review_enabled, fill_enabled } */
export const putAiSettings = async (req, res) => {
    try {
        const settings = await saveAiSettings(req.body || {}, req.admin?._id);
        await shareAiKey(await aiSetup()).catch((err) => console.warn('AI key not shared:', err.message));
        return sendSuccess(res, 'AI settings saved', { settings });
    } catch (err) {
        if (err.status === 400) return sendError(res, err.message, null, 400);
        console.error('putAiSettings:', err);
        return sendError(res, 'Could not save the AI settings', null, 500);
    }
};

/** POST /v1/admin/settings/ai/test — one tiny request with the saved key. */
export const testAiSettings = async (req, res) => {
    try {
        const setup = await aiSetup();
        if (!setup) return sendError(res, 'Save a key first.', null, 400);
        const started = Date.now();
        const json = await completeJson({
            system: 'You answer with JSON only.',
            prompt: 'Answer with {"ok": true}.',
            schema: { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } },
            effort: 'low',
            maxTokens: 2000,
            timeoutMs: 45 * 1000,
            setup,
        });
        if (json.ok !== true) return sendError(res, 'The AI answered, but not as expected. Try another model.', null, 502);
        return sendSuccess(res, 'The AI key works', { provider: setup.provider, model: setup.model, ms: Date.now() - started });
    } catch (err) {
        const message = err.code === 'key_rejected' ? 'The provider did not accept this key.' : err.message;
        return sendError(res, message, null, err.status && err.status < 600 ? err.status : 502);
    }
};
