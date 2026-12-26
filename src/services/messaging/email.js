import { createBreaker, integration, sendZohoEmail, zohoEmailConfigured } from '@oykloom/events';

/**
 * Email: Zoho first, as Oyklane sends it (Settings ▸ Keys ▸ Email via Zoho),
 * else any SMTP mailbox (Settings ▸ Keys ▸ Email). SMTP uses nodemailer when the
 * service has it installed (this service); otherwise reports not_installed.
 */
const cfg = () => {
    const s = integration('smtp') || {};
    return {
        host: s.host || process.env.SMTP_HOST || '',
        port: Number(s.port || process.env.SMTP_PORT || 587),
        secure: (s.secure || process.env.SMTP_SECURE || 'no') === 'yes',
        user: s.user || process.env.SMTP_USER || '',
        password: s.password || process.env.SMTP_PASSWORD || '',
        fromEmail: s.from_email || process.env.SMTP_FROM_EMAIL || '',
        fromName: s.from_name || process.env.SMTP_FROM_NAME || 'Oykloom',
    };
};

const smtp = createBreaker({ name: 'Email (SMTP)', limitMs: 45_000 }); // longer than its own limits below

const smtpConfigured = () => { const c = cfg(); return Boolean(c.host && c.user && c.password && c.fromEmail); };
export const emailConfigured = () => zohoEmailConfigured() || smtpConfigured();

/** { to, subject, text, html? } → { sent, id?, reason?, message? }. Never throws. override = an SMTP setup to try (Settings ▸ Keys ▸ Send a test). */
export async function sendEmail({ to, subject, text, html } = {}, override = null) {
    if (!override && zohoEmailConfigured()) {
        const z = await sendZohoEmail({ to, subject, text, html });
        if (z.sent || !smtpConfigured()) return z;
    }
    const c = override ? { ...cfg(), ...override } : cfg();
    if (!c.host || !c.user || !c.password || !c.fromEmail) return { sent: false, reason: 'not_configured' };
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(to))) return { sent: false, reason: 'bad_address' };
    let nodemailer;
    try {
        nodemailer = (await import('nodemailer')).default;
    } catch {
        return { sent: false, reason: 'not_installed' };
    }
    try {
        const transport = nodemailer.createTransport({
            host: c.host,
            port: c.port,
            secure: c.secure,
            auth: { user: c.user, pass: c.password },
            connectionTimeout: 10000,
            greetingTimeout: 10000,
            socketTimeout: 15000,
        });
        const info = await smtp.run(() => transport.sendMail({
            from: { name: c.fromName, address: c.fromEmail },
            to: String(to),
            subject: String(subject || '').slice(0, 200),
            text: String(text || ''),
            html: html || undefined,
        }));
        return { sent: true, id: info?.messageId || null };
    } catch (err) {
        console.warn('[email] not sent:', err?.code || err?.name || 'error');
        return { sent: false, reason: 'smtp_error', message: String(err?.response || err?.message || '').slice(0, 200) };
    }
}
