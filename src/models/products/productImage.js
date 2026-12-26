import mongoose from 'mongoose';

const productImageSchema = new mongoose.Schema({
    // product: {
    //     type: mongoose.Schema.Types.ObjectId,
    //     ref: 'Product',
    //     required: true,
    //     index: true
    // },

    product_id: {
        type: String,
        required: true,
        ref: 'Product'
    },

    thumbnail_image: {
        type: String,
        trim: true
    },
    gallery_images: {
        type: [String],
        default: []
    },

    // A photo from an open collection (Open Food Facts, …): whose it is and under which
    // licence. Shown wherever the item has a page of its own; goes when the photo is replaced.
    credit: {
        type: new mongoose.Schema({ source: String, licence: String, page: String }, { _id: false }),
        default: undefined
    },

    // What the check of the main photo found (services/catalog/mainImage.js), and
    // the address it was made for. buyer-service ranks white main photos higher.
    main_check: {
        type: new mongoose.Schema({
            url: String,
            white: { type: Boolean, default: null },
            share: Number, // how much of the edge is white, 0..1
            width: Number,
            height: Number,
            look: String, // a small fingerprint of the picture
            error: { type: String, default: null }, // unreachable | unreadable
            tries: { type: Number, default: 0 },
            checked_at: Date,
        }, { _id: false }),
        default: undefined
    }
}, {
    timestamps: true,

    toJSON: {
        virtuals: true,
        transform(doc, ret) {
            delete ret.__v;
            delete ret.createdAt;
            delete ret.updatedAt;
            return ret;
        }
    },

    toObject: {
        virtuals: true,
        transform(doc, ret) {
            delete ret.__v;
            delete ret.createdAt;
            delete ret.updatedAt;
            return ret;
        }
    }
});

productImageSchema.index({ product_id: 1 });

export default mongoose.model('ProductImage', productImageSchema);
