import User from '../../../models/users/user.js';
import SellerBankDetails from '../../../models/users/sellerBankDetails.js';
import SellerBusinessDetails from '../../../models/users/sellerBusinessDetails.js';
import SellerWarehouse from '../../../models/users/sellerWarehouse.js';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';
import mongoose from 'mongoose';
import ProductSellerSku from '../../../models/products/productSellerSku.js';
import Product from '../../../models/products/product.js';
import ServiceableZone from '../../../models/admin/ServiceableZone.js';
import { recordStaffDecision } from '../../../services/catalog/listingReview.js';
import SellerReview from '../../../models/users/sellerReview.js';
import { pageOf } from '../../../utils/page.js';
import { WAITING_STATUSES, decideSeller, reviewAndView, reviewFor, reviewsFor, taxIdsOf } from '../../../services/sellers/sellerReview.js';
import {
  coordsFromBody,
  upsertSellerZone,
  zoneLimits,
  zoneView,
  pinSource,
} from '../../../services/serviceableZoneService.js';
/** The approval check as staff see it (services/sellers/sellerReview.js). */
const staffReview = (r) => (r ? {
  result: r.result,
  by: r.by,
  reasons: (r.reasons || []).map((x) => x.text),
  flags: r.flags || [],
  note: r.note || '',
  checked_at: r.checked_at,
  submitted_at: r.submitted_at,
} : null);

/**
 * Get list of all sellers who are onboarded in User model
 * @route GET /api/admin/sellers
 * @access Admin
 */
export const getAllSellers = async (req, res) => {
  try {
    const { status, sortBy = 'createdAt', sortOrder = 'desc' } = req.query;
    const { page, limit, skip } = pageOf(req.query, { def: 50, max: 500 }); // the shop map asks for 500
    
    // Build query based on filters
    const query = { deleted_at: null };
    
    // status: an account status, "waiting" (not approved yet), or what a waiting
    // seller waits for: "staff" (you have to look) / "details" (the seller has to add something)
    if (['staff', 'details'].includes(status)) {
      const rows = await SellerReview.find({ result: status }, { seller_id: 1 }).lean();
      query.status = { $in: WAITING_STATUSES };
      query._id = { $in: rows.map((r) => r.seller_id) };
    } else if (['waiting', 'in-review', 'pending'].includes(status)) {
      query.status = { $in: WAITING_STATUSES };
    } else if (status) {
      query.status = String(status);
    }
    
    // Get total count for pagination
    const totalCount = await User.countDocuments(query);
    
    // Get sellers with pagination and sorting
    const sellers = await User.find(query)
      .sort({ [sortBy]: sortOrder === 'asc' ? 1 : -1 })
      .skip(skip)
      .limit(limit)
      .select('name email phone status profile_complete createdAt updatedAt');

    // Get business details for all sellers
    const sellerIds = sellers.map(seller => seller._id);
    const [businessDetails, zones, reviews] = await Promise.all([
      SellerBusinessDetails.find({
        seller_id: { $in: sellerIds }
      }).select('seller_id business_name business_address pincode location'),
      ServiceableZone.find({ seller_id: { $in: sellerIds } }).lean(),
      reviewsFor(sellerIds),
    ]);
    const zoneBySeller = new Map(zones.map((z) => [String(z.seller_id), zoneView(z)]));

    // Create a map of business details by seller ID for easy lookup
    const businessDetailsMap = businessDetails.reduce((map, detail) => {
      map[detail.seller_id.toString()] = detail;
      return map;
    }, {});

    // Combine seller data with their business details
    const sellersWithAddress = sellers.map(seller => {
      const sellerObj = seller.toObject();
      const businessDetail = businessDetailsMap[seller._id.toString()] || {};
      
      return {
        ...sellerObj,
        business_name: businessDetail.business_name || null,
        review: staffReview(reviews.get(seller._id.toString())),
        business_address: businessDetail.business_address || null,
        pincode: businessDetail.pincode || null,
        location: businessDetail.location || null,
        delivery_area: zoneBySeller.get(seller._id.toString()) || null
      };
    });
    
    // Prepare pagination info
    const pagination = {
      total: totalCount,
      page,
      limit,
      totalPages: Math.ceil(totalCount / limit)
    };
    
    // Waiting sellers by what they wait for, for the tabs.
    const waiting = await User.find({ deleted_at: null, status: { $in: WAITING_STATUSES } }, { _id: 1 }).lean();
    const groups = await SellerReview.aggregate([
      { $match: { seller_id: { $in: waiting.map((u) => u._id) } } },
      { $group: { _id: '$result', n: { $sum: 1 } } },
    ]);
    const counts = { waiting: waiting.length, staff: 0, details: 0 };
    for (const g of groups) if (g._id in counts) counts[g._id] = g.n;

    return sendSuccess(res, 'Sellers retrieved successfully', { sellers: sellersWithAddress, pagination, counts });
  } catch (error) {
    return sendError(res, error.message, {}, 500);
  }
};

/**
 * Get detailed information about a specific seller
 * @route GET /api/admin/sellers/:id
 * @access Admin
 */
export const getSellerDetails = async (req, res) => {
  try {
    const { id } = req.params;
    
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendError(res, 'Invalid seller ID', {}, 400);
    }
    
    // Get basic seller information
    const seller = await User.findOne({ 
      _id: id, 
      deleted_at: null 
    }).select('-password');
    
    if (!seller) {
      return sendError(res, 'Seller not found', {}, 404);
    }
    
    // Get seller's business details
    const businessDetails = await SellerBusinessDetails.findOne({ 
      seller_id: id 
    });
    
    // Get seller's bank details
    const bankDetails = await SellerBankDetails.find({ 
      seller_id: id,
      deleted_at: null
    });
    
    // Get seller's warehouses
    const warehouses = await SellerWarehouse.find({ 
      seller_id: id,
      deleted_at: null 
    });

    const zone = await ServiceableZone.findOne({ seller_id: id }).lean();
    // Opening a waiting seller checks them again, so staff never act on an old answer.
    if (WAITING_STATUSES.includes(seller.status)) await reviewAndView(id);
    const fresh = await User.findById(id).select('-password');
    const ids = taxIdsOf(businessDetails);

    return sendSuccess(res, 'Seller details retrieved successfully', {
      seller: fresh || seller,
      review: staffReview(await reviewFor(id)),
      taxIds: { pan: ids.pan || null, gstin: ids.gstin || null, gst_enrolment: ids.enrolment || null },
      businessDetails,
      bankDetails,
      warehouses,
      deliveryArea: zoneView(zone)
    });
  } catch (error) {
    return sendError(res, error.message, {}, 500);
  }
};

/**
 * Staff decisions on a seller account. The seller sees the note; the automatic
 * check never overrides them (services/sellers/sellerReview.js).
 * @route POST /v1/admin/seller/:id/approve | ask | reject | suspend  { note }
 * @access Admin
 */
const decision = (action, message) => async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return sendError(res, 'Invalid seller ID', {}, 400);
    const note = typeof req.body?.note === 'string' ? req.body.note : (typeof req.body?.reason === 'string' ? req.body.reason : '');
    const review = await decideSeller(id, action, { note, staffId: req.admin?._id });
    return sendSuccess(res, message, { review: staffReview(review) });
  } catch (error) {
    return sendError(res, error.message, {}, error.status || 500);
  }
};

export const approveSeller = decision('approve', 'Seller approved');
export const askSeller = decision('ask', 'The seller sees what you need. You get them back here once they change it.');
export const rejectSeller = decision('reject', 'Seller rejected');
export const suspendSeller = decision('suspend', 'Seller suspended');


/**
 *  Update product status
 * @route POST /api/admin/sellers/:id/products/status
 * @access Admin
 */
export const updateProductStatus = async (req, res) => {
  try {
    const { id, productId } = req.params;
    const { status } = req.body;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendError(res, 'Invalid seller ID', {}, 400);
    }
    
    const allowed = Product.schema.path('status').enumValues;
    if (!allowed.includes(status)) {
      return sendError(res, `status must be one of: ${allowed.join(', ')}`, {}, 400);
    }

    const product = await Product.findOne({product_id:productId});
    if (!product) {
      return sendError(res, 'Product not found', {}, 404);
    }

    product.status = status;
    await product.save();
    // The automatic review keeps to this decision (a rejection stands until the seller changes the listing).
    const note = typeof req.body.reason === 'string' ? req.body.reason : (typeof req.body.note === 'string' ? req.body.note : '');
    await recordStaffDecision(product.product_id, status, { note, staffId: req.admin?._id })
      .catch((err) => console.warn(`[listing-review] staff decision not recorded for ${productId}: ${err.message}`));
    return sendSuccess(res, 'Product status updated successfully', {  });
  } catch (error) {
    console.error('Error updating product status:', error);
    return sendError(res, 'Failed to update product status', {}, 500);
  }
};


/**
 * Get seller products, the newest first, 25 a page
 * @route GET /api/admin/sellers/:id/products?page=&limit=
 * @access Admin
 */
export const getSellerProducts = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendError(res, 'Invalid seller ID', {}, 400);
    }

    const { page, limit, skip } = pageOf(req.query);
    const theirs = { seller_id: id, deleted_at: null };
    const total = await ProductSellerSku.countDocuments(theirs);
    const products = await ProductSellerSku.find(theirs)
    .sort({ createdAt: -1, _id: -1 })
    .skip(skip)
    .limit(limit)
    .populate({
      path: 'product',
      match: { deleted_at: null },
      populate: [
        { path: 'images' },
        { path: 'descriptions' },
        { path: 'category_id', select: 'name slug' }
      ]
    });

    return sendSuccess(res, 'Seller products retrieved successfully', { products, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  } catch (error) {
    console.error('Error fetching seller products:', error);
    return sendError(res, error.message, {}, 500);
  }
};

/**
 * Index seller onboarding system and get user flow information
 * @route GET /api/admin/sellers/onboarding/index
 * @access Admin
 */
export const indexSellerOnboarding = async (req, res) => {
  try {
    // Get count of sellers at each stage of onboarding
    const onboardingStats = await User.aggregate([
      { $match: { deleted_at: null } },
      { 
        $group: {
          _id: { 
            status: "$status", 
            profile_complete: "$profile_complete" 
          },
          count: { $sum: 1 }
        }
      },
      {
        $project: {
          _id: 0,
          status: "$_id.status",
          profile_complete: "$_id.profile_complete",
          count: 1
        }
      }
    ]);
    
    // Get total seller count by status
    const statusCounts = await User.aggregate([
      { $match: { deleted_at: null } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
      { $project: { _id: 0, status: "$_id", count: 1 } }
    ]);
    
    // Get sellers who registered in the last 30 days
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    
    const recentRegistrations = await User.aggregate([
      { 
        $match: { 
          createdAt: { $gte: thirtyDaysAgo },
          deleted_at: null
        } 
      },
      { 
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
          count: { $sum: 1 }
        }
      },
      { $sort: { _id: 1 } },
      { $project: { _id: 0, date: "$_id", count: 1 } }
    ]);
    
    // Define onboarding flow steps for documentation
    const onboardingFlow = [
      {
        step: 1,
        name: "Registration",
        description: "Seller provides basic details like name, email, phone and password",
        status: "pending",
        profile_complete: false
      },
      {
        step: 2,
        name: "Business Details",
        description: "Seller completes business information and uploads required documents",
        status: "in-review",
        profile_complete: false
      },
      {
        step: 3,
        name: "Bank Details",
        description: "Seller adds bank account information for payments",
        status: "in-review",
        profile_complete: false
      },
      {
        step: 4,
        name: "Warehouse Setup",
        description: "Seller adds warehouse and shipping information",
        status: "in-review", 
        profile_complete: false
      },
      {
        step: 5,
        name: "Verification",
        description: "Checked automatically; staff look only when something is unclear",
        status: "pending",
        profile_complete: true
      },
      {
        step: 6,
        name: "Activated",
        description: "Seller is approved and account is active",
        status: "active",
        profile_complete: true
      }
    ];
    
    return sendSuccess(res, 'Seller onboarding index retrieved successfully', {
      onboardingStats,
      statusCounts,
      recentRegistrations,
      onboardingFlow
    });
  } catch (error) {
    return sendError(res, error.message, {}, 500);
  }
};

// ─────────────────────────────── same-day delivery area

/**
 * GET /v1/admin/sellers/:id/zone
 * The seller's delivery circle (null if none yet), store location and limits.
 */
export const getSellerZone = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return sendError(res, 'Invalid seller ID', {}, 400);

    const [seller, business, zone] = await Promise.all([
      User.findOne({ _id: id, deleted_at: null }).select('name email phone status').lean(),
      SellerBusinessDetails.findOne({ seller_id: id }).select('business_name business_address pincode location').lean(),
      ServiceableZone.findOne({ seller_id: id }).lean(),
    ]);
    if (!seller) return sendError(res, 'Seller not found', {}, 404);

    return sendSuccess(res, 'Delivery area retrieved', {
      seller,
      store: business ? {
        business_name: business.business_name,
        business_address: business.business_address,
        pincode: business.pincode,
        latitude: business.location?.coordinates?.[1] ?? null,
        longitude: business.location?.coordinates?.[0] ?? null,
        exact: business.location_source === 'exact',
      } : null,
      delivery_area: zoneView(zone),
      limits: zoneLimits(),
    });
  } catch (error) {
    return sendError(res, error.message, {}, 500);
  }
};

/**
 * PUT /v1/admin/sellers/:id/zone   { latitude, longitude, radius_km, is_active, status }
 * Creates the delivery area if missing. Moving the centre also moves the store location.
 */
export const updateSellerZone = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return sendError(res, 'Invalid seller ID', {}, 400);

    const coords = coordsFromBody(req.body);
    if (coords === false) return sendError(res, 'Invalid location (latitude / longitude)', {}, 400);
    if (req.body.is_active != null && typeof req.body.is_active !== 'boolean') {
      return sendError(res, 'is_active must be true or false', {}, 400);
    }

    const result = await upsertSellerZone(id, {
      coordinates: coords || undefined,
      radiusKm: req.body.radius_km,
      isActive: req.body.is_active,
      status: req.body.status,
    });
    if (!result.ok) return sendError(res, result.error, {}, 400);

    if (coords) {
      const business = await SellerBusinessDetails.findOne({ seller_id: id }, { location: 1, location_source: 1 }).lean();
      await SellerBusinessDetails.updateOne({ seller_id: id }, { $set: { location: { type: 'Point', coordinates: coords }, location_source: pinSource(coords, req.body, business) } });
    }

    return sendSuccess(res, 'Delivery area updated', { delivery_area: zoneView(result.zone), limits: zoneLimits() });
  } catch (error) {
    return sendError(res, error.message, {}, 500);
  }
};
