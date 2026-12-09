import Category from '../../../models/products/category.js';
import { sendSuccess, sendError } from '../../../utils/responseHandler.js';
import Attribute from '../../../models/products/attribute.js';
import CategoryAttribute from '../../../models/products/categoryAttribute.js';

// Create category
export const createCategory = async (req, res) => {
    try {
        // Check if slug already exists
        const existingCategory = await Category.findOne({ slug: req.body.slug });
        if (existingCategory) {
            return sendError(res, 'Category creation failed', 'A category with this name already exists', 400);
        }

        // Handle thumbnail upload
        if (req.files && req.files.thumb && req.files.thumb[0]) {
            req.body.thumbnail = req.files.thumb[0].location; // S3 URL
        }

        // Handle gallery images upload
        if (req.files && req.files.gallery_images) {
            req.body.image_gallery = req.files.gallery_images.map(file => file.location); // Array of S3 URLs
        }

        const category = await Category.create(req.body);
        return sendSuccess(res, 'Category created successfully', { 
            category,
        });
    } catch (err) {
        // Handle validation errors
        if (err.name === 'ValidationError') {
            const errors = Object.values(err.errors).map(error => error.message);
            return sendError(res, 'Validation failed', errors.join(', '), 400);
        }
        
        // Handle duplicate key error (for slug)
        if (err.code === 11000) {
            return sendError(res, 'Category creation failed', 'A category with this name already exists', 400);
        }

        // Handle other errors
        return sendError(res, 'Failed to create category', err.message, 400);
    }
};


// Whole tree in two queries: every category plus every tag link. Each node carries
// its own tags ({name, type, required}) so the admin can see the taxonomy at a glance.
export const getCategories = async (req, res) => {
    try {
        const [all, links] = await Promise.all([
            Category.find({}).sort({ sort_order: 1, createdAt: 1 }).lean(),
            CategoryAttribute.find({}, { category_id: 1, attribute_id: 1, is_required: 1 })
                .populate('attribute_id', 'name type')
                .lean(),
        ]);

        const tagsByCategory = new Map();
        for (const link of links) {
            if (!link.attribute_id) continue;
            const key = String(link.category_id);
            if (!tagsByCategory.has(key)) tagsByCategory.set(key, []);
            tagsByCategory.get(key).push({
                _id: link.attribute_id._id,
                name: link.attribute_id.name,
                type: link.attribute_id.type,
                required: Boolean(link.is_required),
            });
        }

        const byId = new Map(all.map((c) => [String(c._id), { ...c, children: [] }]));
        const roots = [];
        for (const node of byId.values()) {
            node.tags = tagsByCategory.get(String(node._id)) || [];
            const parent = node.parent ? byId.get(String(node.parent)) : null;
            (parent ? parent.children : roots).push(node);
        }

        // Tags apply to every subcategory: each node also lists what it inherits
        // ({name, type, required, from}), so a leaf never looks untagged.
        const inherit = (node, above) => {
            const own = new Set(node.tags.map((t) => String(t._id)));
            node.inherited_tags = above.filter((t) => !own.has(String(t._id)));
            node.attributeAvailable = node.tags.length || node.inherited_tags.length ? 'yes' : 'no';
            const passDown = [...node.inherited_tags, ...node.tags.map((t) => ({ ...t, from: node.name }))];
            node.children.forEach((child) => inherit(child, passDown));
        };
        roots.forEach((root) => inherit(root, []));

        return sendSuccess(res, 'Master categories with children retrieved successfully', {
            categories: roots,
            total: all.length,
        });
    } catch (err) {
        return sendError(res, 'Failed to retrieve categories', err.message, 400);
    }
};

// Get single category
export const getCategory = async (req, res) => {
    try {
        const category = await Category.findById(req.params.category_id);
        if (!category) {
            return sendError(res, 'Category not found', {}, 404);
        }
        return sendSuccess(res, 'Category retrieved successfully', { category });
    } catch (err) {
        return sendError(res, 'Failed to retrieve category', err.message, 400);
    }
};

// Get all subcategories of a parent category
export const getSubCategories = async (req, res) => {
    try {
        const { parent_id } = req.params;
        const { page = 1, limit = 10, status } = req.query;
        
        // First, get the parent category to verify it exists
        const parentCategory = await Category.findById(parent_id);
        if (!parentCategory) {
            return sendError(res, 'Parent category not found', {}, 404);
        }

        // Build the query for subcategories
        const query = { parent: parent_id };
        if (status) query.status = status;

        // Get immediate subcategories
        const subCategories = await Category.find(query)
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(parseInt(limit));

        // Get total count for pagination
        const total = await Category.countDocuments(query);

        // For each subcategory, get its subcategories recursively
        const categoriesWithSubs = await Promise.all(
            subCategories.map(async (category) => {
                const subSubCategories = await Category.find({ parent: category._id });
                return {
                    ...category.toObject(),
                    subcategories: subSubCategories
                };
            })
        );

        return sendSuccess(res, 'Subcategories retrieved successfully', {
            parent: parentCategory,
            categories: categoriesWithSubs,
            pagination: {
                total,
                page: parseInt(page),
                limit: parseInt(limit),
                pages: Math.ceil(total / limit)
            }
        });
    } catch (err) {
        return sendError(res, 'Failed to retrieve subcategories', err.message, 400);
    }
};

// Update category
export const updateCategory = async (req, res) => {
    console.log(req.body);
    try {
        // Ensure req.body exists
        if (!req.body) {
            return sendError(res, 'Update failed', 'No update data provided', 400);
        }

        // If name is being updated, generate new slug
        if (req.body.name && typeof req.body.name === 'string') {
            // Convert name to slug format (lowercase, replace spaces with hyphens)
            const newSlug = req.body.name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/(^-|-$)/g, '');

            // Check if the generated slug already exists
            const existingCategory = await Category.findOne({ 
                slug: newSlug,
                _id: { $ne: req.params.category_id }
            });

            if (existingCategory) {
                // If slug exists, append a number to make it unique
                let counter = 1;
                let uniqueSlug = newSlug;
                while (await Category.findOne({ 
                    slug: uniqueSlug,
                    _id: { $ne: req.params.category_id }
                })) {
                    uniqueSlug = `${newSlug}-${counter}`;
                    counter++;
                }
                req.body.slug = uniqueSlug;
            } else {
                req.body.slug = newSlug;
            }
        }

        // Handle thumbnail upload
        if (req.files && req.files.thumb && req.files.thumb[0]) {
            req.body.thumbnail = req.files.thumb[0].location; // S3 URL
        }

        // Handle gallery images upload
        if (req.files && req.files.gallery_images) {
            req.body.image_gallery = req.files.gallery_images.map(file => file.location); // Array of S3 URLs
        }

        // Find the category first to ensure it exists
        const existingCategory = await Category.findById(req.params.category_id);
        if (!existingCategory) {
            return sendError(res, 'Category not found', {}, 404);
        }

        // Update the category
        const category = await Category.findByIdAndUpdate(
            req.params.category_id,
            { $set: req.body },
            { 
                new: true, 
                runValidators: true,
                context: 'query'
            }
        );

        return sendSuccess(res, 'Category updated successfully', { category });
    } catch (err) {
        // Handle validation errors
        if (err.name === 'ValidationError') {
            const errors = Object.values(err.errors).map(error => error.message);
            return sendError(res, 'Validation failed', errors.join(', '), 400);
        }
        
        // Handle duplicate key error (for slug)
        if (err.code === 11000) {
            return sendError(res, 'Category update failed', 'A category with this name already exists', 400);
        }

        return sendError(res, 'Failed to update category', err.message, 400);
    }
};

// Delete category
export const deleteCategory = async (req, res) => {
    try {
        const category = await Category.findByIdAndDelete(req.params.category_id);
        
        if (!category) {
            return sendError(res, 'Category not found', {}, 404);
        }
        
        return sendSuccess(res, 'Category deleted successfully');
    } catch (err) {
        return sendError(res, 'Failed to delete category', err.message, 400);
    }
}; 



export const mapAttributes = async (req, res) => {
    try {
        const { category_id } = req.params;
        const { attribute_ids, required_ids } = req.body;

        if (!category_id || !Array.isArray(attribute_ids)) {
            return sendError(res, 'Invalid data', 'Category ID and attribute IDs are required.', 400);
        }

        const category = await Category.findById(category_id);
        if (!category) {
            return sendError(res, 'Category not found', 'The category ID provided does not exist.', 404);
        }

        // Keep the "required" flag (and seed tag) of links that stay, unless the
        // caller sends the full required list.
        const previous = await CategoryAttribute.find({ category_id }).lean();
        const before = new Map(previous.map((m) => [String(m.attribute_id), m]));
        const required = Array.isArray(required_ids) ? new Set(required_ids.map(String)) : null;
        const ids = [...new Set(attribute_ids.map(String))];

        await CategoryAttribute.deleteMany({ category_id });
        if (ids.length > 0) {
            await CategoryAttribute.insertMany(ids.map((attribute_id) => ({
                category_id,
                attribute_id,
                is_required: required ? required.has(attribute_id) : Boolean(before.get(attribute_id)?.is_required),
                seed_tag: before.get(attribute_id)?.seed_tag || null,
            })));
        }

        return sendSuccess(res, 'Attributes mapped successfully');
    } catch (err) {
        return sendError(res, 'Failed to map attributes', err.message, 400);
    }
};


export const getMappedAttributes = async (req, res) => {
    try {
      const { category_id } = req.params;
  
      if (!category_id) {
        return sendError(res, 'Category ID is required', null, 400);
      }
  
      const categoryAttributes = await CategoryAttribute.find({ category_id }).populate('attribute_id').lean();
  
      const attributes = categoryAttributes
        .filter((row) => row.attribute_id)
        .map((row) => ({ ...row.attribute_id, is_required: Boolean(row.is_required) }));
  
      return sendSuccess(res, 'Attributes fetched successfully', attributes);
    } catch (err) {
      return sendError(res, 'Failed to fetch attributes', err.message, 400);
    }
  };