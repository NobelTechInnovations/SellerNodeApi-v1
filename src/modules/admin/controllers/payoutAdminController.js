// Admin ▸ Payouts: seller payouts the daily job created, and marking them paid
// after a manual bank transfer (UTR). Mounted at /v1/admin/payouts.
import mongoose from 'mongoose';
import SellerPayment from '../../../models/earn/sellerPayment.js';
import User from '../../../models/users/user.js';
import SellerBusinessDetails from '../../../models/users/sellerBusinessDetails.js';
import SellerBankDetails from '../../../models/users/sellerBankDetails.js';
import { markPayoutPaid, PayoutError } from '../../seller/controllers/paymentController.js';

const STATUSES = ['pending', 'processing', 'completed', 'failed'];
const last4 = (v) => (v ? `•••• ${String(v).slice(-4)}` : null);

// GET /v1/admin/payouts?status=owed|pending|processing|completed|failed&seller=<id>&page=&limit=
export const listPayouts = async (req, res) => {
    try {
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);
        const st = String(req.query.status || 'owed');
        const filter = {};
        if (st === 'owed') filter.payout_status = { $in: ['pending', 'processing', 'failed'] };
        else if (STATUSES.includes(st)) filter.payout_status = st;
        if (req.query.seller && mongoose.isValidObjectId(req.query.seller)) filter.seller_id = new mongoose.Types.ObjectId(req.query.seller);
        const [rows, total, owed] = await Promise.all([
            SellerPayment.find(filter, { orders: 0 }).sort({ payment_date: st === 'completed' ? -1 : 1 }).skip((page - 1) * limit).limit(limit).lean(),
            SellerPayment.countDocuments(filter),
            SellerPayment.aggregate([{ $match: { payout_status: { $in: ['pending', 'processing', 'failed'] } } }, { $group: { _id: null, n: { $sum: 1 }, net: { $sum: '$net_amount' } } }]),
        ]);
        const ids = [...new Set(rows.map((r) => String(r.seller_id)))];
        const [users, biz, banks] = await Promise.all([
            User.find({ _id: { $in: ids } }).select('name phone payout_hold').lean(),
            SellerBusinessDetails.find({ seller_id: { $in: ids } }).select('seller_id business_name').lean(),
            SellerBankDetails.find({ seller_id: { $in: ids } }).lean().catch(() => []),
        ]);
        const u = new Map(users.map((x) => [String(x._id), x]));
        const b = new Map(biz.map((x) => [String(x.seller_id), x]));
        const bank = new Map(banks.map((x) => [String(x.seller_id), x]));
        return res.json({
            success: true,
            data: {
                payouts: rows.map((p) => {
                    const sid = String(p.seller_id);
                    const acct = bank.get(sid);
                    return {
                        id: String(p._id),
                        seller: { id: sid, name: b.get(sid)?.business_name || u.get(sid)?.name || null, phone: u.get(sid)?.phone || null, on_hold: Boolean(u.get(sid)?.payout_hold?.on) },
                        bank: acct ? { holder: acct.account_holder_name || null, account: last4(acct.account_number), ifsc: acct.ifsc_code || null, bank: acct.bank_name || null } : null,
                        payment_date: p.payment_date,
                        status: p.payout_status,
                        order_amount: p.order_amount,
                        fees: p.marketplace_fees,
                        charges: p.charges,
                        ads: (p.ads_cost || 0) + (p.ads_gst || 0),
                        tcs: p.tcs?.total || 0,
                        tds: p.tds?.amount || 0,
                        net_amount: p.net_amount,
                        bank_transfer: p.bank_transfer?.utr ? p.bank_transfer : (p.transaction_id ? { utr: p.transaction_id } : null),
                    };
                }),
                summary: { owed_count: owed[0]?.n || 0, owed_net: Math.round((owed[0]?.net || 0) * 100) / 100 },
                pagination: { page, limit, total, pages: Math.ceil(total / limit) },
            },
        });
    } catch (error) {
        console.error('[admin] payouts list failed:', error.message);
        return res.status(500).json({ success: false, message: 'Could not load payouts' });
    }
};

// POST /v1/admin/payouts/:id/mark-paid { utr, bank_reference, mode, paid_on, from_account, note }
export const markPaid = async (req, res) => {
    try {
        const p = await markPayoutPaid(req.params.id, req.body || {}, req.admin);
        return res.json({ success: true, message: 'Payout marked as paid', data: { id: String(p._id), status: p.payout_status, bank_transfer: p.bank_transfer } });
    } catch (error) {
        if (error instanceof PayoutError) return res.status(error.status).json({ success: false, message: error.message });
        console.error('[admin] mark payout paid failed:', error.message);
        return res.status(500).json({ success: false, message: 'Could not mark the payout paid' });
    }
};
