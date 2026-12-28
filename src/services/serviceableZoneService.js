import mongoose from 'mongoose';
import ServiceableZone from '../models/admin/ServiceableZone.js';
import SellerBusinessDetails from '../models/users/sellerBusinessDetails.js';
import User from '../models/users/user.js';

/**
 * A seller's same-day delivery area: one ServiceableZone per seller, a circle
 * of `radius` metres around the store.
 *
 * buyer-service keeps a copy of these zones (catalog change feed) and uses
 * them to:
 *   - show a buyer only the products they can get same-day at their location
 *   - tag each checkout same_day (inside the circle, local driver) or
 *     standard (outside it, Oykloom global delivery)
 *
 * Every write to a zone goes through upsertSellerZone() so the bounds and
 * the store location stay consistent.
 *
 *   is_active  the on/off switch for taking same-day orders
 *   status     mirrors the seller's account: "suspended" while the seller is
 *              suspended or rejected, so their products drop out of local
 *              results, "active" otherwise
 */

export const ZONE_RADIUS_KM = Object.freeze({ MIN: 20, MAX: 50, DEFAULT: 20 });
const ZONE_STATUSES = ['active', 'inactive', 'suspended'];

export function clampRadiusKm(value) {
  const km = Number(value);
  if (!Number.isFinite(km)) return null;
  return Math.min(Math.max(km, ZONE_RADIUS_KM.MIN), ZONE_RADIUS_KM.MAX);
}

/** A usable GeoJSON [lng, lat] pair, or null. [0, 0] is the schema default, not a place. */
function validLngLat(lng, lat) {
  const x = Number(lng);
  const y = Number(lat);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (x < -180 || x > 180 || y < -90 || y > 90) return null;
  if (x === 0 && y === 0) return null;
  return [x, y];
}

/**
 * Reads a store location from a request body. Accepts
 *   { latitude, longitude }  |  { lat, lng }  |  { location: { coordinates: [lng, lat] } }
 * Returns [lng, lat], null when none was sent, or false when one was sent but is invalid.
 */
export function coordsFromBody(body = {}) {
  const lat = body.latitude ?? body.lat;
  const lng = body.longitude ?? body.lng;
  if (lat != null || lng != null) return validLngLat(lng, lat) || false;
  const c = body.location?.coordinates;
  if (c != null) return (Array.isArray(c) && c.length === 2 && validLngLat(c[0], c[1])) || false;
  return null;
}

/**
 * location_source for a point the seller or staff sent: 'exact' when their page says it was set on the spot (GPS, or
 * placed on the map), what it was when the point didn't move, else 'seller'.
 */
export function pinSource(coords, body, business) {
  if (body?.exact === true) return 'exact';
  const was = storedCoords(business);
  return was && was[0] === coords[0] && was[1] === coords[1] && business.location_source ? business.location_source : 'seller';
}

function storedCoords(doc) {
  const c = doc?.location?.coordinates;
  return Array.isArray(c) && c.length === 2 ? validLngLat(c[0], c[1]) : null;
}

/** What the panels show: plain numbers instead of GeoJSON and metres. */
export function zoneView(zone) {
  if (!zone) return null;
  const c = storedCoords(zone);
  return {
    id: String(zone._id),
    seller_id: String(zone.seller_id),
    latitude: c ? c[1] : null,
    longitude: c ? c[0] : null,
    radius_km: Math.round(((Number(zone.radius) || 0) / 1000) * 10) / 10,
    is_active: zone.is_active !== false,
    status: zone.status || 'active',
    taking_orders: zone.is_active !== false && (zone.status || 'active') === 'active' && !!c,
    seller_info: zone.seller_info || null,
    updated_at: zone.updated_at || null,
  };
}

export const zoneLimits = () => ({
  min_km: ZONE_RADIUS_KM.MIN,
  max_km: ZONE_RADIUS_KM.MAX,
  default_km: ZONE_RADIUS_KM.DEFAULT,
});

/** The zone status that matches a seller's account status. */
export function zoneStatusForSeller(sellerStatus) {
  return ['suspended', 'rejected', 'banned'].includes(sellerStatus) ? 'suspended' : 'active';
}

export async function getSellerZone(sellerId) {
  return ServiceableZone.findOne({ seller_id: sellerId }).lean();
}

/**
 * Creates or updates a seller's zone. Anything not given keeps its current
 * value. The centre falls back to the zone's own location, then to the
 * business location. A zone is never written without a real location.
 *
 * Returns { ok: true, zone } or { ok: false, error }.
 */
export async function upsertSellerZone(sellerId, { coordinates, radiusKm, isActive, status } = {}) {
  if (!mongoose.isValidObjectId(sellerId)) return { ok: false, error: 'Invalid seller id' };
  if (status != null && !ZONE_STATUSES.includes(status)) {
    return { ok: false, error: `status must be one of: ${ZONE_STATUSES.join(', ')}` };
  }

  const [existing, business, seller] = await Promise.all([
    ServiceableZone.findOne({ seller_id: sellerId }).lean(),
    SellerBusinessDetails.findOne({ seller_id: sellerId }).lean(),
    User.findById(sellerId).select('name status').lean(),
  ]);
  if (!seller) return { ok: false, error: 'Seller not found' };

  const centre = (coordinates && validLngLat(coordinates[0], coordinates[1]))
    || storedCoords(existing)
    || storedCoords(business);
  if (!centre) {
    return { ok: false, error: 'Set the store location first (latitude and longitude)' };
  }

  let radiusMeters;
  if (radiusKm != null && radiusKm !== '') {
    const km = clampRadiusKm(radiusKm);
    if (km == null) return { ok: false, error: 'radius_km must be a number' };
    radiusMeters = km * 1000;
  } else {
    radiusMeters = Number(existing?.radius) || ZONE_RADIUS_KM.DEFAULT * 1000;
  }

  const now = new Date();
  const zone = await ServiceableZone.findOneAndUpdate(
    { seller_id: sellerId },
    {
      $set: {
        seller_info: {
          name: business?.business_name || seller.name || existing?.seller_info?.name,
          business_address: business?.business_address ?? existing?.seller_info?.business_address,
          pincode: business?.pincode ?? existing?.seller_info?.pincode,
        },
        location: { type: 'Point', coordinates: centre },
        radius: radiusMeters,
        is_active: typeof isActive === 'boolean' ? isActive : existing?.is_active ?? true,
        status: status || existing?.status || zoneStatusForSeller(seller.status),
        updated_at: now,
      },
      $setOnInsert: { created_at: now },
    },
    { upsert: true, new: true, lean: true },
  );
  return { ok: true, zone };
}

/** Keeps the zone's status in step with the seller's account (approve / reject / suspend). */
export async function syncZoneStatus(sellerId, sellerStatus) {
  await ServiceableZone.updateOne(
    { seller_id: sellerId },
    { $set: { status: zoneStatusForSeller(sellerStatus), updated_at: new Date() } },
  );
}
