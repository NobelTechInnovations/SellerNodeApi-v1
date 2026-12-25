import mongoose from 'mongoose';

const productDescriptionSchema = new mongoose.Schema({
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
    
    title: {
        type: String,
        required: [true, 'Title is required'],
        trim: true
    },
    description: {
        type: String,
        trim: true
    },
    // The seller's optional HTML section; sanitized wherever it is shown.
    html_description: {
        type: String,
        default: ''
    },
    // The Product story: rich content (text, photos, layouts) from the seller
    // panel's story editor, saved only after services/catalog/productStory.js
    // has sanitised it. Only the seller panel writes it: the partner API
    // (Oyklane and other channels) never does, so imported products start empty.
    story_html: {
        type: String,
        default: ''
    },
    story_updated_at: {
        type: Date,
        default: null
    },
    meta_details: {
        type: [String],
        default: []
    },
    // What search engines show for the product page (falls back to title / description).
    meta_title: {
        type: String,
        default: ''
    },
    meta_description: {
        type: String,
        default: ''
    },
    language: {
        type: String,
        default: 'en',
        enum: ['en', 'fr', 'es'],
        trim: true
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

// Phase 4 (M4): backend-owned tracked search. Weighted so a match in the
// title ranks above a match buried in the description/meta_details.
productDescriptionSchema.index(
    { title: 'text', meta_details: 'text', description: 'text' },
    { weights: { title: 10, meta_details: 5, description: 1 }, name: 'product_search_text_index' }
);

productDescriptionSchema.index({ product_id: 1 });

export default mongoose.model('ProductDescription', productDescriptionSchema);