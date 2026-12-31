import 'dotenv/config';
import './src/log.js'; // first: from here on every line is one of ours
import { ensureTtlIndex, behaviorRetentionDays, corsOptions, createLife, staffLog } from '@oykloom/events';
import { refuseOperators } from '@oykloom/events/guard';
import { seeCalls, tryLater } from '@oykloom/events/see';
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import mongoose from 'mongoose';
import errorHandler from './src/middleware/errorHandler.js';
import connectDB from './src/config/db.js';
import { bus } from './src/events/bus.js';
import { startEvents, eventsStatus, stopEvents } from './src/events/index.js';
import { startPayoutScheduler } from './src/services/payouts/payoutService.js';
import { startSlaScheduler } from './src/services/orders/slaScheduler.js';

// seller-service — Oykloom seller + admin backend. Owns the SELLER database
// (catalog source of truth, seller orders, payouts). Buyers are served by
// buyer-service; drivers by delivery-service. They talk through Kafka.
import adminModule from './src/modules/admin/index.js';   // /v1/admin  → admin panel
import sellerModule from './src/modules/seller/index.js'; // /v1/seller → seller panel
import partnerModule from './src/modules/partner/index.js'; // /v1/partner → partner apps (Oyklane)
import { startPartnerWebhooks } from './src/modules/partner/webhooks.js';
import { startListingReview } from './src/services/catalog/listingReview.js';
import { startLetterSizes } from './src/services/catalog/letterSizes.js';
import { startSellerReview } from './src/services/sellers/sellerReview.js';
import { markSmallShops } from './src/services/shops/shopOnboarding.js';
import { startOwnShops } from './src/services/shops/ownShops.js';
import { startSettings } from './src/services/settings/platformSettings.js';
import { startStaffNews } from './src/services/admin/staffNews.js';
import { startAdsJob } from './src/services/ads/adsService.js';

const SERVICE = 'seller-service';
const app = express();

app.use(seeCalls()); // each line and each event carries the number of its call
app.use(cors(corsOptions())); // only Oykloom's own sites (CORS_ORIGINS)

// A partner batch carries up to 50 products (descriptions included): a larger body than other calls.
app.use('/v1/partner/seller/products/batch', express.json({ limit: '4mb' }));
// A Product story (rich content, up to 60,000 characters of HTML in any script) is larger than other forms.
app.use(/^\/v1\/seller\/product\/[^/]+\/story(\/preview)?$/, express.json({ limit: '400kb' }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(refuseOperators);
app.use(staffLog({ service: SERVICE, publish: bus.publish })); // Admin ▸ Staff ▸ What staff did
app.use(cookieParser());

connectDB();
startEvents();
startSettings(); // fees and keys staff saved in the admin panel
startStaffNews(); // the other services know who works here

// Buyer behaviour (userevents) expires after the period the Privacy page states.
const keepBehaviour = () => ensureTtlIndex(mongoose.connection.db, 'userevents', 'created_at', behaviorRetentionDays())
    .catch((err) => console.warn(`[retention] userevents TTL not set: ${err.message}`));
if (mongoose.connection.readyState === 1) keepBehaviour();
else mongoose.connection.once('connected', keepBehaviour);
const timers = [
    startPayoutScheduler(), // seller payouts every day (PAYOUT_SCHEDULE=off to stop)
    startSlaScheduler(), // same-day orders not shipped within 24 hours are cancelled (SLA_SCHEDULE=off to stop)
    startPartnerWebhooks(), // partner apps hear about their orders (PARTNER_WEBHOOKS=off to stop)
    startSellerReview(), // new sellers are checked and approved automatically (SELLER_REVIEW=off to stop)
    startListingReview(), // listings in review are checked automatically (LISTING_REVIEW=off to stop)
    startOwnShops(), // which buyers run a shop: they can't buy from it themselves
    startAdsJob(), // what the auction knows about each ad, and the bids of those that bid by themselves
];
const markShops = () => markSmallShops().then((n) => { if (n) console.log(`[shops] ${n} marked as small shops`); }).catch((err) => console.warn(`[shops] small shops not marked: ${err.message}`));
if (mongoose.connection.readyState === 1) markShops();
else mongoose.connection.once('connected', markShops);
startLetterSizes(); // 3XL and 4XL on size tags that have XL (CATALOG_LETTER_SIZES=off to stop)

app.use('/v1/admin', adminModule);
app.use('/v1/seller', sellerModule);
app.use('/v1/partner', partnerModule);

app.get('/', (req, res) => {
    res.json({ service: SERVICE, docs: 'docs/API_MAP.md' });
});

// Health check for the load balancer / gateway. 200 when the seller DB is
// connected; Kafka problems are reported but don't fail the check, because
// the service keeps working without Kafka (events wait in the outbox).
app.get('/health', async (req, res) => {
    if (life.stopping()) return res.status(503).json({ status: 'stopping', service: SERVICE });
    const db = mongoose.connection.readyState === 1 ? 'up' : 'down';
    res.status(db === 'up' ? 200 : 503).json({
        status: db === 'up' ? 'ok' : 'degraded',
        service: SERVICE,
        db,
        events: await eventsStatus(),
    });
});

app.use(tryLater()); // the database is away or too slow
app.use(errorHandler);

const PORT = process.env.PORT || 5020;
const server = app.listen(PORT, () => {
    console.log(`${SERVICE} running on http://localhost:${PORT}`); // /health · /v1/admin/* (admin panel) · /v1/seller/* (seller panel) · /v1/partner/* (partner apps)
});

// A release or a restart: calls under way get their answer first (packages/events/src/life.js).
const life = createLife({ server, background: timers.map((t) => t.stop), close: [stopEvents, () => mongoose.disconnect()] });
