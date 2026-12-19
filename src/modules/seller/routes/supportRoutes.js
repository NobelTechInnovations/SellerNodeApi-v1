import express from 'express';
import { saveQuery, getQueries } from '../controllers/supportController.js';
import auth from '../../../middleware/auth.js';
import { sellerSupport, sellerSupportUser, sellerSupportFacts } from '../../../services/support/supportChat.js';

const router = express.Router();

// Apply auth middleware to all routes
router.use(auth);

// Save support query route
router.post('/query', saveQuery);

// Get support queries route
router.get('/queries', getQueries);

// Support chat: GET /chat, POST /chat/messages | /chat/person | /chat/close (the AI first, then a person)
sellerSupport.mount(router, { who: sellerSupportUser, facts: sellerSupportFacts, path: '/chat' });

export default router; 