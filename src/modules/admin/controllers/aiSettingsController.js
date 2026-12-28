import { aiSettingsView, saveAiSettings, aiSetup, completeJson, modelNames } from '../../../services/ai/ai.js';
import { trialPhoto } from '../../../services/catalog/mainImage.js';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';
import { shareAiKey } from '../../../services/settings/platformSettings.js';

// Settings ▸ AI in the admin panel: the company, models and key behind everything the AI does on
// Oykloom. The key is write-only: only its last 4 characters are returned.

/** GET /v1/admin/settings/ai */
export const getAiSettings = async (req, res) => {
    try {
        return sendSuccess(res, 'AI settings', { settings: await aiSettingsView() });
    } catch (err) {
        console.error('getAiSettings:', err);
        return sendError(res, 'Could not load the AI settings', null, 500);
    }
};

/** PUT /v1/admin/settings/ai { provider, model, photo_model, key?, clear_key?, review_enabled, fill_enabled } */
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

/** GET /v1/admin/settings/ai/models?provider= : the names to choose from; any other name may be typed too. */
export const getAiModels = async (req, res) => {
    try {
        return sendSuccess(res, 'AI models', { models: await modelNames(String(req.query.provider || '')) });
    } catch (err) {
        return sendError(res, err.message, null, err.status || 500);
    }
};

const one = (type) => ({ type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type } } });

/** POST /v1/admin/settings/ai/test: one small question to the model for words and one to the model for photos. */
export const testAiSettings = async (req, res) => {
    const setup = await aiSetup().catch(() => null);
    if (!setup) return sendError(res, 'Save a key first.', null, 400);
    const ask = async (model, question, right) => {
        const started = Date.now();
        try {
            const { answer } = await completeJson({ system: 'You answer with JSON only.', effort: 'low', maxTokens: 2000, timeoutMs: 45 * 1000, setup, ...question });
            return right(answer) ? { model, ok: true, ms: Date.now() - started } : { model, ok: false, error: 'It answered, but not as expected. Try another model.' };
        } catch (err) {
            return { model, ok: false, error: err.code === 'key_rejected' ? 'The provider did not accept this key.' : err.message };
        }
    };
    const photo = await trialPhoto().catch(() => null);
    const [words, photos] = await Promise.all([
        ask(setup.model, { prompt: 'Answer with {"answer": true}.', schema: one('boolean') }, (a) => a === true),
        photo && ask(setup.photoModel, { prompt: 'Which colour is the big square in the middle of this photo? Answer with {"answer": "<one English word>"}.', images: [photo], schema: one('string') }, (a) => /red/i.test(a)),
    ]);
    return sendSuccess(res, 'AI test', { provider: setup.provider, words, photos });
};
