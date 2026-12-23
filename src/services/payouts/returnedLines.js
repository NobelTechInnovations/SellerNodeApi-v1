/**
 * How much of each order line came back: Map(line id → { qty, share }), share 0–1 of the line.
 * Lines not in it stayed with the buyer. A request without items, or with one that can't be
 * matched (from before 23 Dec 2026), means everything, as it did then.
 */
export function returnedLines(lines, request) {
    const items = Array.isArray(request?.items) ? request.items : [];
    const out = new Map();
    const is = (l, it) => (it.product_id
        ? l.productId === it.product_id && (l.sku || null) === (it.sku || null)
        : it.sku ? l.sku === it.sku : Boolean(it.name) && l.product_instance?.name === it.name);
    for (const it of items) {
        const line = lines.find((l) => !out.has(String(l._id)) && is(l, it));
        if (!line) { out.clear(); break; }
        const all = Number(line.qty) || 1;
        const qty = Math.min(all, Math.max(0, Number(it.qty) || 0));
        out.set(String(line._id), { qty, share: qty / all });
    }
    return out.size ? out : new Map(lines.map((l) => [String(l._id), { qty: Number(l.qty) || 1, share: 1 }]));
}
