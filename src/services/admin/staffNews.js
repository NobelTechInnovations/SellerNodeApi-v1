import mongoose from 'mongoose';
import { EVENTS } from '@oykloom/events';
import { bus } from '../../events/bus.js';
import Admin from '../../models/admin/Admin.js';

/*
 * The other services check a staff member's sign-in themselves. They hear of every change of an account here
 * (staff.changed), so somebody removed is refused everywhere with the next click. Everybody is told of once more at
 * each start: a service that is new, or missed something, knows again.
 */
const news = (a) => ({
    type: EVENTS.STAFF_CHANGED,
    key: String(a._id),
    data: {
        staff_id: String(a._id),
        role: a.role,
        active: a.active !== false,
        signed_out_before: a.password_changed_at?.toISOString() ?? null,
        at: new Date(a.updatedAt ?? 0).toISOString(),
    },
});

/** Call it right after an account was saved. */
export const tellOfStaff = (...accounts) => bus.publishMany(accounts.map(news));

export const tellOfEverybody = async (filter = {}) => tellOfStaff(...await Admin.find(filter, 'role active password_changed_at updatedAt').lean());

export function startStaffNews({ logger = console } = {}) {
    const go = () => tellOfEverybody().catch((err) => logger.warn?.(`[staff] the other services were not told who works here: ${err.message}`));
    if (mongoose.connection.readyState === 1) go();
    else mongoose.connection.once('connected', go);
}
