import express from 'express';
import * as AdminController from '../controllers/authController.js';
import adminAuth from '../../../middleware/adminAuth.js';

const router = express.Router();

router.post('/', AdminController.login);
router.get('/me', adminAuth, AdminController.me);

export default router;
