import mongoose from 'mongoose';
import { getPolicy } from '@oykloom/events';
import ServiceableZone from '../../models/admin/ServiceableZone.js';

/**
 * Missed shared orders (rejected, or not accepted in time) per shop and
 * day (India time). After shopRouting.missesBeforePause misses in a day the
 * shop is closed for same-day orders (its delivery area is switched off)
 * until the shop reopens it. The count lives in `shop_misses`; old days
 * expire after 30 days.
 */
const misses = () => mongoose.connection.db.collection('shop_misses');
export const istDay = (at = new Date()) => new Date(at.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);

let indexed = false;
async function ensureIndexes() {
    if (indexed) return;
    indexed = true;
    await Promise.allSettled([
        misses().createIndex({ seller_id: 1, day: 1 }, { unique: true }),
        misses().createIndex({ at: 1 }, { expireAfterSeconds: 30 * 86400 }),
    ]);
}

/** Counts one miss; closes the shop when it reaches the limit. → { misses, paused } */
export async function recordShopMiss(sellerId, { now = new Date(), policy = getPolicy() } = {}) {
    if (!sellerId || !mongoose.isValidObjectId(String(sellerId))) return { misses: 0, paused: false };
    await ensureIndexes();
    const id = new mongoose.Types.ObjectId(String(sellerId));
    const day = istDay(now);
    const row = await misses().findOneAndUpdate(
        { seller_id: id, day },
        { $inc: { count: 1 }, $set: { at: now } },
        { upsert: true, returnDocument: 'after' },
    );
    const count = (row?.value ?? row)?.count || 1;
    const limit = Number(policy.shopRouting?.missesBeforePause) || 3;
    let paused = false;
    if (count >= limit) {
        const r = await ServiceableZone.updateOne(
            { seller_id: id, is_active: true },
            { $set: { is_active: false, paused: { reason: 'missed_orders', misses: count, at: now }, updated_at: now } },
        );
        paused = r.modifiedCount === 1;
        if (paused) console.log(`[shops] ${sellerId} closed for same-day orders after ${count} missed orders today`);
    }
    return { misses: count, paused };
}

/** What the shop sees: open or closed, why, and today's misses. */
export async function shopStatus(sellerId, { now = new Date(), policy = getPolicy() } = {}) {
    const id = mongoose.isValidObjectId(String(sellerId)) ? new mongoose.Types.ObjectId(String(sellerId)) : null;
    if (!id) return null;
    const [zone, row] = await Promise.all([
        ServiceableZone.findOne({ seller_id: id }, { is_active: 1, status: 1, paused: 1, radius: 1 }).lean(),
        misses().findOne({ seller_id: id, day: istDay(now) }),
    ]);
    return {
        has_area: Boolean(zone),
        open: Boolean(zone?.is_active && zone?.status === 'active'),
        suspended: zone?.status === 'suspended',
        paused: zone?.paused || null,
        misses_today: row?.count || 0,
        misses_before_pause: Number(policy.shopRouting?.missesBeforePause) || 3,
        accept_minutes: Number(policy.shopRouting?.acceptMinutes) || 5,
    };
}

/** The shop opens or closes itself for same-day orders. A suspended area stays suspended. */
export async function setShopOpen(sellerId, open, { now = new Date() } = {}) {
    const id = new mongoose.Types.ObjectId(String(sellerId));
    const zone = await ServiceableZone.findOne({ seller_id: id }, { status: 1 }).lean();
    if (!zone) return { ok: false, error: 'Your shop has no delivery area yet. Oykloom staff set it when they onboard you.' };
    if (zone.status === 'suspended') return { ok: false, error: 'Your delivery area is suspended by Oykloom. Contact support.' };
    await ServiceableZone.updateOne({ seller_id: id }, open
        ? { $set: { is_active: true, updated_at: now }, $unset: { paused: '' } }
        : { $set: { is_active: false, updated_at: now } });
    if (open) await misses().updateOne({ seller_id: id, day: istDay(now) }, { $set: { count: 0, at: now } }).catch(() => {});
    return { ok: true };
}
