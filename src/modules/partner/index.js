// Partner API — mounted at /v1/partner (gateway → seller-service).
// Used by: Oyklane (the seller's own store system). Auth: per-seller OAuth access token (oauth.js).
// Contract: docs/PARTNER_API.md.
import express from 'express';
import { partnerAuth, revoke, sellerInfo, sendPartnerError, token } from './oauth.js';
import { archiveProduct, categoryTree, listProducts, setStock, upsertBatch, upsertProduct } from './products.js';
import { listOrders } from './orders.js';

const router = express.Router();
const wrap = (fn) => async (req, res) => {
    try {
        res.json(await fn(req));
    } catch (err) {
        sendPartnerError(res, err);
    }
};

router.use(express.urlencoded({ extended: false }));

router.post('/oauth/token', wrap((req) => token(req.body || {})));
router.get('/categories', wrap(() => categoryTree()));

router.use('/seller', partnerAuth);
router.get('/seller', wrap(async (req) => ({ seller: await sellerInfo(req.sellerId) })));
router.delete('/seller/link', wrap(async (req) => {
    await revoke(req.link, 'partner');
    return { ok: true };
}));
router.get('/seller/products', wrap((req) => listProducts(req.link, req.query)));
router.post('/seller/products/batch', wrap((req) => upsertBatch(req.link, req.body || {})));
router.put('/seller/products/:externalId', wrap((req) => upsertProduct(req.link, req.params.externalId, req.body || {})));
router.delete('/seller/products/:externalId', wrap((req) => archiveProduct(req.link, req.params.externalId)));
router.post('/seller/inventory', wrap((req) => setStock(req.link, req.body || {})));
router.get('/seller/orders', wrap((req) => listOrders(req.link, req.query)));

router.use((req, res) => res.status(404).json({ error: { code: 'not_found', message: 'No such partner endpoint.' } }));

export default router;
