import mongoose from 'mongoose';

const adminSchema = new mongoose.Schema({
    name: {
        type: String,
        required: [true, 'Name is required'],
        trim: true,
        minlength: 2
    },
    email: {
        type: String,
        required: [true, 'Email is required'],
        unique: true,
        match: [/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/, 'Please enter a valid email address']
    },
    password: {
        type: String,
        required: [true, 'Password is required'],
        minlength: 8
    },
    // super_admin = owner. See ADMIN_ROLES in @oykloom/events.
    role: {
        type: String,
        enum: ['super_admin', 'admin', 'support', 'manager'],
        default: 'manager'
    },
    // false = cannot log in; kept instead of deleting so history stays readable
    active: { type: Boolean, default: true },
    last_login_at: { type: Date },
    // Sessions from before this moment are over (middleware/adminAuth.js).
    password_changed_at: { type: Date },
    // The newest one-time link to choose a password, as a fingerprint (services/admin/staffPasswords.js).
    password_link: { type: new mongoose.Schema({ hash: String, expires_at: Date, emailed_at: Date }, { _id: false }), select: false },
    created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },

}, { timestamps: true });

export default mongoose.model('Admin', adminSchema);