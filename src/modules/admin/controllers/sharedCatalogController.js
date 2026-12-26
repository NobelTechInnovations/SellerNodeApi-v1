import mongoose from 'mongoose';
import {
    ShopError, sharedCards, shopCategories, createSharedCard, updateSharedCard, addOffers, updateOffer, removeOffer, shopItems,
} from '../../../services/shops/sharedCatalog.js';
import { answering } from '../../../services/shops/shopError.js';
import { onboardShop } from '../../../services/shops/shopOnboarding.js';
import { shopStatus, setShopOpen } from '../../../services/shops/shopReliability.js';
import ShopOffer from '../../../models/shops/shopOffer.js';
import SellerBusinessDetails from '../../../models/users/sellerBusinessDetails.js';

/*
 * Staff side of small shops:
 *   /v1/admin/shared-catalog  one card per generic item (Parle-G 70 g)
 *   /v1/admin/shops           onboard a shop, add items for it, keep its stock (assisted)
 */
const handle = (fn, ok) => answering('shared-catalog', fn, ok);
const sellerParam = (req) => {
    if (!mongoose.isValidObjectId(req.params.sellerId)) throw new ShopError('Shop not found', 404);
    return new mongoose.Types.ObjectId(req.params.sellerId);
};

// GET /shared-catalog?q=&status=published|draft|in-review|archived|all&category_id=&photo=none&mrp=none|odd&starter=1&sort=title&page=
export const listCards = handle((req) => sharedCards({
    q: req.query.q, barcode: req.query.barcode, status: req.query.status || 'all', categoryId: req.query.category_id,
    photo: req.query.photo, mrp: req.query.mrp, starter: req.query.starter, sort: req.query.sort, page: req.query.page, limit: req.query.limit,
}));
// GET /shared-catalog/categories → the sections with live items, how many, and how many of them are everyday items
export const listCategories = handle(() => shopCategories());
// POST /shared-catalog { title, brand | no_brand, pack_size, loose?, mrp?, mrp_source?, barcode, category_id, image_url, description, weight_g, starter?, status? }
export const createCard = handle((req) => createSharedCard(req.body || {}, { status: req.body?.status === 'draft' ? 'draft' : 'published' }), 201);
// PATCH /shared-catalog/:productId
export const updateCard = handle((req) => updateSharedCard(req.params.productId, req.body || {}));
// GET /shared-catalog/:productId/shops → which shops sell it, at what price and stock
export const cardShops = handle(async (req) => {
    const offers = await ShopOffer.find({ product_id: req.params.productId }).sort({ price: 1 }).limit(500).lean();
    const names = new Map((await SellerBusinessDetails.find({ seller_id: { $in: offers.map((o) => o.seller_id) } }, { seller_id: 1, business_name: 1, pincode: 1 }).lean())
        .map((b) => [String(b.seller_id), b]));
    return offers.map((o) => ({
        seller_id: String(o.seller_id), shop: names.get(String(o.seller_id))?.business_name || null, pincode: names.get(String(o.seller_id))?.pincode || null,
        price: o.price, mrp: o.mrp, mrp_odd: Boolean(o.mrp_odd), stock: o.stock, active: o.active, confirmed_at: o.confirmed_at,
    }));
});

// POST /shops/onboard { owner_name, phone, shop_name, address, pincode, lat, lng, radius_km, id_type?, id_number?, product_ids?, starter_categories? }
export const postOnboard = handle((req) => onboardShop(req.body || {}, req.admin), 201);
// GET /shops/:sellerId → status and items
export const getShop = handle(async (req) => {
    const id = sellerParam(req);
    const [status, items, business] = await Promise.all([
        shopStatus(id), shopItems(id, { filter: req.query.filter, q: req.query.q }),
        SellerBusinessDetails.findOne({ seller_id: id }, { business_name: 1, business_address: 1, pincode: 1, support_phone: 1 }).lean(),
    ]);
    return { seller_id: String(id), business, status, ...items };
});
// PUT /shops/:sellerId/open { open }
export const putShopOpen = handle(async (req) => {
    const id = sellerParam(req);
    const r = await setShopOpen(id, req.body?.open === true || req.body?.open === 'true');
    if (!r.ok) throw new ShopError(r.error, 409);
    return shopStatus(id);
});
// POST /shops/:sellerId/items { items: [{ product_id, price?, stock? }] | product_ids: [] }
export const postShopItems = handle((req) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : (req.body?.product_ids || []).map((p) => ({ product_id: String(p), stock: 0 }));
    return addOffers(sellerParam(req), items, { by: 'admin' });
});
// PATCH /shops/:sellerId/items/:productId { price?, mrp?, stock?, add?, active?, mrp_ok? (the MRP is right, though far from the other shops’) }
export const patchShopItem = handle((req) => updateOffer(sellerParam(req), req.params.productId, req.body || {}, { by: 'admin' }));
// DELETE /shops/:sellerId/items/:productId
export const deleteShopItem = handle((req) => removeOffer(sellerParam(req), req.params.productId));
