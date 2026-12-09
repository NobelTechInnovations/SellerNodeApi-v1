import express from 'express';
import { getDashboardStats, getDashboardDetails, getPerformance, getSalesReport, getReturnsReport } from '../controllers/dashboardController.js';
import auth from '../../../middleware/auth.js';

const router = express.Router();

// Apply auth middleware to all routes
router.use(auth);

// Get dashboard statistics
router.get('/', getDashboardStats);

// Last 30 days: orders, delivered, return and cancellation rates (profile page)
router.get('/performance', getPerformance);

// Get detailed dashboard statistics
router.get('/details', getDashboardDetails);

// Get sales report in Excel format
router.get('/sales-report', getSalesReport);

// Get returns report in Excel format
router.get('/returns-report', getReturnsReport);

export default router;
