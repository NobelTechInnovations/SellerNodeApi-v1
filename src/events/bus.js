import mongoose from 'mongoose';
import { createEventBus } from '@oykloom/events';

/** seller-service's connection to the Oykloom event bus (Kafka + outbox in the seller DB). */
export const bus = createEventBus({ service: 'seller-service', connection: mongoose.connection });

export const { EJSON } = mongoose.mongo.BSON;

/** BSON value → canonical Extended JSON, so ObjectIds/Dates/Decimals survive Kafka. */
export const toEJSON = (value) => EJSON.serialize({ v: value }, { relaxed: false }).v;
