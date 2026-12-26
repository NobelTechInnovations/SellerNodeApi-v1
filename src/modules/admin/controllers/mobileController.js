// src/controllers/mobile/basicApiController.js

import { sendSuccess, sendError } from '../../../utils/responseHandler.js';
import ServiceableZone from '../../../models/admin/ServiceableZone.js';
import { ZONE_RADIUS_KM } from '../../../services/serviceableZoneService.js';
import SellerCategory from '../../../models/products/sellerCategory.js';
import Category from '../../../models/products/category.js';
import User from '../../../models/users/user.js';


import mongoose from 'mongoose';

export const getServiceableZone = async (req, res) => {
  try {
    const { long, lat } = req.query;

    if (!long || !lat) {
      return sendError(res, 'Longitude and latitude are required');
    }

    const longitude = parseFloat(long);
    const latitude = parseFloat(lat);
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) {
      return sendError(res, 'Longitude and latitude must be numbers', {}, 400);
    }

    // Each seller delivers within its own radius (20-50 km), and only while
    // its area is switched on and the seller is in good standing.
    const serviceableZones = await ServiceableZone.aggregate([
      {
        $geoNear: {
          near: {
            type: "Point",
            coordinates: [longitude, latitude]
          },
          distanceField: "distance", // Will contain distance in meters
          spherical: true,
          maxDistance: ZONE_RADIUS_KM.MAX * 1000,
          query: { is_active: true, status: 'active' }
        }
      },
      { $match: { $expr: { $lte: ['$distance', '$radius'] } } },
      {
        $sort: { distance: 1 } // Optional: sort by nearest first
      }
    ]);

    if (!serviceableZones || serviceableZones.length === 0) {
      return sendSuccess(res, 'No serviceable zone found', []);
    }

    // groupby categoryidd

  

    const sellerIds = serviceableZones.map(zone => zone.seller_id);
    const sellerCategories = await SellerCategory.find({ seller_id: { $in: sellerIds } });
    const categoryIds = [...new Set(sellerCategories.map(sc => sc.category_id.toString()))];
    const categories = await Category.find({ _id: { $in: categoryIds } });
    const parents = new Map((await Category.find({ _id: { $in: categories.map((c) => c.parent).filter(Boolean) } }, { name: 1 })).map((p) => [String(p._id), p]));
    const categoryMap = {};
    for (let cat of categories) {
      const parent = parents.get(String(cat.parent)) || null;
      categoryMap[cat._id] = {
        categoryName: cat.name,
        parentCategoryName: parent ? parent.name : null,
        parentCategoryId: parent ? parent._id : null
      };
    }
    const sellerCategoryDetails = sellerCategories.map(sc => {
      const catInfo = categoryMap[sc.category_id.toString()];
      return {
        seller_id: sc.seller_id,
        admin_category_id: sc.category_id,
        category: catInfo?.categoryName,
        parentCategory: catInfo?.parentCategoryName,
        admin_parentCategoryId: catInfo?.parentCategoryId
      };
    });

    return sendSuccess(res, 'Serviceable zones fetched successfully', sellerCategoryDetails);

  } catch (error) {
    console.error(error);
    return sendError(res, error.message || 'Something went wrong');
  }
};



// send all category with there child category to mobile app
export const sendAllCategoryToMobileApp = async (req, res) => {
  try {
    const categories = await Category.find();
    const byId = new Map(categories.map((c) => [String(c._id), c]));
    const categoryMap = {};
    for (let cat of categories) {
      const parent = byId.get(String(cat.parent)) || null;
      categoryMap[cat._id] = {
        categoryName: cat.name,
        categoryId: cat._id,
        categoryImage: cat.image_gallery,
        parentCategoryName: parent ? parent.name : null,
        parentCategoryId: parent ? parent._id : null
      };
    }
    return sendSuccess(res, 'Category sent to mobile app successfully', categoryMap);
  } catch (error) {
    console.error(error);
    return sendError(res, error.message || 'Something went wrong');
  }
};
