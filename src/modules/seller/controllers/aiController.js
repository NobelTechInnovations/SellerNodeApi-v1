import { writeProductCopy, suggestCategory, copyAvailable } from '../../../services/ai/productCopy.js';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';

// "Write with AI" on the add and edit product pages.

/** GET /v1/seller/product/ai → { available } */
export const aiStatus = async (req, res) => {
    try {
        return sendSuccess(res, 'AI status', { available: await copyAvailable() });
    } catch (err) {
        console.error('aiStatus:', err);
        return sendSuccess(res, 'AI status', { available: false });
    }
};

/** POST /v1/seller/product/ai/write { title, description, html_description, brand, category_id, attributes } */
export const aiWrite = async (req, res) => {
    try {
        const sellerId = req.user?._id;
        if (!sellerId) return sendError(res, 'Unauthorized', null, 401);
        const suggestion = await writeProductCopy(sellerId, req.body || {});
        return sendSuccess(res, 'Suggestions ready', { suggestion });
    } catch (err) {
        if (err.status && err.status < 600) return sendError(res, err.message, null, err.status);
        console.error('aiWrite:', err);
        return sendError(res, 'The AI couldn’t write that just now. Try again in a moment.', null, 502);
    }
};

/** POST /v1/seller/product/ai/category { title, description, images } → { category, others, photos_used } */
export const aiCategory = async (req, res) => {
    try {
        const sellerId = req.user?._id;
        if (!sellerId) return sendError(res, 'Unauthorized', null, 401);
        const result = await suggestCategory(sellerId, req.body || {});
        return sendSuccess(res, result.category ? 'Category found' : 'No category fits', result);
    } catch (err) {
        if (err.status && err.status < 600) return sendError(res, err.message, null, err.status);
        console.error('aiCategory:', err);
        return sendError(res, 'The AI couldn’t choose a category just now. Choose it yourself or try again.', null, 502);
    }
};
