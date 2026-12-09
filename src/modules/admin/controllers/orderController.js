import mongoose from 'mongoose';
import Order from '../../../models/orders/order.js';
import OrderProduct from '../../../models/orders/orderProduct.js';
import OrderVendor from '../../../models/orders/orderVendor.js';
import User from '../../../models/users/user.js';
import SellerBusinessDetails from '../../../models/users/sellerBusinessDetails.js';
// Registers the OrderCustomer model used by populate('orderCustomer').
import '../../../models/customers/customer.js';

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * GET /v1/admin/order/list?status=&delivery_type=&seller_id=&customer_id=&q=&page=&limit=
 *
 * Every seller's orders, newest first, for the admin Orders page.
 *   status         one status or a comma list (pending,processing,...)
 *   delivery_type  same_day | standard  (orders without one count as same_day)
 *   q              part of an order number
 * `summary` counts all orders by delivery type and by status, for the tabs.
 */
export const listOrders = async (req, res) => {
  try {
    const { status, delivery_type: deliveryType, seller_id: sellerId, customer_id: customerId, q } = req.query;
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);

    const filter = {};
    if (status) filter.status = { $in: String(status).split(',').map((v) => v.trim()).filter(Boolean) };
    if (deliveryType === 'standard') filter.delivery_type = 'standard';
    else if (deliveryType === 'same_day') filter.delivery_type = { $ne: 'standard' };
    else if (deliveryType) return res.status(400).json({ success: false, error: 'delivery_type must be same_day or standard' });
    if (sellerId) {
      if (!mongoose.isValidObjectId(sellerId)) return res.status(400).json({ success: false, error: 'Invalid seller_id' });
      filter.seller_id = sellerId;
    }
    if (customerId) {
      if (!mongoose.isValidObjectId(customerId)) return res.status(400).json({ success: false, error: 'Invalid customer_id' });
      filter.customer_id = customerId;
    }
    if (q && String(q).trim()) filter.order_number = { $regex: escapeRegex(String(q).trim()), $options: 'i' };

    const [orders, total, byType, byStatus] = await Promise.all([
      Order.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('orderCustomer').lean(),
      Order.countDocuments(filter),
      Order.aggregate([{ $group: { _id: { $ifNull: ['$delivery_type', 'same_day'] }, n: { $sum: 1 } } }]),
      Order.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    ]);

    const sellerIds = [...new Set(orders.map((o) => o.seller_id).filter(Boolean).map(String))];
    const [sellers, businesses] = await Promise.all([
      User.find({ _id: { $in: sellerIds } }).select('name phone').lean(),
      SellerBusinessDetails.find({ seller_id: { $in: sellerIds } }).select('seller_id business_name pincode').lean(),
    ]);
    const sellerById = new Map(sellers.map((u) => [String(u._id), u]));
    const businessBySeller = new Map(businesses.map((b) => [String(b.seller_id), b]));

    const rows = orders.map((o) => {
      const sid = o.seller_id ? String(o.seller_id) : null;
      const seller = sid ? sellerById.get(sid) : null;
      const business = sid ? businessBySeller.get(sid) : null;
      const c = o.orderCustomer;
      return {
        _id: o._id,
        order_number: o.order_number,
        status: o.status,
        delivery_type: o.delivery_type || 'same_day',
        final_amount: o.final_amount,
        total_item: o.total_item,
        total_qty: o.total_qty,
        createdAt: o.createdAt,
        updatedAt: o.updatedAt,
        payment: o.extra?.payment || null,
        reject_reason: o.extra?.reject_reason || null,
        driver: o.extra?.delivery?.driver || null,
        seller: sid ? { id: sid, name: seller?.name || null, phone: seller?.phone || null, business_name: business?.business_name || null, pincode: business?.pincode || null } : null,
        customer: c ? { name: c.name, phone: c.phone, address: c.address, pincode: c.pincode } : null,
      };
    });

    const typeCounts = Object.fromEntries(byType.map((t) => [t._id, t.n]));
    res.status(200).json({
      success: true,
      data: {
        orders: rows,
        pagination: { total, page, limit, totalPages: Math.max(Math.ceil(total / limit), 1) },
        summary: {
          same_day: typeCounts.same_day || 0,
          standard: typeCounts.standard || 0,
          by_status: Object.fromEntries(byStatus.map((x) => [x._id, x.n])),
        },
      },
    });
  } catch (error) {
    console.error('[admin] order list failed:', error);
    res.status(500).json({ success: false, error: error.message });
  }
};

export const storeOrder = async (req, res) => {
  try {
    const { order_products, order_vendor, ...orderData } = req.body;

    // Step 1: Create and save the order
    const newOrder = new Order(orderData);
    await newOrder.save();

    // Step 2: Insert order products and store their IDs
    if (order_products && order_products.length > 0) {
      const orderProducts = order_products.map(product => ({
        ...product,
        order_id: newOrder._id
      }));

      const insertedProducts = await OrderProduct.insertMany(orderProducts);
      const productIds = insertedProducts.map(p => p._id);

      // Update Order with product IDs
      await Order.findByIdAndUpdate(
        newOrder._id,
        { $set: { orderProduct: productIds } },
        { new: true }
      );
    }

    // Step 3: Save Order Vendor
    if (order_vendor && order_vendor.sellerId) {
      const timestamp = new Date().toISOString().replace(/[-T:.Z]/g, '');
      const order_vendor_id = `AGR-456-${timestamp}/${order_vendor.sellerId}`;

      const newOrderVendor = new OrderVendor({
        ...order_vendor,
        orderID: newOrder._id,
        order_vendor_id
      });

      await newOrderVendor.save();
    }

    // Step 4: Return final response
    res.status(201).json({ success: true, data: newOrder });

  } catch (error) {
    console.error('Order creation error:', error);
    res.status(400).json({ success: false, error: error.message });
  }
};
