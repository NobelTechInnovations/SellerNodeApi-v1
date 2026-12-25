import mongoose from 'mongoose';
import crypto from 'crypto';

const productSchema = new mongoose.Schema({
    product_id: {
        type: String,
        unique: true
    },
    unified_sku: {
        type: String,
        unique: true
    },
    brand: {
        type: String,
        trim: true
    },
    // The seller's tick "This product has no brand" (a clay diya, loose vegetables): then
    // brand is empty. Not set on older products: an empty or "Generic" brand means the same.
    no_brand: {
        type: Boolean
    },
    status: {
        type: String,
        enum: ['draft', 'published', 'archived','suspended','varification_failed','in-review'],
        default: 'draft'
    },
    // created_by: {
    //     type: mongoose.Schema.Types.ObjectId,
    //     ref: 'User',
    //     required: true
    // },
    slug: {
        type: String,
        trim: true,
        unique: true
    },
    slug_hash: {
        type: String,
        required: true,
        unique: true
    },
    type: {
        type: String,
        trim: true
    },
    category_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Category',
        // required: [true, 'Category ID is required']
    },
    condition: {
        type: String,
        enum: ['new', 'used', 'refurbished'],
        default: 'new'
        // required: [true, 'Product condition is required']
    },
    deleted_at: {
        type: Date,
        default: null
    },
    // 'shared': a generic item Oykloom keeps one card for (e.g. Parle-G 70 g).
    // No seller owns it; shops sell it through ShopOffer (their price and
    // stock). 'seller': the seller's own listing (the default).
    catalog: {
        type: String,
        enum: ['seller', 'shared'],
        default: 'seller',
        index: true
    },
    // EAN/UPC printed on the pack, so a shop can scan it to find the card.
    barcode: {
        type: String,
        trim: true,
        index: { unique: true, sparse: true }
    },
    // "70 g", "1 L", "Pack of 6"
    pack_size: {
        type: String,
        trim: true
    },
    // Shared cards only. loose: sold by weight or piece without a printed MRP (onions, a clay
    // diya), so a shop only sets a price. A packed card may also have no MRP (no ProductPrice
    // row): then each shop types the one on its own pack. mrp_source: where a card's MRP is from.
    loose: { type: Boolean },
    mrp_source: { type: String, trim: true },
    // "Everyday items": what almost every small shop sells, shown first when a shop adds items.
    starter: { type: Boolean },
    // Cards loaded by scripts/seedSharedCatalog.js: which list, which row of it, fingerprints
    // of what was written (a card staff changed since is never written over) and of the row it
    // came from, and the photo that was fetched for it.
    seed_tag: { type: String, index: { sparse: true } },
    seed_key: { type: String, index: { unique: true, sparse: true } },
    seed_hash: { type: String },
    seed_row: { type: String },
    seed_photo: { type: String }
}, {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
});

// Add virtual fields for related data
productSchema.virtual('images', {
    ref: 'ProductImage',
    localField: 'product_id',
    foreignField: 'product_id',
    justOne: false
});

productSchema.virtual('descriptions', {
    ref: 'ProductDescription',
    localField: 'product_id',
    foreignField: 'product_id',
    justOne: false
});

productSchema.pre('save', async function (next) {
    try {
      if (!this.product_id) {
        const prefix = 'AGRP';
  
        // Generate 8-character alphanumeric string
        const generateRandomCode = () => {
          return crypto.randomBytes(6)
            .toString('base64')
            .replace(/[^a-zA-Z0-9]/g, '') // Remove non-alphanumeric
            .substring(0, 8)
            .toUpperCase();
        };
  
        let unique = false;
        let newId;
  
        while (!unique) {
          const randomPart = generateRandomCode();
          newId = `${prefix}${randomPart}`;
  
          // Ensure uniqueness
          const existing = await this.constructor.findOne({ product_id: newId });
          if (!existing) unique = true;
        }
  
        this.product_id = newId;
      }
  
      next();
    } catch (error) {
      next(error);
    }
  });

// Auto-increment unified_sku in format PROD-{YEAR}-00001
productSchema.pre('save', async function(next) {
    if (!this.unified_sku) {
        const currentYear = new Date().getFullYear();
        const prefix = `PROD-${currentYear}-`;
        
        const lastProduct = await this.constructor.findOne(
            { unified_sku: new RegExp(`^${prefix}`) },
            {},
            { sort: { 'unified_sku': -1 } }
        );

        let sequence = 1;
        if (lastProduct) {
            const lastSequence = parseInt(lastProduct.unified_sku.split('-')[2]);
            sequence = lastSequence + 1;
        }

        this.unified_sku = `${prefix}${sequence.toString().padStart(5, '0')}`;
    }
    next();
});

export default mongoose.model('Product', productSchema); 