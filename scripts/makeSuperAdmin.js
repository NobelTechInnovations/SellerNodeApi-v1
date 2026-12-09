// Make an existing staff account the owner (super_admin).
//   node scripts/makeSuperAdmin.js --email you@example.com            (preview)
//   node scripts/makeSuperAdmin.js --email you@example.com --write    (apply)
// Inside Docker: docker compose exec seller-service node scripts/makeSuperAdmin.js --email ... --write
import 'dotenv/config';
import mongoose from 'mongoose';
import Admin from '../src/models/admin/Admin.js';

const arg = (name) => {
    const i = process.argv.indexOf(name);
    return i > -1 ? process.argv[i + 1] : undefined;
};

const email = String(arg('--email') || '').trim();
const write = process.argv.includes('--write');
if (!email) {
    console.error('Usage: node scripts/makeSuperAdmin.js --email <staff email> [--write]');
    process.exit(1);
}

await mongoose.connect(process.env.SELLER_DB_URI || process.env.MONGO_URI);
try {
    const admin = await Admin.findOne({ email }).collation({ locale: 'en', strength: 2 });
    if (!admin) {
        console.error(`No staff account with email ${email}. Log in once to the admin panel or create the account first.`);
        process.exitCode = 1;
    } else if (admin.role === 'super_admin' && admin.active !== false) {
        console.log(`${admin.email} is already the owner (super_admin).`);
    } else if (!write) {
        console.log(`Would make ${admin.email} (${admin.role}) the owner. Re-run with --write to apply.`);
    } else {
        admin.role = 'super_admin';
        admin.active = true;
        await admin.save();
        console.log(`${admin.email} is now the owner (super_admin). Log out and in again to see Staff.`);
    }
} finally {
    await mongoose.disconnect();
}
