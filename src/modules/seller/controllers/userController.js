import User from '../../../models/users/user.js';
import { createOtpLogin } from '@oykloom/events/fast';
import SellerWarehouses from '../../../models/users/sellerWarehouse.js';
import SellerBankDetails from '../../../models/users/sellerBankDetails.js';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';
import SellerBusinessDetails from '../../../models/users/sellerBusinessDetails.js';
import { coordsFromBody, upsertSellerZone } from '../../../services/serviceableZoneService.js';
import { reviewAndView } from '../../../services/sellers/sellerReview.js';
import { accountProblem, cleanId, gstinProblem, ifscProblem, panProblem, pincodeProblem } from '../../../services/sellers/indiaIds.js';
import { locateAddress } from '../../../services/sellers/places.js';

// Login OTPs live in Redis (memory fallback), not in MongoDB; sent on WhatsApp when configured.
const otpLogin = createOtpLogin({ prefix: 'seller', digits: 4 });

const JWT_SECRET = process.env.JWT_SECRET;

// REGISTER: the signed-in seller's name, email and password (sign-up step 1).
// The account itself was made when the phone's OTP was verified.
export const register = async (req, res) => {
  try {
    const { name, password } = req.body;
    const email = String(req.body.email || '').trim().toLowerCase();
    if (await User.exists({ _id: { $ne: req.user._id }, email, deleted_at: null })) {
      return sendError(res, 'Another seller account already uses this email address. Use a different one.', {}, 409);
    }
    const user = req.user;
    user.name = String(name).trim();
    user.email = email;
    user.password = password; // hashed by the model before it is saved
    await user.save();
    const review = await reviewAndView(user._id);

    return sendSuccess(res, 'Details saved', {
      name: user.name,
      email: user.email,
      phone: user.phone,
      status: review.state === 'approved' ? 'active' : user.status,
      profile_complete: user.profile_complete,
      review,
    }, 201);
  } catch (error) {
    return sendError(res, error.message, {}, 400);
  }
};

// LOGIN
export const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    const user = await User.findOne({ email, deleted_at: null }).select('+password');
    if (!user) {
      return sendError(res,'Invalid credentials',{},401);
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return sendError(res,'Invalid credentials',{},401);
    }

    const token = jwt.sign({ id: user._id }, JWT_SECRET, { expiresIn: '1d' });
    
    return sendSuccess(res,'Login successful !',{
        token : token,
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        status: user.status,
        profile_complete: user.profile_complete,
        created_at: user.createdAt,
        updated_at: user.updatedAt,
    },201);
  } catch (error) {
    return sendError(res,error.message,{},401);
  }
};

// OTP genrate
export const otpGenrate = async (req, res) => {
  try {
    const r = await otpLogin.request(req.body?.phone);
    return sendSuccess(res, r.channel === 'whatsapp' ? 'OTP sent on WhatsApp' : 'OTP created', {
      ...(r.code ? { otp: r.code } : {}),
      channel: r.channel,
      expires_in: r.expiresIn,
      created_at: new Date(),
    });
  } catch (error) {
    return sendError(res, error.statusCode === 400 ? error.message : 'Could not create an OTP. Try again.', {}, error.statusCode || 503);
  }
};

// OTP verify
export const verifyOtp = async (req, res) => {
  try {
    const { phone, otp } = req.body;
    const check = await otpLogin.verify(phone, otp);
    if (!check.ok) return sendError(res, check.message, {}, check.status);

    //Check user
    let  user = await User.findOne({ phone, deleted_at: null });
    // 3a. If user doesn't exist, create new user and return isNewUser = true
    if (!user) {
      user = new User({ phone });
      await user.save();

      const token = jwt.sign({ id: user._id }, JWT_SECRET, { expiresIn: '30d' });

      return sendSuccess(res, 'OTP verified, new user created', {
        token,
        isNewUser: true
      },201);
    }

    const token = jwt.sign({ id: user._id }, JWT_SECRET, { expiresIn: '1d' });
    
    // 4. Respond
    return sendSuccess(res, 'OTP verified successfully !', {

      "user" : {
        "id" : user._id,
        "phone" : user.phone,
        "name" : user.name ? user.name : user.phone,
      },
      "isNewUser" : false,
      "token" : token,
      
    },201);
    
  } catch (error) {
    return sendError(res,'Server error during OTP verification',error.message,400);
  }
};

//Seller Warehouse Details
export const sellerWarehouse = async (req, res) => {
  try {
    req.body.seller_id = req.user._id;
    const warehouse = await SellerWarehouses.create(req.body);
    return sendSuccess(res, 'Seller warehouse details saved successfully!', {
      warehouse,
    });
  } catch (err) {
    return sendError(res, 'Failed to save seller warehouse details', err.message, 400);
  }
};

// Bank account (sign-up step 3). Sent again with the same number, it corrects
// the saved account instead of adding a second one.
export const sellerBankDetails = async (req, res) => {
  try {
      const sellerId = req.user._id;
      const account = String(req.body.account_number ?? '').replace(/\s+/g, '');
      const ifsc = cleanId(req.body.ifsc_code);
      const holder = String(req.body.account_holder_name ?? '').trim();
      const problem = (holder.length < 2 ? 'Add the account holder’s name.' : null) || accountProblem(account) || ifscProblem(ifsc);
      if (problem) return sendError(res, problem, {}, 400);

      const first = !(await SellerBankDetails.exists({ seller_id: sellerId, deleted_at: null, account_number: { $ne: account } }));
      const bankDetails = await SellerBankDetails.findOneAndUpdate(
          { seller_id: sellerId, account_number: account, deleted_at: null },
          {
              $set: { account_holder_name: holder, ifsc_code: ifsc, bank_name: String(req.body.bank_name ?? '').trim().slice(0, 80), ...(first ? { is_primary: true } : {}) },
          },
          { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
      );

      // The same-day delivery area around the store. The seller picks the
      // radius (bounded to the platform's 20-50 km; older clients that don't
      // send one get 20 km). No zone is written without a real store location.
      const zoneResult = await upsertSellerZone(sellerId, { radiusKm: req.body.radius_km });
      const review = await reviewAndView(sellerId);
      return sendSuccess(res, zoneResult.ok ? 'Bank details and delivery area saved' : `Bank details saved, but the delivery area was not set: ${zoneResult.error}`, {
          bankDetails,
          ...(zoneResult.ok ? { serviceableZone: zoneResult.zone } : {}),
          review,
      });
  } catch (err) {
      return sendError(res, 'Failed to add bank details', err.message, 400);
  }
};

// Shop name, address, location and PAN or GSTIN (sign-up step 2). Only these
// fields come from the seller; sent again, they replace what was saved.
export const businessDetails = async (req, res) => {
  try {
      const sellerId = req.user._id;
      const text = (v, max) => String(v ?? '').replace(/[ \t]+/g, ' ').trim().slice(0, max);
      const name = text(req.body.business_name, 120);
      const address = text(req.body.business_address, 400);
      const pincode = text(req.body.pincode, 6);
      const docs = req.body.documents && typeof req.body.documents === 'object' ? req.body.documents : {};
      const gstin = cleanId(docs.tax_id || docs.gstin);
      const pan = cleanId(docs.pan);
      const problem = (name.length < 2 ? 'Add your shop or business name.' : null)
          || (address.length < 5 ? 'Add your shop or warehouse address.' : null)
          || pincodeProblem(pincode)
          || (gstin ? gstinProblem(gstin) : panProblem(pan));
      if (problem) return sendError(res, problem, {}, 400);

      // The shop's point: what the seller gave, else looked up from the address.
      let coordinates = coordsFromBody(req.body) || null;
      let source = coordinates ? 'seller' : null;
      if (!coordinates) {
          const found = await locateAddress({ address, pincode });
          if (found) { coordinates = [found.longitude, found.latitude]; source = found.source; }
      }

      const businessDetails = await SellerBusinessDetails.findOneAndUpdate(
          { seller_id: sellerId },
          {
              $set: {
                  business_name: name,
                  business_address: address,
                  pincode,
                  currency: 'INR',
                  language: 'en',
                  ...(gstin ? { 'documents.tax_id': gstin } : {}),
                  ...(pan ? { 'documents.pan': pan } : {}),
                  ...(coordinates ? { location: { type: 'Point', coordinates }, location_source: source } : {}),
              },
              ...(gstin && !pan ? { $unset: { 'documents.pan': 1 } } : {}),
              ...(pan && !gstin ? { $unset: { 'documents.tax_id': 1 } } : {}),
          },
          { new: true, upsert: true, setDefaultsOnInsert: true },
      );
      const review = await reviewAndView(sellerId);
      return sendSuccess(res, 'Business details saved', { businessDetails, review });
  } catch (err) {
      return sendError(res, 'Failed to save the business details', err.message, 400);
  }
};
