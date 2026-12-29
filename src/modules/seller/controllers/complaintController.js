// Seller panel ▸ Support ▸ Buyer complaints (/v1/seller/complaints): complaints
// buyers filed about this seller's orders, and the seller's replies. The
// complaint's chat is the only way a seller and a buyer talk: the seller never
// gets the buyer's phone or email (phone numbers, emails and links in buyer
// and staff messages are hidden), staff-only notes never show, and a seller
// message with contact details is refused. Oykloom staff stay in charge of the
// complaint (status, clocks, decision); a seller reply doesn't stop a clock.
import { EVENTS, COMPLAINT_CATEGORIES, findAbuse, findContactDetails, maskContacts } from '@oykloom/events';
import Complaint from '../../../models/support/complaint.js';
import SellerBusinessDetails from '../../../models/users/sellerBusinessDetails.js';
import User from '../../../models/users/user.js';
import { bus } from '../../../events/bus.js';
import { sendError, sendSuccess } from '../../../utils/responseHandler.js';

const STATUS_LABEL = { open: 'New', acknowledged: 'Acknowledged', in_progress: 'In progress', resolved: 'Resolved', closed: 'Closed' };
const MAX_NOTES = 60;

/** "Priya Sharma" → "Priya S." */
function shortName(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'Buyer';
    return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
}

/** What the seller may see of the thread. */
const visibleNotes = (c) => (c.notes || []).filter((n) => !n.internal).map((n) => ({
    from: n.from === 'buyer' ? 'buyer' : n.from === 'seller' ? 'seller' : 'oykloom',
    text: n.from === 'seller' ? n.text : maskContacts(n.text || ''),
    photos: n.photos || [],
    by_name: n.from === 'seller' ? n.by_name || null : n.from === 'buyer' ? null : 'Oykloom',
    at: n.at,
}));

function view(c, withThread = false) {
    const notes = visibleNotes(c);
    const last = notes[notes.length - 1] || null;
    return {
        reference: c.reference,
        order_number: c.order_number || null,
        category_label: COMPLAINT_CATEGORIES[c.category] || c.category,
        subject: c.subject,
        status: c.status,
        status_label: STATUS_LABEL[c.status] || c.status,
        buyer_name: shortName(c.customer_name),
        filed_at: c.filed_at || c.createdAt,
        resolve_due: c.resolve_due || null,
        resolution: ['resolved', 'closed'].includes(c.status) ? c.resolution || null : null,
        last_at: last?.at || c.filed_at,
        waiting_for_you: Boolean(last && last.from !== 'seller' && !['resolved', 'closed'].includes(c.status)),
        can_reply: c.status !== 'closed' && (c.notes || []).length < MAX_NOTES,
        ...(withThread ? { messages: notes } : {}),
    };
}

// GET /v1/seller/complaints?status=active|all
export const listComplaints = async (req, res) => {
    try {
        const filter = { seller_id: req.user._id };
        if (String(req.query.status || 'active') === 'active') filter.status = { $in: ['open', 'acknowledged', 'in_progress'] };
        const rows = await Complaint.find(filter).sort({ filed_at: -1 }).limit(100).lean();
        const list = rows.map((c) => view(c));
        return sendSuccess(res, 'Buyer complaints', { complaints: list, waiting: list.filter((c) => c.waiting_for_you).length });
    } catch (err) {
        console.error('[seller] complaints list failed:', err.message);
        return sendError(res, 'Could not load complaints', null, 500);
    }
};

async function ownComplaint(req, res) {
    const c = await Complaint.findOne({ reference: String(req.params.reference || '').toUpperCase().slice(0, 30), seller_id: req.user._id }).lean();
    if (!c) sendError(res, 'Complaint not found', null, 404);
    return c;
}

// GET /v1/seller/complaints/:reference
export const getComplaint = async (req, res) => {
    try {
        const c = await ownComplaint(req, res);
        if (!c) return undefined;
        return sendSuccess(res, 'Complaint', { complaint: view(c, true) });
    } catch (err) {
        console.error('[seller] complaint failed:', err.message);
        return sendError(res, 'Could not load the complaint', null, 500);
    }
};

// POST /v1/seller/complaints/:reference/messages { text }
export const replyToComplaint = async (req, res) => {
    try {
        const c = await ownComplaint(req, res);
        if (!c) return undefined;
        const text = String(req.body?.text || '').trim().slice(0, 2000);
        if (text.length < 2) return sendError(res, 'Write your message first', null, 400);
        if (c.status === 'closed') return sendError(res, 'This complaint is closed', null, 409);
        if ((c.notes || []).length >= MAX_NOTES) return sendError(res, 'This conversation is very long. Oykloom support will follow up.', null, 409);
        if (findContactDetails(text).length) return sendError(res, 'Take out phone numbers, emails, links and requests to talk outside Oykloom. Buyers and sellers talk only here.', { code: 'contact_details' }, 400);
        if (findAbuse(text).length) return sendError(res, 'Please keep your message polite.', { code: 'abuse' }, 400);

        const shop = (await SellerBusinessDetails.findOne({ seller_id: req.user._id }, { business_name: 1 }).lean())?.business_name
            || (await User.findById(req.user._id, { name: 1 }).lean())?.name || 'Seller';
        const at = new Date();
        const done = await Complaint.findOneAndUpdate(
            { _id: c._id },
            { $push: { notes: { from: 'seller', text, internal: false, by: String(req.user._id), by_name: shop, at } } },
            { new: true },
        ).lean();
        // The buyer's copy and notification (notification-service: "New reply to your complaint").
        await bus.publish(EVENTS.COMPLAINT_UPDATED, c.reference, {
            reference: c.reference,
            customer_id: c.customer_id || null,
            message: text,
            from: 'seller',
            by_name: shop,
            at: at.toISOString(),
        });
        return sendSuccess(res, 'Sent to the buyer', { complaint: view(done, true) }, 201);
    } catch (err) {
        console.error('[seller] complaint reply failed:', err.message);
        return sendError(res, 'Could not send the message', null, 500);
    }
};
