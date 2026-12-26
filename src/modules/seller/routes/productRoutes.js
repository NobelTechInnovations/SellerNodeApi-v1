import express from 'express';
import { guardedUpload } from '@oykloom/events/guard';
import { createProduct, updateProduct } from '../../../validators/products/product.js';
import { validate } from '../../../middleware/validate.js';
import auth from '../../../middleware/auth.js';
import * as productController from '../controllers/productController.js';
import * as aiController from '../controllers/aiController.js';
import * as storyController from '../controllers/storyController.js';
import { createCategory, updateCategory, getCategory, deleteCategory } from '../../../validators/products/category.js';
import * as categoryController from '../../admin/controllers/categoryController.js';
import multer from 'multer';

const router = express.Router();

// Configure multer for memory storage
const upload = guardedUpload(multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB limit
  }
}));

// Create product
router.post('/', 
  auth, 
  productController.createProduct
);
// Get all products
router.get('/', auth, productController.getAllProducts);
// Stock per orderable unit (Inventory menu). Must stay above '/:product_id'.
router.get('/inventory', auth, productController.getInventory);
// "Write with AI" (title, description, search text, details). Above '/:product_id' too.
router.get('/ai', auth, aiController.aiStatus);
router.post('/ai/write', auth, aiController.aiWrite);
router.post('/ai/category', auth, aiController.aiCategory);
// The Product story (rich content): read, preview (cleaned, not saved), save.
router.get('/:product_id/story', auth, storyController.getStory);
router.post('/:product_id/story/preview', auth, storyController.previewStory);
router.put('/:product_id/story', auth, storyController.saveStory);
// Get single product
router.get('/:product_id', auth, productController.getProduct);
router.get('/:product_id/details', auth, productController.getProductDetails);
// Update product
router.put('/:product_id', 
  auth, 
  productController.updateProduct
);
router.post('/:product_id/details', auth, productController.updateProductDetails);
router.put('/:product_id/details', auth, productController.updateProductDetails);
// Quick price & stock change from the listings page (the product stays live)
router.patch('/:product_id/inventory', auth, productController.updateInventory);
// Delete product
router.delete('/:product_id', auth, productController.deleteProduct);
// Update product status
router.patch('/:product_id/status', auth, productController.updateProductStatus);

export default router;