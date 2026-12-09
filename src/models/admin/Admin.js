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
        match: [
            /^\w+([\.-]?\w+)*@\w+([\.-]?\w+)*(\.\w{2,3})+$/,
            'Please enter a valid email address'
        ]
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
    created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },

}, { timestamps: true });

export default mongoose.model('Admin', adminSchema);