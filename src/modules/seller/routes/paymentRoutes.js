import express from 'express';
import {
  getPaymentSummary,
  getPaymentDetails,
  getSinglePaymentDetails,
  calculateSellerPayments,
  processSellerPayment,
  generateInitialPaymentHistory
} from '../controllers/paymentController.js';
import auth from '../../../middleware/auth.js';
import adminAuth, { requireAdminRole } from '../../../middleware/adminAuth.js';
import { MONEY_ADMIN_ROLES } from '@oykloom/events';

const moneyStaff = [adminAuth, requireAdminRole(...MONEY_ADMIN_ROLES)];

const router = express.Router();

// Oykloom's payout operations: admins only. They are registered before the
// seller auth below so an admin token never reaches it. (These used to sit
// behind seller auth, which let any seller mark any payout as paid.)
router.post('/calculate/:sellerId', moneyStaff, calculateSellerPayments);
router.post('/generate-history/:sellerId', moneyStaff, generateInitialPaymentHistory);
router.post('/process', moneyStaff, processSellerPayment);

// The seller's own payouts
router.use(auth);

// Paid to date, outstanding, next/last payout, deductions and the chart (?period=daily|weekly|monthly)
router.get('/summary', getPaymentSummary);

// Payout list with totals (?status=due|paid&page&limit)
router.get('/details', getPaymentDetails);

// One payout with its order lines
router.get('/details/:paymentId', getSinglePaymentDetails);

export default router;
