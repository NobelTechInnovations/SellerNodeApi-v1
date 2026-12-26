// Makes someone the owner (super_admin) of the admin console, also when nobody has a staff account yet.
// It prints a link where they choose their own password: it works once, for an hour.
//   node scripts/makeSuperAdmin.js --email you@example.com --name "Your Name"            (only says what it would do)
//   node scripts/makeSuperAdmin.js --email you@example.com --name "Your Name" --write    (does it)
// Without --email it asks for the email and the name.
// Run it again for a new link, e.g. when the owner forgot the password and no email is set up.
// On the server: docker compose exec seller-service node scripts/makeSuperAdmin.js --email ... --write
import 'dotenv/config';
import crypto from 'node:crypto';
import { createInterface } from 'node:readline';
import mongoose from 'mongoose';
import Admin from '../src/models/admin/Admin.js';
import { hashPassword } from '../src/utils/password.js';
import { tellOfEverybody } from '../src/services/admin/staffNews.js';
import { adminPanelUrl, makePasswordLink, SAME_EMAIL } from '../src/services/admin/staffPasswords.js';

// The accounts of the old seed script, whose passwords were in the code.
const OLD_SEED_ACCOUNTS = ['admin@snapzo.in', 'admin@example.com'];

const arg = (name) => {
    const i = process.argv.indexOf(name);
    return i > -1 ? process.argv[i + 1] : undefined;
};
let email = arg('--email');
let name = arg('--name');
if (!email) {
    const typing = createInterface({ input: process.stdin });
    const lines = typing[Symbol.asyncIterator]();
    const ask = async (question) => { process.stdout.write(question); return (await lines.next()).value; };
    email = await ask('Email of the owner: ');
    if (email) name ||= await ask('Name: ');
    typing.close();
}
email = String(email || '').trim().toLowerCase();
name = String(name || '').trim();
const write = process.argv.includes('--write');
if (!email) {
    console.error('Usage: node scripts/makeSuperAdmin.js --email <email> [--name "<name>"] [--write]');
    process.exit(1);
}
if (!adminPanelUrl()) {
    console.error('The admin console’s address is not known here: set ADMIN_PANEL_URL. Nothing was changed.');
    process.exit(1);
}

try {
    await mongoose.connect(process.env.SELLER_DB_URI || process.env.MONGO_URI);
    const found = await Admin.findOne({ email }).collation(SAME_EMAIL);
    const old = await Admin.find({ email: { $in: OLD_SEED_ACCOUNTS.filter((e) => e !== email) }, active: { $ne: false } });
    const plan = [
        found
            ? `- ${found.email} (now ${found.role}${found.active === false ? ', switched off' : ''}) → owner (super_admin)`
            : `- new staff account ${email} → owner (super_admin)`,
        ...old.map((o) => `- ${o.email} (${o.role}) → switched off: it comes from the old setup script, whose password was in the code`),
    ].join('\n');
    if (!write) {
        console.log(`This would:\n${plan}\n\nNothing was changed. Run it again with --write to do it.`);
    } else {
        // A new account starts with a password nobody knows: the link sets theirs.
        const owner = found || new Admin({ email, name: 'Owner', password: await hashPassword(crypto.randomBytes(32).toString('base64url')) });
        Object.assign(owner, { role: 'super_admin', active: true, ...(name ? { name } : {}) });
        await owner.save();
        await Admin.updateMany({ _id: { $in: old.map((o) => o._id) } }, { $set: { active: false } });
        await tellOfEverybody({ _id: { $in: [owner._id, ...old.map((o) => o._id)] } }); // sent by the running service
        const { url } = await makePasswordLink({ _id: owner._id });
        console.log(`Done:\n${plan}\n\nOpen this link within 1 hour to choose the password for ${owner.email}. It works once; don’t share it:\n\n${url}\n`);
        if (found) console.log('A password you already have keeps working until you use the link.');
    }
} catch (err) {
    console.error(err.message);
    process.exitCode = 1;
} finally {
    await mongoose.disconnect();
}
