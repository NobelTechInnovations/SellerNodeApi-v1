/**
 * Partner apps that sellers can connect. Only Oyklane for now; a public
 * developer programme comes later. Oyklane is a public client: no secret,
 * it proves itself with PKCE and an exact redirect address.
 *
 * PARTNER_OYKLANE_REDIRECTS (comma-separated) adds redirect addresses.
 * Outside production, http://localhost and 127.0.0.1 addresses are allowed too.
 */
const OYKLANE_REDIRECTS = [
    'https://api.oyklane.com/api/public/oykloom/callback',
    'https://uat-api.oyklane.com/api/public/oykloom/callback',
];

export const SCOPES = [
    'List and update your products and their stock',
    'See your orders (without the buyer’s phone, email or street address)',
];

export function clients(env = process.env) {
    const extra = String(env.PARTNER_OYKLANE_REDIRECTS || '').split(',').map((s) => s.trim()).filter(Boolean);
    return {
        oyklane: { id: 'oyklane', name: 'Oyklane', redirect_uris: [...OYKLANE_REDIRECTS, ...extra] },
    };
}

const isLocal = (url) => ['localhost', '127.0.0.1'].includes(url.hostname) && url.protocol === 'http:';

/** The client, if `redirectUri` is one of its addresses; else null. */
export function clientFor(clientId, redirectUri, env = process.env) {
    const client = clients(env)[clientId];
    if (!client || typeof redirectUri !== 'string') return null;
    let url;
    try { url = new URL(redirectUri); } catch { return null; }
    if (url.hash || url.username || url.password) return null;
    if (client.redirect_uris.includes(redirectUri)) return client;
    if (env.NODE_ENV !== 'production' && isLocal(url) && url.pathname.endsWith('/api/public/oykloom/callback')) return client;
    return null;
}

/** Where order webhooks go: the redirect address with /callback → /webhooks. */
export const webhookUrlFor = (redirectUri) => redirectUri.replace(/\/callback$/, '/webhooks');
