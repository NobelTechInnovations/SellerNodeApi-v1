import express from 'express';
import adminAuth, { requireAdminRole } from '../../../middleware/adminAuth.js';
import { getBrands, postBrand, patchBrand, getBrandSellers, getPermissions, postPermission, patchPermission } from '../controllers/brandController.js';

const deciders = requireAdminRole('super_admin', 'admin', 'manager');

/** /v1/admin/brands: open to every shop, or only for authorised sellers. */
export const brandRoutes = express.Router();
brandRoutes.use(adminAuth);
brandRoutes.get('/', getBrands);
brandRoutes.post('/', deciders, postBrand);
brandRoutes.patch('/:key', deciders, patchBrand);
brandRoutes.get('/:key/sellers', getBrandSellers);

/** /v1/admin/brand-permissions: sellers' papers for a brand. */
export const brandPermissionRoutes = express.Router();
brandPermissionRoutes.use(adminAuth);
brandPermissionRoutes.get('/', getPermissions);
brandPermissionRoutes.post('/', deciders, postPermission);
brandPermissionRoutes.patch('/:id', deciders, patchPermission);
