import mongoose from 'mongoose';

/** What a staff member changed, in whichever service (staff.acted). Kept for a year. */
const staffActionSchema = new mongoose.Schema({
    _id: String, // the event's id: a repeated event is the same line
    staff_id: String,
    name: String,
    role: String,
    service: String,
    method: String,
    route: String, // the pattern: /v1/admin/payouts/:id/mark-paid
    target: { type: String, default: null }, // what it was about: the ids in the address
    status: Number,
    at: Date,
}, { collection: 'staffactions', versionKey: false });

staffActionSchema.index({ at: 1 }, { expireAfterSeconds: 365 * 86400 });
staffActionSchema.index({ staff_id: 1, at: -1 });

export default mongoose.models.StaffAction || mongoose.model('StaffAction', staffActionSchema);
