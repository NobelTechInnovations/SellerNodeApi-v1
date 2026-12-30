import express from 'express';
import { must } from '@oykloom/events/permissions';
import {
  getPaymentSummary,
  getPaymentDetails,
  getSinglePaymentDetails,
  getQuickSales,
  calculateSellerPayments,
  processSellerPayment,
  generateInitialPaymentHistory
} from '../controllers/paymentController.js';
import auth from '../../../middleware/auth.js';
import adminAuth from '../../../middleware/adminAuth.js';

const moneyStaff = [adminAuth, must('money.move')];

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

// Quick Orders the shop packed: money on its way, and each sale
router.get('/quick', getQuickSales);

export default router;
