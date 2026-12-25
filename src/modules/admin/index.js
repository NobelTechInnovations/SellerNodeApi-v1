// Admin module — mounted at /v1/admin
// Used by: admin-panel (its own domain). Auth: adminAuth (staff roles, see ADMIN_ROLES).
import express from 'express';
import attributeRoutes from './routes/attributeRoutes.js';
import attributeOptionRoutes from './routes/attributeOptionRoutes.js';
import authRoutes from './routes/authRoutes.js';
import categoryRoutes from './routes/categoryRoutes.js';
import orderRoutes from './routes/orderRoutes.js';
import sellerRoutes from './routes/sellerRoutes.js';
import analyticsRoutes from './routes/analyticsRoutes.js';
import mobileRoutes from './routes/mobileRoutes.js';
import staffRoutes from './routes/staffRoutes.js';
import buyerRoutes from './routes/buyerRoutes.js';
import settingsRoutes from './routes/settingsRoutes.js';
import complaintRoutes from './routes/complaintRoutes.js';
import supportChatRoutes from './routes/supportChatRoutes.js';
import refundRoutes from './routes/refundRoutes.js';
import returnRoutes from './routes/returnRoutes.js';
import payoutRoutes from './routes/payoutRoutes.js';
import reviewRoutes from './routes/reviewRoutes.js';
import { sharedCatalogRoutes, shopRoutes } from './routes/sharedCatalogRoutes.js';
import { brandRoutes, brandPermissionRoutes } from './routes/brandRoutes.js';
import adminAuth from '../../middleware/adminAuth.js';
import { getOverview } from './controllers/overviewController.js';
import { notices } from '../../services/shopNotices.js';
import { sendSuccess, sendError } from '../../utils/responseHandler.js';
import { getMoneySummary, getMoneyBySeller } from './controllers/controlController.js';
import { requireAdminRole } from '../../middleware/adminAuth.js';
import { productRoutes, customerRoutes } from './routes/catalogRoutes.js';

const router = express.Router();

router.use('/attribute', attributeRoutes);
router.use('/attribute-option', attributeOptionRoutes);
router.use('/auth', authRoutes);
router.use('/category', categoryRoutes);
router.use('/order', orderRoutes);
router.use('/seller', sellerRoutes);
router.use('/analytics', analyticsRoutes);
router.use('/mobile', mobileRoutes);
router.use('/products', productRoutes);
router.use('/customers', customerRoutes);
router.use('/staff', staffRoutes);
router.use('/buyers', buyerRoutes);
router.use('/settings', settingsRoutes);
router.use('/complaints', complaintRoutes);
router.use('/support-chats', supportChatRoutes);
router.use('/payouts', payoutRoutes);
router.use('/refunds', refundRoutes);
router.use('/returns', returnRoutes);
router.use('/reviews', reviewRoutes);
router.use('/shared-catalog', sharedCatalogRoutes);
router.use('/shops', shopRoutes);
router.use('/brands', brandRoutes);
router.use('/brand-permissions', brandPermissionRoutes);
router.get('/overview', adminAuth, getOverview);
// Admin ▸ Notifications: how many messages went to shops by themselves.
router.get('/auto-messages', adminAuth, async (req, res) => {
    try { return sendSuccess(res, 'OK', await notices.stats({ days: Math.min(120, Math.max(1, Number(req.query.days) || 30)) })); } catch (err) { return sendError(res, 'Could not load it. Try again.', err.message, 500); }
});
// Admin ▸ Money (owners, admins and managers; support staff do not see money).
const moneyStaff = requireAdminRole('super_admin', 'admin', 'manager');
router.get('/reports/money', adminAuth, moneyStaff, getMoneySummary);
router.get('/reports/money/sellers', adminAuth, moneyStaff, getMoneyBySeller);

export default router;
