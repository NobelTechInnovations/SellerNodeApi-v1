import User from '../../../models/users/user.js';
import SellerBankDetails from '../../../models/users/sellerBankDetails.js';
import SellerBusinessDetails from '../../../models/users/sellerBusinessDetails.js';
import mongoose from 'mongoose';
import { oneAtATime } from '@oykloom/events';
import {
  coordsFromBody,
  getSellerZone,
  upsertSellerZone,
  zoneLimits,
  zoneView,
  pinSource,
} from '../../../services/serviceableZoneService.js';
import { reviewAndView, reviewFor, sellerReviewView } from '../../../services/sellers/sellerReview.js';
import { accountProblem, cleanId, ifscProblem } from '../../../services/sellers/indiaIds.js';
import { locateAddress, reverseGeocode } from '../../../services/sellers/places.js';

// Create SellerDetails model for communication preferences
const sellerDetailsSchema = new mongoose.Schema({
  seller_id: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User', 
    required: true 
  },
  detail_type: { 
    type: String, 
    required: true 
  },
  details: { 
    type: mongoose.Schema.Types.Mixed 
  },
  created_at: { 
    type: Date, 
    default: Date.now 
  },
  updated_at: { 
    type: Date, 
    default: Date.now 
  }
});

const SellerDetails = mongoose.models.SellerDetails || mongoose.model('SellerDetails', sellerDetailsSchema);

// Create Warehouse model
const warehouseSchema = new mongoose.Schema({
  seller_id: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User', 
    required: true 
  },
  address: {
    type: String,
    required: true
  },
  pincode: {
    type: String,
    required: true
  },
  contact_person: {
    type: String,
    required: true
  },
  contact_number: {
    type: String,
    required: true
  },
  is_primary: {
    type: Boolean,
    default: false
  },
  created_at: { 
    type: Date, 
    default: Date.now 
  },
  updated_at: { 
    type: Date, 
    default: Date.now 
  }
});

const Warehouse = mongoose.models.Warehouse || mongoose.model('Warehouse', warehouseSchema);

const STILL_SAVING = 'Your last change is still being saved. Try again in a moment.';

// Get seller profile including personal, bank and business details
export const getSellerProfile = async (req, res) => {
  try {
    const sellerId = req.user._id;

    // Get all seller details in parallel
    const [user, bankDetails, businessDetails, communicationDetails, warehouses, zone] = await Promise.all([
      User.findById(sellerId),
      SellerBankDetails.find({ seller_id: sellerId, deleted_at: null }),
      SellerBusinessDetails.findOne({ seller_id: sellerId }),
      SellerDetails.findOne({ 
        seller_id: sellerId, 
        detail_type: 'communication_preference' 
      }),
      Warehouse.find({ seller_id: sellerId }),
      getSellerZone(sellerId)
    ]);

    if (!user) {
      return res.status(404).json({ 
        success: false, 
        message: 'Seller not found' 
      });
    }

    // Compile all data
    const profileData = {
      personal: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        businessName: businessDetails ? businessDetails.business_name : null,
        status: user.status,
        profile_complete: user.profile_complete
      },
      bank_details: bankDetails || [],
      business_details: businessDetails || {},
      communication_preferences: communicationDetails ? communicationDetails.details : {},
      warehouses: warehouses || [],
      delivery_area: zoneView(zone),
      delivery_area_limits: zoneLimits(),
      review: sellerReviewView(user, await reviewFor(sellerId))
    };

    return res.status(200).json({
      success: true,
      data: profileData
    });
  } catch (error) {
    console.error('Error fetching seller profile:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch seller profile',
      error: error.message
    });
  }
};

// Update seller personal details
export const updatePersonalDetails = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const { name, email } = req.body;

    const updatedUser = await User.findByIdAndUpdate(
      sellerId,
      { name, email },
      { new: true, runValidators: true }
    );

    if (!updatedUser) {
      return res.status(404).json({
        success: false,
        message: 'Seller not found'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Personal details updated successfully',
      data: {
        name: updatedUser.name,
        email: updatedUser.email,
      },
      review: await reviewAndView(sellerId)
    });
  } catch (error) {
    console.error('Error updating personal details:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update personal details',
      error: error.message
    });
  }
};

// Update bank details
export const updateBankDetails = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const {
      bank_id,
      bank_name,
      account_number,
      account_holder_name,
      branch_name,
      ifsc_code,
      is_primary
    } = req.body;

    let bankDetails;

    // If bank_id is provided, update existing record
    if (bank_id) {
      // If making this account primary, first set all other accounts to non-primary
      if (is_primary) {
        await SellerBankDetails.updateMany(
          { seller_id: sellerId },
          { is_primary: false }
        );
      }

      bankDetails = await SellerBankDetails.findOneAndUpdate(
        { _id: bank_id, seller_id: sellerId },
        {
          bank_name,
          account_number,
          account_holder_name,
          branch_name,
          ifsc_code,
          is_primary: is_primary || false
        },
        { new: true, runValidators: true }
      );

      if (!bankDetails) {
        return res.status(404).json({
          success: false,
          message: 'Bank details not found'
        });
      }
    } else {
      // Create new bank details
      // If this is the first bank account, make it primary
      const existingAccounts = await SellerBankDetails.countDocuments({ seller_id: sellerId });
      
      // If making this account primary, first set all other accounts to non-primary
      if (is_primary || existingAccounts === 0) {
        await SellerBankDetails.updateMany(
          { seller_id: sellerId },
          { is_primary: false }
        );
      }

      bankDetails = await SellerBankDetails.create({
        seller_id: sellerId,
        bank_name,
        account_number,
        account_holder_name,
        branch_name,
        ifsc_code,
        is_primary: is_primary || existingAccounts === 0 // Make primary if it's the first account
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Bank details updated successfully',
      data: bankDetails
    });
  } catch (error) {
    console.error('Error updating bank details:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update bank details',
      error: error.message
    });
  }
};

// PUT /v1/seller/accounts/customer-care { support_phone, support_email }
// What buyers see on the product page to reach the seller. Sellers can change
// these themselves (the rest of the business details go through support).
export const updateCustomerCare = async (req, res) => {
  try {
    const phone = String(req.body?.support_phone ?? '').replace(/\s+/g, ' ').trim();
    const email = String(req.body?.support_email ?? '').trim().toLowerCase();
    if (phone && !/^\+?[0-9][0-9 -]{7,15}[0-9]$/.test(phone)) return res.status(400).json({ success: false, message: 'Enter a customer care phone number (digits, spaces, + or -)' });
    if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120)) return res.status(400).json({ success: false, message: 'Enter a valid customer care email' });
    if (!phone && !email) return res.status(400).json({ success: false, message: 'Give buyers at least a phone number or an email' });
    const business = await SellerBusinessDetails.findOneAndUpdate(
      { seller_id: req.user._id },
      { $set: { support_phone: phone || null, support_email: email || null } },
      { new: true },
    ).lean();
    if (!business) return res.status(404).json({ success: false, message: 'Add your business details first' });
    return res.status(200).json({ success: true, message: 'Customer care details saved', data: { support_phone: business.support_phone, support_email: business.support_email } });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Failed to save customer care details', error: error.message });
  }
};

// Update business details
export const updateBusinessDetails = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const {
      business_name,
      business_address,
      pincode,
      business_identity_number,
      business_identity_type,
      currency,
      language,
      documents
    } = req.body;

    // Optional store location ({ latitude, longitude } or GeoJSON `location`)
    // and delivery radius. Moving the store moves the same-day delivery area.
    const coords = coordsFromBody(req.body);
    if (coords === false) {
      return res.status(400).json({ success: false, message: 'Invalid store location (latitude / longitude)' });
    }
    const location = coords ? { type: 'Point', coordinates: coords } : undefined;

    // Find existing business details or create new ones
    let businessDetails = await SellerBusinessDetails.findOne({ seller_id: sellerId });
    const location_source = coords ? pinSource(coords, req.body, businessDetails) : undefined;

    if (businessDetails) {
      // Update existing business details (fields not sent are left as they are)
      businessDetails = await SellerBusinessDetails.findOneAndUpdate(
        { seller_id: sellerId },
        {
          business_name,
          business_address,
          pincode,
          business_identity_number,
          business_identity_type,
          currency,
          language,
          documents,
          location,
          location_source
        },
        { new: true, runValidators: true }
      );
    } else {
      // Create new business details
      businessDetails = await SellerBusinessDetails.create({
        seller_id: sellerId,
        business_name,
        business_address,
        pincode,
        business_identity_number,
        business_identity_type,
        currency,
        language,
        documents,
        location,
        location_source
      });
    }

    // Keep the delivery area in step (name, address, centre, radius). With no
    // store location known yet this is a no-op: the area is created once one is set.
    const zoneResult = await upsertSellerZone(sellerId, {
      coordinates: coords || undefined,
      radiusKm: req.body.radius_km,
    });

    return res.status(200).json({
      success: true,
      message: 'Business details updated successfully',
      data: businessDetails,
      delivery_area: zoneResult.ok ? zoneView(zoneResult.zone) : null,
      review: await reviewAndView(sellerId)
    });
  } catch (error) {
    console.error('Error updating business details:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update business details',
      error: error.message
    });
  }
};

// Update seller communication preferences
export const updateCommunicationPreferences = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const { preferences } = req.body;

    if (!preferences || typeof preferences !== 'object') {
      return res.status(400).json({
        success: false,
        message: 'Valid preferences object is required'
      });
    }

    // Find or create seller details for communication preferences
    let communicationDetails = await SellerDetails.findOne({
      seller_id: sellerId,
      detail_type: 'communication_preference'
    });

    if (communicationDetails) {
      // Update existing preferences
      communicationDetails = await SellerDetails.findOneAndUpdate(
        {
          seller_id: sellerId,
          detail_type: 'communication_preference'
        },
        {
          details: preferences,
          updated_at: Date.now()
        },
        { new: true }
      );
    } else {
      // Create new preferences
      communicationDetails = await SellerDetails.create({
        seller_id: sellerId,
        detail_type: 'communication_preference',
        details: preferences
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Communication preferences updated successfully',
      data: communicationDetails
    });
  } catch (error) {
    console.error('Error updating communication preferences:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update communication preferences',
      error: error.message
    });
  }
};

// Add new bank account (no updates allowed, only add new)
export const addBankDetails = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const {
      bank_name,
      account_number,
      account_holder_name,
      branch_name,
      ifsc_code,
      is_primary
    } = req.body;

    const account = String(account_number ?? '').replace(/\s+/g, '');
    const problem = (String(account_holder_name ?? '').trim().length < 2 ? 'Add the account holder’s name.' : null) || accountProblem(account) || ifscProblem(ifsc_code);
    if (problem) return res.status(400).json({ success: false, message: problem });

    const bankDetails = await oneAtATime(mongoose.connection, `seller-service:account:${sellerId}`, async () => {
      // Sent by a second tap: it is there already.
      const same = await SellerBankDetails.findOne({ seller_id: sellerId, account_number: account, ifsc_code: cleanId(ifsc_code), deleted_at: null });
      if (same && (same.is_primary || !is_primary)) return same;

      // If making this account primary, first set all other accounts to non-primary
      const existingAccounts = await SellerBankDetails.countDocuments({ seller_id: sellerId, deleted_at: null });
      if (is_primary || existingAccounts === 0) await SellerBankDetails.updateMany({ seller_id: sellerId }, { is_primary: false });
      if (same) return SellerBankDetails.findOneAndUpdate({ _id: same._id }, { is_primary: true }, { new: true });

      return SellerBankDetails.create({
        seller_id: sellerId,
        bank_name,
        account_number: account,
        account_holder_name,
        branch_name,
        ifsc_code: cleanId(ifsc_code),
        is_primary: is_primary || existingAccounts === 0 // Make primary if it's the first account
      });
    });
    if (!bankDetails) return res.status(409).json({ success: false, message: STILL_SAVING });

    return res.status(201).json({
      success: true,
      message: 'Bank details added successfully',
      data: bankDetails,
      review: await reviewAndView(sellerId)
    });
  } catch (error) {
    console.error('Error adding bank details:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to add bank details',
      error: error.message
    });
  }
};

// Remove bank account
export const removeBankDetails = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const { bank_id } = req.params;

    const bankDetails = await SellerBankDetails.findOne({ 
      _id: bank_id, 
      seller_id: sellerId 
    });

    if (!bankDetails) {
      return res.status(404).json({
        success: false,
        message: 'Bank details not found'
      });
    }

    // Soft delete by setting deleted_at
    await SellerBankDetails.findByIdAndUpdate(
      bank_id,
      { deleted_at: new Date() }
    );

    // If the deleted account was primary, make another account primary if available
    if (bankDetails.is_primary) {
      const anotherAccount = await SellerBankDetails.findOne({ 
        seller_id: sellerId,
        deleted_at: null,
        _id: { $ne: bank_id }
      });
      
      if (anotherAccount) {
        await SellerBankDetails.findByIdAndUpdate(
          anotherAccount._id,
          { is_primary: true }
        );
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Bank details removed successfully',
      review: await reviewAndView(sellerId)
    });
  } catch (error) {
    console.error('Error removing bank details:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to remove bank details',
      error: error.message
    });
  }
};

// Add warehouse location
export const addWarehouseLocation = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const {
      address,
      pincode,
      contact_person,
      contact_number,
      is_primary
    } = req.body;

    const warehouse = await oneAtATime(mongoose.connection, `seller-service:account:${sellerId}`, async () => {
      // Sent by a second tap: it is there already.
      const same = await Warehouse.findOne({ seller_id: sellerId, address, pincode, contact_person, contact_number });
      if (same && (same.is_primary || !is_primary)) return same;

      // If making this warehouse primary, first set all other warehouses to non-primary
      const existingWarehouses = await Warehouse.countDocuments({ seller_id: sellerId });
      if (is_primary || existingWarehouses === 0) await Warehouse.updateMany({ seller_id: sellerId }, { is_primary: false });
      if (same) return Warehouse.findOneAndUpdate({ _id: same._id }, { is_primary: true }, { new: true });

      return Warehouse.create({
        seller_id: sellerId,
        address,
        pincode,
        contact_person,
        contact_number,
        is_primary: is_primary || existingWarehouses === 0 // Make primary if it's the first warehouse
      });
    });
    if (!warehouse) return res.status(409).json({ success: false, message: STILL_SAVING });

    return res.status(201).json({
      success: true,
      message: 'Warehouse location added successfully',
      data: warehouse
    });
  } catch (error) {
    console.error('Error adding warehouse location:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to add warehouse location',
      error: error.message
    });
  }
};

// Update warehouse location
export const updateWarehouseLocation = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const { warehouse_id } = req.params;
    const {
      address,
      pincode,
      contact_person,
      contact_number,
      is_primary
    } = req.body;

    // Check if warehouse exists
    const existingWarehouse = await Warehouse.findOne({ 
      _id: warehouse_id, 
      seller_id: sellerId 
    });

    if (!existingWarehouse) {
      return res.status(404).json({
        success: false,
        message: 'Warehouse location not found'
      });
    }

    // If making this warehouse primary, first set all other warehouses to non-primary
    if (is_primary) {
      await Warehouse.updateMany(
        { seller_id: sellerId },
        { is_primary: false }
      );
    }

    // Update warehouse
    const warehouse = await Warehouse.findByIdAndUpdate(
      warehouse_id,
      {
        address,
        pincode,
        contact_person,
        contact_number,
        is_primary: is_primary || false,
        updated_at: new Date()
      },
      { new: true, runValidators: true }
    );

    return res.status(200).json({
      success: true,
      message: 'Warehouse location updated successfully',
      data: warehouse
    });
  } catch (error) {
    console.error('Error updating warehouse location:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update warehouse location',
      error: error.message
    });
  }
};

// Delete warehouse location
export const deleteWarehouseLocation = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const { warehouse_id } = req.params;

    // Check if warehouse exists
    const warehouse = await Warehouse.findOne({ 
      _id: warehouse_id, 
      seller_id: sellerId 
    });

    if (!warehouse) {
      return res.status(404).json({
        success: false,
        message: 'Warehouse location not found'
      });
    }

    // Delete the warehouse
    await Warehouse.findByIdAndDelete(warehouse_id);

    // If the deleted warehouse was primary, make another warehouse primary if available
    if (warehouse.is_primary) {
      const anotherWarehouse = await Warehouse.findOne({ 
        seller_id: sellerId,
        _id: { $ne: warehouse_id }
      });
      
      if (anotherWarehouse) {
        await Warehouse.findByIdAndUpdate(
          anotherWarehouse._id,
          { is_primary: true }
        );
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Warehouse location deleted successfully'
    });
  } catch (error) {
    console.error('Error deleting warehouse location:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to delete warehouse location',
      error: error.message
    });
  }
};

// ─────────────────────────────── same-day delivery area

/**
 * GET /v1/seller/account/delivery-area
 * The seller's same-day delivery circle (null until a store location is set),
 * the store location on file, and the platform's radius limits.
 */
export const getDeliveryArea = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const [zone, business] = await Promise.all([
      getSellerZone(sellerId),
      SellerBusinessDetails.findOne({ seller_id: sellerId }).select('business_name business_address pincode location location_source').lean(),
    ]);
    return res.status(200).json({
      success: true,
      data: {
        delivery_area: zoneView(zone),
        store: business ? {
          business_name: business.business_name,
          business_address: business.business_address,
          pincode: business.pincode,
          latitude: business.location?.coordinates?.[1] ?? null,
          longitude: business.location?.coordinates?.[0] ?? null,
          exact: business.location_source === 'exact',
        } : null,
        limits: zoneLimits(),
      },
    });
  } catch (error) {
    console.error('Error fetching delivery area:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch delivery area', error: error.message });
  }
};

/**
 * PUT /v1/seller/account/delivery-area   { latitude, longitude, radius_km }
 * Moves the store location and/or changes the delivery radius (kept within
 * the platform's 20-50 km). Pausing or suspending an area is admin-only.
 */
export const updateDeliveryArea = async (req, res) => {
  try {
    const sellerId = req.user._id;
    const coords = coordsFromBody(req.body);
    if (coords === false) {
      return res.status(400).json({ success: false, message: 'Invalid store location (latitude / longitude)' });
    }
    if (!coords && (req.body.radius_km == null || req.body.radius_km === '')) {
      return res.status(400).json({ success: false, message: 'Send a store location (latitude, longitude) and/or radius_km' });
    }

    const result = await upsertSellerZone(sellerId, { coordinates: coords || undefined, radiusKm: req.body.radius_km });
    if (!result.ok) return res.status(400).json({ success: false, message: result.error });

    // The delivery area is centred on the store: keep the business location the same.
    if (coords) {
      const business = await SellerBusinessDetails.findOne({ seller_id: sellerId }, { location: 1, location_source: 1 }).lean();
      await SellerBusinessDetails.updateOne(
        { seller_id: sellerId },
        { $set: { location: { type: 'Point', coordinates: coords }, location_source: pinSource(coords, req.body, business) } },
      );
    }

    return res.status(200).json({
      success: true,
      message: 'Delivery area updated',
      data: { delivery_area: zoneView(result.zone), limits: zoneLimits(), review: await reviewAndView(sellerId) },
    });
  } catch (error) {
    console.error('Error updating delivery area:', error);
    return res.status(500).json({ success: false, message: 'Failed to update delivery area', error: error.message });
  }
};

// ─────────────────────────────── account approval

// GET /v1/seller/accounts/review — what the approval check says: { state, title, message, reasons, next_step }
export const getAccountReview = async (req, res) => {
  try {
    return res.json({ success: true, data: { status: req.user.status, review: await reviewAndView(req.user._id) } });
  } catch (error) {
    console.error('getAccountReview:', error);
    return res.status(500).json({ success: false, message: 'Could not check your account. Try again.' });
  }
};

// ─────────────────────────────── the store's address on the map

// POST /v1/seller/accounts/place/reverse { latitude, longitude } — the address at the seller's GPS point
export const placeFromPoint = async (req, res) => {
  const coords = coordsFromBody(req.body);
  if (!coords) return res.status(400).json({ success: false, message: 'latitude and longitude are required' });
  const place = await reverseGeocode(coords[1], coords[0], { detail: true });
  return res.json({
    success: true,
    message: place.address ? 'Address found' : 'We know the point, but not its address. Type the address.',
    data: { latitude: coords[1], longitude: coords[0], ...place },
  });
};

// POST /v1/seller/accounts/place/find { address, pincode } — the point for a typed address
export const placeFromAddress = async (req, res) => {
  const address = String(req.body?.address || '').slice(0, 400);
  const pincode = String(req.body?.pincode || '').trim();
  if (address.trim().length < 5 && !/^\d{6}$/.test(pincode)) return res.status(400).json({ success: false, message: 'Type the address or the 6-digit pincode' });
  const found = await locateAddress({ address, pincode });
  if (!found) return res.status(404).json({ success: false, message: 'We couldn’t find this address on the map. Check the pincode, or use your current location.' });
  return res.json({ success: true, message: 'Place found', data: found });
};
