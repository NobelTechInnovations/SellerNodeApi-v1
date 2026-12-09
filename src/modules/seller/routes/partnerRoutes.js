// /v1/seller/partner — the seller's side of partner apps: the connect (consent) page and connected apps.
import express from 'express';
import auth from '../../../middleware/auth.js';
import PartnerLink from '../../../models/partner/partnerLink.js';
import { authorize, describeClient, isObjectId, revoke, sendPartnerError } from '../../partner/oauth.js';
import { clients } from '../../partner/clients.js';

const router = express.Router();
router.use(auth);

const wrap = (fn) => async (req, res) => {
    try {
        res.json({ success: true, data: await fn(req) });
    } catch (err) {
        sendPartnerError(res, err);
    }
};

// Who is asking to connect (the consent page shows this, or the error).
router.get('/client', wrap((req) => describeClient(req.query)));

// The seller pressed Allow.
router.post('/authorize', wrap((req) => authorize(req.user._id, req.body || {})));

// Connected apps.
router.get('/links', wrap(async (req) => {
    const links = await PartnerLink.find({ seller_id: req.user._id, revoked_at: null }).lean();
    const known = clients();
    return { links: links.map((l) => ({ id: String(l._id), client_id: l.client_id, name: known[l.client_id]?.name || l.client_id, connected_at: l.updatedAt })) };
}));

router.delete('/links/:id', wrap(async (req) => {
    if (!isObjectId(req.params.id)) return { ok: true };
    const link = await PartnerLink.findOne({ _id: req.params.id, seller_id: req.user._id });
    if (link) await revoke(link, 'seller');
    return { ok: true };
}));

export default router;
