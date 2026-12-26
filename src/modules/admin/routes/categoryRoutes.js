import express from 'express';
import { must } from '@oykloom/events/permissions';
import { validate } from '../../../middleware/validate.js';
import adminAuth from '../../../middleware/adminAuth.js';
import { upload, handleUploadError } from '../../../middleware/upload.js';
import { createCategory, updateCategory, getCategory, deleteCategory } from '../../../validators/products/category.js';
import * as categoryController from '../controllers/categoryController.js';
import * as attributeController from '../controllers/attributeController.js';
const router = express.Router();

//Category Routes
router.post('/add', 
    adminAuth, must('work'),
    (req, res, next) => {
        req.uploadType = 'category';
        next();
    },
    upload.fields([
        { name: 'thumb', maxCount: 1 },
        { name: 'gallery_images', maxCount: 5 }
    ]),
    handleUploadError,
    createCategory, 
    validate, 
    categoryController.createCategory
);


router.get('/list', adminAuth, categoryController.getCategories);
router.get('/:category_id', adminAuth, getCategory, validate, categoryController.getCategory);
router.get('/:parent_id/subcategories', adminAuth, categoryController.getSubCategories);
router.post('/:category_id/update', 
    adminAuth, must('work'),
    (req, res, next) => {
        req.uploadType = 'category';
        next();
    },
    upload.fields([
        { name: 'thumb', maxCount: 1 },
        { name: 'gallery_images', maxCount: 5 }
    ]),
    handleUploadError,
    updateCategory, 
    validate, 
    categoryController.updateCategory
);
router.delete('/:category_id/delete', adminAuth, must('work'), deleteCategory, validate, categoryController.deleteCategory);
router.post('/:category_id/map-attributes', adminAuth, must('work'), categoryController.mapAttributes);
router.get('/:category_id/attributes', adminAuth, categoryController.getMappedAttributes);



export default router;
