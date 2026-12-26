import {
    ShopError, sharedCards, shopCategories, departments, createSharedCard, addOffer, addOffers, updateOffer, removeOffer, confirmOffers, shopItems,
} from '../../../services/shops/sharedCatalog.js';
import { answering } from '../../../services/shops/shopError.js';
import { shopStatus, setShopOpen } from '../../../services/shops/shopReliability.js';

/*
 * "My shop" for small shops: shared generic items (one Oykloom card, many
 * shops). The shop only sets its price (max MRP) and quantity. Phone-first.
 * Mounted at /v1/seller/shop.
 */
const handle = (fn) => answering('shop', fn);
const me = (req) => req.user._id;

// GET /status → open/closed, misses today, accept time
export const getStatus = handle((req) => shopStatus(me(req)));
// PUT /open { open: true|false }
export const putOpen = handle(async (req) => {
    const r = await setShopOpen(me(req), req.body?.open === true || req.body?.open === 'true');
    if (!r.ok) throw new ShopError(r.error, 409);
    return shopStatus(me(req));
});
// GET /categories → what there is to browse, with how many items and how many of them I have
export const getCategories = handle((req) => shopCategories(me(req)));
// GET /departments → where a suggested item can belong when none of those categories fits
export const getDepartments = handle(() => departments());
// GET /catalog?q=&barcode=&category_id=&starter=1&hide_mine=1&sort=title&page= → Oykloom's shared items, with my price if I have it
export const getCatalog = handle((req) => sharedCards({
    q: req.query.q, barcode: req.query.barcode, categoryId: req.query.category_id, starter: req.query.starter, hideMine: req.query.hide_mine === '1',
    sort: req.query.sort, page: req.query.page, limit: req.query.limit, sellerId: me(req),
}));
// GET /items?filter=all|out|low|stale&q=
export const getItems = handle((req) => shopItems(me(req), { filter: req.query.filter, q: req.query.q }));
// POST /items { product_id, price?, stock? }
export const postItem = handle((req) => addOffer(me(req), req.body || {}));
// POST /items/bulk { items: [{ product_id, price?, stock? }] }
export const postItems = handle((req) => addOffers(me(req), req.body?.items));
// PATCH /items/:productId { price?, stock?, add?, active? }
export const patchItem = handle((req) => updateOffer(me(req), req.params.productId, req.body || {}));
// DELETE /items/:productId
export const deleteItem = handle((req) => removeOffer(me(req), req.params.productId));
// POST /items/confirm { product_ids? } → "my quantities are right"
export const postConfirm = handle((req) => confirmOffers(me(req), req.body?.product_ids));
// POST /suggest { title, brand, pack_size, mrp, barcode, category_id, image_url } → waits for staff
export const postSuggest = handle(async (req) => {
    const card = await createSharedCard(req.body || {}, { status: 'in-review', requestedBy: me(req) });
    return { ...card, note: 'Thanks. Oykloom will check it; then it appears in the shared list for you to add.' };
});
