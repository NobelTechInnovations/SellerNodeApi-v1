import mongoose from 'mongoose';

const sellerBusinessDetailsSchema = new mongoose.Schema({
  seller_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  business_name: { type: String, required: true },
  business_address: { type: String },
  pincode: { type: String },
  // Customer care buyers see on the product page (Consumer Protection (E-Commerce) Rules, 2020)
  support_phone: { type: String },
  support_email: { type: String },
  business_identity_number: { type: String },
  business_identity_type: { type: String },
  currency: { type: String },
  language: { type: String },
  location:{
    type: {
      type: String,
      enum: ['Point'],
      default: 'Point'
    },
    coordinates: {
      type: [Number],
      default: [0, 0]
    }
  },
  // Where the point came from: exact (set on the spot: GPS or the map), seller (from the seller, not known how),
  // address, area or pincode (looked up, so roughly right)
  location_source: { type: String, default: null },

  // Signed up by staff in Admin ▸ Shops ▸ Onboard a shop. Only these get Quick Orders.
  small_shop: { type: Boolean },

  documents: { type: mongoose.Schema.Types.Mixed }, // Accepts any JSON-like object
  status: { type: String, default: 'in-review' }
}, {
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } // auto-manage timestamps
});

export default mongoose.model('SellerBusinessDetails', sellerBusinessDetailsSchema);