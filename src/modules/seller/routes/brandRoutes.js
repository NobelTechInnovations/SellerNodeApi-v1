import express from 'express';
import auth from '../../../middleware/auth.js';
import { answering } from '../../../services/shops/shopError.js';
import { brandHints } from '../../../services/catalog/brandRules.js';

// GET /v1/seller/brands?q= : for the brand field of a listing. Known brands that start
// like q, and whether this seller needs a paper for exactly that brand.
const router = express.Router();
router.get('/', auth, answering('brands', (req) => brandHints(req.query.q, req.user._id)));

export default router;
