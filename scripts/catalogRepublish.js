/**
 * Re-sends the whole catalog to buyer-service (through the outbox → Kafka).
 *
 *   npm run catalog:republish
 *
 * Use it when buyer-service's catalog copy is new or suspected out of date.
 * Safe to run at any time and as often as you like: buyer-service applies
 * every document as an upsert. A running seller-service relays the queued
 * events; if none is running they are sent on its next start.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { publishSnapshot } from '../src/events/catalogPublisher.js';

const uri = process.env.SELLER_DB_URI || process.env.MONGO_URI;
if (!uri) {
    console.error('SELLER_DB_URI (or MONGO_URI) is not set');
    process.exit(1);
}

await mongoose.connect(uri);
const count = await publishSnapshot(mongoose.connection.db, {
    onProgress: (n) => console.log(`queued ${n} documents…`),
});
console.log(`Done: ${count} catalog documents queued for buyer-service.`);
await mongoose.disconnect();
