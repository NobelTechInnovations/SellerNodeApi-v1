import mongoose from 'mongoose';
import { promoReached } from '@oykloom/events';
import { istDate } from './adsService.js';

/*
 * What was seen and tapped of outside companies' ads (packages/events outsideAds.js), one row per ad, Indian day and
 * page: outside_ad_days { _id: 'ad|day|page', card, day, place, views, clicks, bad }. bad = taps that aren't paid for
 * (the same person again, a flood, something never shown). outside_ads keeps what an ad was, also after it is removed.
 */
const db = () => mongoose.connection.db;
const days = () => db().collection('outside_ad_days');
const kept = () => db().collection('outside_ads');
const done = () => db().collection('outside_ad_messages');
let ready = null;
const indexes = () => (ready ||= Promise.all([
    days().createIndex({ card: 1, day: 1 }),
    done().createIndex({ at: 1 }, { expireAfterSeconds: 14 * 24 * 60 * 60 }),
]).catch((err) => { ready = null; throw err; }));

const sums = { views: { $sum: '$views' }, clicks: { $sum: '$clicks' }, bad: { $sum: '$bad' } };
const nothing = { views: 0, clicks: 0, bad: 0 };

/** { [ad]: { views, clicks, bad } } since the beginning. */
export async function totalsOf(cards) {
    const rows = await days().aggregate([{ $match: cards ? { card: { $in: cards } } : {} }, { $group: { _id: '$card', ...sums } }]).toArray();
    return Object.fromEntries(rows.map(({ _id, ...t }) => [_id, t]));
}

/** Adds up one message, once: a message that comes again is known by its id. → false when it was here before */
export async function addSeen(messageId, items, at) {
    await indexes();
    try {
        await done().insertOne({ _id: String(messageId), at: new Date() });
    } catch (err) {
        if (err?.code === 11000) return false;
        throw err;
    }
    const day = istDate(at);
    const whole = (v) => (Number.isInteger(v) && v > 0 ? Math.min(v, 1000) : 0);
    try {
        await days().bulkWrite(items.map((it) => ({
            updateOne: {
                filter: { _id: `${it.card}|${day}|${it.place}` },
                update: { $setOnInsert: { card: it.card, day, place: it.place }, $inc: { views: whole(it.views), clicks: whole(it.clicks), bad: whole(it.bad) } },
                upsert: true,
            },
        })), { ordered: false });
    } catch (err) {
        await done().deleteOne({ _id: String(messageId) }).catch(() => {}); // it comes again
        throw err;
    }
    return true;
}

/** Each ad with `done` as the counts say: the limit it reached, or null. Staff raise a limit to bring one back. */
export async function withDone(promos, now = new Date()) {
    const limited = promos.filter((p) => p.max_views || p.max_clicks || p.budget);
    const totals = limited.length ? await totalsOf(limited.map((p) => p.id)) : {};
    return promos.map((p) => {
        const why = promoReached(p, totals[p.id] || nothing);
        return { ...p, done: why ? { why, at: p.done?.why === why && p.done.at ? p.done.at : now.toISOString() } : null };
    });
}

/** What the ads are now, for the numbers after one is removed. */
export async function keepAds(promos) {
    if (!promos.length) return;
    await kept().bulkWrite(promos.map(({ id, title, sponsor, rate, budget, starts, ends }) => ({
        updateOne: { filter: { _id: id }, update: { $set: { title, sponsor, rate, budget, starts, ends }, $setOnInsert: { since: new Date() } }, upsert: true },
    })), { ordered: false });
}

export const keptAds = (ids) => kept().find(ids ? { _id: { $in: ids } } : {}).toArray();
export const perPlace = () => days().aggregate([{ $group: { _id: { card: '$card', place: '$place' }, ...sums } }]).toArray();
export const perDay = (from) => days().aggregate([{ $match: { day: { $gte: from } } }, { $group: { _id: '$day', ...sums } }]).toArray();
