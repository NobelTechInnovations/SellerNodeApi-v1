import express from 'express';
import adminAuth, { requireAdminRole } from '../../../middleware/adminAuth.js';
import {
    listCards, listCategories, createCard, updateCard, cardShops, postOnboard, getShop, putShopOpen, postShopItems, patchShopItem, deleteShopItem,
} from '../controllers/sharedCatalogController.js';

const STAFF = ['super_admin', 'admin', 'manager'];

/** /v1/admin/shared-catalog: one card per generic item. */
export const sharedCatalogRoutes = express.Router();
sharedCatalogRoutes.use(adminAuth);
sharedCatalogRoutes.get('/', listCards);
sharedCatalogRoutes.get('/categories', listCategories);
sharedCatalogRoutes.post('/', requireAdminRole(...STAFF), createCard);
sharedCatalogRoutes.patch('/:productId', requireAdminRole(...STAFF), updateCard);
sharedCatalogRoutes.get('/:productId/shops', cardShops);

/** /v1/admin/shops: onboard small shops and keep their items (assisted). Support staff can help with stock. */
export const shopRoutes = express.Router();
shopRoutes.use(adminAuth);
shopRoutes.post('/onboard', requireAdminRole(...STAFF), postOnboard);
shopRoutes.get('/:sellerId', getShop);
shopRoutes.put('/:sellerId/open', putShopOpen);
shopRoutes.post('/:sellerId/items', postShopItems);
shopRoutes.patch('/:sellerId/items/:productId', patchShopItem);
shopRoutes.delete('/:sellerId/items/:productId', requireAdminRole(...STAFF), deleteShopItem);
