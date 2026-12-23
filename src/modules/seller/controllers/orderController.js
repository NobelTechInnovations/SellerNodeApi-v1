import Order from '../../../models/orders/order.js';
import OrderProduct from '../../../models/orders/orderProduct.js';
import { changeOrderStatus } from '../../../events/orderEvents.js';
import SellerCharge from '../../../models/earn/sellerCharge.js';
import { sellerOrderView } from '../../../services/orders/buyerDetails.js';
import { approveReturn, receiveReturn, rejectReturn, settleReturnStock } from '../../../services/orders/returns.js';

/** Orders with nothing left for the seller to do: the list sends only recent ones (#48). */
const FINISHED = ['delivered', 'cancelled', 'rejected', 'failed', 'returned', 'return_rejected', 'refunded', 'payment_failed'];
const FINISHED_DAYS = 60;
const FINISHED_MAX = 1000;

export const getOrdersBySellerId = async (req, res) => {
  try {
    const sellerId = req.user._id;

    // Scoped to this seller only — every order now belongs to exactly one
    // seller (see orderService.placeOrder), so this is a direct, secure
    // filter rather than the previous Order.find({}) which returned every
    // seller's orders to any logged-in seller.
    // .populate('orderCustomer') for the buyer block, which sellerOrderView
    // limits: address and phone only while the seller ships a standard order
    // or arranges a return pickup; never the email (services/orders/buyerDetails.js).
    //
    // ?delivery_type=same_day|standard narrows the list (orders from before
    // delivery types existed have none and count as same_day).
    const { delivery_type: deliveryType } = req.query;
    if (deliveryType && !['same_day', 'standard'].includes(deliveryType)) {
      return res.status(400).json({ success: false, error: 'delivery_type must be same_day or standard' });
    }
    const filter = { seller_id: sellerId };
    if (deliveryType === 'standard') filter.delivery_type = 'standard';
    if (deliveryType === 'same_day') filter.delivery_type = { $ne: 'standard' };

    // Pages (#48): every order still open comes in full (there are few, and each needs the seller);
    // finished ones only from the last ?days= days (default 60, at most 10 years) and at most 1000.
    const days = Math.min(3650, Math.max(1, Math.round(Number(req.query.days) || FINISHED_DAYS)));
    const since = new Date(Date.now() - days * 86400000);
    const finished = { ...filter, status: { $in: FINISHED } };
    const [open, recent, olderFinished, standardCount, totalCount] = await Promise.all([
      Order.find({ ...filter, status: { $nin: FINISHED } }).sort({ createdAt: -1 }).populate('orderCustomer').lean(),
      Order.find({ ...finished, createdAt: { $gte: since } }).sort({ createdAt: -1 }).limit(FINISHED_MAX).populate('orderCustomer').lean(),
      Order.countDocuments({ ...finished, createdAt: { $lt: since } }),
      Order.countDocuments({ seller_id: sellerId, delivery_type: 'standard' }),
      Order.countDocuments({ seller_id: sellerId }),
    ]);
    const orders = [...open, ...recent];

    const orderIds = orders.map((o) => o._id);
    const [items, charges] = await Promise.all([
      OrderProduct.find({ order_id: { $in: orderIds } }).lean(),
      SellerCharge.find({ order_id: { $in: orderIds } }, { order_id: 1, kind: 1, amount: 1, gst: 1, total: 1, rate: 1, createdAt: 1 }).lean(),
    ]);
    const chargesByOrderId = {};
    for (const c of charges) (chargesByOrderId[c.order_id.toString()] ||= []).push(c);
    const itemsByOrderId = {};
    for (const item of items) {
      const key = item.order_id.toString();
      if (!itemsByOrderId[key]) itemsByOrderId[key] = [];
      itemsByOrderId[key].push(item);
    }

    // Group by status
    const groupedOrders = {
      pending: [],
      processing: [],
      ready_to_pickup: [],
      driver_accepted: [],
      out_for_delivery: [],
      shipped: [],
      rejected: [],
      ready_to_ship: [],
      cancelled: [],
      delivered: [],
    };

    orders.forEach(raw => {
      const order = sellerOrderView(raw);
      order.items = itemsByOrderId[order._id.toString()] || [];
      order.charges = chargesByOrderId[order._id.toString()] || [];
      order.delivery_type = order.delivery_type || 'same_day';
      // Every status gets its own list (returns, payment states…): an order the
      // panel has no tab for must not show up as a new "pending" order.
      (groupedOrders[order.status] ||= []).push(order);
    });

    res.status(200).json({
      success: true,
      data: groupedOrders,
      summary: {
        total: totalCount,
        same_day: totalCount - standardCount,
        standard: standardCount,
        filter: deliveryType || 'all',
      },
      // Finished orders (delivered, cancelled, returned…) older than this are left out: ask with ?days=3650.
      window: { days, older_finished: olderFinished, capped: recent.length >= FINISHED_MAX },
    });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }

};

// Seller panel buttons → order status. "ready_to_ship" (packed) also
// requests a driver (same-day) or Oykloom delivery (standard).
const PROCESS_ACTIONS = {
  accept: 'processing',
  ready_to_ship: 'ready_to_ship',
  reject: 'rejected',           // refuse a new order: the seller cancellation fee applies
  cancel: 'cancelled',          // cancel an accepted order: the seller cancellation fee applies
  ship: 'shipped',              // standard only: courier + tracking ID required
  deliver: 'delivered',         // standard only: the courier delivered it
};
// Returns (services/orders/returns.js): how the item gets back depends on the order and the reason.
const APPROVED = {
  driver: 'Return approved. An Oykloom driver collects it and checks the item.',
  seller: 'Return approved. Arrange the pickup with the buyer.',
  none: 'Return approved. There is nothing to collect: the buyer is refunded.',
};
const RETURN_ACTIONS = {
  approve_return: async (order, reason) => { const r = await approveReturn(order, { note: reason }); return { ...r, message: r.ok && APPROVED[(await Order.findById(order._id).lean()).return_request.pickup.by] }; },
  reject_return: async (order, reason) => ({ ...await rejectReturn(order, { reason }), message: 'Return rejected' }),
  receive_return: async (order) => ({ ...await receiveReturn(order), message: 'Return received. The buyer will be refunded.' }),
  restock_return: async (order) => ({ ...await settleReturnStock(order, { restock: true }), message: 'Back on sale.' }),
  discard_return: async (order) => ({ ...await settleReturnStock(order, { restock: false }), message: 'Saved. It stays off sale.' }),
};

const MESSAGES = {
  processing: 'Order accepted',
  rejected: 'Order rejected. The cancellation fee is added to your next payout.',
  cancelled: 'Order cancelled. The cancellation fee is added to your next payout.',
  shipped: 'Order marked shipped. The buyer can see the tracking ID.',
  delivered: 'Order marked delivered',
};

const clean = (v, max = 120) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export const processOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { order_process: action } = req.body;
    const reason = clean(req.body.reason, 300) || null;
    const sellerId = req.user._id;

    const to = PROCESS_ACTIONS[action];
    const onReturn = Object.hasOwn(RETURN_ACTIONS, action || '') ? RETURN_ACTIONS[action] : null;
    if (!to && !onReturn) {
      return res.status(400).json({ success: false, error: `order_process must be one of: ${[...Object.keys(PROCESS_ACTIONS), ...Object.keys(RETURN_ACTIONS)].join(', ')}` });
    }

    // Ownership check baked directly into the query — a seller can only
    // ever find/mutate their own order, never another seller's, even by
    // guessing an id (each order belongs to exactly one seller now).
    const order = await Order.findOne({ _id: orderId, seller_id: sellerId });
    if (!order) {
      return res.status(404).json({ success: false, error: 'Order not found' });
    }
    const standard = order.delivery_type === 'standard';
    const set = {};
    if ((action === 'cancel' || action === 'reject' || action === 'reject_return') && !reason) {
      return res.status(400).json({ success: false, error: 'Give a reason; the buyer sees it' });
    }
    if (onReturn) {
      const r = await onReturn(order, reason);
      if (!r.ok) return res.status(r.status || 409).json({ success: false, error: r.error });
      return res.status(200).json({ success: true, message: r.message, data: { status: r.status, delivery_type: order.delivery_type || 'same_day', charge: null } });
    }
    if (action === 'ship' || action === 'deliver') {
      if (!standard) {
        return res.status(400).json({ success: false, error: 'Same-day orders are shipped by packing them; the driver marks them delivered' });
      }
    }
    if (action === 'ship') {
      const trackingId = clean(req.body.tracking_id, 60);
      const courier = clean(req.body.courier, 60);
      const url = clean(req.body.tracking_url, 300);
      if (!trackingId || !/^[A-Za-z0-9-]{4,60}$/.test(trackingId)) {
        return res.status(400).json({ success: false, error: 'Enter the tracking ID (letters, digits and dashes, 4–60 characters)' });
      }
      if (!courier) return res.status(400).json({ success: false, error: 'Enter the courier name' });
      if (url && !/^https:\/\/[^\s]+$/.test(url)) {
        return res.status(400).json({ success: false, error: 'The tracking link must start with https://' });
      }
      set.tracking = { courier, tracking_id: trackingId, url: url || null, at: new Date() };
    }

    const result = await changeOrderStatus(order, to, { reason, by: 'seller', set });
    if (!result.ok) {
      return res.status(409).json({ success: false, error: result.error });
    }

    // Same-day orders go to a local driver; standard (out-of-area) orders
    // to Oykloom's global delivery.
    const packedMessage = standard
      ? 'Order packed. It will be shipped by Oykloom delivery: add the courier and tracking ID once it is handed over.'
      : 'Order packed. A delivery driver has been requested.';
    const lateNote = result.charge?.kind === 'late_dispatch'
      ? ` Shipped after the deadline: a late fee of ₹${result.charge.total} is added to your next payout.`
      : '';
    res.status(200).json({
      success: true,
      message: (to === 'ready_to_ship' ? packedMessage : MESSAGES[to] || 'Order status updated successfully') + lateNote,
      data: { status: result.status, delivery_type: order.delivery_type || 'same_day', charge: result.charge || null },
    });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
};
