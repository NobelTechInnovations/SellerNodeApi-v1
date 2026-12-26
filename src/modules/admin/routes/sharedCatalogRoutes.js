import express from 'express';
import { must } from '@oykloom/events/permissions';
import adminAuth from '../../../middleware/adminAuth.js';
import {
    listCards, listCategories, createCard, updateCard, cardShops, postOnboard, getShop, putShopOpen, postShopItems, patchShopItem, deleteShopItem,
} from '../controllers/sharedCatalogController.js';

/** /v1/admin/shared-catalog: one card per generic item. */
export const sharedCatalogRoutes = express.Router();
sharedCatalogRoutes.use(adminAuth);
sharedCatalogRoutes.get('/', listCards);
sharedCatalogRoutes.get('/categories', listCategories);
sharedCatalogRoutes.post('/', must('work'), createCard);
sharedCatalogRoutes.patch('/:productId', must('work'), updateCard);
sharedCatalogRoutes.get('/:productId/shops', cardShops);

/** /v1/admin/shops: onboard small shops and keep their items (assisted). */
export const shopRoutes = express.Router();
shopRoutes.use(adminAuth);
shopRoutes.post('/onboard', must('work'), postOnboard);
shopRoutes.get('/:sellerId', getShop);
shopRoutes.put('/:sellerId/open', must('work'), putShopOpen);
shopRoutes.post('/:sellerId/items', must('work'), postShopItems);
shopRoutes.patch('/:sellerId/items/:productId', must('work'), patchShopItem);
shopRoutes.delete('/:sellerId/items/:productId', must('work'), deleteShopItem);
