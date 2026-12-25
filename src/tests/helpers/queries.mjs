/** How often some code asks the database (reads and writes made through mongoose). */
import mongoose from 'mongoose';

/** run() → { result, count, touched(collection) } */
export async function countQueries(run) {
    const asked = [];
    mongoose.set('debug', (collection) => { asked.push(collection); });
    try {
        const result = await run();
        return { result, count: asked.length, touched: (name) => asked.filter((c) => c === name).length };
    } finally {
        mongoose.set('debug', false);
    }
}
