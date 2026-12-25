import { answering } from '../../../services/shops/shopError.js';
import { listBrands, decideBrand, brandSellers, listPermissions, decidePermission, allowSeller } from '../../../services/catalog/brandRules.js';

/*
 * Admin ▸ Small shops ▸ Brands: which brands any shop may sell, which only sellers
 * with the brand's permission, and the papers sellers sent. The rule: services/catalog/brandRules.js.
 */
const by = (req) => req.admin?._id;

// GET /v1/admin/brands?q=&kind=undecided|open|authorised|all&page=&limit=
export const getBrands = answering('brands', (req) => listBrands({ q: req.query.q, kind: req.query.kind, page: req.query.page, limit: req.query.limit }));
// POST /v1/admin/brands { name, kind, aliases?, note?, common_word? }
export const postBrand = answering('brands', (req) => {
    const { name, kind, aliases, note, common_word } = req.body || {};
    return decideBrand(name, { kind: kind ?? null, aliases, note, common_word, staffId: by(req) });
}, 201);
// PATCH /v1/admin/brands/:key { kind?, name?, aliases?, note?, common_word? }
export const patchBrand = answering('brands', (req) => {
    const { kind, name, aliases, note, common_word } = req.body || {};
    return decideBrand(req.params.key, { kind, name, aliases, note, common_word, staffId: by(req), mustExist: true });
});
// GET /v1/admin/brands/:key/sellers → who lists it, what waits for staff, who has permission
export const getBrandSellers = answering('brands', (req) => brandSellers(req.params.key));
// GET /v1/admin/brand-permissions?status=waiting|approved|refused|all
export const getPermissions = answering('brands', (req) => listPermissions({ status: req.query.status }));
// POST /v1/admin/brand-permissions { seller_id, brand, note } → allow a seller without a file
export const postPermission = answering('brands', (req) => allowSeller({ seller_id: req.body?.seller_id, brand: req.body?.brand, note: req.body?.note, staffId: by(req) }), 201);
// PATCH /v1/admin/brand-permissions/:id { status: approved|refused, note? }
export const patchPermission = answering('brands', (req) => decidePermission(req.params.id, { status: req.body?.status, note: req.body?.note, staffId: by(req) }));
