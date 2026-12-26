import mongoose from 'mongoose';

const categorySchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },
  slug: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true
  },
  thumbnail: {
    type: String // URL or path to the image
  },
  // A neutral drawing that stands in for the photo of a shared item without one
  // (scripts/seedSharedCatalog.js --photos). Not the category's own picture.
  stand_in: {
    type: String
  },
  image_gallery: [{
    type: String // Array of image URLs or paths
  }],
  status: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'active'
  },
  parent: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Category',
    default: null
  },
  ancestors: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Category'
  }],
  // Grocery and similar roots: only same-day (nearby) offers may be shown or sold.
  same_day_only: {
    type: Boolean,
    default: false
  },
  sort_order: {
    type: Number,
    default: 0
  },
  // Set by scripts/seedTaxonomy.js so a seeded tree can be told apart and removed.
  seed_tag: {
    type: String,
    default: null
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

categorySchema.index({ parent: 1, sort_order: 1 });

export default mongoose.model('Category', categorySchema);
