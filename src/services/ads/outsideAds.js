import { livePromos, promoEarned, round2 } from '@oykloom/events';
import { changeApp, savedApp } from '../settings/platformSettings.js';
import { dayRange } from './adsService.js';
import { addSeen, keptAds, perDay, perPlace, totalsOf, withDone } from './outsideAdStats.js';

/** outside_ad.seen: adds it up; an ad that reached its limit goes off in every service. */
export async function recordOutsideAds(event) {
    const { items = [], at } = event.data || {};
    const app = await savedApp();
    const known = new Set([...app.promos.map((p) => p.id), ...(await keptAds([...new Set(items.map((i) => String(i?.card)))])).map((k) => k._id)]);
    const mine = items.filter((i) => known.has(i?.card) && typeof i.place === 'string');
    if (!mine.length || !await addSeen(event.id, mine, at || event.occurredAt || new Date())) return;
    const limited = app.promos.filter((p) => mine.some((i) => i.card === p.id) && (p.max_views || p.max_clicks || p.budget));
    if (!(await withDone(limited)).some((p, i) => (p.done?.why || null) !== (limited[i].done?.why || null))) return;
    await changeApp(async (values) => {
        const promos = await withDone(values.promos);
        return promos.some((p, i) => (p.done?.why || null) !== (values.promos[i].done?.why || null)) ? { ...values, promos } : null;
    });
}

const statusOf = (p, now) => {
    if (p.active === false) return 'paused';
    if (p.done) return 'reached';
    if (p.ends && Date.parse(p.ends) <= now.getTime()) return 'ended';
    return livePromos([p], { now }).length ? 'live' : 'waiting';
};

/** Admin ▸ Outside ads: every ad with what it did and what the company owes, and the last days together. */
export async function outsideAdsReport({ days = 30, now = new Date() } = {}) {
    const range = dayRange(Math.min(90, Math.max(1, Math.trunc(Number(days)) || 30)));
    const [app, totals, places, daily, kept] = await Promise.all([savedApp(), totalsOf(), perPlace(), perDay(range.fromKey), keptAds()]);
    const nothing = { views: 0, clicks: 0, bad: 0 };
    const row = (p, status) => {
        const t = totals[p.id] || nothing;
        return {
            id: p.id, title: p.title, sponsor: p.sponsor || '', status, why: p.done?.why || null, rate: p.rate || { model: 'fixed', price: 0 }, budget: p.budget || 0,
            ...t, earned: promoEarned(p, t, now),
            places: places.filter((r) => r._id.card === p.id).map(({ _id, ...r }) => ({ place: _id.place, ...r })).sort((a, b) => b.views - a.views),
        };
    };
    const here = new Set(app.promos.map((p) => p.id));
    const gone = kept.filter((k) => !here.has(k._id) && (totals[k._id] || k.rate?.price)).map(({ _id, ...k }) => row({ ...k, id: _id }, 'removed'));
    const ads = [...app.promos.map((p) => row(p, statusOf(p, now))), ...gone];
    const byDay = new Map(daily.map(({ _id, ...d }) => [_id, d]));
    const sum = (k) => ads.reduce((t, a) => t + a[k], 0);
    return {
        ads,
        days: range.list.map((day) => ({ day, ...(byDay.get(day) || nothing) })),
        total: { views: sum('views'), clicks: sum('clicks'), bad: sum('bad'), earned: round2(sum('earned')), live: ads.filter((a) => a.status === 'live').length },
    };
}
