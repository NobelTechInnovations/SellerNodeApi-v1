import mongoose from 'mongoose';
import { EVENTS, CATALOG_COLLECTIONS, PUBLIC_FIELDS, createLease, sleep } from '@oykloom/events';
import { bus, toEJSON } from './bus.js';

/**
 * Catalog change publisher (change-data-capture).
 *
 * The seller database is the source of truth for the catalog. Instead of
 * every controller remembering to publish an event, this watches MongoDB's
 * change stream for the catalog collections and turns every insert /
 * update / delete — from any code path, script or manual edit — into a
 * catalog.upsert / catalog.delete event (via the outbox, so nothing is
 * lost if Kafka is down).
 *
 * First run: publishes a full snapshot, then streams changes from the
 * moment the snapshot started (so nothing that changed during the
 * snapshot is missed). Progress is saved in the `cdc_offsets` collection
 * and resumed after restarts.
 *
 * Only one instance publishes at a time (lease), so running several
 * seller-service instances behind the load balancer is safe.
 */
const OFFSET_ID = 'catalog-cdc';
const TOGETHER = 200;  // so many changes go into one write
const GATHER_MS = 250; // and gathering ends after this; a quiet stream says so after a second at most
const RENEW_MS = Number(process.env.CATALOG_LEASE_RENEW_MS) || 5000;
const RESUME_LOST_CODES = new Set([260, 280, 286]); // InvalidResumeToken, ChangeStreamFatalError, ChangeStreamHistoryLost

function toPublic(collection, doc) {
    const allowed = PUBLIC_FIELDS[collection];
    if (!allowed) return doc;
    return Object.fromEntries(Object.entries(doc).filter(([k]) => allowed.includes(k)));
}

/** changes: [{ collection, id, doc }], oldest first, doc null: deleted. What is written together has no order, so only the last change of a document leaves. */
async function publishChanges(changes) {
    const last = new Map(changes.map((change) => [`${change.collection}:${change.id}`, change]));
    await bus.publishMany([...last].map(([key, { collection, id, doc }]) => ({
        type: doc ? EVENTS.CATALOG_UPSERT : EVENTS.CATALOG_DELETE,
        key,
        data: { collection, id: toEJSON(id), ...(doc && { doc: toEJSON(toPublic(collection, doc)) }) },
    })));
}

/** Publishes every catalog document (only: of these collections). Returns the number published. */
export async function publishSnapshot(db, { onProgress, only = CATALOG_COLLECTIONS } = {}) {
    let count = 0;
    for (const collection of CATALOG_COLLECTIONS.filter((c) => only.includes(c))) {
        let changes = [];
        const send = async () => { await publishChanges(changes); count += changes.length; changes = []; };
        for await (const doc of db.collection(collection).find({})) {
            changes.push({ collection, id: doc._id, doc });
            if (changes.length === TOGETHER) { await send(); onProgress?.(count); }
        }
        await send();
    }
    return count;
}

/**
 * catalog.wanted: a service that is new to the catalog (quick-service) asks once for the collections it needs. Noted here;
 * the instance that publishes stops its stream for a moment, sends them, and goes on from where it was. So a change made
 * meanwhile always comes after the older copy.
 */
export async function askForCatalog(event) {
    const { collections } = event.data || {};
    const wanted = Array.isArray(collections) ? CATALOG_COLLECTIONS.filter((c) => collections.includes(c)) : [];
    if (wanted.length) await mongoose.connection.db.collection('cdc_offsets').updateOne({ _id: OFFSET_ID }, { $addToSet: { wanted: { $each: wanted } } });
}

export function startCatalogPublisher({ logger = console } = {}) {
    const state = { mode: 'starting', leader: false, published: 0, snapshotDocs: 0, lastChangeAt: null, lastError: null };
    let stopped = false;
    let stream = null;
    let renewTimer = null;

    async function streamOnce(lease) {
        const db = mongoose.connection.db;
        const offsets = db.collection('cdc_offsets');
        let offset = await offsets.findOne({ _id: OFFSET_ID });

        if (!offset || offset.resnapshot) {
            state.mode = 'snapshot';
            // Remember the cluster time BEFORE reading, then stream from it:
            // anything that changes while the snapshot runs is replayed after.
            // Driver 6.x drops operationTime from a ping reply (Atlas, MongoDB 8). A read in a
            // session records it on the session; `hello` also carries it.
            const session = mongoose.connection.getClient().startSession();
            let operationTime;
            try {
                await offsets.findOne({ _id: OFFSET_ID }, { session });
                operationTime = session.operationTime;
            } finally {
                await session.endSession();
            }
            if (!operationTime) operationTime = (await db.admin().command({ hello: 1 })).operationTime;
            if (!operationTime) throw new Error('MongoDB did not return a cluster time — change streams need a replica set (Atlas is one)');
            logger.log('[catalog-cdc] publishing full catalog snapshot…');
            state.snapshotDocs = await publishSnapshot(db, { onProgress: (n) => logger.log(`[catalog-cdc] snapshot: ${n} documents`) });
            await offsets.updateOne(
                { _id: OFFSET_ID },
                { $set: { start_at: operationTime, token: null, resnapshot: false, snapshot_at: new Date(), snapshot_docs: state.snapshotDocs } },
                { upsert: true },
            );
            logger.log(`[catalog-cdc] snapshot done: ${state.snapshotDocs} documents queued`);
            offset = await offsets.findOne({ _id: OFFSET_ID });
        }

        if (offset.wanted?.length) {
            const n = await publishSnapshot(db, { only: offset.wanted });
            await offsets.updateOne({ _id: OFFSET_ID }, { $pull: { wanted: { $in: offset.wanted } } });
            logger.log(`[catalog-cdc] ${n} documents sent again (${offset.wanted.join(', ')})`);
        }

        const options = { fullDocument: 'updateLookup' };
        if (offset.token) options.resumeAfter = offset.token;
        else if (offset.start_at) options.startAtOperationTime = offset.start_at;

        stream = db.watch([
            { $match: { 'ns.coll': { $in: [...CATALOG_COLLECTIONS] }, operationType: { $in: ['insert', 'update', 'replace', 'delete'] } } },
        ], options);
        state.mode = 'streaming';
        logger.log('[catalog-cdc] streaming catalog changes');

        let asked = false; // closed on purpose: a new reader of the catalog gets what it asked for
        // Keep the lease while streaming; if another instance took it, stop.
        renewTimer = setInterval(async () => {
            try {
                if (!(await lease.acquire())) {
                    logger.warn('[catalog-cdc] lost leadership, stopping stream');
                    await stream?.close();
                } else if ((await offsets.findOne({ _id: OFFSET_ID }, { projection: { wanted: 1 } }))?.wanted?.length) {
                    asked = true;
                    await stream?.close();
                }
            } catch { /* transient — next tick retries */ }
        }, RENEW_MS);
        renewTimer.unref?.();

        try {
            for await (const first of stream) {
                const changes = [first];
                const until = Date.now() + GATHER_MS;
                while (changes.length < TOGETHER && Date.now() < until) {
                    const next = await stream.tryNext(); // null when nothing came for a second
                    if (!next) break;
                    changes.push(next);
                }
                await publishChanges(changes
                    .map((c) => ({ collection: c.ns.coll, id: c.documentKey._id, doc: c.fullDocument, gone: c.operationType === 'delete' }))
                    .filter((c) => c.doc || c.gone)); // changed and already deleted: the deletion follows
                await offsets.updateOne({ _id: OFFSET_ID }, { $set: { token: changes.at(-1)._id, updated_at: new Date() } });
                state.published += changes.length;
                state.lastChangeAt = new Date().toISOString();
            }
        } catch (err) {
            if (!asked) throw err;
        } finally {
            clearInterval(renewTimer);
        }
    }

    async function loop() {
        const lease = createLease(mongoose.connection, 'seller-service:catalog-cdc', { ttlMs: 20000 });
        while (!stopped) {
            try {
                if (mongoose.connection.readyState !== 1) {
                    state.mode = 'waiting-for-db';
                    await sleep(2000);
                    continue;
                }
                state.leader = await lease.acquire();
                if (!state.leader) {
                    state.mode = 'standby';
                    await sleep(10000);
                    continue;
                }
                await streamOnce(lease);
            } catch (err) {
                state.lastError = err?.message || String(err);
                if (RESUME_LOST_CODES.has(err?.code)) {
                    logger.warn(`[catalog-cdc] resume point lost (${state.lastError}); will re-publish a full snapshot`);
                    await mongoose.connection.db.collection('cdc_offsets')
                        .updateOne({ _id: OFFSET_ID }, { $set: { resnapshot: true } }, { upsert: true })
                        .catch(() => {});
                } else {
                    logger.warn(`[catalog-cdc] ${state.lastError} — retrying in 5s`);
                }
                state.mode = 'retrying';
                await sleep(5000);
            }
        }
    }

    loop();

    return {
        status: () => ({ ...state }),
        async stop() {
            stopped = true;
            clearInterval(renewTimer);
            await stream?.close().catch(() => {});
        },
    };
}
