import express from 'express';
import auth from '../../../middleware/auth.js';
import {
    getAdsOverview, getCampaign, createCampaign, updateCampaign, setCampaignStatus, suggestCpc,
} from '../controllers/adsController.js';

// Sponsored listings (seller panel → Advertising). Mounted at /v1/seller/ads.
const router = express.Router();

router.use(auth);

router.get('/overview', getAdsOverview);              // ?days=7|30|90
router.get('/suggest-cpc', suggestCpc);              // ?product_ids=a,b
router.post('/campaigns', createCampaign);
router.get('/campaigns/:id', getCampaign);           // ?days=7|30|90
router.patch('/campaigns/:id', updateCampaign);
router.patch('/campaigns/:id/status', setCampaignStatus); // { status: active | paused | ended }

export default router;
