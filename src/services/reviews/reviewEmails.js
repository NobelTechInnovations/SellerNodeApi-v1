import { sendEmail } from '../messaging/email.js';

/*
 * The two emails Oykloom sends to a buyer at a seller's request: "please
 * review" and "the seller replied to your review". Oykloom sends them; the
 * seller never sees the buyer's address. Without a mailbox set up (Admin ▸
 * Settings ▸ Keys ▸ Email), outside production the email is written to the
 * log instead, so the flow can be tried on a laptop; in production it fails
 * and the request is not counted.
 */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const site = () => String(process.env.BUYER_SITE_URL || process.env.SHOP_URL || '').replace(/\/$/, '');
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || 'there';
const maskEmail = (e) => String(e || '').replace(/^(.).*(@.*)$/, '$1•••$2');

export const reviewLink = (productId, slug) => {
    const base = site() || (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3102');
    return base ? `${base}/gspin/${encodeURIComponent(productId)}/${encodeURIComponent(slug || 'product')}#reviews` : null;
};

const html = (paragraphs, button, foot) => `<!doctype html><html><body style="margin:0;background:#f6f7f6;font-family:Arial,Helvetica,sans-serif;color:#1f2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border-radius:12px;padding:28px" cellpadding="0" cellspacing="0">
<tr><td style="font-size:18px;font-weight:bold;color:#0b503d;padding-bottom:16px">Oykloom</td></tr>
${paragraphs.map((p) => `<tr><td style="font-size:15px;line-height:1.55;padding-bottom:14px">${p}</td></tr>`).join('')}
${button ? `<tr><td style="padding:6px 0 18px"><a href="${esc(button.href)}" style="display:inline-block;background:#0b503d;color:#ffffff;text-decoration:none;font-weight:bold;padding:11px 20px;border-radius:8px">${esc(button.label)}</a></td></tr>` : ''}
${foot ? `<tr><td style="font-size:12px;line-height:1.5;color:#6b7280">${esc(foot)}</td></tr>` : ''}
</table></td></tr></table></body></html>`;

/** { to, subject, text, html } asking for a review of one delivered item. */
export function reviewRequestEmail({ to, buyerName, shopName, productTitle, deliveredAt, link }) {
    const day = deliveredAt ? new Date(deliveredAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'long' }) : null;
    const lines = [
        `Hi ${firstName(buyerName)},`,
        `Your ${productTitle} from ${shopName} was delivered${day ? ` on ${day}` : ''}. How is it? A short review helps other buyers choose.`,
    ];
    const foot = `${shopName} asked Oykloom to invite you. Oykloom sent this email: the seller doesn't see your email address, and you won't be asked about this item again.`;
    return {
        to,
        subject: `How is your ${productTitle}?`,
        text: `${lines.join('\n\n')}\n\nWrite a review: ${link}\n\n${foot}\n\nOykloom`,
        html: html(lines.map(esc), { href: link, label: 'Write a review' }, foot),
    };
}

/** { to, subject, text, html }: the seller replied to a negative review and asks the buyer to reconsider it. */
export function removalRequestEmail({ to, buyerName, shopName, productTitle, note, link }) {
    const said = note ? `${shopName} read your review of ${productTitle} and asked us to pass this on:` : `${shopName} read your review of ${productTitle} and would like to make things right.`;
    const after = 'If it has been sorted out, you can edit or delete your review. You don’t have to change anything: your review stays as it is unless you change it.';
    const foot = 'A seller can ask you this only once and can’t offer anything in return for changing a review. To get help from Oykloom, file a complaint from your account on the site. Oykloom sent this email: the seller doesn’t see your email address.';
    return {
        to,
        subject: `${shopName} replied to your review`,
        text: `Hi ${firstName(buyerName)},\n\n${said}${note ? `\n\n"${note}"` : ''}\n\n${after}\n\nYour review: ${link}\n\n${foot}\n\nOykloom`,
        html: html([
            esc(`Hi ${firstName(buyerName)},`),
            esc(said),
            ...(note ? [`<span style="display:block;border-left:3px solid #0b503d;padding:4px 0 4px 12px;color:#374151;font-style:italic">${esc(note)}</span>`] : []),
            esc(after),
        ], { href: link, label: 'See your review' }, foot),
    };
}

/** → { sent: true, channel: 'email'|'log' } or { sent: false, reason } */
export async function deliver(email) {
    const r = await sendEmail(email);
    if (r.sent) return { sent: true, channel: 'email' };
    if (r.reason === 'not_configured' && process.env.NODE_ENV !== 'production') {
        console.log(`[reviews] no mailbox set up: this email to ${maskEmail(email.to)} goes to the log instead\n  ${email.subject}\n  ${email.text.replace(/\n/g, '\n  ')}`);
        return { sent: true, channel: 'log' };
    }
    return { sent: false, reason: r.reason || 'failed' };
}
