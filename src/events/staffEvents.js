// staff.acted (every service) → Admin ▸ Staff ▸ What staff did.
import StaffAction from '../models/admin/StaffAction.js';

export async function storeStaffAction({ id, data: d }) {
    const { staff_id, name, role, service, method, route, target, status, at } = d;
    await StaffAction.updateOne({ _id: id }, { $setOnInsert: { staff_id, name, role, service, method, route, target, status, at } }, { upsert: true });
}
