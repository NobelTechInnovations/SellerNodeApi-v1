import mongoose from 'mongoose';
import AppError from './AppError.js';

/**
 * Shared error handling for the analytics / bidding services. These read
 * the seller database (UserEvent rows arrive from buyer-service through
 * the oykloom.behavior Kafka topic).
 */
class BaseService {
    async handleDBOperation(operation) {
        try {
            if (mongoose.connection.readyState !== 1) {
                console.log('Seller DB not ready (state:', mongoose.connection.readyState, ') — relying on driver reconnect.');
            }
            return await operation();
        } catch (error) {
            console.error('Database operation failed:', error);
            if (error.name === 'MongoError' || error.name === 'MongoServerError') {
                if (error.code === 121) throw new AppError('Document validation failed', 400);
                if (error.code === 11000) throw new AppError('Duplicate key error', 409);
            }
            if (error instanceof AppError) throw error;
            throw new AppError(error.message || 'Database operation failed', 500);
        }
    }
}

export default BaseService;
