import mongoose from 'mongoose';
import User from '../../models/users/user.js';
import SellerBusinessDetails from '../../models/users/sellerBusinessDetails.js';
import { upsertSellerZone, zoneView } from '../serviceableZoneService.js';
import { AT_ONCE, addOffers, everydayItems, ShopError } from './sharedCatalog.js';

/**
 * Staff sign up a small shop in one step (Admin ▸ Shops ▸ Onboard a shop),
 * for shopkeepers who don't use a computer: account (phone), shop name and
 * address, the shop's map point and delivery radius, and optionally a
 * starter list of shared items (quantity 0 until the shop fills it in):
 * product_ids one by one, starter_categories for the everyday items of whole
 * categories.
 *
 * The shopkeeper then signs in on their phone with a WhatsApp OTP and only
 * keeps quantities right (seller panel ▸ My shop).
 *
 * GST: a shop without a GSTIN can sell only inside its own state through
 * e-commerce, with a GST enrolment number; same-day local orders fit that.
 * The CA should confirm.
 */
const ID_TYPES = { gstin: 'GSTIN', gst_enrolment: 'GST enrolment', pan: 'PAN' };

/** Shops staff signed up before the mark existed get it (each start; nothing to do after the first). */
export async function markSmallShops() {
    const r = await SellerBusinessDetails.updateMany({ 'documents.onboarded_at': { $exists: true }, small_shop: { $ne: true } }, { $set: { small_shop: true } });
    return r.modifiedCount;
}

export async function onboardShop(body = {}, admin = null) {
    const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(phone)) throw new ShopError('Enter the shopkeeper’s 10-digit mobile number', 400, 'phone');
    const owner = String(body.owner_name || '').trim().slice(0, 80);
    if (owner.length < 2) throw new ShopError('Enter the shopkeeper’s name', 400, 'owner_name');
    const shop = String(body.shop_name || '').trim().slice(0, 120);
    if (shop.length < 2) throw new ShopError('Enter the shop name', 400, 'shop_name');
    const address = String(body.address || '').trim().slice(0, 300);
    if (address.length < 5) throw new ShopError('Enter the shop address', 400, 'address');
    const pincode = String(body.pincode || '').trim();
    if (!/^\d{6}$/.test(pincode)) throw new ShopError('Enter the 6-digit pincode', 400, 'pincode');
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) {
        throw new ShopError('Set the shop’s location on the map (latitude and longitude)', 400, 'lat');
    }
    let idType = null;
    let idNumber = null;
    if (body.id_type) {
        if (!ID_TYPES[body.id_type]) throw new ShopError('ID type must be gstin, gst_enrolment or pan', 400, 'id_type');
        idType = body.id_type;
        idNumber = String(body.id_number || '').trim().toUpperCase();
        const ok = idType === 'gstin' ? /^\d{2}[A-Z0-9]{13}$/.test(idNumber)
            : idType === 'pan' ? /^[A-Z]{5}\d{4}[A-Z]$/.test(idNumber)
                : /^[A-Z0-9]{8,20}$/.test(idNumber);
        if (!ok) throw new ShopError(`That ${ID_TYPES[idType]} doesn’t look right`, 400, 'id_number');
    }
    if (await User.exists({ phone })) throw new ShopError('This mobile number already has a seller account', 409, 'phone');

    const user = await User.create({ name: owner, phone, status: 'active', profile_complete: true });
    try {
        await SellerBusinessDetails.create({
            seller_id: user._id,
            business_name: shop,
            business_address: address,
            pincode,
            support_phone: phone,
            business_identity_type: idType ? ID_TYPES[idType] : undefined,
            business_identity_number: idNumber || undefined,
            location: { type: 'Point', coordinates: [lng, lat] },
            currency: 'INR',
            language: 'en',
            status: 'approved',
            small_shop: true,
            documents: { onboarded_by: admin ? { id: String(admin._id), name: admin.name || admin.email || null } : null, onboarded_at: new Date() },
        });
        const zone = await upsertSellerZone(String(user._id), { coordinates: [lng, lat], radiusKm: body.radius_km, isActive: true, status: 'active' });
        if (!zone.ok) throw new ShopError(zone.error || 'Delivery area not saved', 400, 'radius_km');
        const list = (v) => (Array.isArray(v) ? v.map(String) : []);
        const items = [...new Set([...list(body.product_ids), ...await everydayItems(list(body.starter_categories))])].map((id) => ({ product_id: id, stock: 0 }));
        const starter = { added: 0, skipped: [] };
        for (let i = 0; i < items.length; i += AT_ONCE) {
            const some = await addOffers(user._id, items.slice(i, i + AT_ONCE), { by: 'admin' });
            starter.added += some.added;
            starter.skipped.push(...some.skipped);
        }
        return {
            seller_id: String(user._id),
            phone,
            shop_name: shop,
            zone: zone.zone ? zoneView(zone.zone) : null,
            starter_items: starter,
            next: 'The shopkeeper signs in to the seller panel with this mobile number (WhatsApp OTP) and fills in quantities in My shop.',
        };
    } catch (err) {
        // Nothing half-made: no account without its shop.
        await Promise.allSettled([
            User.deleteOne({ _id: user._id }),
            SellerBusinessDetails.deleteMany({ seller_id: user._id }),
            mongoose.connection.db.collection('serviceablezones').deleteMany({ seller_id: user._id }),
        ]);
        throw err;
    }
}
