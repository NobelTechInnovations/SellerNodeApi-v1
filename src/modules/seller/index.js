// Seller module — mounted at /v1/seller
// Used by: seller-panel (/store-manage/*, /onboarding/*). Auth: seller JWT (src/middleware/auth.js).
import express from 'express';
import productRoutes from './routes/productRoutes.js';
import userRoutes from './routes/userRoutes.js';
import orderRoutes from './routes/orderRoutes.js';
import categoryRoutes from './routes/categoryRoutes.js';
import paymentRoutes from './routes/paymentRoutes.js';
import returnRoutes from './routes/returnRoutes.js';
import dashboardRoutes from './routes/dashboardRoutes.js';
import supportRoutes from './routes/supportRoutes.js';
import accountRoutes from './routes/accountRoutes.js';
import analyticsRoutes from './routes/analyticsRoutes.js';
import bidRoutes from './routes/bidRoutes.js';
import adsRoutes from './routes/adsRoutes.js';
import feeRoutes from './routes/feeRoutes.js';
import partnerRoutes from './routes/partnerRoutes.js';
import mediaRoutes from './routes/mediaRoutes.js';
import shopRoutes from './routes/shopRoutes.js';
import brandRoutes from './routes/brandRoutes.js';
import reviewRoutes from './routes/reviewRoutes.js';
import complaintRoutes from './routes/complaintRoutes.js';

const router = express.Router();

router.use('/product', productRoutes);
router.use('/user', userRoutes);
router.use('/order', orderRoutes);
router.use('/category', categoryRoutes);
router.use('/payment', paymentRoutes);
router.use('/return', returnRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/support', supportRoutes);
router.use('/accounts', accountRoutes);
router.use('/analytics', analyticsRoutes);
// Old keyword bids: no longer used by the buyer search (they were never charged).
// Kept so old panel builds don't break; sponsored listings live under /ads.
router.use('/bids', bidRoutes);
router.use('/ads', adsRoutes);
router.use('/fees', feeRoutes);
router.use('/partner', partnerRoutes); // connect partner apps (Oyklane)
router.use('/shop', shopRoutes); // small shops: shared generic items, quantities, open/closed
router.use('/brands', brandRoutes); // the brand field of a listing: known brands, and is a paper needed
router.use('/media', mediaRoutes); // photo and document uploads (the server stores them; no keys in the browser)
router.use('/complaints', complaintRoutes); // buyer complaints about the seller's orders: the only seller–buyer chat
router.use('/reviews', reviewRoutes); // reviews of the seller's deliveries; review and reconsider requests (Oykloom emails the buyer)

export default router;
