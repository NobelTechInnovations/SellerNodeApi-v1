import Product from '../../../models/products/product.js';
import ProductSellerSKU from '../../../models/products/productSellerSku.js';
import Titles from '../../../models/products/productDescription.js';
import { sendError, sendSuccess } from '../../../utils/responseHandler.js';
import { prepareStory, STORY_CLASSES, STORY_LIMITS } from '../../../services/catalog/productStory.js';

/*
 * The Product story editor (seller panel ▸ Listings ▸ a product ▸ Product story).
 * GET reads it, POST …/preview cleans it without saving (the preview shows
 * exactly what buyers will see), PUT cleans, checks and saves it. Editing
 * the story doesn't take a live product off sale: it is cleaned and checked
 * here, and the shop's copy picks it up with the next catalog sync.
 */

async function ownProduct(req, res) {
    const sellerId = req.user?._id;
    if (!sellerId) {
        sendError(res, 'Unauthorized', null, 401);
        return null;
    }
    const productId = String(req.params.product_id || '').slice(0, 100);
    const link = await ProductSellerSKU.findOne({ seller_id: sellerId, product_id: productId }, { _id: 1 }).lean();
    // Shared items (one Oykloom card, many shops) are edited only by staff.
    const product = link ? await Product.findOne({ product_id: productId, deleted_at: null, catalog: { $ne: 'shared' } }, { product_id: 1, status: 1 }).lean() : null;
    if (!product) {
        sendError(res, 'Product not found', null, 404);
        return null;
    }
    return product;
}

const rules = { max_chars: STORY_LIMITS.maxChars, max_text_chars: STORY_LIMITS.maxTextChars, max_images: STORY_LIMITS.maxImages, classes: STORY_CLASSES };

/** GET /v1/seller/product/:product_id/story */
export const getStory = async (req, res) => {
    try {
        const product = await ownProduct(req, res);
        if (!product) return undefined;
        const d = await Titles.findOne({ product_id: product.product_id, language: 'en' }, { title: 1, story_html: 1, story_updated_at: 1 }).lean();
        return sendSuccess(res, 'Product story', {
            product_id: product.product_id,
            title: d?.title || '',
            html: d?.story_html || '',
            updated_at: d?.story_updated_at || null,
            rules,
        });
    } catch (err) {
        console.error('getStory:', err);
        return sendError(res, 'Could not open the story', err.message, 500);
    }
};

/** POST /v1/seller/product/:product_id/story/preview { html } → the cleaned HTML, not saved. */
export const previewStory = async (req, res) => {
    try {
        const product = await ownProduct(req, res);
        if (!product) return undefined;
        const out = prepareStory(req.body?.html);
        if (!out.ok) return sendError(res, out.message, null, 400);
        return sendSuccess(res, 'Preview', { html: out.html, removed: out.removed, images: out.images, text_chars: out.text_chars });
    } catch (err) {
        console.error('previewStory:', err);
        return sendError(res, 'Could not preview the story', err.message, 500);
    }
};

/** PUT /v1/seller/product/:product_id/story { html } → cleaned, checked and saved; '' deletes it. */
export const saveStory = async (req, res) => {
    try {
        const product = await ownProduct(req, res);
        if (!product) return undefined;
        const out = prepareStory(req.body?.html);
        if (!out.ok) return sendError(res, out.message, null, 400);
        const empty = !out.html || (out.text_chars === 0 && out.images === 0);
        const html = empty ? '' : out.html;
        const at = new Date();
        const saved = await Titles.findOneAndUpdate(
            { product_id: product.product_id, language: 'en' },
            { $set: { story_html: html, story_updated_at: empty ? null : at } },
            { new: true, projection: { story_html: 1, story_updated_at: 1 } },
        ).lean();
        if (!saved) return sendError(res, 'Save the product’s title first', null, 409);
        return sendSuccess(res, empty ? 'Product story removed' : 'Product story saved. Buyers see it within a few minutes.', {
            html: saved.story_html || '',
            updated_at: saved.story_updated_at || null,
            removed: out.removed,
            images: out.images,
            text_chars: out.text_chars,
        });
    } catch (err) {
        console.error('saveStory:', err);
        return sendError(res, 'Could not save the story', err.message, 500);
    }
};
