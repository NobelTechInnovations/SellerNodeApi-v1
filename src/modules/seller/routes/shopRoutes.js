import express from 'express';
import auth from '../../../middleware/auth.js';
import {
    getStatus, putOpen, getCategories, getDepartments, getCatalog, getItems, postItem, postItems, patchItem, deleteItem, postConfirm, postSuggest,
} from '../controllers/shopController.js';

// My shop: shared generic items, quantities, open/closed. /v1/seller/shop
const router = express.Router();
router.use(auth);
router.get('/status', getStatus);
router.put('/open', putOpen);
router.get('/categories', getCategories);
router.get('/departments', getDepartments);
router.get('/catalog', getCatalog);
router.post('/suggest', postSuggest);
router.get('/items', getItems);
router.post('/items', postItem);
router.post('/items/bulk', postItems);
router.post('/items/confirm', postConfirm);
router.patch('/items/:productId', patchItem);
router.delete('/items/:productId', deleteItem);

export default router;
