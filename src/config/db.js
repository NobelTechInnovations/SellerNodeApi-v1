import mongoose from 'mongoose';
import 'dotenv/config';
import { connectDatabase } from '@oykloom/events/see';

const connectDB = async () => {
    try {
        const mongoURI = process.env.SELLER_DB_URI || process.env.MONGO_URI;
        if (!mongoURI) {
            throw new Error('SELLER_DB_URI (or MONGO_URI) is not defined in environment variables');
        }
        
        console.log('Attempting to connect to MongoDB...');
         
        await connectDatabase(mongoose, mongoURI);
        
        // Add connection event listeners
        mongoose.connection.on('error', (err) => {
            console.error('MongoDB connection error:', err);
        });
        
        mongoose.connection.on('disconnected', () => {
            console.log('MongoDB disconnected, attempting to reconnect...');
        });
        
        mongoose.connection.on('reconnected', () => {
            console.log('MongoDB reconnected');
        });
        
        console.log(`MongoDB Connected: ${mongoose.connection.host}`);
    } catch (error) {
        console.error('MongoDB connection error:', error.message);
        console.error('Error details:', error);
        console.log('Continuing without database connection...');
        // Don't exit the process, just log the error
    }
};

export default connectDB;

