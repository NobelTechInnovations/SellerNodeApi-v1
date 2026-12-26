import express from 'express';
import { must } from '@oykloom/events/permissions';
import { validate } from '../../../middleware/validate.js';
import adminAuth from '../../../middleware/adminAuth.js';
import { createAttributeOption, updateAttributeOption, getAttributeOption, deleteAttributeOption } from '../../../validators/products/attributeOption.js';
import * as attributeOptionController from '../controllers/attributeOptionController.js';

const router = express.Router();

// Attribute Option Routes
router.post('/create', 
    adminAuth, must('work'),
    createAttributeOption, 
    validate, 
    attributeOptionController.createAttributeOption
);

router.get('/list', 
    adminAuth, 
    attributeOptionController.getAttributeOptions
);

router.get('/:option_id', 
    adminAuth, 
    getAttributeOption, 
    validate, 
    attributeOptionController.getAttributeOption
);

router.put('/:option_id/update', 
    adminAuth, must('work'),
    updateAttributeOption, 
    validate, 
    attributeOptionController.updateAttributeOption
);

router.delete('/:option_id/delete', 
    adminAuth, must('work'), 
    deleteAttributeOption, 
    validate, 
    attributeOptionController.deleteAttributeOption
);

export default router; 