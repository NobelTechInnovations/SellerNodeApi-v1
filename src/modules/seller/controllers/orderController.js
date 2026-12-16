import Order from '../../../models/orders/order.js';
import OrderProduct from '../../../models/orders/orderProduct.js';
import { changeOrderStatus } from '../../../events/orderEvents.js';
import SellerCharge from '../../../models/earn/sellerCharge.js';
import { sellerOrderView } from '../../../services/orders/buyerDetails.js';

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

    const [orders, standardCount, totalCount] = await Promise.all([
      Order.find(filter).sort({ createdAt: -1 }).populate('orderCustomer').lean(),
      Order.countDocuments({ seller_id: sellerId, delivery_type: 'standard' }),
      Order.countDocuments({ seller_id: sellerId }),
    ]);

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
  approve_return: 'return_in_process',
  reject_return: 'return_rejected',
  receive_return: 'returned',   // the returned item reached the seller: the buyer's refund starts
};

const MESSAGES = {
  processing: 'Order accepted',
  rejected: 'Order rejected. The cancellation fee is added to your next payout.',
  cancelled: 'Order cancelled. The cancellation fee is added to your next payout.',
  shipped: 'Order marked shipped. The buyer can see the tracking ID.',
  delivered: 'Order marked delivered',
  return_in_process: 'Return approved. Arrange the pickup with the buyer.',
  return_rejected: 'Return rejected',
  returned: 'Return received. The buyer will be refunded.',
};

const clean = (v, max = 120) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export const processOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { order_process: action } = req.body;
    const reason = clean(req.body.reason, 300) || null;
    const sellerId = req.user._id;

    const to = PROCESS_ACTIONS[action];
    if (!to) {
      return res.status(400).json({ success: false, error: `order_process must be one of: ${Object.keys(PROCESS_ACTIONS).join(', ')}` });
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
    if (action === 'approve_return' || action === 'reject_return') {
      if (order.status !== 'return_requested') {
        return res.status(409).json({ success: false, error: 'There is no open return request on this order' });
      }
      set['return_request.decision'] = action === 'approve_return' ? 'approved' : 'rejected';
      set['return_request.decided_at'] = new Date();
      set['return_request.note'] = reason;
    }
    if (action === 'receive_return') set['return_request.received_at'] = new Date();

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
