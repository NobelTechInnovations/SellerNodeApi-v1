import mongoose from 'mongoose';
import { feeSchedule, estimateSellerPayout, getPolicy } from '@oykloom/events';
import SellerCharge from '../../../models/earn/sellerCharge.js';
import { departmentOfCategory } from '../../../services/orders/orderRules.js';

/** GET /v1/seller/fees/schedule — what Oykloom takes, as sellers see it (public). */
export const getFeeSchedule = (req, res) => {
  res.status(200).json({ success: true, data: feeSchedule(getPolicy()) });
};

/**
 * POST /v1/seller/fees/estimate { price, weight_g, qty?, category_id? }
 * What the seller receives in the bank for one sale, after every fee.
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
    const policy = getPolicy();
    const extra = { weight_g: weightG || null, weight_assumed: !(weightG > 0), department };
    if (many) {
      const estimates = many.map((p) => (validPrice(p) ? estimateSellerPayout({ price: p, qty, weightG, department }, policy) : null));
      return res.status(200).json({ success: true, data: { estimates, ...extra } });
    }
    const data = estimateSellerPayout({ price, qty, weightG, department }, policy);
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
