/** A mistake a person can put right: a plain message, the field it belongs to, and sometimes a code the page acts on. */
export class ShopError extends Error {
    constructor(message, status = 400, field = null, more = {}) {
        super(message);
        this.status = status;
        this.field = field;
        this.more = more;
    }
}

/** Wraps a handler of the shop and staff pages: { success, data }, or { success: false, error, field, … } for a mistake. */
export const answering = (where, fn, ok = 200) => async (req, res) => {
    try {
        res.status(ok).json({ success: true, data: await fn(req) });
    } catch (err) {
        const status = err instanceof ShopError ? err.status : (err?.name === 'ValidationError' || err?.name === 'CastError' ? 400 : 500);
        if (status === 500) console.error(`[${where}]`, err);
        res.status(status).json({ success: false, error: status === 500 ? 'Something went wrong. Try again.' : err.message, field: err.field || undefined, ...(err.more || {}) });
    }
};
