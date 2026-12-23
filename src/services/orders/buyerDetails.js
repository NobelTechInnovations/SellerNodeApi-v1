import { returnRequestView } from './returnView.js';

/*
 * What a seller sees of the buyer on an order (16 Dec 2026). Oykloom shares
 * the buyer's details only when the seller needs them:
 *   - a standard order the seller ships itself (accepted, packed, shipped):
 *     name, address, PIN and phone, for the label and the courier;
 *   - a return the seller has to fetch (return_in_process, no Oykloom driver):
 *     the same, to arrange the pickup;
 *   - anything else, same-day orders included (Oykloom's drivers deliver
 *     them): first name, last initial and PIN.
 * Never the email or the map position. Sellers and buyers talk only in the
 * complaint chat (Support ▸ Buyer complaints).
 */
const SHIP_STATUSES = new Set(['processing', 'ready_to_ship', 'shipped']);

export function needsBuyerAddress(order) {
  if (!order) return false;
  if (order.status === 'return_in_process') return order.return_request?.pickup?.by !== 'driver';
  return order.delivery_type === 'standard' && SHIP_STATUSES.has(order.status);
}

/** "Priya Sharma" → "Priya S." */
export function shortName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Buyer';
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
}

/** The buyer block of a seller-facing order: `shared` says which rule applied. */
export function sellerBuyerView(order, customer) {
  const c = customer || {};
  if (needsBuyerAddress(order)) {
    return { name: c.name || 'Buyer', phone: c.phone || null, address: c.address || null, pincode: c.pincode || null, shared: 'shipping' };
  }
  return { name: shortName(c.name), phone: null, address: null, pincode: c.pincode || null, shared: 'limited' };
}

/** An order the driver couldn't hand over: why and when. The driver's note and the place (the buyer's door) are for staff. */
function sellerExtraView(extra) {
  const failed = extra?.delivery?.undelivered;
  if (!failed) return extra;
  return { ...extra, delivery: { ...extra.delivery, undelivered: { reason: failed.reason, text: failed.text, at: failed.at } } };
}

/** An order as a seller may see it: the buyer block limited, the email and map position gone. */
export function sellerOrderView(order) {
  const { customer_email: _email, orderCustomer, ...rest } = order;
  if (rest.extra) rest.extra = sellerExtraView(rest.extra);
  if (rest.return_request) rest.return_request = returnRequestView(order);
  return { ...rest, orderCustomer: sellerBuyerView(order, orderCustomer && typeof orderCustomer === 'object' ? orderCustomer : null) };
}
