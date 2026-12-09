import express from 'express';
import auth from '../../../middleware/auth.js';
import { getFeeSchedule, estimateFees, listCharges } from '../controllers/feeController.js';

const router = express.Router();

router.get('/schedule', getFeeSchedule);
router.post('/estimate', estimateFees);
router.get('/charges', auth, listCharges);

export default router;
