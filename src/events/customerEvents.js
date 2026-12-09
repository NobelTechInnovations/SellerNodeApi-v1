// customer.upserted (buyer-service) → the staff view of buyers (buyer_accounts).
import mongoose from 'mongoose';
import BuyerAccount from '../models/customers/buyerAccount.js';

export async function storeBuyerAccount(event) {
    const d = event.data || {};
    if (!mongoose.isValidObjectId(d.customer_id)) return;
    const updatedAt = new Date(d.updated_at || event.occurredAt || Date.now());

    const existing = await BuyerAccount.findById(d.customer_id, { src_updated_at: 1, staff_status: 1 }).lean();
    if (existing?.src_updated_at && existing.src_updated_at > updatedAt) return; // we already have a newer one

    // A staff decision newer than this snapshot wins until buyer-service confirms it.
    const staff = existing?.staff_status;
    const status = staff?.at && staff.at > updatedAt ? staff.status : (d.account_status || 'good');

    const set = {
        phone: d.phone || null,
        name: d.name || null,
        email: d.email || null,
        account_status: status,
        account_level: d.account_level || 'free',
        created_at: d.created_at ? new Date(d.created_at) : null,
        last_login_at: d.last_login_at ? new Date(d.last_login_at) : null,
        src_updated_at: updatedAt,
    };
    const filter = existing
        ? { _id: d.customer_id, $or: [{ src_updated_at: null }, { src_updated_at: { $lte: updatedAt } }] }
        : { _id: d.customer_id };
    await BuyerAccount.updateOne(filter, { $set: set }, { upsert: !existing });
}
