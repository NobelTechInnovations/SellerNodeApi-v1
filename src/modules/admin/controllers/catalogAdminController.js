import mongoose from 'mongoose';
import { photo } from '@oykloom/events/photos';
import Product from '../../../models/products/product.js';
import ProductSellerSku from '../../../models/products/productSellerSku.js';
import ProductDescription from '../../../models/products/productDescription.js';
import ProductImage from '../../../models/products/productImage.js';
import '../../../models/products/category.js'; // registers the model behind `category_id`
import User from '../../../models/users/user.js';
import SellerBusinessDetails from '../../../models/users/sellerBusinessDetails.js';
import Order from '../../../models/orders/order.js';
import OrderCustomer from '../../../models/customers/customer.js';
import { checksFor } from '../../../services/catalog/listingReview.js';

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pageArgs = (query, def = 25) => {
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || def, 1), 100);
  return { page, limit, skip: (page - 1) * limit };
};

export const PRODUCT_STATUSES = Product.schema.path('status').enumValues;

async function sellerInfo(sellerIds) {
  const ids = [...new Set(sellerIds.filter(Boolean).map(String))];
  const [users, businesses] = await Promise.all([
    User.find({ _id: { $in: ids } }).select('name phone status').lean(),
    SellerBusinessDetails.find({ seller_id: { $in: ids } }).select('seller_id business_name pincode').lean(),
  ]);
  const byUser = new Map(users.map((u) => [String(u._id), u]));
  const byBusiness = new Map(businesses.map((b) => [String(b.seller_id), b]));
  return (id) => {
    if (!id) return null;
    const u = byUser.get(String(id));
    const b = byBusiness.get(String(id));
    return { id: String(id), name: u?.name || null, phone: u?.phone || null, status: u?.status || null, business_name: b?.business_name || null, pincode: b?.pincode || null };
  };
}

/**
 * GET /v1/admin/products?status=&q=&seller_id=&page=&limit=
 * Every seller listing (ProductSellerSku) with its product's status, title,
 * image and category, newest first. q matches the title, product id or SKU.
 */
export const listProducts = async (req, res) => {
  try {
    const { status, seller_id: sellerId } = req.query;
    const q = String(req.query.q || '').trim();
    const { page, limit, skip } = pageArgs(req.query);

    if (status && !PRODUCT_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, message: `status must be one of: ${PRODUCT_STATUSES.join(', ')}` });
    }
    if (sellerId && !mongoose.isValidObjectId(sellerId)) {
      return res.status(400).json({ success: false, message: 'Invalid seller_id' });
    }

    const skuFilter = { deleted_at: null };
    if (sellerId) skuFilter.seller_id = sellerId;
    if (status) {
      const withStatus = await Product.find({ deleted_at: null, status }).select('_id').lean();
      skuFilter.product = { $in: withStatus.map((p) => p._id) };
    }
    if (q) {
      const rx = { $regex: escapeRegex(q), $options: 'i' };
      const titled = await ProductDescription.find({ title: rx }).select('product_id').limit(2000).lean();
      const matching = await Product.find({
        deleted_at: null,
        $or: [{ product_id: rx }, { unified_sku: rx }, { product_id: { $in: titled.map((d) => d.product_id) } }],
      }).select('_id').limit(5000).lean();
      skuFilter.$or = [{ product: { $in: matching.map((p) => p._id) } }, { snapzo_sku: rx }];
    }

    const [skus, total, byStatus] = await Promise.all([
      ProductSellerSku.find(skuFilter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      ProductSellerSku.countDocuments(skuFilter),
      Product.aggregate([{ $match: { deleted_at: null } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    ]);

    const productIds = [...new Set(skus.map((s) => s.product_id))];
    const [products, descriptions, images, seller] = await Promise.all([
      Product.find({ _id: { $in: skus.map((s) => s.product) } })
        .select('product_id status brand category_id deleted_at')
        .populate('category_id', 'name')
        .lean(),
      ProductDescription.find({ product_id: { $in: productIds } }).select('product_id title').lean(),
      ProductImage.find({ product_id: { $in: productIds } }).select('product_id thumbnail_image').lean(),
      sellerInfo(skus.map((s) => s.seller_id)),
    ]);
    const checks = await checksFor(productIds);
    const productById = new Map(products.map((p) => [String(p._id), p]));
    const titleOf = new Map();
    descriptions.forEach((d) => { if (!titleOf.has(d.product_id)) titleOf.set(d.product_id, d.title); });
    const imageOf = new Map();
    images.forEach((i) => { if (i.thumbnail_image && !imageOf.has(i.product_id)) imageOf.set(i.product_id, i.thumbnail_image); });

    const rows = skus.map((s) => {
      const p = productById.get(String(s.product));
      return {
        _id: s._id,
        snapzo_sku: s.snapzo_sku || null,
        product_id: s.product_id,
        status: p?.status || null,
        deleted: !p || !!p.deleted_at,
        title: titleOf.get(s.product_id) || null,
        image: imageOf.get(s.product_id) || null,
        thumb: photo(imageOf.get(s.product_id) || null, 160),
        brand: p?.brand || null,
        category: p?.category_id?.name || null,
        seller: seller(s.seller_id),
        listed_at: s.createdAt,
        // The automatic review: why it waits (flags, staff only) or what the seller must fix (reasons).
        review: (() => {
          const c = checks.get(s.product_id);
          return c ? { result: c.result, hold: c.hold, reasons: c.reasons, warnings: (c.warnings || []).map((w) => w.text), flags: c.flags, ai: c.ai, by: c.by, note: c.note, ready_at: c.ready_at, checked_at: c.checked_at } : null;
        })(),
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        products: rows,
        statuses: PRODUCT_STATUSES,
        pagination: { total, page, limit, totalPages: Math.max(Math.ceil(total / limit), 1) },
        summary: { by_status: Object.fromEntries(byStatus.map((x) => [x._id, x.n])) },
      },
    });
  } catch (error) {
    console.error('[admin] product list failed:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * GET /v1/admin/customers?q=&page=&limit=
 * Buyers who have ordered, built from this service's own order copies
 * (Order + the OrderCustomer snapshot taken at checkout). Buyers who signed
 * up but never ordered live only in buyer-service and are not listed.
 */
export const listCustomers = async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const { page, limit, skip } = pageArgs(req.query);
    const closed = ['cancelled', 'rejected', 'failed', 'payment_failed'];

    const pipeline = [
      { $match: { customer_id: { $ne: null } } },
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: '$customer_id',
          orders: { $sum: 1 },
          spent: { $sum: { $cond: [{ $in: ['$status', closed] }, 0, { $ifNull: ['$final_amount', 0] }] } },
          same_day: { $sum: { $cond: [{ $eq: ['$delivery_type', 'standard'] }, 0, 1] } },
          standard: { $sum: { $cond: [{ $eq: ['$delivery_type', 'standard'] }, 1, 0] } },
          last_order_at: { $first: '$createdAt' },
          first_order_at: { $last: '$createdAt' },
          last_snapshot: { $first: '$orderCustomer' },
          email: { $first: '$customer_email' },
        },
      },
      { $lookup: { from: OrderCustomer.collection.name, localField: 'last_snapshot', foreignField: '_id', as: 'snap' } },
      { $set: { snap: { $arrayElemAt: ['$snap', 0] } } },
    ];
    if (q) {
      const rx = { $regex: escapeRegex(q), $options: 'i' };
      pipeline.push({ $match: { $or: [{ 'snap.name': rx }, { 'snap.phone': rx }, { 'snap.pincode': rx }, { email: rx }] } });
    }
    pipeline.push(
      { $sort: { last_order_at: -1 } },
      { $facet: { rows: [{ $skip: skip }, { $limit: limit }], total: [{ $count: 'n' }] } },
    );

    const [result] = await Order.aggregate(pipeline);
    const total = result?.total?.[0]?.n || 0;
    const customers = (result?.rows || []).map((r) => ({
      customer_id: r._id,
      name: r.snap?.name || null,
      phone: r.snap?.phone || null,
      email: r.email || r.snap?.email || null,
      pincode: r.snap?.pincode || null,
      address: r.snap?.address || null,
      orders: r.orders,
      same_day_orders: r.same_day,
      standard_orders: r.standard,
      spent: r.spent,
      first_order_at: r.first_order_at,
      last_order_at: r.last_order_at,
    }));

    return res.status(200).json({
      success: true,
      data: { customers, pagination: { total, page, limit, totalPages: Math.max(Math.ceil(total / limit), 1) } },
    });
  } catch (error) {
    console.error('[admin] customer list failed:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};
