import { geocode, reverseGeocode, searchPlaces } from '@oykloom/events/places';

/*
 * The store's address on the map, for sign-up and the seller's profile. The
 * lookups are shared with the shop: packages/events/src/places.js.
 */
export { reverseGeocode, searchPlaces };

const km = (a, b) => {
    const rad = Math.PI / 180;
    const h = Math.sin(((b.latitude - a.latitude) * rad) / 2) ** 2
        + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(((b.longitude - a.longitude) * rad) / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(h));
};
const usable = (p) => Number.isFinite(p?.latitude) && Number.isFinite(p?.longitude);
const SAME_AREA_KM = 25;

/**
 * A typed address → a point, as close as the map knows it: the whole address,
 * then the area and city, then the pincode. source says which one it was
 * ('address' | 'area' | 'pincode'); null when nothing was found.
 */
export async function locateAddress({ address = '', pincode = '' } = {}) {
    const pin = /^\d{6}$/.test(String(pincode).trim()) ? String(pincode).trim() : '';
    const parts = String(address).replace(/\b\d{6}\b/g, ' ').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
    const tries = [];
    if (parts.length) tries.push({ q: [...parts, pin].filter(Boolean).join(', '), source: 'address' });
    if (parts.length > 2) tries.push({ q: [...parts.slice(-3), pin].filter(Boolean).join(', '), source: 'area' });
    const byPin = pin ? await geocode(pin).catch(() => null) : null;
    for (const t of tries) {
        const found = await geocode(t.q).catch(() => null); // not on the map like this: try the next, wider one
        // A match far from the pincode is another place with the same name.
        if (usable(found) && (!usable(byPin) || km(found, byPin) <= SAME_AREA_KM)) return { ...found, source: t.source };
    }
    return usable(byPin) ? { ...byPin, source: 'pincode' } : null;
}
