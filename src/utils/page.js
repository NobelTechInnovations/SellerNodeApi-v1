/** ?page and ?limit as safe numbers: a list never sends more than `max` rows, whatever is asked for. */
export function pageOf(query = {}, { def = 25, max = 100 } = {}) {
    const number = (v, usual, most) => { const n = parseInt(v, 10); return n > 0 ? Math.min(n, most) : usual; };
    const page = number(query.page, 1, 1e6);
    const limit = number(query.limit, def, max);
    return { page, limit, skip: (page - 1) * limit };
}
