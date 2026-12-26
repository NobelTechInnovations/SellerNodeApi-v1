import express from 'express';
import { must } from '@oykloom/events/permissions';
import adminAuth from '../../../middleware/adminAuth.js';
import { supportInbox } from '../../../services/support/supportChat.js';

// Admin ▸ Support chats: chats from every app that asked for a person.
const router = express.Router();
router.use(adminAuth);
const run = (fn) => async (req, res) => {
    try {
        const out = await fn(req);
        if (out === null) return res.status(404).json({ success: false, message: 'Chat not found.' });
        return res.json({ success: true, ...out });
    } catch (err) {
        if (err.status) return res.status(err.status).json({ success: false, message: err.message });
        console.error('support chats:', err);
        return res.status(500).json({ success: false, message: 'Could not load support chats' });
    }
};
const staff = (req) => ({ id: req.admin?._id, name: req.admin?.name || req.admin?.email || 'Oykloom team' });

router.get('/', run((req) => supportInbox.list({ status: req.query.status, app: req.query.app, q: req.query.q })));
router.get('/:id', run(async (req) => { const chat = await supportInbox.get(req.params.id); return chat && { chat }; }));
router.post('/:id/messages', must('work'), run(async (req) => ({ chat: await supportInbox.reply(req.params.id, staff(req), req.body?.text) })));
router.post('/:id/close', must('work'), run(async (req) => ({ chat: await supportInbox.close(req.params.id, staff(req)) })));

export default router;
