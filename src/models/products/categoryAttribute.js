// create model schema for save category id from category table and attribute id from attribute table
import mongoose from 'mongoose';

const categoryAttributeSchema = new mongoose.Schema({
    category_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Category',
        required: true
    },
    attribute_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Attribute',
        required: true
    },
    // Sellers must fill this tag for products in this category (and its children).
    is_required: {
        type: Boolean,
        default: false
    },
    seed_tag: {
        type: String,
        default: null
    }
}, { timestamps: true });

categoryAttributeSchema.index({ category_id: 1, attribute_id: 1 });

export default mongoose.model('CategoryAttribute', categoryAttributeSchema);

