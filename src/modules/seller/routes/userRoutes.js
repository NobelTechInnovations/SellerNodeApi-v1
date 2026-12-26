import express from 'express';
import { guardedUpload } from '@oykloom/events/guard';
import * as registerValidator from '../validators/userValidator.js';
import { validate } from '../../../middleware/validate.js';
import * as userController from '../controllers/userController.js';
import auth from '../../../middleware/auth.js';
import multer from 'multer';

const router = express.Router();

// Configure multer for memory storage
const upload = guardedUpload(multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB limit
  }
}));

// Sign-up step 1: the signed-in seller's name, email and password. The login (phone + OTP) comes first.
router.post('/register', auth, registerValidator.userRegister, validate, userController.register);
router.post('/login', registerValidator.userLogin, validate, userController.login);
router.post('/request-otp', registerValidator.otpGenrate, validate, userController.otpGenrate);
router.post('/verify-otp', registerValidator.verifyOtp, validate, userController.verifyOtp);
router.get('/google/config', userController.googleConfig);
router.post('/google/start', userController.googleStart);
router.get('/google/callback', userController.googleCallback);
router.post('/google/finish', userController.googleFinish);
router.post('/add-warehouse', auth, registerValidator.sellerWarehouse, validate, userController.sellerWarehouse);
router.post('/add-bank-details', auth, userController.sellerBankDetails);
router.post('/business-data', 
  auth, 
  upload.fields([
    { name: 'gst_certificate', maxCount: 1 },
    { name: 'pan_card', maxCount: 1 },
    { name: 'business_proof', maxCount: 1 }
  ]),
  userController.businessDetails
);

export default router;