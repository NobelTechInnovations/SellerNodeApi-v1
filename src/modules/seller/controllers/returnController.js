import Order from '../../../models/orders/order.js';
import OrderProduct from '../../../models/orders/orderProduct.js';
import OrderCustomer from '../../../models/customers/customer.js';
import SellerPayment from '../../../models/earn/sellerPayment.js';
import Product from '../../../models/products/product.js';
import ProductDescription from '../../../models/products/productDescription.js';
import ProductImage from '../../../models/products/productImage.js';
import ProductSellerSKU from '../../../models/products/productSellerSku.js';
import Category from '../../../models/products/category.js';
import { shortName } from '../../../services/orders/buyerDetails.js';

/*
 * Returns for the seller panel's "Return Ratio" page.
 *
 * Customer return rate = orders the buyer sent back ÷ orders that reached the buyer
 * (delivered + returned). Courier return (RTO) rate = orders the courier brought back
 * undelivered ÷ orders that left the store. Everything is counted per order line, so an
 * order with two products counts once for each product.
 */

const RETURNED = ['return_requested', 'return_in_process', 'returned', 'refunded'];
const RTO = ['rto_return'];
const DELIVERED = ['delivered'];
const LEFT_STORE = ['shipped', 'out_for_delivery', ...DELIVERED, ...RETURNED, ...RTO];
const CLOSED = ['cancelled', 'rejected', 'failed'];

const PERIODS = { '1m': 1, '3m': 3, '6m': 6 };
const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 10000) / 100 : 0);
const statusLabel = (s) => {
  const text = String(s || '').replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

// ?period=1m|3m|6m (default 1m) → this window and the same-length window before it.
function windows(query) {
  const months = PERIODS[query.period] || 1;
  const to = new Date();
  const from = new Date(to);
  from.setMonth(from.getMonth() - months);
  const prevFrom = new Date(from);
  prevFrom.setMonth(prevFrom.getMonth() - months);
  return { months, from, to, prevFrom };
}

// The seller's order lines placed in [from, to), each with its order.
async function linesWithOrders(sellerId, from, to, extra = {}) {
  const lines = await OrderProduct.find({ sellerId, createdAt: { $gte: from, $lt: to }, ...extra }).lean();
  if (!lines.length) return [];
  const orderIds = [...new Set(lines.map((l) => String(l.order_id)))];
  const orders = await Order.find({
    $or: [{ _id: { $in: orderIds } }, { orderProduct: { $in: lines.map((l) => l._id) } }],
  }).lean();
  const byId = new Map(orders.map((o) => [String(o._id), o]));
  const byFirstLine = new Map(orders.filter((o) => o.orderProduct).map((o) => [String(o.orderProduct), o]));
  return lines
    .map((line) => ({ line, order: byId.get(String(line.order_id)) || byFirstLine.get(String(line._id)) }))
    .filter((r) => r.order);
}

function tally(rows) {
  const t = { lines: rows.length, delivered: 0, returned: 0, leftStore: 0, rto: 0 };
  for (const { order } of rows) {
    if (DELIVERED.includes(order.status)) t.delivered += 1;
    if (RETURNED.includes(order.status)) t.returned += 1;
    if (RTO.includes(order.status)) t.rto += 1;
    if (LEFT_STORE.includes(order.status)) t.leftStore += 1;
  }
  t.reachedBuyer = t.delivered + t.returned;
  t.returnRate = pct(t.returned, t.reachedBuyer);
  t.rtoRate = pct(t.rto, t.leftStore);
  return t;
}

// Titles, thumbnails and categories for a set of product_ids.
async function productInfo(productIds) {
  const ids = [...new Set(productIds.filter(Boolean))];
  const [products, descriptions, images] = await Promise.all([
    Product.find({ product_id: { $in: ids } }, { product_id: 1, unified_sku: 1, category_id: 1, status: 1 }).lean(),
    ProductDescription.find({ product_id: { $in: ids } }, { product_id: 1, title: 1, language: 1 }).lean(),
    ProductImage.find({ product_id: { $in: ids } }, { product_id: 1, thumbnail_image: 1, gallery_images: 1 }).lean(),
  ]);
  const categories = await Category.find({ _id: { $in: products.map((p) => p.category_id).filter(Boolean) } }, { name: 1 }).lean();
  const catName = new Map(categories.map((c) => [String(c._id), c.name]));
  const info = new Map();
  for (const p of products) {
    const desc = descriptions.find((d) => d.product_id === p.product_id && d.language === 'en')
      || descriptions.find((d) => d.product_id === p.product_id);
    const img = images.find((i) => i.product_id === p.product_id);
    info.set(p.product_id, {
      name: desc?.title || null,
      image: img?.thumbnail_image || img?.gallery_images?.[0] || null,
      sku: p.unified_sku || null,
      status: p.status,
      categoryId: p.category_id ? String(p.category_id) : null,
      category: p.category_id ? catName.get(String(p.category_id)) || null : null,
    });
  }
  return info;
}

const customerNames = async (orders) => {
  const ids = orders.map((o) => o.orderCustomer).filter(Boolean);
  const customers = ids.length ? await OrderCustomer.find({ _id: { $in: ids } }, { name: 1, pincode: 1 }).lean() : [];
  return new Map(customers.map((c) => [String(c._id), c]));
};

/**
 * GET /v1/seller/return/statistics?period=1m|3m|6m
 * Summary cards, per-product return rates (with the previous period for comparison)
 * and every return in the window for the "Return tracking" tab.
 */
export const getReturnStatistics = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const { months, from, to, prevFrom } = windows(req.query);
    const [rows, prevRows] = await Promise.all([
      linesWithOrders(sellerId, from, to),
      linesWithOrders(sellerId, prevFrom, from),
    ]);

    const summary = tally(rows);
    const previous = tally(prevRows);

    // Return shipping the seller was charged for returns in this window (from payouts).
    const returnOrderIds = rows.filter((r) => RETURNED.includes(r.order.status)).map((r) => String(r.order._id));
    let returnShipping = 0;
    const returnInfo = new Map();
    if (returnOrderIds.length) {
      const payouts = await SellerPayment.find({ seller_id: sellerId, 'orders.order_id': { $in: returnOrderIds } }, { orders: 1 }).lean();
      for (const p of payouts) {
        for (const o of p.orders || []) {
          const id = String(o.order_id);
          if (!o.is_return || !returnOrderIds.includes(id) || returnInfo.has(id)) continue;
          returnInfo.set(id, { charge: o.return_shipping_charge || 0, date: o.return_date || null });
          returnShipping += o.return_shipping_charge || 0;
        }
      }
    }

    // Per product, this window and the one before.
    const info = await productInfo([...rows, ...prevRows].map((r) => r.line.productId));
    const perProduct = new Map();
    for (const r of rows) {
      const key = r.line.productId || r.line.sku;
      if (!perProduct.has(key)) perProduct.set(key, []);
      perProduct.get(key).push(r);
    }
    const prevPerProduct = new Map();
    for (const r of prevRows) {
      const key = r.line.productId || r.line.sku;
      if (!prevPerProduct.has(key)) prevPerProduct.set(key, []);
      prevPerProduct.get(key).push(r);
    }
    const products = [...perProduct.entries()].map(([productId, list]) => {
      const t = tally(list);
      const before = prevPerProduct.has(productId) ? tally(prevPerProduct.get(productId)) : null;
      const meta = info.get(productId) || {};
      const sample = list[0].line;
      return {
        productId,
        name: meta.name || sample.product_instance?.name || productId,
        image: meta.image || sample.product_instance?.image || null,
        sku: meta.sku || sample.sku || null,
        category: meta.category || null,
        categoryId: meta.categoryId || null,
        orders: t.lines,
        delivered: t.delivered,
        returned: t.returned,
        rto: t.rto,
        returnRate: t.returnRate,
        previousReturnRate: before && before.reachedBuyer > 0 ? before.returnRate : null,
        lastOrderAt: list.reduce((max, r) => (r.line.createdAt > max ? r.line.createdAt : max), list[0].line.createdAt),
      };
    });

    const categories = [...new Map(products.filter((p) => p.categoryId).map((p) => [p.categoryId, { id: p.categoryId, name: p.category }])).values()]
      .sort((a, b) => a.name.localeCompare(b.name));

    // Every returned / RTO line in the window, newest first, for the tracking tab.
    const tracked = rows.filter((r) => RETURNED.includes(r.order.status) || RTO.includes(r.order.status));
    const customers = await customerNames(tracked.map((r) => r.order));
    const returns = tracked
      .sort((a, b) => b.order.createdAt - a.order.createdAt)
      .map(({ line, order }) => {
        const extra = returnInfo.get(String(order._id)) || {};
        const customer = customers.get(String(order.orderCustomer));
        return {
          orderId: String(order._id),
          orderNumber: order.order_number,
          placedAt: order.createdAt,
          updatedAt: order.updatedAt,
          status: order.status,
          statusLabel: RTO.includes(order.status) ? 'Returned by courier (RTO)' : statusLabel(order.status),
          kind: RTO.includes(order.status) ? 'rto' : 'customer',
          customer: customer ? shortName(customer.name) : null,
          pincode: customer?.pincode || null,
          productId: line.productId,
          productName: info.get(line.productId)?.name || line.product_instance?.name || line.productId,
          sku: line.sku || null,
          variant: line.additional?.variant || null,
          qty: line.qty || 1,
          amount: line.total || (line.base_price || 0) * (line.qty || 1),
          returnShipping: extra.charge || 0,
          returnDate: extra.date || null,
          deliveryType: order.delivery_type || null,
        };
      });

    return res.status(200).json({
      success: true,
      data: {
        range: { from, to, months },
        summary: {
          ...summary,
          returnShipping,
          productsSold: products.length,
          productsWithoutReturns: products.filter((p) => p.returned === 0 && p.rto === 0).length,
        },
        previous: { returnRate: previous.returnRate, rtoRate: previous.rtoRate, reachedBuyer: previous.reachedBuyer, leftStore: previous.leftStore },
        products,
        categories,
        returns,
      },
    });
  } catch (error) {
    console.error('Error in getReturnStatistics:', error);
    return res.status(500).json({ success: false, message: 'Could not load return statistics' });
  }
};

/**
 * GET /v1/seller/return/product/:productId?period=1m|3m|6m
 * One product's orders in the window, grouped by what happened to them.
 * :productId is the product's business id (Product.product_id).
 */
export const getProductReturnDetails = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const { productId } = req.params;
    const owns = await ProductSellerSKU.exists({ seller_id: sellerId, product_id: productId });
    const { from, to } = windows(req.query);
    const rows = await linesWithOrders(sellerId, from, to, { productId });
    if (!owns && rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const info = (await productInfo([productId])).get(productId) || {};
    const customers = await customerNames(rows.map((r) => r.order));
    const toRow = ({ line, order }) => {
      const customer = customers.get(String(order.orderCustomer));
      return {
        orderId: String(order._id),
        orderNumber: order.order_number,
        placedAt: order.createdAt,
        status: order.status,
        statusLabel: statusLabel(order.status),
        customer: customer ? shortName(customer.name) : null,
        pincode: customer?.pincode || null,
        qty: line.qty || 1,
        amount: line.total || (line.base_price || 0) * (line.qty || 1),
        variant: line.additional?.variant || null,
      };
    };
    const group = (statuses) => rows.filter((r) => statuses.includes(r.order.status)).map(toRow);
    const t = tally(rows);
    const sample = rows[0]?.line;

    return res.status(200).json({
      success: true,
      data: {
        product: {
          productId,
          name: info.name || sample?.product_instance?.name || productId,
          image: info.image || sample?.product_instance?.image || null,
          sku: info.sku || sample?.sku || null,
          category: info.category || null,
        },
        totals: t,
        delivered: group(DELIVERED),
        returned: group(RETURNED),
        rto: group(RTO),
        inProgress: rows.filter((r) => ![...DELIVERED, ...RETURNED, ...RTO, ...CLOSED].includes(r.order.status)).map(toRow),
      },
    });
  } catch (error) {
    console.error('Error in getProductReturnDetails:', error);
    return res.status(500).json({ success: false, message: 'Could not load this product’s returns' });
  }
};
