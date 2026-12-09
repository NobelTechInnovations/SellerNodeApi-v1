/**
 * Gives every seller a same-day delivery area (ServiceableZone).
 *
 *   npm run zones:backfill              dry run: prints what it would do
 *   npm run zones:backfill -- --write   applies it
 *
 * A seller without a zone is invisible to location-based shopping: buyers
 * near them never see their products, and every order to them is routed as
 * standard delivery. This script:
 *   - creates a zone (20 km default radius) for each seller that has a store
 *     location but no zone
 *   - puts each zone's status in step with the seller's account
 *     (suspended / rejected sellers drop out of local results)
 *   - lists sellers it cannot fix because no store location is on file
 *     (they set one in the seller panel: Profile → Delivery area)
 *
 * Safe to run more than once. A running seller-service passes the changes to
 * buyer-service through the catalog change feed.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import User from '../src/models/users/user.js';
import SellerBusinessDetails from '../src/models/users/sellerBusinessDetails.js';
import ServiceableZone from '../src/models/admin/ServiceableZone.js';
import {
    syncZoneStatus,
    upsertSellerZone,
    zoneStatusForSeller,
} from '../src/services/serviceableZoneService.js';

const hasRealLocation = (doc) => {
    const c = doc?.location?.coordinates;
    return Array.isArray(c) && c.length === 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]) && (c[0] !== 0 || c[1] !== 0);
};

export async function backfillZones({ write = false, log = console.log } = {}) {
    const [sellers, businesses, zones] = await Promise.all([
        User.find({ deleted_at: null }).select('name email phone status').lean(),
        SellerBusinessDetails.find({}).select('seller_id business_name location').lean(),
        ServiceableZone.find({}).lean(),
    ]);
    const businessBySeller = new Map(businesses.map((b) => [String(b.seller_id), b]));
    const zoneBySeller = new Map(zones.map((z) => [String(z.seller_id), z]));

    const report = { create: [], sync_status: [], no_location: [], zone_without_location: [] };

    for (const seller of sellers) {
        const id = String(seller._id);
        const business = businessBySeller.get(id);
        const zone = zoneBySeller.get(id);
        const label = `${business?.business_name || seller.name || seller.phone || id} (${id})`;

        if (!zone) {
            if (hasRealLocation(business)) report.create.push({ id, label });
            else if (business) report.no_location.push({ id, label }); // onboarding unfinished sellers have no business row: skipped
            continue;
        }
        if (!hasRealLocation(zone)) report.zone_without_location.push({ id, label });
        const wanted = zoneStatusForSeller(seller.status);
        // "inactive" is a deliberate admin choice: leave it alone unless the seller is suspended.
        if (zone.status !== wanted && !(zone.status === 'inactive' && wanted === 'active')) {
            report.sync_status.push({ id, label, from: zone.status, to: wanted, sellerStatus: seller.status });
        }
    }

    log(`${write ? 'WRITE' : 'DRY RUN'}: ${sellers.length} sellers, ${zones.length} zones`);
    log(`  create zone (20 km, from store location): ${report.create.length}`);
    report.create.forEach((s) => log(`    + ${s.label}`));
    log(`  zone status to match the seller account: ${report.sync_status.length}`);
    report.sync_status.forEach((s) => log(`    ~ ${s.label}: ${s.from} -> ${s.to} (seller is ${s.sellerStatus})`));
    log(`  cannot fix, no store location on file: ${report.no_location.length}`);
    report.no_location.forEach((s) => log(`    ! ${s.label}`));
    if (report.zone_without_location.length) {
        log(`  zone exists but has no real location (set it in the admin zone page): ${report.zone_without_location.length}`);
        report.zone_without_location.forEach((s) => log(`    ! ${s.label}`));
    }

    if (write) {
        let created = 0;
        for (const s of report.create) {
            const r = await upsertSellerZone(s.id, {});
            if (r.ok) created += 1;
            else log(`    failed for ${s.label}: ${r.error}`);
        }
        for (const s of report.sync_status) await syncZoneStatus(s.id, s.sellerStatus);
        log(`Done: ${created} zones created, ${report.sync_status.length} statuses updated.`);
    } else if (report.create.length || report.sync_status.length) {
        log('Nothing was changed. Run again with --write to apply.');
    }
    return report;
}

// Runs only when started as a script, so tests can import backfillZones().
if (import.meta.url === `file://${process.argv[1]}`) {
    const uri = process.env.SELLER_DB_URI || process.env.MONGO_URI;
    if (!uri) {
        console.error('SELLER_DB_URI (or MONGO_URI) is not set');
        process.exit(1);
    }
    await mongoose.connect(uri);
    try {
        await backfillZones({ write: process.argv.includes('--write') });
    } finally {
        await mongoose.disconnect();
    }
}
