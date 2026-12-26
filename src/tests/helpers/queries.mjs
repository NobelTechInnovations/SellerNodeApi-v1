/** How often some code asks the database: connect with watched(uri), then countQueries(run) → { result, count, touched(collection) }. */
import mongoose from 'mongoose';
import { countQueries as count } from '../../../../../tests/e2e/queries.mjs';

export { watched } from '../../../../../tests/e2e/queries.mjs';
export const countQueries = (run) => count(mongoose.connection.getClient(), run);
