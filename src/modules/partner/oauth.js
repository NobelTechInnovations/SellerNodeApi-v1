import mongoose from 'mongoose';
import PartnerLink from '../../models/partner/partnerLink.js';
import PartnerCode from '../../models/partner/partnerCode.js';
import User from '../../models/users/user.js';
import SellerBusinessDetails from '../../models/users/sellerBusinessDetails.js';
import { reviewFor, sellerReviewView } from '../../services/sellers/sellerReview.js';
import { clientFor, clients, webhookUrlFor, SCOPES } from './clients.js';
import { ACCESS_TTL_S, CODE_TTL_MS, newToken, hash, pkceOk, seal } from './tokens.js';

/**
 * OAuth 2.0 for partner apps (authorization code + PKCE, public client).
 *   Seller panel /partner/authorize → POST /v1/seller/partner/authorize (seller login) → code
 *   Partner → POST /v1/partner/oauth/token → per-seller access + refresh token, webhook secret
 */

export class PartnerError extends Error {
    constructor(status, code, message, extra = {}) {
        super(message);
        this.status = status;
        this.code = code;
        this.extra = extra;
    }
}

export const sendPartnerError = (res, err) => {
    if (err instanceof PartnerError) {
        return res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.extra } });
    }
    console.error('[partner]', err);
    return res.status(500).json({ error: { code: 'server_error', message: 'Something went wrong on Oykloom. Please try again.' } });
};

export async function sellerInfo(sellerId) {
    const [user, business, review] = await Promise.all([
        User.findById(sellerId, { name: 1, status: 1 }).lean(),
        SellerBusinessDetails.findOne({ seller_id: sellerId }, { business_name: 1 }).lean(),
        reviewFor(sellerId).catch(() => null),
    ]);
    const view = user ? sellerReviewView(user, review) : null;
    return {
        id: String(sellerId),
        name: business?.business_name || user?.name || 'Oykloom seller',
        status: user?.status || 'pending',
        // Until the account is approved its products wait: what is missing, in the seller's words.
        review: view ? { state: view.state, message: view.message, reasons: (view.reasons || []).map((r) => (typeof r === 'string' ? r : r.text)).filter(Boolean) } : null,
        seller_panel_url: process.env.SELLER_PANEL_URL || null,
    };
}

/** For the consent page: who is asking, and is the address theirs. */
export function describeClient({ client_id, redirect_uri }) {
    const client = clientFor(client_id, redirect_uri);
    if (!client) {
        const known = clients()[client_id];
        throw new PartnerError(400, known ? 'invalid_redirect_uri' : 'invalid_client',
            known ? 'This connect link has an address Oykloom doesn’t know.' : 'This app can’t connect to Oykloom.');
    }
    return { client_id: client.id, name: client.name, scopes: SCOPES };
}

/** The seller pressed Allow: a one-time code for the partner. */
export async function authorize(sellerId, { client_id, redirect_uri, code_challenge, code_challenge_method }) {
    describeClient({ client_id, redirect_uri });
    if (code_challenge_method !== 'S256' || !/^[A-Za-z0-9\-_]{43}$/.test(String(code_challenge || ''))) {
        throw new PartnerError(400, 'invalid_request', 'This connect link is missing its security code. Start again from the app.');
    }
    const code = newToken('oyk_code');
    await PartnerCode.create({
        code_hash: hash(code),
        client_id,
        seller_id: sellerId,
        redirect_uri,
        code_challenge,
        expires_at: new Date(Date.now() + CODE_TTL_MS),
    });
    return { code };
}

function issueAccess(link) {
    const access = newToken('oyk_at');
    link.prev_access_hash = link.access_hash;
    link.prev_access_expires_at = link.access_expires_at;
    link.access_hash = hash(access);
    link.access_expires_at = new Date(Date.now() + ACCESS_TTL_S * 1000);
    return access;
}

/** POST /v1/partner/oauth/token */
export async function token(body = {}) {
    const { grant_type, client_id } = body;
    if (!clients()[client_id]) throw new PartnerError(401, 'invalid_client', 'Unknown app.');

    if (grant_type === 'authorization_code') {
        const { code, redirect_uri, code_verifier } = body;
        const found = await PartnerCode.findOneAndUpdate(
            { code_hash: hash(code || ''), used_at: null, expires_at: { $gt: new Date() } },
            { used_at: new Date() },
        );
        if (!found || found.client_id !== client_id || found.redirect_uri !== redirect_uri) {
            throw new PartnerError(400, 'invalid_grant', 'This code is not valid. Start the connection again.');
        }
        if (!pkceOk(code_verifier, found.code_challenge)) {
            throw new PartnerError(400, 'invalid_grant', 'The security check failed. Start the connection again.');
        }
        let link = await PartnerLink.findOne({ client_id, seller_id: found.seller_id });
        if (!link) link = new PartnerLink({ client_id, seller_id: found.seller_id, linked_at: new Date() });
        const refresh = newToken('oyk_rt');
        const webhookSecret = newToken('oyk_whsec');
        const access = issueAccess(link);
        link.prev_access_hash = null; // a new connection ends the old tokens
        link.prev_access_expires_at = null;
        Object.assign(link, {
            refresh_hash: hash(refresh),
            redirect_uri,
            webhook_url: webhookUrlFor(redirect_uri),
            webhook_secret: seal(webhookSecret),
            revoked_at: null,
            revoked_by: null,
            revoke_notice: null,
            fail_count: 0,
            next_attempt_at: null,
            last_error: null,
        });
        if (!link.order_cursor) link.order_cursor = new Date();
        await link.save();
        return {
            access_token: access,
            token_type: 'Bearer',
            expires_in: ACCESS_TTL_S,
            refresh_token: refresh,
            webhook_secret: webhookSecret,
            seller: await sellerInfo(found.seller_id),
        };
    }

    if (grant_type === 'refresh_token') {
        const link = await PartnerLink.findOne({ client_id, refresh_hash: hash(body.refresh_token || '') });
        if (!link || link.revoked_at) {
            throw new PartnerError(400, 'invalid_grant', 'This connection has ended. Connect again.');
        }
        const access = issueAccess(link);
        await link.save();
        return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_S, seller: await sellerInfo(link.seller_id) };
    }

    throw new PartnerError(400, 'unsupported_grant_type', 'Use authorization_code or refresh_token.');
}

/** Bearer access token → req.link (an active link) and req.sellerId. */
export async function partnerAuth(req, res, next) {
    try {
        const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
        if (!m) throw new PartnerError(401, 'invalid_token', 'Missing access token.');
        const h = hash(m[1]);
        const now = new Date();
        const link = await PartnerLink.findOne({
            $or: [
                { access_hash: h, access_expires_at: { $gt: now } },
                { prev_access_hash: h, prev_access_expires_at: { $gt: now } },
            ],
        });
        if (!link) throw new PartnerError(401, 'invalid_token', 'The access token is not valid or has expired.');
        if (link.revoked_at) throw new PartnerError(403, 'not_linked', 'The seller has disconnected this app.');
        const seller = await User.findOne({ _id: link.seller_id, deleted_at: null }, { status: 1 }).lean();
        if (!seller) throw new PartnerError(403, 'not_linked', 'This seller account no longer exists.');
        req.link = link;
        req.sellerId = link.seller_id;
        req.sellerStatus = seller.status;
        return next();
    } catch (err) {
        return sendPartnerError(res, err);
    }
}

/** End a link (from the seller, the partner or staff). Tokens stop working at once. */
export async function revoke(link, by) {
    if (link.revoked_at) return link;
    link.revoked_at = new Date();
    link.revoked_by = by;
    link.access_hash = null;
    link.prev_access_hash = null;
    link.refresh_hash = null;
    // The partner hears about it by webhook unless it asked for it itself.
    link.revoke_notice = by === 'partner' ? null : 'pending';
    await link.save();
    return link;
}

export const isObjectId = (v) => mongoose.isValidObjectId(v);
