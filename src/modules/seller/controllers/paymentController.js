import Order from '../../../models/orders/order.js';
import OrderProduct from '../../../models/orders/orderProduct.js';
import SellerPayment from '../../../models/earn/sellerPayment.js';
import SellerPaymentSummary from '../../../models/earn/sellerPaymentSummary.js';
import QuickSale from '../../../models/earn/quickSale.js';
import { calculatePayout, payoutHold, quickDueAt } from '../../../services/payouts/payoutService.js';
import { adsPaymentSummary } from '../../../services/ads/adsService.js';
import mongoose from 'mongoose';

/*
 * What a seller sees about their payouts is worked out from their own
 * SellerPayment records on every request. (SellerPaymentSummary is a cache the
 * payout jobs below bump; it is created empty and drifts from the records, so
 * the panel no longer reads it.)
 */

const DUE = ['pending', 'processing', 'failed'];
const STATUS_GROUPS = { due: DUE, paid: ['completed'] };
const DAY = 24 * 60 * 60 * 1000;
const IST = 330 * 60 * 1000; // payouts are reported in Indian time
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const money = (v) => Number(v) || 0;
const sum = (rows, key) => rows.reduce((t, r) => t + money(r[key]), 0);
const pad = (n) => String(n).padStart(2, '0');
const sellerObjectId = (req) => new mongoose.Types.ObjectId(String(req.user._id));

function istParts(date) {
  const x = new Date(new Date(date).getTime() + IST);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), dow: (x.getUTCDay() + 6) % 7 };
}

const dayKey = (d) => d.toISOString().slice(0, 10);
const dayLabel = (d) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;

/** The chart's buckets, oldest first: 30 days, 12 weeks (from Monday) or 12 months. */
function trendBuckets(period) {
  const p = istParts(Date.now());
  const out = [];
  if (period === 'monthly') {
    for (let i = 11; i >= 0; i -= 1) {
      const d = new Date(Date.UTC(p.y, p.m - i, 1));
      out.push({ key: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`, label: `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}` });
    }
  } else if (period === 'weekly') {
    for (let i = 11; i >= 0; i -= 1) {
      const d = new Date(Date.UTC(p.y, p.m, p.d - p.dow - 7 * i));
      out.push({ key: dayKey(d), label: dayLabel(d) });
    }
  } else {
    for (let i = 29; i >= 0; i -= 1) {
      const d = new Date(Date.UTC(p.y, p.m, p.d - i));
      out.push({ key: dayKey(d), label: dayLabel(d) });
    }
  }
  return out;
}

function trendKey(date, period) {
  const p = istParts(date);
  if (period === 'monthly') return `${p.y}-${pad(p.m + 1)}`;
  if (period === 'weekly') return dayKey(new Date(Date.UTC(p.y, p.m, p.d - p.dow)));
  return dayKey(new Date(Date.UTC(p.y, p.m, p.d)));
}

function payoutRow(p) {
  const lines = p.orders || [];
  return {
    payment_date: p.payment_date,
    order_amount: money(p.order_amount),
    ads_cost: money(p.ads_cost),
    marketplace_fees: money(p.marketplace_fees),
    charges: money(p.charges),
    referrals: money(p.referral_earnings),
    shipping_charges: money(p.shipping_charges),
    return_shipping_charges: money(p.return_shipping_charges),
    order_count: lines.filter((l) => !l.is_return && l.status !== 'return_shipping_charge').length,
    return_count: lines.filter((l) => l.is_return).length,
    net_amount: money(p.net_amount),
    status: p.payout_status,
    transaction_id: p.transaction_id || null,
    details: p._id,
  };
}

/**
 * GET /v1/seller/payment/summary?period=daily|weekly|monthly
 * Paid to date, what is still owed, the next and last payout, deductions in
 * the last 30 days and the payouts chart.
 */
export const getPaymentSummary = async (req, res) => {
  try {
    const sellerId = sellerObjectId(req);
    const period = ['daily', 'weekly', 'monthly'].includes(req.query.period) ? req.query.period : 'daily';
    const buckets = trendBuckets(period);
    const since30 = new Date(Date.now() - 30 * DAY);

    const [paid, due, recent, ads] = await Promise.all([
      SellerPayment.find({ seller_id: sellerId, payout_status: 'completed' })
        .select('payment_date net_amount transaction_id').sort({ payment_date: -1 }).lean(),
      SellerPayment.find({ seller_id: sellerId, payout_status: { $in: DUE } })
        .select('payment_date net_amount payout_status').sort({ payment_date: 1 }).lean(),
      SellerPayment.find({ seller_id: sellerId, createdAt: { $gte: since30 } })
        .select('ads_cost return_shipping_charges shipping_charges marketplace_fees charges orders.is_return').lean(),
      adsPaymentSummary(sellerId),
    ]);
    const hold = await payoutHold(sellerId);

    const next = due.find((p) => p.payout_status !== 'failed') || null;
    const last = paid[0] || null;

    const totals = new Map(buckets.map((b) => [b.key, { total: 0, count: 0 }]));
    for (const p of paid) {
      const slot = totals.get(trendKey(p.payment_date, period));
      if (slot) { slot.total += money(p.net_amount); slot.count += 1; }
    }

    const returnShipping = sum(recent, 'return_shipping_charges');
    const adsCost = sum(recent, 'ads_cost');
    const marketplaceFees = sum(recent, 'marketplace_fees');
    const charges = sum(recent, 'charges');

    return res.status(200).json({
      success: true,
      data: {
        // Oykloom put payouts on hold (Admin ▸ Sellers): shown on the Payments page.
        payout_hold: hold ? { reason: hold.reason || null, at: hold.at || null } : null,
        payments_to_date: sum(paid, 'net_amount'),
        payouts_completed: paid.length,
        total_outstanding_payment: sum(due, 'net_amount'),
        outstanding_count: due.length,
        failed_count: due.filter((p) => p.payout_status === 'failed').length,
        next_payment: next
          ? { amount: money(next.net_amount), date: next.payment_date, status: next.payout_status }
          : { amount: 0, date: null, status: null },
        last_payment: last
          ? { amount: money(last.net_amount), date: last.payment_date, transaction_id: last.transaction_id || null }
          : { amount: 0, date: null, transaction_id: null },
        deductions_30d: {
          marketplace_fees: marketplaceFees, // commission, platform fee, Oykloom delivery and GST on them
          charges, // late-dispatch and cancellation charges
          return_shipping: returnShipping,
          ads_cost: adsCost,
          shipping: sum(recent, 'shipping_charges'),
          returns: recent.reduce((n, p) => n + (p.orders || []).filter((l) => l.is_return).length, 0),
          total: Math.round((marketplaceFees + charges + returnShipping + adsCost) * 100) / 100,
        },
        ads, // sponsored listings: spend and clicks in the last 30 days, and what the next payout will take
        period,
        payment_trends: buckets.map((b) => ({ _id: b.key, label: b.label, ...totals.get(b.key) })),
      },
    });
  } catch (error) {
    console.error('Error in getPaymentSummary:', error);
    return res.status(500).json({ success: false, message: 'Could not load your payments', error: error.message });
  }
};

/**
 * GET /v1/seller/payment/details?status=due|paid&page&limit
 * The seller's payouts with totals for the same filter: "due" is everything
 * not yet paid (scheduled, processing or failed), "paid" the completed ones.
 */
export const getPaymentDetails = async (req, res) => {
  try {
    const sellerId = sellerObjectId(req);
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const statuses = STATUS_GROUPS[req.query.status];
    const filter = { seller_id: sellerId, ...(statuses ? { payout_status: { $in: statuses } } : {}) };

    const [payments, totals] = await Promise.all([
      SellerPayment.find(filter)
        .sort({ payment_date: req.query.status === 'due' ? 1 : -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      SellerPayment.aggregate([
        { $match: filter },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            order_amount: { $sum: '$order_amount' },
            ads_cost: { $sum: '$ads_cost' },
            fees: { $sum: '$marketplace_fees' },
            charges: { $sum: '$charges' },
            referral: { $sum: '$referral_earnings' },
            shipping: { $sum: '$shipping_charges' },
            return_shipping: { $sum: '$return_shipping_charges' },
            net: { $sum: '$net_amount' },
          },
        },
      ]),
    ]);

    const t = totals[0] || {};
    const total = t.count || 0;
    return res.status(200).json({
      success: true,
      data: {
        status: statuses ? req.query.status : 'all',
        total_net_order_amount: money(t.order_amount),
        total_net_ads_cost: money(t.ads_cost),
        total_marketplace_fees: money(t.fees),
        total_charges: money(t.charges),
        total_net_referral_earning: money(t.referral),
        total_shipping_charges: money(t.shipping),
        total_return_shipping_charges: money(t.return_shipping),
        total_amount: money(t.net),
        payments: payments.map(payoutRow),
        pagination: { total, page, limit, pages: Math.ceil(total / limit) },
      },
    });
  } catch (error) {
    console.error('Error in getPaymentDetails:', error);
    return res.status(500).json({ success: false, message: 'Could not load your payouts', error: error.message });
  }
};

/**
 * GET /v1/seller/payment/details/:paymentId
 * One payout with its order lines (order number and product name included).
 */
export const getSinglePaymentDetails = async (req, res) => {
  try {
    const { paymentId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(paymentId)) {
      return res.status(400).json({ success: false, message: 'Invalid payment ID' });
    }

    const payment = await SellerPayment.findOne({ _id: paymentId, seller_id: req.user._id }).lean();
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment not found' });
    }

    const lines = payment.orders || [];
    const [orders, items] = await Promise.all([
      Order.find({ _id: { $in: lines.map((l) => l.order_id).filter(Boolean) } }).select('order_number').lean(),
      OrderProduct.find({ _id: { $in: lines.map((l) => l.order_product_id).filter(Boolean) } })
        .select('product_instance qty sku').lean(),
    ]);
    const orderNumber = new Map(orders.map((o) => [String(o._id), o.order_number]));
    const item = new Map(items.map((i) => [String(i._id), i]));

    const describe = (l) => {
      const it = item.get(String(l.order_product_id));
      return {
        order_id: l.order_id || null,
        order_number: l.quick_order || orderNumber.get(String(l.order_id)) || null,
        product_name: l.quick_order ? 'Quick Order' : it?.product_instance?.name || 'Product',
        qty: it?.qty || it?.product_instance?.qty || null,
        sku: it?.product_instance?.sku || it?.sku || null,
        amount: money(l.amount),
        status: l.status,
        delivery_date: l.delivery_date || null,
        is_return: Boolean(l.is_return),
        return_date: l.return_date || null,
        return_shipping_charge: money(l.return_shipping_charge),
        fees: l.fees || null,
        net: l.net == null ? null : money(l.net),
      };
    };

    return res.status(200).json({
      success: true,
      data: {
        payment_id: payment._id,
        payment_date: payment.payment_date,
        status: payment.payout_status,
        order_amount: money(payment.order_amount),
        ads_cost: money(payment.ads_cost),
        commission: money(payment.commission),
        platform_fees: money(payment.platform_fees),
        delivery_fees: money(payment.delivery_fees),
        gst_on_fees: money(payment.gst_on_fees),
        marketplace_fees: money(payment.marketplace_fees),
        charges: money(payment.charges),
        referral_earnings: money(payment.referral_earnings),
        shipping_charges: money(payment.shipping_charges),
        return_shipping_charges: money(payment.return_shipping_charges),
        net_amount: money(payment.net_amount),
        transaction_id: payment.transaction_id || null,
        description: payment.description || null,
        orders: lines.filter((l) => l.status !== 'return_shipping_charge').map(describe),
        return_shipping_charges_details: lines.filter((l) => l.status === 'return_shipping_charge').map(describe),
      },
    });
  } catch (error) {
    console.error('Error in getSinglePaymentDetails:', error);
    return res.status(500).json({ success: false, message: 'Could not load this payout', error: error.message });
  }
};

/**
 * GET /v1/seller/payment/quick
 * What the shop sold through Quick Order: money on its way (from the moment the buyer paid until it is in a payout), and
 * the last 50 sales with when each is due and the payout it is in.
 */
export const getQuickSales = async (req, res) => {
  try {
    const sellerId = sellerObjectId(req);
    const waiting = { seller_id: sellerId, payment_id: null, state: { $in: ['paid', 'delivered'] } };
    const [rows, [coming]] = await Promise.all([
      QuickSale.find({ seller_id: sellerId }).sort({ paid_at: -1 }).limit(50).lean(),
      QuickSale.aggregate([{ $match: waiting }, { $group: { _id: null, net: { $sum: '$net' }, count: { $sum: 1 } } }]),
    ]);
    const payouts = new Map((await SellerPayment.find({ _id: { $in: rows.map((r) => r.payment_id).filter(Boolean) } }).select('payout_status payment_date').lean()).map((p) => [String(p._id), p]));
    return res.status(200).json({
      success: true,
      data: {
        coming: { net: Math.round(money(coming?.net) * 100) / 100, count: coming?.count || 0 },
        sales: rows.map((s) => {
          const p = payouts.get(String(s.payment_id));
          return {
            order_number: s.order_number, state: s.state, amount: money(s.amount), commission: money(s.commission), gst: money(s.gst), net: money(s.net), back: money(s.back),
            ticket_open: Boolean(s.ticket_open), paid_at: s.paid_at, delivered_at: s.delivered_at, due_at: quickDueAt(s),
            payout: p ? { id: p._id, status: p.payout_status, date: p.payment_date } : null,
          };
        }),
      },
    });
  } catch (error) {
    console.error('getQuickSales:', error.message);
    return res.status(500).json({ success: false, message: 'Could not load your Quick Order sales' });
  }
};

/**
 * POST /v1/seller/payment/calculate/:sellerId (admin)
 * Creates the seller's next payout now. The same calculation runs every day
 * on its own (services/payouts/payoutService.js); both take a per-seller lock,
 * so an order line is never paid twice.
 */
export const calculateSellerPayments = async (req, res) => {
  try {
    const sellerId = req.params.sellerId || req.user?._id;
    if (!sellerId || !mongoose.Types.ObjectId.isValid(String(sellerId))) {
      return res.status(400).json({ success: false, message: 'Seller ID is required' });
    }
    const r = await calculatePayout(sellerId);
    if (r.held) {
      return res.status(409).json({ success: false, message: `Payouts for this seller are on hold${r.hold.reason ? `: ${r.hold.reason}` : ''}. Lift the hold in Admin ▸ Sellers first.` });
    }
    if (r.busy) {
      return res.status(409).json({ success: false, message: 'A payout for this seller is being calculated right now. Try again in a minute.' });
    }
    if (!r.created) {
      return res.status(200).json({ success: true, message: 'No new payments to calculate', data: r.data });
    }
    return res.status(200).json({ success: true, message: 'Payment calculated successfully', data: r.data });
  } catch (error) {
    console.error('calculateSellerPayments:', error.message);
    return res.status(500).json({ success: false, message: 'An error occurred while calculating payments' });
  }
};

const PAY_MODES = ['NEFT', 'RTGS', 'IMPS', 'UPI', 'OTHER'];
export class PayoutError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/**
 * Marks one payout paid after staff sent the money by bank (no payout API is
 * connected). Records the UTR and bank details; a UTR can be used only once.
 * input: { utr | transactionId, bank_reference, mode, paid_on (YYYY-MM-DD), from_account, note }
 */
export async function markPayoutPaid(paymentId, input = {}, admin = null) {
  if (!mongoose.Types.ObjectId.isValid(paymentId)) throw new PayoutError(400, 'Invalid payment ID format');
  const utr = String(input.utr ?? input.transactionId ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (!utr) throw new PayoutError(400, 'Enter the bank transaction reference (UTR) for this payout');
  if (!/^[A-Z0-9]{6,30}$/.test(utr)) throw new PayoutError(400, 'A UTR is 6 to 30 letters and digits (NEFT 16, RTGS 22, IMPS 12)');
  const mode = input.mode ? String(input.mode).toUpperCase() : null;
  if (mode && !PAY_MODES.includes(mode)) throw new PayoutError(400, `Payment mode is one of ${PAY_MODES.join(', ')}`);
  let paidOn = new Date();
  if (input.paid_on) {
    paidOn = new Date(`${String(input.paid_on).slice(0, 10)}T12:00:00+05:30`);
    if (Number.isNaN(paidOn.getTime()) || paidOn.getTime() > Date.now() + 86400e3) throw new PayoutError(400, 'Paid on must be a real date, not in the future');
  }
  const clip = (v, n) => (v == null || v === '' ? null : String(v).trim().slice(0, n));

  const owed = await SellerPayment.findById(paymentId).select('seller_id').lean();
  if (!owed) throw new PayoutError(404, 'Payment not found');
  const hold = await payoutHold(owed.seller_id);
  if (hold) throw new PayoutError(409, `Payouts for this seller are on hold${hold.reason ? `: ${hold.reason}` : ''}. Lift the hold before paying.`);
  const reused = await SellerPayment.findOne({ _id: { $ne: paymentId }, $or: [{ 'bank_transfer.utr': utr }, { transaction_id: utr }] }).select('_id').lean();
  if (reused) throw new PayoutError(409, 'This UTR is already recorded on another payout. Check the reference.');

  // Only a payout that is still owed can be marked as paid, and only once
  const payment = await SellerPayment.findOneAndUpdate(
    { _id: paymentId, payout_status: { $in: ['pending', 'processing', 'failed'] } },
    {
      payout_status: 'completed',
      transaction_id: utr,
      bank_transfer: {
        utr,
        bank_reference: clip(input.bank_reference ?? input.bankReference, 60),
        mode,
        paid_on: paidOn,
        from_account: clip(input.from_account ?? input.fromAccount, 40),
        note: clip(input.note, 300),
        by: admin?._id ? String(admin._id) : null,
        by_name: admin?.name || null,
        at: new Date(),
      },
    },
    { new: true }
  );
  if (!payment) throw new PayoutError(409, 'This payout is already marked as paid');

  await SellerPaymentSummary.findOneAndUpdate(
    { seller_id: payment.seller_id },
    {
      $inc: { total_paid: payment.net_amount, outstanding_amount: -payment.net_amount },
      $set: { last_payout_date: paidOn, last_payout_amount: payment.net_amount, next_payout_amount: 0 },
    }
  );
  return payment;
}

/** POST /v1/seller/payment/process (money staff) { paymentId, transactionId | utr, bank_reference, mode, paid_on, from_account, note } */
export const processSellerPayment = async (req, res) => {
  try {
    const payment = await markPayoutPaid(req.body?.paymentId, req.body || {}, req.admin);
    res.locals.about = String(payment._id); // for the list of what staff did
    return res.status(200).json({
      success: true,
      message: 'Payout marked as paid',
      data: { payment_id: payment._id, status: payment.payout_status, transaction_id: payment.transaction_id, bank_transfer: payment.bank_transfer, amount: payment.net_amount },
    });
  } catch (error) {
    if (error instanceof PayoutError) return res.status(error.status).json({ success: false, message: error.message });
    console.error('Error in processSellerPayment:', error);
    return res.status(500).json({ success: false, message: 'An error occurred while processing payment', error: error.message });
  }
};

/**
 * Generate initial payment history for all past orders
 * This is a utility function to populate payment history for existing orders
 */
export const generateInitialPaymentHistory = async (req, res) => {
  try {
    // Oykloom admins run this for one seller (see paymentRoutes)
    const sellerId = req.params.sellerId || (req.user && req.user._id);

    if (!sellerId || !mongoose.Types.ObjectId.isValid(String(sellerId))) {
      return res.status(400).json({
        success: false,
        message: 'Seller ID is required'
      });
    }

    if (await payoutHold(sellerId)) {
      return res.status(409).json({ success: false, message: 'Payouts for this seller are on hold. Lift the hold in Admin ▸ Sellers first.' });
    }

    console.log(`Generating initial payment history for seller: ${sellerId}`);
    
    // Step 1: Find all OrderProduct records for this seller - this is the correct way 
    // to find orders associated with a seller since sellerId is in the OrderProduct model
    const orderProducts = await OrderProduct.find({
      sellerId: sellerId
    }).populate('productId');
    
    console.log(`Found ${orderProducts.length} order products for this seller`);
    
    // Step 2: Get already processed order product IDs
    const processedPayments = await SellerPayment.find({ seller_id: sellerId });
    const processedOrderProductIds = new Set();
    
    processedPayments.forEach(payment => {
      payment.orders.forEach(order => {
        if (order.order_product_id) {
          processedOrderProductIds.add(order.order_product_id.toString());
        }
      });
    });
    
    console.log(`Found ${processedOrderProductIds.size} already processed order products`);
    
    // Step 3: Find the corresponding orders for each order product
    // and group them by week for payment processing
    const ordersByWeek = {};
    
    for (const orderProduct of orderProducts) {
      // Skip if already processed
      if (processedOrderProductIds.has(orderProduct._id.toString())) {
        console.log(`Skipping already processed order product: ${orderProduct._id}`);
        continue;
      }
      
      try {
        // Find the order that references this order product
        const order = await Order.findOne({ orderProduct: orderProduct._id });
        
        if (!order) {
          console.log(`Could not find order for orderProduct: ${orderProduct._id}`);
          continue;
        }
        
        // We include delivered, shipped, and returned orders
        if (order.status !== 'delivered' && order.status !== 'shipped' && order.status !== 'returned') {
          console.log(`Skipping order with status: ${order.status}`);
          continue;
        }
        
        // Get the week of the order (for weekly payment batching)
        const orderDate = order.updatedAt || order.createdAt;
        const weekStart = new Date(orderDate);
        weekStart.setDate(weekStart.getDate() - weekStart.getDay()); // Set to Sunday
        weekStart.setHours(0, 0, 0, 0);
        const weekKey = weekStart.toISOString().slice(0, 10);
        
        if (!ordersByWeek[weekKey]) {
          ordersByWeek[weekKey] = {
            deliveredOrShippedOrders: [],
            returnedOrders: [],
            paymentDate: new Date(weekStart.getTime() + 7 * 24 * 60 * 60 * 1000) // One week after the week start
          };
        }
        
        // Store the order with its corresponding order product
        if (order.status === 'delivered' || order.status === 'shipped') {
          ordersByWeek[weekKey].deliveredOrShippedOrders.push({
            order,
            orderProduct
          });
        } else if (order.status === 'returned') {
          ordersByWeek[weekKey].returnedOrders.push({
            order,
            orderProduct
          });
        }
      } catch (error) {
        console.error(`Error processing orderProduct ${orderProduct._id}:`, error);
      }
    }
    
    console.log(`Grouped orders into ${Object.keys(ordersByWeek).length} weekly batches`);
    
    // Step 4: Process each week's orders
    const createdPayments = [];
    
    for (const [weekKey, weekData] of Object.entries(ordersByWeek)) {
      try {
        const { deliveredOrShippedOrders, returnedOrders, paymentDate } = weekData;
        
        // Calculate payment details
        let totalOrderAmount = 0;
        let totalReturnShippingCharges = 0;
        let totalShippingCharges = 0;
        const orderDetails = [];
        const returnShippingDetails = []; // New array to track return shipping charges
        
        // Process delivered and shipped orders
        for (const { order, orderProduct } of deliveredOrShippedOrders) {
          const amount = orderProduct.total || 0;
          totalOrderAmount += amount;
          
          // Add shipping charges
          const shippingCharge = orderProduct.shipping || 0;
          totalShippingCharges += shippingCharge;
          
          orderDetails.push({
            order_id: order._id,
            product_id: orderProduct.productId,
            order_product_id: orderProduct._id,
            amount: amount,
            status: order.status,
            delivery_date: order.updatedAt || order.createdAt,
            is_return: false,
            shipping_charge: shippingCharge
          });
        }
        
        // Process returned orders
        for (const { order, orderProduct } of returnedOrders) {
          const returnShippingCharge = 30; // Fixed charge per your requirement
          totalReturnShippingCharges += returnShippingCharge;
          
          // Add the refund entry
          orderDetails.push({
            order_id: order._id,
            product_id: orderProduct.productId,
            order_product_id: orderProduct._id,
            amount: -(orderProduct.total || 0), // Negative to indicate refund
            status: order.status,
            delivery_date: order.createdAt,
            is_return: true,
            return_date: order.updatedAt || order.createdAt,
            return_shipping_charge: 0, // Set to 0 as we'll record it separately
            shipping_charge: 0 // No shipping charge for returns
          });
          
          // Add a separate entry for the return shipping charge
          returnShippingDetails.push({
            order_id: order._id,
            product_id: orderProduct.productId,
            order_product_id: orderProduct._id,
            amount: -returnShippingCharge, // Negative to indicate deduction
            status: 'return_shipping_charge',
            description: `Return shipping charge for order ${order.order_number || order._id}`,
            return_date: order.updatedAt || order.createdAt,
            return_shipping_charge: returnShippingCharge,
            shipping_charge: 0 // No shipping charge for this entry
          });
        }
        
        // Combine regular orders and return shipping charges
        const allOrderDetails = [...orderDetails, ...returnShippingDetails];
        
        // Calculate net amount
        const netAmount = totalOrderAmount + totalShippingCharges - totalReturnShippingCharges;
        
        // Only create payment record if there are orders
        if (allOrderDetails.length > 0) {
          const payment = await SellerPayment.create({
            seller_id: sellerId,
            payment_date: paymentDate,
            payout_status: 'pending',
            order_amount: totalOrderAmount,
            shipping_charges: totalShippingCharges,
            return_shipping_charges: totalReturnShippingCharges,
            net_amount: netAmount,
            orders: allOrderDetails // Include both regular orders and shipping charges
          });
          
          createdPayments.push({
            payment_id: payment._id,
            week: weekKey,
            order_count: orderDetails.length,
            return_count: returnShippingDetails.length,
            order_amount: totalOrderAmount,
            shipping_charges: totalShippingCharges,
            return_shipping_charges: totalReturnShippingCharges,
            net_amount: netAmount
          });
        }
      } catch (error) {
        console.error(`Error processing week ${weekKey}:`, error);
      }
    }
    
    // Step 5: Update the seller payment summary
    if (createdPayments.length > 0) {
      // Calculate total outstanding amount
      const totalOutstanding = createdPayments.reduce((sum, p) => sum + p.net_amount, 0);
      
      // Find the latest payment date
      const latestPayment = createdPayments.sort((a, b) => {
        return new Date(b.week) - new Date(a.week);
      })[0];
      
      // Update the summary
      await SellerPaymentSummary.findOneAndUpdate(
        { seller_id: sellerId },
        {
          $inc: {
            outstanding_amount: totalOutstanding
          },
          $set: {
            next_payout_date: new Date(), // Today
            next_payout_amount: totalOutstanding,
            last_payout_date: null,
            last_payout_amount: 0
          }
        },
        { new: true, upsert: true }
      );
    }
    
    return res.status(200).json({
      success: true,
      message: `Generated ${createdPayments.length} payment records`,
      data: {
        created_payments: createdPayments,
        total_orders_processed: createdPayments.reduce((sum, p) => sum + p.order_count, 0),
        total_returns_processed: createdPayments.reduce((sum, p) => sum + p.return_count, 0),
        total_amount: createdPayments.reduce((sum, p) => sum + p.order_amount, 0),
        total_shipping_charges: createdPayments.reduce((sum, p) => sum + p.shipping_charges, 0),
        total_return_shipping_charges: createdPayments.reduce((sum, p) => sum + p.return_shipping_charges, 0),
        total_net_amount: createdPayments.reduce((sum, p) => sum + p.net_amount, 0)
      }
    });
    
  } catch (error) {
    console.error('Error in generateInitialPaymentHistory:', error);
    return res.status(500).json({
      success: false,
      message: 'An error occurred while generating payment history',
      error: error.message
    });
  }
};
