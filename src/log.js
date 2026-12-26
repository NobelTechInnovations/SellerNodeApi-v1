import { createLog, startTraces } from '@oykloom/events/see';

/** What this service writes down: one line of JSON each, nothing about a person in it. New code says log.info('…', { … }). */
export const log = createLog({ service: 'seller-service' });
log.takeConsole(); // the older code's console lines become the same
startTraces({ service: 'seller-service' });
