import mongoose from 'mongoose';
import Category from '../../../models/products/category.js';
import jwt from 'jsonwebtoken';
import { feeSchedule, estimateSellerPayout, getPolicy, gstPlace, buyerDeliveryFee } from '@oykloom/events';
import SellerCharge from '../../../models/earn/sellerCharge.js';
import { departmentOfCategory, sellerGstPlace } from '../../../services/orders/orderRules.js';

/**
 * Where the asking seller is for GST on Oykloom's fees: from their account
 * when the request carries a seller token, else from gst_state_code or
 * pincode in the body, else outside Delhi (IGST). The total is the same
 * either way; only the CGST + SGST / IGST split changes.
 */
async function placeFor(req, policy) {
  const header = String(req.headers?.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (token && process.env.JWT_SECRET) {
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      if (decoded?.id && mongoose.isValidObjectId(decoded.id)) return await sellerGstPlace(decoded.id, policy);
    } catch { /* not signed in: fall through */ }
  }
  const code = String(req.body?.gst_state_code || '').trim();
  if (/^\d{2}$/.test(code)) return { state_code: code, intra: code === policy.gstStateCode, source: 'body' };
  return gstPlace({ pincode: req.body?.pincode || null }, policy);
}

/** GET /v1/seller/fees/schedule — what Oykloom takes, as sellers see it (public). */
export const getFeeSchedule = (req, res) => {
  res.status(200).json({ success: true, data: feeSchedule(getPolicy()) });
};

/**
 * POST /v1/seller/fees/estimate { price, qty?, category_id?, weight_g? }
 * What the seller receives in the bank for one sale, after Oykloom's fees
 * (commission, platform fee, GST on them). Delivery is paid by the buyer:
 * weight_g only shows what the buyer pays for standard delivery.
 * The same maths as the payout (packages/events policy.js). Public.
 */
const validPrice = (p) => Number.isFinite(p) && p > 0 && p <= 10000000;

export const estimateFees = async (req, res) => {
  try {
    // prices: [..] estimates several prices at once (one per variation); a bad entry gives null.
    const many = Array.isArray(req.body?.prices) ? req.body.prices.slice(0, 200).map(Number) : null;
    const price = Number(req.body?.price);
    const weightG = Number(req.body?.weight_g || 0);
    const qty = Number(req.body?.qty || 1);
    if (!many && !validPrice(price)) {
      return res.status(400).json({ success: false, error: 'Enter a selling price above ₹0' });
    }
    if (!Number.isFinite(weightG) || weightG < 0 || weightG > 1000000) {
      return res.status(400).json({ success: false, error: 'Weight must be in grams, 0 to 1,000,000' });
    }
    const categoryId = req.body?.category_id;
    const department = categoryId && mongoose.isValidObjectId(categoryId) ? await departmentOfCategory(categoryId) : null;
    // Grocery (same-day-only) and shared items pay commission only.
    const commissionOnly = req.body?.shared === true || (categoryId && mongoose.isValidObjectId(categoryId)
      ? Boolean(await Category.exists({ _id: { $in: [categoryId, ...(((await Category.findById(categoryId, { ancestors: 1 }).lean())?.ancestors) || [])] }, same_day_only: true }))
      : false);
    const policy = getPolicy();
    const place = await placeFor(req, policy);
    const intra = Boolean(place.intra);
    const extra = {
      department,
      gst_state_code: place.state_code || null,
      delivery_paid_by: 'buyer',
      weight_g: weightG || null,
      buyer_delivery: {
        standard: buyerDeliveryFee({ deliveryType: 'standard', weightG: (weightG || 500) * (qty > 0 ? qty : 1) }, policy),
        same_day: buyerDeliveryFee({ deliveryType: 'same_day' }, policy),
        weight_assumed: !(weightG > 0),
      },
    };
    if (many) {
      const estimates = many.map((p) => (validPrice(p) ? estimateSellerPayout({ price: p, qty, department, intra, commissionOnly }, policy) : null));
      return res.status(200).json({ success: true, data: { estimates, ...extra } });
    }
    const data = estimateSellerPayout({ price, qty, department, intra, commissionOnly }, policy);
    res.status(200).json({ success: true, data: { ...data, ...extra } });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
};

/** GET /v1/seller/fees/charges — this seller's late and cancellation charges, newest first. */
export const listCharges = async (req, res) => {
  try {
    const charges = await SellerCharge.find({ seller_id: req.user._id }).sort({ createdAt: -1 }).limit(200).lean();
    const pending = charges.filter((c) => !c.billed_payment_id).reduce((t, c) => t + c.total, 0);
    res.status(200).json({ success: true, data: { charges, pending_total: Math.round(pending * 100) / 100 } });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
};
