import mongoose from 'mongoose';
import Product from '../../../models/products/product.js';
import User from '../../../models/users/user.js';
import { recordStaffDecision } from '../../../services/catalog/listingReview.js';
import { moneySummary, moneyBySeller, ReportError } from '../../../services/admin/moneyReport.js';
import { orderDetail, adminCancel, sellerPerformance } from '../../../services/admin/orderControl.js';

/*
 * Admin ▸ Money, order detail and staff cancellation, seller performance and
 * payout hold, bulk product status. The work is in services/admin/.
 */

const fail = (res, err, what) => {
  if (err instanceof ReportError) return res.status(err.status).json({ success: false, message: err.message });
  console.error(`[admin] ${what} failed:`, err);
  return res.status(500).json({ success: false, message: `Could not load ${what}` });
};

// ── Money

export const getMoneySummary = async (req, res) => {
  try {
    res.json({ success: true, data: await moneySummary(req.query) });
  } catch (err) {
    fail(res, err, 'the money report');
  }
};

const CSV_COLUMNS = [
  ['name', 'Seller'], ['phone', 'Phone'], ['gstin', 'GSTIN'], ['pan', 'PAN'], ['gst_type', 'GST type'],
  ['orders', 'Orders'], ['cancelled', 'Cancelled'], ['gmv', 'Sales (₹)'], ['commission', 'Commission (₹)'],
  ['platform_fee', 'Platform fee (₹)'], ['charges', 'Charges (₹)'], ['cgst', 'CGST (₹)'], ['sgst', 'SGST (₹)'],
  ['igst', 'IGST (₹, fees, charges and ads)'], ['fees_total', 'Fees, charges and ads incl. GST (₹)'], ['ad_clicks', 'Ad clicks'], ['ads', 'Ads (₹)'], ['ads_gst', 'GST on ads (₹)'],
  ['payouts_paid', 'Paid out (₹)'], ['payouts_pending', 'Payouts owed (₹)'],
];
const cell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Quote, and stop spreadsheet formulas (a cell starting with = + - @).
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const getMoneyBySeller = async (req, res) => {
  try {
    const data = await moneyBySeller(req.query);
    if (req.query.format === 'csv') {
      const lines = [CSV_COLUMNS.map(([, h]) => cell(h)).join(',')];
      for (const r of data.rows) lines.push(CSV_COLUMNS.map(([k]) => cell(r[k])).join(','));
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="oykloom-sellers-${data.basis}-${data.range.from}-to-${data.range.to}.csv"`);
      return res.send(`﻿${lines.join('\n')}\n`);
    }
    return res.json({ success: true, data });
  } catch (err) {
    return fail(res, err, 'the seller money report');
  }
};

// ── Orders

export const getOrderDetail = async (req, res) => {
  try {
    res.json({ success: true, data: await orderDetail(req.params.orderId) });
  } catch (err) {
    fail(res, err, 'the order');
  }
};

export const postCancelOrder = async (req, res) => {
  try {
    const { reason, charge_seller: chargeSeller } = req.body || {};
    // Charging a seller is a money action: owners and admins only (managers may still cancel).
    if (chargeSeller === true && !['super_admin', 'admin'].includes(req.admin?.role)) {
      return res.status(403).json({ success: false, message: 'Only an owner or admin can charge the seller.' });
    }
    const data = await adminCancel(req.params.orderId, { reason, chargeSeller: chargeSeller === true }, req.admin?._id);
    const parts = [data.stock?.released_at && 'its stock is back on sale', data.payment?.method === 'payu' && data.payment?.status === 'paid' && 'the online payment is being refunded'].filter(Boolean);
    res.json({ success: true, message: `Order ${data.order_number} cancelled${parts.length ? `: ${parts.join(' and ')}` : ''}.`, data });
  } catch (err) {
    fail(res, err, 'the cancellation');
  }
};

// ── Sellers

export const getSellerPerformance = async (req, res) => {
  try {
    res.json({ success: true, data: await sellerPerformance(req.params.id, req.query) });
  } catch (err) {
    fail(res, err, 'seller performance');
  }
};

export const putPayoutHold = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return res.status(400).json({ success: false, message: 'Invalid seller' });
    const on = req.body?.on === true;
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    if (on && reason.length < 3) return res.status(400).json({ success: false, message: 'Write why the payouts are held (the seller sees it).' });
    const hold = on
      ? { on: true, reason, by: req.admin?._id ? String(req.admin._id) : null, at: new Date() }
      : { on: false, reason: null, by: req.admin?._id ? String(req.admin._id) : null, at: new Date() };
    const seller = await User.findByIdAndUpdate(id, { $set: { payout_hold: hold } }, { new: true }).select('payout_hold').lean();
    if (!seller) return res.status(404).json({ success: false, message: 'Seller not found' });
    return res.json({
      success: true,
      message: on ? 'Payouts held. Sales keep counting; nothing is paid until you lift the hold.' : 'Hold lifted. The next payout run pays what is due.',
      data: { payout_hold: seller.payout_hold },
    });
  } catch (err) {
    return fail(res, err, 'the payout hold');
  }
};

// ── Products

const BULK_MAX = 100;

export const postBulkProductStatus = async (req, res) => {
  try {
    const { product_ids: ids, status } = req.body || {};
    const note = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    const allowed = Product.schema.path('status').enumValues;
    if (!allowed.includes(status)) return res.status(400).json({ success: false, message: `status must be one of: ${allowed.join(', ')}` });
    if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ success: false, message: 'Pick at least one product' });
    if (ids.length > BULK_MAX) return res.status(400).json({ success: false, message: `Up to ${BULK_MAX} products at a time` });
    if (status === 'varification_failed' && note.length < 3) {
      return res.status(400).json({ success: false, message: 'Write why they are rejected (the sellers see it).' });
    }
    const wanted = [...new Set(ids.map(String))];
    const found = await Product.find({ product_id: { $in: wanted }, deleted_at: null }).select('product_id status').lean();
    const changed = found.filter((p) => p.status !== status).map((p) => p.product_id);
    if (changed.length) await Product.updateMany({ product_id: { $in: changed } }, { $set: { status } });
    // The automatic review keeps to these decisions, like a one-by-one change.
    await Promise.all(changed.map((pid) => recordStaffDecision(pid, status, { note, staffId: req.admin?._id })
      .catch((err) => console.warn(`[listing-review] staff decision not recorded for ${pid}: ${err.message}`))));
    return res.json({
      success: true,
      message: `${changed.length} changed${found.length - changed.length ? `, ${found.length - changed.length} already had that status` : ''}${wanted.length - found.length ? `, ${wanted.length - found.length} not found` : ''}.`,
      data: { changed: changed.length, unchanged: found.length - changed.length, missing: wanted.length - found.length },
    });
  } catch (err) {
    return fail(res, err, 'the bulk change');
  }
};
