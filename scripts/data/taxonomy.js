/**
 * Oykloom category tree and the tags (attributes) each category asks sellers for.
 * Used by scripts/seedTaxonomy.js. Tags are inherited down the tree, and the buyer
 * site turns them into filters. "Name*" = required for products in that category.
 */

const SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', 'Free Size'];
const KID_SIZES = ['0–6 M', '6–12 M', '1–2 Y', '2–3 Y', '3–4 Y', '4–5 Y', '5–6 Y', '6–8 Y', '8–10 Y', '10–12 Y', '12–14 Y'];

export const ATTRIBUTES = {
  // everyday goods
  'Pack Size': { type: 'variant', options: ['50 g', '100 g', '200 g', '250 g', '500 g', '1 kg', '2 kg', '5 kg', '10 kg', '25 kg', '100 ml', '200 ml', '250 ml', '500 ml', '1 L', '2 L', '5 L', '1 pc', '2 pcs', '4 pcs', '6 pcs', '10 pcs', '12 pcs', '30 pcs', 'Pack of 2', 'Pack of 3', 'Pack of 4', 'Pack of 6', 'Pack of 12', 'Combo'] },
  'Veg / Non-Veg': { type: 'meta', options: ['Veg', 'Non-Veg', 'Egg', 'Vegan'] },
  'Organic': { type: 'meta', options: ['Organic', 'Natural', 'Regular'] },
  'Shelf Life': { type: 'meta', options: ['Same day', '1–3 days', 'Up to 1 week', 'Up to 1 month', '1–6 months', '6–12 months', 'Over 1 year'] },
  'Storage Type': { type: 'meta', options: ['Room temperature', 'Refrigerated', 'Frozen'] },
  'Flavour': { type: 'meta', options: ['Plain', 'Classic', 'Masala', 'Salted', 'Spicy', 'Sweet', 'Tangy', 'Chocolate', 'Vanilla', 'Strawberry', 'Mango', 'Elaichi', 'Kesar', 'Rose', 'Mint', 'Lemon', 'Mixed Fruit', 'Pudina', 'Cheese', 'Peri Peri', 'Coffee', 'Butterscotch', 'Caramel', 'Orange', 'Unflavoured'] },
  'Dietary Preference': { type: 'meta', options: ['Sugar-free', 'Gluten-free', 'High Protein', 'Low Fat', 'Keto', 'Jain', 'No Onion No Garlic'] },
  'Cut Type': { type: 'meta', options: ['Curry Cut', 'Boneless', 'Whole', 'Mince', 'Fillet', 'Steak'] },
  // fashion
  'Color': { type: 'variant', options: ['Black', 'White', 'Grey', 'Silver', 'Gold', 'Blue', 'Navy', 'Red', 'Maroon', 'Pink', 'Purple', 'Green', 'Olive', 'Yellow', 'Orange', 'Brown', 'Beige', 'Multicolor', 'Rose Gold', 'Cream', 'Teal', 'Transparent'] },
  'Clothing Size': { type: 'variant', options: SIZES },
  'Kids Size': { type: 'variant', options: KID_SIZES },
  'Shoe Size': { type: 'variant', options: ['UK 3', 'UK 4', 'UK 5', 'UK 6', 'UK 7', 'UK 8', 'UK 9', 'UK 10', 'UK 11', 'UK 12'] },
  'Waist Size': { type: 'variant', options: ['26', '28', '30', '32', '34', '36', '38', '40', '42', '44'] },
  'Fabric': { type: 'meta', options: ['Cotton', 'Polyester', 'Linen', 'Silk', 'Rayon', 'Denim', 'Wool', 'Georgette', 'Chiffon', 'Crepe', 'Khadi', 'Blended'] },
  'Fit': { type: 'meta', options: ['Slim', 'Regular', 'Relaxed', 'Oversized', 'Skinny'] },
  'Sleeve Length': { type: 'meta', options: ['Sleeveless', 'Short Sleeve', '3/4 Sleeve', 'Full Sleeve'] },
  'Neck Type': { type: 'meta', options: ['Round Neck', 'V-Neck', 'Collar', 'Polo', 'Mandarin', 'Hooded', 'Boat Neck', 'Square Neck', 'Sweetheart Neck', 'Keyhole Neck'] },
  'Pattern': { type: 'meta', options: ['Solid', 'Striped', 'Checked', 'Printed', 'Embroidered', 'Self Design'] },
  'Occasion': { type: 'meta', options: ['Casual', 'Formal', 'Party', 'Festive', 'Wedding', 'Sports', 'Daily Wear', 'Birthday', 'Anniversary', 'Gifting', 'Pooja'] },
  'Ideal For': { type: 'meta', options: ['Men', 'Women', 'Boys', 'Girls', 'Unisex', 'Kids'] },
  'Closure': { type: 'meta', options: ['Lace-up', 'Slip-on', 'Velcro', 'Buckle', 'Zip'] },
  'Metal': { type: 'meta', options: ['Gold', 'Silver', 'Platinum', 'Brass', 'Copper', 'Imitation', 'Oxidised'] },
  'Purity': { type: 'meta', options: ['14K', '18K', '22K', '24K', '925 Silver'] },
  'Stone': { type: 'meta', options: ['Diamond', 'Kundan', 'Pearl', 'American Diamond', 'Cubic Zirconia', 'No Stone'] },
  'Watch Display': { type: 'meta', options: ['Analog', 'Digital', 'Analog-Digital', 'Smart'] },
  'Strap Material': { type: 'meta', options: ['Leather', 'Metal', 'Silicone', 'Fabric', 'Ceramic'] },
  'Dial Shape': { type: 'meta', options: ['Round', 'Square', 'Rectangle', 'Oval'] },
  'Lens Type': { type: 'meta', options: ['Polarized', 'UV Protection', 'Blue Light Filter', 'Prescription Ready'] },
  'Frame Shape': { type: 'meta', options: ['Aviator', 'Wayfarer', 'Round', 'Rectangle', 'Cat-eye', 'Square'] },
  // home
  'Material': { type: 'meta', options: ['Plastic', 'Stainless Steel', 'Aluminium', 'Iron', 'Copper', 'Brass', 'Glass', 'Ceramic', 'Wood', 'Engineered Wood', 'Bamboo', 'Silicone', 'Leather', 'Synthetic', 'Cotton', 'Rubber', 'Metal', 'Cast Iron', 'Melamine', 'Borosilicate Glass', 'Nylon', 'Polyester', 'PU', 'Canvas', 'Jute', 'Fabric', 'Terracotta', 'Marble', 'Foam', 'Polycarbonate'] },
  'Capacity': { type: 'variant', options: ['30 ml', '50 ml', '100 ml', '150 ml', '250 ml', '500 ml', '750 ml', '1 L', '1.5 L', '2 L', '3 L', '5 L', '10 L', '20 L', 'Above 20 L'] },
  'Number of Pieces': { type: 'meta', options: ['1', '2', '3', '4', '5', '6', 'Set of 8', 'Set of 12', 'Set of 24+'] },
  'Bed Size': { type: 'variant', options: ['Single', 'Double', 'Queen', 'King'] },
  'Thread Count': { type: 'meta', options: ['Below 200', '200–300', '300–500', '500+'] },
  'Assembly': { type: 'meta', options: ['Ready to Use', 'DIY', 'Carpenter Assembly'] },
  'Seating Capacity': { type: 'meta', options: ['1', '2', '3', '4', '5', '6+'] },
  // electronics
  'Warranty': { type: 'meta', options: ['No Warranty', '6 Months', '1 Year', '2 Years', '3 Years', '5 Years'] },
  'Power': { type: 'meta', options: ['Below 500 W', '500–1000 W', '1000–1500 W', '1500–2000 W', 'Above 2000 W'] },
  'Energy Rating': { type: 'meta', options: ['1 Star', '2 Star', '3 Star', '4 Star', '5 Star'] },
  'RAM': { type: 'variant', options: ['2 GB', '3 GB', '4 GB', '6 GB', '8 GB', '12 GB', '16 GB', '32 GB', '64 GB'] },
  'Storage': { type: 'variant', options: ['32 GB', '64 GB', '128 GB', '256 GB', '512 GB', '1 TB', '2 TB', '4 TB'] },
  'Screen Size': { type: 'meta', options: ['Below 6 inch', '6–6.5 inch', '6.5 inch & above', '8–10 inch', '11–13 inch', '14 inch', '15–16 inch', '17 inch & above', '24 inch', '27 inch', '32 inch', '40–43 inch', '50 inch', '55 inch', '65 inch & above'] },
  'Processor': { type: 'meta', options: ['Snapdragon', 'MediaTek Dimensity', 'MediaTek Helio', 'Exynos', 'Apple A-series', 'Google Tensor', 'Intel Core i3', 'Intel Core i5', 'Intel Core i7', 'Intel Core i9', 'Intel Core Ultra', 'AMD Ryzen 3', 'AMD Ryzen 5', 'AMD Ryzen 7', 'AMD Ryzen 9', 'Apple M-series', 'Intel Celeron'] },
  'Operating System': { type: 'meta', options: ['Android', 'iOS', 'iPadOS', 'Windows', 'macOS', 'Chrome OS', 'Linux', 'Google TV', 'WebOS', 'Tizen'] },
  'Network': { type: 'meta', options: ['2G', '4G', '5G'] },
  'Battery Capacity': { type: 'meta', options: ['Below 3000 mAh', '3000–4000 mAh', '4000–5000 mAh', '5000–6000 mAh', '6000 mAh & above'] },
  'Connectivity': { type: 'meta', options: ['Bluetooth', 'Wired', 'Wi-Fi', 'USB-C', 'Lightning', '3.5 mm Jack'] },
  'Headphone Type': { type: 'meta', options: ['In-ear', 'On-ear', 'Over-ear', 'Neckband', 'True Wireless'] },
  'Resolution': { type: 'meta', options: ['HD Ready', 'Full HD', 'QHD / 2K', '4K Ultra HD', '8K'] },
  'Display Type': { type: 'meta', options: ['LED', 'QLED', 'OLED', 'AMOLED', 'IPS LCD', 'LCD'] },
  'Compatible Brand': { type: 'meta', options: ['Apple', 'Samsung', 'OnePlus', 'Xiaomi', 'Vivo', 'Oppo', 'Realme', 'Motorola', 'Google', 'Nothing', 'Universal'] },
  // beauty & health
  'Skin Type': { type: 'meta', options: ['All Skin Types', 'Dry', 'Oily', 'Normal', 'Combination', 'Sensitive'] },
  'Hair Type': { type: 'meta', options: ['All Hair Types', 'Dry', 'Oily', 'Normal', 'Curly', 'Straight', 'Frizzy', 'Damaged'] },
  'Concern': { type: 'meta', options: ['Acne', 'Anti-ageing', 'Brightening', 'Hydration', 'Dandruff', 'Hair Fall', 'Sun Protection', 'Pigmentation', 'Dark Circles', 'Dullness', 'Oil Control', 'Frizz', 'Split Ends', 'Grey Coverage', 'Sensitivity', 'Cavity Protection', 'Whitening', 'Fresh Breath'] },
  'Finish': { type: 'meta', options: ['Matte', 'Glossy', 'Satin', 'Dewy', 'Natural', 'Shimmer', 'Metallic', 'Semi-gloss'] },
  'SPF': { type: 'meta', options: ['SPF 15', 'SPF 30', 'SPF 50', 'SPF 50+'] },
  'Fragrance': { type: 'meta', options: ['Floral', 'Woody', 'Citrus', 'Fresh', 'Musky', 'Oriental', 'Fragrance-free'] },
  'Form': { type: 'meta', options: ['Tablet', 'Capsule', 'Powder', 'Syrup', 'Gummies', 'Oil', 'Gel', 'Cream', 'Liquid', 'Lotion', 'Spray', 'Foam', 'Bar', 'Stick', 'Roll-on', 'Balm', 'Paste', 'Drops', 'Granules', 'Block', 'Pods', 'Sheets', 'Wipes'] },
  // kids, books, sports, auto, pets
  'Age Group': { type: 'meta', options: ['0–12 Months', '1–3 Years', '3–5 Years', '5–8 Years', '8–12 Years', '12+ Years', 'Adults'] },
  'Diaper Size': { type: 'variant', options: ['Newborn', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'] },
  'Language': { type: 'meta', options: ['English', 'Hindi', 'Marathi', 'Tamil', 'Telugu', 'Bengali', 'Gujarati', 'Kannada', 'Malayalam', 'Punjabi', 'Urdu', 'Sanskrit'] },
  'Binding': { type: 'meta', options: ['Paperback', 'Hardcover', 'Board Book', 'Spiral'] },
  'Genre': { type: 'meta', options: ['Fiction', 'Non-fiction', 'Academic', 'Competitive Exams', 'Children', 'Comics', 'Self-help', 'Religion & Spirituality', 'Biography', 'Business'] },
  'Paper Size': { type: 'meta', options: ['A4', 'A5', 'B5', 'Legal', 'Letter', 'Pocket'] },
  'Ink Colour': { type: 'meta', options: ['Blue', 'Black', 'Red', 'Green', 'Multicolor'] },
  'Usage': { type: 'meta', options: ['Home', 'Gym', 'Outdoor', 'Yoga', 'Running', 'Training', 'Walking', 'Cycling', 'Swimming', 'Hiking'] },
  'Vehicle Type': { type: 'meta', options: ['Car', 'Bike / Scooter', 'Universal'] },
  'Pet Type': { type: 'meta', options: ['Dog', 'Cat', 'Bird', 'Fish', 'Small Animal'] },
  'Pet Life Stage': { type: 'meta', options: ['Puppy / Kitten', 'Adult', 'Senior', 'All Life Stages'] },
  // common
  'Country of Origin': { type: 'meta', options: ['India', 'China', 'Vietnam', 'Thailand', 'Indonesia', 'Malaysia', 'Bangladesh', 'Sri Lanka', 'Japan', 'South Korea', 'Taiwan', 'USA', 'UK', 'Germany', 'Italy', 'France', 'Other'] },
  'Packaging': { type: 'meta', options: ['Loose', 'Pouch', 'Jar', 'Bottle', 'Can', 'Tetra Pack', 'Box', 'Tin', 'Gift Box', 'Sachet'] },
  'Indoor / Outdoor': { type: 'meta', options: ['Indoor', 'Outdoor', 'Indoor & Outdoor'] },
  'Power Source': { type: 'meta', options: ['Corded Electric', 'Cordless / Rechargeable', 'Corded & Cordless', 'Battery', 'Solar', 'USB', 'Manual / Non-electric'] },
  'Water Resistance': { type: 'meta', options: ['Not Water Resistant', 'Splash Resistant', 'IPX4', 'IPX5', 'IP67', 'IP68', '30 m', '50 m', '100 m & above'] },
  'Body Part': { type: 'meta', options: ['Full Body', 'Head', 'Neck', 'Shoulder', 'Back', 'Elbow', 'Wrist', 'Knee', 'Ankle', 'Leg & Foot'] },
  // grocery details
  'Spice Level': { type: 'meta', options: ['Mild', 'Medium', 'Hot', 'Extra Hot'] },
  'Cuisine': { type: 'meta', options: ['North Indian', 'South Indian', 'Gujarati', 'Bengali', 'Punjabi', 'Mughlai', 'Indo-Chinese', 'Continental', 'Italian', 'Mexican', 'Thai', 'Korean'] },
  'Processing': { type: 'meta', options: ['Whole', 'Split', 'Polished', 'Unpolished', 'Roasted', 'Raw', 'Cold Pressed', 'Kachi Ghani', 'Refined', 'Filtered', 'Virgin', 'Extra Virgin'] },
  'Grain Type': { type: 'meta', options: ['Wheat', 'Multigrain', 'Millet', 'Jowar', 'Bajra', 'Ragi', 'Maize', 'Rice', 'Gram (Besan)', 'Oats', 'Quinoa'] },
  'Rice Variety': { type: 'meta', options: ['Basmati', 'Sona Masoori', 'Kolam', 'Ponni', 'Jeera Samba', 'Brown Rice', 'Red Rice', 'Black Rice', 'Idli / Dosa Rice', 'Regular'] },
  'Oil Type': { type: 'meta', options: ['Sunflower', 'Mustard', 'Groundnut', 'Soybean', 'Rice Bran', 'Olive', 'Coconut', 'Sesame (Til)', 'Palm', 'Blended'] },
  'Milk Type': { type: 'meta', options: ['Full Cream', 'Toned', 'Double Toned', 'Skimmed', 'Cow Milk', 'Buffalo Milk', 'A2 Milk', 'Lactose-free', 'Plant-based'] },
  'Egg Type': { type: 'meta', options: ['White', 'Brown', 'Desi / Country', 'Free Range', 'Omega-3 Enriched'] },
  'Tea Type': { type: 'meta', options: ['CTC', 'Leaf', 'Dust', 'Green Tea', 'Masala Tea', 'Herbal Tea', 'Flavoured Tea', 'Tea Bags', 'Instant Premix'] },
  'Coffee Type': { type: 'meta', options: ['Instant', 'Filter', 'Ground', 'Whole Beans', 'Cold Coffee', 'Instant Premix'] },
  'Ply': { type: 'meta', options: ['1 Ply', '2 Ply', '3 Ply', '4 Ply'] },
  'Bag Size': { type: 'meta', options: ['Small', 'Medium', 'Large', 'Extra Large'] },
  'Cell Size': { type: 'meta', options: ['AA', 'AAA', 'C', 'D', '9V', 'Button Cell', 'Rechargeable'] },
  // fashion details
  'Rise': { type: 'meta', options: ['Low Rise', 'Mid Rise', 'High Rise'] },
  'Length': { type: 'meta', options: ['Crop', 'Hip Length', 'Short', 'Knee Length', 'Midi', 'Calf Length', 'Ankle Length', 'Maxi'] },
  'Work Type': { type: 'meta', options: ['Zari', 'Embroidery', 'Sequins', 'Mirror Work', 'Gota Patti', 'Chikankari', 'Block Print', 'Bandhani', 'Woven', 'Plain'] },
  'Blouse Piece': { type: 'meta', options: ['With Blouse Piece', 'Without Blouse Piece', 'Stitched Blouse'] },
  'Heel Height': { type: 'meta', options: ['Flat', 'Low (up to 2 in)', 'Mid (2–3 in)', 'High (3 in & above)'] },
  'Luggage Size': { type: 'meta', options: ['Cabin (up to 56 cm)', 'Medium (57–69 cm)', 'Large (70 cm & above)', 'Set of 2', 'Set of 3'] },
  'Laptop Size': { type: 'meta', options: ['Up to 13 inch', '14 inch', '15.6 inch', '17 inch'] },
  'Movement': { type: 'meta', options: ['Quartz', 'Automatic', 'Mechanical', 'Solar', 'Smart'] },
  'Plating': { type: 'meta', options: ['Gold Plated', 'Rose Gold Plated', 'Silver Plated', 'Rhodium Plated', 'Oxidised', 'None'] },
  'Certification': { type: 'meta', options: ['BIS Hallmarked', 'IGI Certified', 'GIA Certified', 'SGL Certified', 'Not Certified'] },
  'Frame Type': { type: 'meta', options: ['Full Rim', 'Half Rim', 'Rimless'] },
  // home details
  'Coating': { type: 'meta', options: ['Non-stick', 'Ceramic', 'Granite', 'Hard Anodised', 'Enamel', 'Uncoated'] },
  'Cooktop Compatibility': { type: 'meta', options: ['Gas & Induction', 'Gas only', 'Induction only'] },
  'Microwave Safe': { type: 'meta', options: ['Microwave Safe', 'Not Microwave Safe'] },
  'Insulation': { type: 'meta', options: ['Insulated (hot & cold)', 'Non-insulated'] },
  'Number of Burners': { type: 'meta', options: ['1', '2', '3', '4', '5 & above'] },
  'Ignition': { type: 'meta', options: ['Manual', 'Auto Ignition'] },
  'Sofa Type': { type: 'meta', options: ['Straight', 'L-shaped', 'Recliner', 'Sofa cum Bed', 'Futon', 'Chaise'] },
  'Bed Storage': { type: 'meta', options: ['No Storage', 'Box Storage', 'Hydraulic Storage', 'Drawer Storage'] },
  'Mattress Type': { type: 'meta', options: ['Memory Foam', 'Pocket Spring', 'Bonnell Spring', 'Latex', 'Coir', 'High-density Foam', 'Hybrid', 'Orthopaedic'] },
  'Thickness': { type: 'meta', options: ['Up to 4 inch', '5 inch', '6 inch', '8 inch', '10 inch & above'] },
  'Firmness': { type: 'meta', options: ['Soft', 'Medium Soft', 'Medium Firm', 'Firm', 'Dual Comfort'] },
  'Theme': { type: 'meta', options: ['Religious', 'Floral', 'Abstract', 'Nature', 'Modern', 'Traditional', 'Vintage', 'Kids', 'Quotes & Typography'] },
  'Photo Size': { type: 'meta', options: ['4×6 inch', '5×7 inch', '6×8 inch', '8×10 inch', 'A4', '12×18 inch', 'Collage'] },
  'Rug Size': { type: 'meta', options: ['Small (up to 3×5 ft)', 'Medium (4×6 ft)', 'Large (5×8 ft)', 'Extra Large (6×9 ft & above)', 'Runner'] },
  'Curtain Length': { type: 'meta', options: ['Window (5 ft)', 'Door (7 ft)', 'Long Door (9 ft)'] },
  'Light Control': { type: 'meta', options: ['Sheer', 'Semi-blackout', 'Blackout'] },
  'GSM': { type: 'meta', options: ['Below 300 GSM', '300–400 GSM', '400–500 GSM', '500 GSM & above'] },
  'Season': { type: 'meta', options: ['Summer / AC', 'All Season', 'Light Winter', 'Heavy Winter'] },
  'Light Colour': { type: 'meta', options: ['Warm White', 'Cool White', 'Neutral White', 'Daylight', 'Multicolour', 'RGB / Colour Changing'] },
  'Wattage': { type: 'meta', options: ['Below 5 W', '5–9 W', '10–15 W', '16–20 W', '21–40 W', 'Above 40 W'] },
  'Lock Type': { type: 'meta', options: ['Padlock', 'Door Lock', 'Digital / Smart Lock', 'Cabinet Lock', 'Cable Lock'] },
  'Plant Type': { type: 'meta', options: ['Flowering', 'Foliage', 'Succulents & Cacti', 'Herbs', 'Vegetable', 'Fruit', 'Air Purifying', 'Bonsai', 'Climbers'] },
  'Sunlight Needs': { type: 'meta', options: ['Full Sun', 'Partial Shade', 'Shade / Indoor Light'] },
  'Pot Size': { type: 'meta', options: ['Small (up to 6 inch)', 'Medium (6–10 inch)', 'Large (10–14 inch)', 'Extra Large (14 inch & above)'] },
  // mobiles & electronics details
  'SIM Type': { type: 'meta', options: ['Single SIM', 'Dual SIM', 'eSIM', 'Dual SIM + eSIM'] },
  'Rear Camera': { type: 'meta', options: ['Below 12 MP', '12–48 MP', '48–64 MP', '64–108 MP', '108 MP & above'] },
  'Refresh Rate': { type: 'meta', options: ['60 Hz', '90 Hz', '120 Hz', '144 Hz & above'] },
  'Charging Speed': { type: 'meta', options: ['Below 18 W', '18–33 W', '33–67 W', '67–100 W', '100 W & above'] },
  'Screen Guard Type': { type: 'meta', options: ['Tempered Glass', 'Matte', 'Privacy', 'Hydrogel / Film', 'Camera Lens Guard'] },
  'Cable Length': { type: 'meta', options: ['Below 1 m', '1 m', '1.5 m', '2 m', '3 m & above'] },
  'Power Bank Capacity': { type: 'meta', options: ['Up to 5000 mAh', '10000 mAh', '20000 mAh', '30000 mAh & above'] },
  'Graphics': { type: 'meta', options: ['Integrated', 'NVIDIA GeForce RTX', 'NVIDIA GeForce GTX', 'AMD Radeon', 'Apple GPU', 'Intel Arc'] },
  'Drive Type': { type: 'meta', options: ['SSD', 'NVMe SSD', 'HDD', 'SSD + HDD', 'eMMC'] },
  'Printer Type': { type: 'meta', options: ['Inkjet', 'Ink Tank', 'Laser', 'Dot Matrix', 'Thermal / Label', 'Photo'] },
  'Print Colour': { type: 'meta', options: ['Colour', 'Monochrome'] },
  'Wi-Fi Standard': { type: 'meta', options: ['Wi-Fi 4 (N)', 'Wi-Fi 5 (AC)', 'Wi-Fi 6', 'Wi-Fi 6E', 'Wi-Fi 7'] },
  'Band': { type: 'meta', options: ['Single Band', 'Dual Band', 'Tri Band'] },
  'Noise Cancellation': { type: 'meta', options: ['Active (ANC)', 'Environmental (ENC)', 'Passive', 'None'] },
  'Playback Time': { type: 'meta', options: ['Below 10 hrs', '10–20 hrs', '20–30 hrs', '30–50 hrs', '50 hrs & above'] },
  'Speaker Output': { type: 'meta', options: ['Below 10 W', '10–20 W', '20–50 W', '50–100 W', '100–300 W', '300 W & above'] },
  'Channels': { type: 'meta', options: ['2.0', '2.1', '3.1', '5.1', '7.1', 'Dolby Atmos'] },
  'Megapixels': { type: 'meta', options: ['Below 12 MP', '12–20 MP', '20–30 MP', '30–45 MP', '45 MP & above'] },
  'Battery Life': { type: 'meta', options: ['Up to 1 day', '1–3 days', '3–7 days', '7–14 days', '14 days & above'] },
  'Compatible OS': { type: 'meta', options: ['Android', 'iOS', 'Android & iOS', 'Windows', 'macOS'] },
  'Platform': { type: 'meta', options: ['PlayStation 5', 'PlayStation 4', 'Xbox Series X|S', 'Xbox One', 'Nintendo Switch', 'PC', 'Mobile'] },
  'Game Genre': { type: 'meta', options: ['Action', 'Adventure', 'Racing', 'Sports', 'Shooter', 'Role-playing', 'Strategy', 'Simulation', 'Puzzle', 'Kids & Family'] },
  'Works With': { type: 'meta', options: ['Amazon Alexa', 'Google Assistant', 'Apple HomeKit', 'Matter', 'App only'] },
  // appliances details
  'Installation': { type: 'meta', options: ['Installation Included', 'Paid Installation', 'Self Installation', 'Not Required'] },
  'Compressor': { type: 'meta', options: ['Inverter', 'Non-Inverter'] },
  'Refrigerator Type': { type: 'meta', options: ['Single Door', 'Double Door', 'Triple Door', 'Side by Side', 'French Door', 'Mini / Bar'] },
  'Refrigerator Capacity': { type: 'meta', options: ['Below 200 L', '200–250 L', '251–300 L', '301–400 L', '401–500 L', '500 L & above'] },
  'Washing Machine Type': { type: 'meta', options: ['Front Load', 'Top Load', 'Semi Automatic', 'Washer Dryer'] },
  'Wash Capacity': { type: 'meta', options: ['Below 6 kg', '6–6.9 kg', '7–7.9 kg', '8–8.9 kg', '9 kg & above'] },
  'AC Type': { type: 'meta', options: ['Split', 'Window', 'Portable', 'Cassette', 'Tower'] },
  'AC Capacity': { type: 'meta', options: ['0.75 Ton', '1 Ton', '1.5 Ton', '2 Ton', 'Above 2 Ton'] },
  'Microwave Type': { type: 'meta', options: ['Solo', 'Grill', 'Convection'] },
  'Oven Capacity': { type: 'meta', options: ['Below 20 L', '20–25 L', '26–30 L', '31 L & above'] },
  'Chimney Type': { type: 'meta', options: ['Wall Mounted', 'Island', 'Built-in', 'Corner'] },
  'Suction Power': { type: 'meta', options: ['Below 1000 m³/h', '1000–1199 m³/h', '1200–1399 m³/h', '1400 m³/h & above'] },
  'Heater Type': { type: 'meta', options: ['Storage Geyser', 'Instant Geyser', 'Gas Geyser', 'Fan Heater', 'Oil-filled Radiator', 'Halogen', 'Quartz', 'Infrared', 'Carbon'] },
  'Number of Jars': { type: 'meta', options: ['1', '2', '3', '4', '5 & above'] },
  'Purification Technology': { type: 'meta', options: ['RO', 'UV', 'UF', 'RO + UV', 'RO + UV + UF', 'Gravity', 'Alkaline'] },
  'Fan Type': { type: 'meta', options: ['Ceiling', 'Table', 'Pedestal', 'Wall', 'Tower', 'Exhaust'] },
  'Sweep Size': { type: 'meta', options: ['Below 900 mm', '900 mm', '1050 mm', '1200 mm', '1400 mm & above'] },
  'Motor Type': { type: 'meta', options: ['BLDC', 'Induction'] },
  'Cooler Type': { type: 'meta', options: ['Desert', 'Personal', 'Tower', 'Window'] },
  'Iron Type': { type: 'meta', options: ['Dry Iron', 'Steam Iron', 'Garment Steamer'] },
  'Vacuum Type': { type: 'meta', options: ['Canister', 'Upright', 'Handheld', 'Robotic', 'Wet & Dry', 'Stick'] },
  'Inverter Capacity': { type: 'meta', options: ['Below 900 VA', '900–1100 VA', '1100–1500 VA', '1500 VA & above'] },
  'Battery Type': { type: 'meta', options: ['Tubular', 'Flat Plate', 'Lithium-ion', 'SMF / VRLA'] },
  'Run Time': { type: 'meta', options: ['Below 45 min', '45–60 min', '60–90 min', '90 min & above'] },
  // beauty & health details
  'Key Ingredient': { type: 'meta', options: ['Vitamin C', 'Niacinamide', 'Hyaluronic Acid', 'Retinol', 'Salicylic Acid', 'AHA / BHA', 'Ceramides', 'Aloe Vera', 'Tea Tree', 'Charcoal', 'Turmeric', 'Kojic Acid', 'Neem', 'Onion', 'Argan Oil', 'Keratin', 'Biotin', 'Coconut', 'Amla', 'Bhringraj'] },
  'Shade Family': { type: 'meta', options: ['Fair', 'Light', 'Medium', 'Dusky', 'Deep', 'Nude', 'Pink', 'Red', 'Berry', 'Coral', 'Brown', 'Plum', 'Mauve', 'Orange'] },
  'Coverage': { type: 'meta', options: ['Sheer', 'Light', 'Medium', 'Full'] },
  'Perfume Type': { type: 'meta', options: ['Eau de Parfum (EDP)', 'Eau de Toilette (EDT)', 'Eau de Cologne', 'Perfume Oil / Attar', 'Body Mist', 'Deodorant Spray', 'Roll-on'] },
  'Pad Size': { type: 'meta', options: ['Regular', 'Large', 'XL', 'XXL', 'Overnight'] },
  'Health Concern': { type: 'meta', options: ['Immunity', 'Energy & Stamina', 'Bone & Joint', 'Heart Health', 'Digestion', 'Skin & Hair', 'Muscle Gain', 'Weight Management', 'Sleep & Stress', 'Diabetes Care', 'Eye Health', 'Liver Care'] },
  'Protein Source': { type: 'meta', options: ['Whey', 'Whey Isolate', 'Casein', 'Plant', 'Soy', 'Egg', 'Mass Gainer'] },
  // kids details
  'Diaper Type': { type: 'meta', options: ['Pant Style', 'Taped', 'Cloth'] },
  'Formula Stage': { type: 'meta', options: ['Stage 1 (0–6 M)', 'Stage 2 (6–12 M)', 'Stage 3 (12–24 M)', 'Stage 4 (24 M & above)'] },
  'Number of Players': { type: 'meta', options: ['1', '2', '2–4', '4 & above', 'Party (6 & above)'] },
  'Learning Skill': { type: 'meta', options: ['STEM', 'Motor Skills', 'Creativity', 'Language & Reading', 'Maths & Numbers', 'Problem Solving', 'Memory'] },
  // sports details
  'Skill Level': { type: 'meta', options: ['Beginner', 'Intermediate', 'Advanced', 'Professional'] },
  'Equipment Weight': { type: 'meta', options: ['Up to 2 kg', '2.5–5 kg', '6–10 kg', '11–20 kg', 'Above 20 kg', 'Adjustable'] },
  'Mat Thickness': { type: 'meta', options: ['Up to 4 mm', '5–6 mm', '8 mm', '10 mm & above'] },
  'Motor Power': { type: 'meta', options: ['Below 2 HP', '2–3 HP', '3–4 HP', '4 HP & above'] },
  'Max User Weight': { type: 'meta', options: ['Up to 100 kg', '100–120 kg', '120–150 kg', '150 kg & above'] },
  'Resistance Level': { type: 'meta', options: ['Light', 'Medium', 'Heavy', 'Extra Heavy', 'Set'] },
  'Willow': { type: 'meta', options: ['English Willow', 'Kashmir Willow', 'Poplar', 'Plastic'] },
  'Bat Size': { type: 'meta', options: ['Size 3', 'Size 4', 'Size 5', 'Size 6', 'Harrow', 'Short Handle (SH)', 'Long Handle (LH)'] },
  'Ball Type': { type: 'meta', options: ['Leather', 'Tennis', 'Rubber', 'Synthetic', 'PU', 'PVC'] },
  'Ball Size': { type: 'meta', options: ['Size 1', 'Size 3', 'Size 4', 'Size 5', 'Size 6', 'Size 7'] },
  'Shuttle Type': { type: 'meta', options: ['Feather', 'Nylon'] },
  'Cycle Type': { type: 'meta', options: ['Mountain (MTB)', 'Road', 'Hybrid', 'City', 'Kids', 'Electric', 'Fat Bike', 'BMX'] },
  'Wheel Size': { type: 'meta', options: ['12 inch', '14 inch', '16 inch', '20 inch', '24 inch', '26 inch', '27.5 inch', '29 inch', '700C'] },
  'Gears': { type: 'meta', options: ['Single Speed', '6–18 Speed', '21 Speed & above'] },
  'Tent Capacity': { type: 'meta', options: ['1 Person', '2 Person', '3–4 Person', '5 Person & above'] },
  // books & stationery details
  'Board': { type: 'meta', options: ['CBSE', 'ICSE', 'NCERT', 'State Board', 'IB / IGCSE'] },
  'Class / Level': { type: 'meta', options: ['Pre-school', 'Class 1–5', 'Class 6–8', 'Class 9–10', 'Class 11–12', 'Undergraduate', 'Postgraduate'] },
  'Exam': { type: 'meta', options: ['UPSC', 'State PSC', 'SSC', 'Banking', 'Railways', 'Defence', 'JEE', 'NEET', 'CAT / MBA', 'GATE', 'CUET', 'Teaching (CTET / TET)'] },
  'Pen Type': { type: 'meta', options: ['Ball Pen', 'Gel Pen', 'Fountain Pen', 'Roller Ball', 'Marker', 'Highlighter', 'Pencil', 'Mechanical Pencil'] },
  'Ruling': { type: 'meta', options: ['Ruled', 'Unruled', 'Square', 'Dotted'] },
  'Page Count': { type: 'meta', options: ['Up to 100', '101–200', '201–300', '300 & above'] },
  'Calculator Type': { type: 'meta', options: ['Basic', 'Scientific', 'Financial', 'Printing'] },
  'Guitar Type': { type: 'meta', options: ['Acoustic', 'Electric', 'Acoustic-Electric', 'Classical', 'Bass', 'Ukulele'] },
  'Number of Keys': { type: 'meta', options: ['32', '37', '49', '61', '76', '88'] },
  // automotive details
  'Helmet Type': { type: 'meta', options: ['Full Face', 'Open Face', 'Half Face', 'Modular / Flip-up', 'Off-road'] },
  'Helmet Size': { type: 'variant', options: ['XS (53–54 cm)', 'S (55–56 cm)', 'M (57–58 cm)', 'L (59–60 cm)', 'XL (61–62 cm)'] },
  'Safety Certification': { type: 'meta', options: ['ISI', 'DOT', 'ECE', 'Snell'] },
  'Tyre Type': { type: 'meta', options: ['Tubeless', 'Tube Type'] },
  'Rim Size': { type: 'meta', options: ['10 inch', '12 inch', '13 inch', '14 inch', '15 inch', '16 inch', '17 inch', '18 inch & above'] },
  'Engine Oil Type': { type: 'meta', options: ['Mineral', 'Semi-synthetic', 'Fully Synthetic'] },
  'Viscosity': { type: 'meta', options: ['0W-20', '5W-30', '10W-30', '10W-40', '15W-40', '15W-50', '20W-40', '20W-50'] },
  // pets details
  'Pet Food Type': { type: 'meta', options: ['Dry Food', 'Wet Food', 'Treats', 'Supplements'] },
  'Breed Size': { type: 'meta', options: ['Toy', 'Small', 'Medium', 'Large', 'Giant', 'All Breeds'] },
  'Main Protein': { type: 'meta', options: ['Chicken', 'Fish', 'Lamb', 'Egg', 'Vegetarian', 'Mixed'] },
};

// node(name, tags, children, extra)
const n = (name, tags = [], children = [], extra = {}) => ({ name, tags, children: children.map((c) => (typeof c === 'string' ? n(c) : c)), ...extra });
const FOOD = ['Veg / Non-Veg', 'Shelf Life', 'Storage Type'];
const ORIGIN = 'Country of Origin';
const MEAT = ['Cut Type'];
const CLEANER = ['Form', 'Fragrance'];
const TV = ['Screen Size*', 'Display Type', 'Refresh Rate', 'Speaker Output'];

/**
 * Tags sit on the highest category they fit, so every subcategory inherits
 * them; a tag that only fits some subcategories sits on those instead.
 */
export const TAXONOMY = [
  n('Grocery', ['Pack Size*', 'Packaging', ORIGIN], [
    n('Fruits & Vegetables', ['Organic', 'Shelf Life', 'Storage Type'], ['Fresh Fruits', 'Fresh Vegetables', 'Exotic Fruits & Vegetables', 'Herbs & Seasonings', 'Cuts & Sprouts', 'Flowers & Pooja Leaves']),
    n('Dairy, Bread & Eggs', [...FOOD, 'Dietary Preference', 'Organic'], [
      n('Milk', ['Milk Type']), n('Curd & Yogurt', ['Milk Type', 'Flavour']), n('Paneer & Tofu', ['Milk Type']), n('Butter & Cheese', ['Flavour']),
      n('Ghee', ['Milk Type']), 'Cream & Whitener', n('Bread & Buns', ['Grain Type']), n('Eggs', ['Egg Type']),
    ]),
    n('Atta, Rice & Dal', ['Organic', 'Shelf Life', 'Dietary Preference'], [
      n('Atta & Flours', ['Grain Type']), n('Rice & Rice Products', ['Rice Variety']), n('Dals & Pulses', ['Processing']),
      n('Besan, Sooji & Rava', ['Grain Type']), n('Poha & Daliya', ['Grain Type']),
    ]),
    n('Oil, Ghee & Masala', ['Organic', 'Shelf Life'], [
      n('Cooking Oil', ['Oil Type', 'Processing']), n('Whole Spices', ['Processing']), n('Powdered Spices & Masala', ['Spice Level']),
      'Salt & Sugar', n('Jaggery & Honey', ['Form', 'Processing']), n('Dry Fruits & Nuts', ['Processing', 'Flavour']),
    ]),
    n('Snacks & Namkeen', [...FOOD, 'Flavour', 'Dietary Preference', 'Spice Level'], ['Chips & Crisps', 'Namkeen & Bhujia', 'Biscuits & Cookies', 'Rusk & Khari', 'Popcorn & Nachos', 'Healthy Snacks']),
    n('Sweets & Mithai', [...FOOD, 'Flavour', 'Dietary Preference', 'Occasion'], ['Traditional Sweets', 'Ghewar & Festive Sweets', 'Bengali Sweets', 'Dry Fruit Sweets', 'Sugar-free Sweets', 'Chocolates & Candies']),
    n('Bakery & Cakes', [...FOOD, 'Flavour', 'Dietary Preference'], [n('Cakes & Pastries', ['Occasion']), 'Cookies & Muffins', n('Breads & Pav', ['Grain Type']), 'Toast & Khari']),
    n('Beverages', ['Shelf Life', 'Flavour', 'Dietary Preference'], [
      n('Tea', ['Tea Type']), n('Coffee', ['Coffee Type']), n('Juices', ['Organic']), 'Soft Drinks',
      n('Energy & Health Drinks', ['Form', 'Ideal For']), 'Water & Soda', 'Syrups & Sharbat',
    ]),
    n('Breakfast & Instant Food', [...FOOD, 'Flavour', 'Dietary Preference'], [
      n('Cereals & Muesli', ['Grain Type']), 'Oats', n('Noodles & Pasta', ['Cuisine', 'Spice Level']),
      n('Ready to Cook', ['Cuisine', 'Spice Level']), n('Ready to Eat', ['Cuisine', 'Spice Level']), 'Soups',
    ]),
    n('Sauces, Spreads & Pickles', [...FOOD, 'Flavour', 'Spice Level'], ['Ketchup & Sauces', 'Jams & Spreads', 'Pickles & Chutney', 'Peanut Butter', 'Mayonnaise & Dips']),
    n('Meat, Fish & Frozen', [...FOOD], [
      n('Chicken', MEAT), n('Mutton', MEAT), n('Fish & Seafood', MEAT), n('Frozen Snacks', ['Cuisine', 'Flavour']),
      'Frozen Vegetables', n('Ice Creams & Desserts', ['Flavour', 'Dietary Preference']),
    ]),
    n('Household Essentials', [], [
      n('Detergents & Laundry', CLEANER), n('Dishwash', CLEANER), n('Floor & Surface Cleaners', CLEANER), n('Toilet & Bathroom Cleaners', CLEANER),
      n('Fresheners & Repellents', CLEANER), n('Pooja Needs', ['Fragrance']), n('Disposables & Garbage Bags', ['Bag Size', 'Material']),
      n('Tissues & Napkins', ['Ply']), n('Batteries & Bulbs', ['Cell Size', 'Wattage']),
    ]),
  ], { same_day_only: true }),

  n('Mobiles & Tablets', ['Color*', 'Warranty', ORIGIN], [
    n('Smartphones', ['RAM*', 'Storage*', 'Network', 'SIM Type', 'Battery Capacity', 'Screen Size', 'Display Type', 'Refresh Rate', 'Rear Camera', 'Charging Speed', 'Processor', 'Operating System', 'Water Resistance'], ['Android Phones', 'iPhones']),
    n('Feature Phones', ['Network', 'SIM Type', 'Battery Capacity', 'Screen Size']),
    n('Tablets', ['RAM', 'Storage*', 'Screen Size', 'Display Type', 'Connectivity', 'Network', 'Processor', 'Operating System'], ['Android Tablets', 'iPads', 'Kids Tablets']),
    n('Mobile Accessories', ['Compatible Brand'], [
      n('Cases & Covers', ['Material']), n('Screen Guards', ['Screen Guard Type']), n('Chargers & Adapters', ['Charging Speed', 'Connectivity']),
      n('Cables', ['Connectivity', 'Cable Length', 'Charging Speed']), n('Power Banks', ['Power Bank Capacity', 'Charging Speed', 'Connectivity']),
      n('Mobile Holders & Stands', ['Material']), n('Selfie Sticks & Tripods', ['Connectivity', 'Material']),
    ]),
  ]),

  n('Electronics', ['Warranty', 'Color', ORIGIN], [
    n('Laptops', ['RAM*', 'Storage*', 'Processor*', 'Drive Type', 'Graphics', 'Screen Size', 'Display Type', 'Refresh Rate', 'Operating System'], ['Thin & Light Laptops', 'Gaming Laptops', '2-in-1 Laptops', 'Business Laptops', 'MacBooks', 'Chromebooks']),
    n('Computers & Accessories', ['Connectivity'], [
      n('Desktops & All-in-ones', ['RAM', 'Storage', 'Processor', 'Drive Type', 'Graphics', 'Operating System']),
      n('Monitors', ['Screen Size', 'Resolution', 'Display Type', 'Refresh Rate']), n('Printers & Ink', ['Printer Type', 'Print Colour']),
      n('Routers & Networking', ['Wi-Fi Standard', 'Band']), n('Hard Drives & SSDs', ['Storage', 'Drive Type']), n('Pen Drives & Memory Cards', ['Storage']),
      'Keyboards & Mice', n('Webcams', ['Resolution']),
    ]),
    n('Audio', ['Connectivity'], [
      n('Headphones', ['Headphone Type', 'Noise Cancellation', 'Playback Time']), n('True Wireless Earbuds', ['Noise Cancellation', 'Playback Time', 'Water Resistance']),
      n('Neckbands', ['Noise Cancellation', 'Playback Time', 'Water Resistance']), n('Bluetooth Speakers', ['Speaker Output', 'Playback Time', 'Water Resistance']),
      n('Soundbars & Home Theatres', ['Speaker Output', 'Channels']), n('Party Speakers', ['Speaker Output', 'Playback Time']),
    ]),
    n('Cameras', ['Connectivity'], [
      n('DSLR & Mirrorless', ['Megapixels', 'Resolution']), n('Action Cameras', ['Megapixels', 'Resolution', 'Water Resistance']),
      n('Security Cameras', ['Resolution', 'Indoor / Outdoor', 'Power Source']), 'Lenses', 'Camera Accessories',
    ]),
    n('Wearables', ['Connectivity', 'Display Type', 'Strap Material', 'Battery Life', 'Compatible OS', 'Water Resistance'], [n('Smart Watches', ['Dial Shape']), 'Fitness Bands', 'Smart Rings']),
    n('Gaming', ['Platform'], ['Gaming Consoles', n('Video Games', ['Game Genre']), n('Gaming Accessories', ['Connectivity'])]),
    n('Smart Home', ['Connectivity', 'Works With'], [n('Smart Plugs & Bulbs', ['Wattage']), 'Smart Speakers', n('Video Doorbells', ['Resolution', 'Power Source'])]),
  ]),

  n('TVs & Appliances', ['Warranty*', 'Energy Rating', 'Installation', ORIGIN], [
    n('Televisions', ['Resolution*', 'Operating System'], [n('Smart TVs', TV), n('4K TVs', TV), n('OLED & QLED TVs', TV), n('Streaming Devices', ['Connectivity'])]),
    n('Large Appliances', [], [
      n('Refrigerators', ['Refrigerator Type', 'Refrigerator Capacity', 'Compressor']), n('Washing Machines', ['Washing Machine Type', 'Wash Capacity']),
      n('Air Conditioners', ['AC Type', 'AC Capacity', 'Compressor']), n('Microwave Ovens', ['Microwave Type', 'Oven Capacity', 'Power']),
      n('Chimneys', ['Chimney Type', 'Suction Power']), n('Dishwashers', ['Power']), n('Water Heaters & Geysers', ['Heater Type', 'Capacity', 'Power']),
    ]),
    n('Kitchen Appliances', ['Power', 'Material'], [
      n('Mixer Grinders', ['Number of Jars']), n('Juicers & Blenders', ['Number of Jars', 'Capacity']), 'Induction Cooktops', n('Electric Kettles', ['Capacity']),
      n('Air Fryers', ['Capacity']), n('OTG & Toasters', ['Oven Capacity']), 'Coffee Makers', n('Rice Cookers', ['Capacity']), 'Sandwich Makers',
      n('Water Purifiers', ['Purification Technology', 'Capacity']),
    ]),
    n('Home Appliances', ['Power'], [
      n('Fans', ['Fan Type', 'Sweep Size', 'Motor Type']), n('Air Coolers', ['Cooler Type', 'Capacity']), n('Room Heaters', ['Heater Type']), n('Irons', ['Iron Type']),
      n('Vacuum Cleaners', ['Vacuum Type', 'Power Source']), n('Inverters & Batteries', ['Inverter Capacity', 'Battery Type']),
      n('Emergency Lights', ['Power Source', 'Wattage']), 'Sewing Machines',
    ]),
    n('Personal Care Appliances', ['Power Source', 'Ideal For'], [n('Trimmers & Shavers', ['Run Time']), n('Hair Dryers & Stylers', ['Power', 'Hair Type']), 'Epilators', n('Massagers', ['Body Part']), 'Weighing Scales']),
  ]),

  n('Fashion', ['Color*', 'Ideal For', ORIGIN], [
    n('Men\'s Clothing', ['Fabric', 'Fit', 'Pattern', 'Occasion'], [
      n('T-Shirts', ['Clothing Size*', 'Sleeve Length', 'Neck Type']), n('Shirts', ['Clothing Size*', 'Sleeve Length']),
      n('Jeans', ['Waist Size*', 'Rise']), n('Trousers & Chinos', ['Waist Size*', 'Rise']), n('Shorts & 3/4ths', ['Waist Size*']),
      n('Kurtas & Ethnic Sets', ['Clothing Size*', 'Sleeve Length', 'Length', 'Work Type']), n('Jackets & Sweatshirts', ['Clothing Size*', 'Sleeve Length', 'Neck Type', 'Season']),
      n('Track Pants & Joggers', ['Clothing Size*']), n('Innerwear & Sleepwear', ['Clothing Size*']), n('Suits & Blazers', ['Clothing Size*']),
    ]),
    n('Women\'s Clothing', ['Fabric', 'Pattern', 'Occasion'], [
      n('Kurtas & Kurtis', ['Clothing Size*', 'Sleeve Length', 'Length', 'Neck Type', 'Work Type']), n('Sarees', ['Work Type', 'Blouse Piece']),
      n('Salwar Suits & Dress Materials', ['Work Type']), n('Lehengas', ['Clothing Size*', 'Work Type']),
      n('Dresses', ['Clothing Size*', 'Sleeve Length', 'Length', 'Neck Type', 'Fit']), n('Tops & T-Shirts', ['Clothing Size*', 'Sleeve Length', 'Neck Type', 'Fit']),
      n('Jeans & Jeggings', ['Waist Size*', 'Fit', 'Rise']), n('Leggings & Palazzos', ['Clothing Size*', 'Length']),
      n('Nightwear & Lingerie', ['Clothing Size*']), n('Winter Wear', ['Clothing Size*', 'Sleeve Length', 'Season']),
    ]),
    n('Kids\' Clothing', ['Kids Size*', 'Fabric', 'Pattern', 'Occasion', 'Sleeve Length'], ['Boys\' Clothing', 'Girls\' Clothing', 'Infant Wear', 'Kids\' Ethnic Wear', 'School Uniforms']),
    n('Footwear', ['Shoe Size*', 'Material', 'Closure', 'Occasion'], [
      'Men\'s Casual Shoes', 'Men\'s Formal Shoes', n('Sports Shoes', ['Usage']), 'Sandals & Floaters', 'Slippers & Flip-flops',
      'Women\'s Flats', n('Heels & Wedges', ['Heel Height']), 'Juttis & Mojaris', 'Kids\' Footwear',
    ]),
    n('Bags & Luggage', ['Material', 'Capacity'], [n('Backpacks', ['Laptop Size']), 'Handbags', 'Wallets', n('Trolley Bags & Suitcases', ['Luggage Size']), n('Laptop Bags', ['Laptop Size']), 'Duffle & Travel Bags']),
    n('Watches', ['Watch Display', 'Movement', 'Strap Material', 'Dial Shape', 'Water Resistance'], ['Men\'s Watches', 'Women\'s Watches', 'Kids\' Watches', 'Couple Watches']),
    n('Jewellery', ['Metal*', 'Purity', 'Stone', 'Occasion'], [
      n('Gold Jewellery', ['Certification']), n('Silver Jewellery', ['Certification']), n('Artificial Jewellery', ['Plating']),
      'Necklaces & Sets', 'Earrings', 'Rings', 'Bangles & Bracelets', 'Mangalsutras',
    ]),
    n('Eyewear', ['Lens Type', 'Frame Shape', 'Frame Type', 'Material'], ['Sunglasses', 'Spectacle Frames']),
    n('Fashion Accessories', ['Material'], ['Belts', 'Caps & Hats', 'Ties & Cufflinks', 'Scarves & Stoles', 'Hair Accessories', 'Socks']),
  ]),

  n('Home & Kitchen', ['Material', 'Color', ORIGIN], [
    n('Kitchen & Dining', ['Capacity', 'Number of Pieces'], [
      n('Cookware', ['Coating', 'Cooktop Compatibility']), n('Pressure Cookers', ['Cooktop Compatibility']), 'Kitchen Tools',
      n('Dinnerware & Serveware', ['Microwave Safe']), n('Glassware & Drinkware', ['Microwave Safe']), n('Water Bottles & Flasks', ['Insulation']),
      n('Lunch Boxes & Tiffins', ['Insulation', 'Microwave Safe']), n('Kitchen Storage & Containers', ['Microwave Safe']), n('Gas Stoves', ['Number of Burners', 'Ignition']),
    ]),
    n('Furniture', ['Assembly', 'Indoor / Outdoor'], [
      n('Sofas', ['Sofa Type', 'Seating Capacity']), n('Beds', ['Bed Size', 'Bed Storage']), n('Mattresses', ['Bed Size*', 'Mattress Type', 'Thickness', 'Firmness']),
      n('Chairs', ['Seating Capacity']), n('Tables', ['Seating Capacity']), 'Wardrobes', 'TV Units', 'Shoe Racks', 'Office Furniture', 'Bean Bags',
    ]),
    n('Home Decor', ['Theme'], [
      'Wall Decor & Clocks', 'Showpieces & Idols', n('Candles & Diyas', ['Occasion', 'Fragrance']), n('Artificial Flowers & Plants', ['Indoor / Outdoor']),
      n('Photo Frames', ['Photo Size']), n('Festive Decor', ['Occasion']),
    ]),
    n('Home Furnishing', ['Fabric', 'Pattern'], [
      n('Bedsheets', ['Bed Size', 'Thread Count']), n('Blankets & Quilts', ['Bed Size', 'Season']), n('Pillows & Cushions', ['Number of Pieces']),
      n('Curtains', ['Curtain Length', 'Light Control', 'Number of Pieces']), n('Carpets & Rugs', ['Rug Size']), n('Towels', ['GSM', 'Number of Pieces']),
      'Doormats', n('Sofa & Chair Covers', ['Seating Capacity']),
    ]),
    n('Lighting', ['Wattage', 'Light Colour', 'Power Source', 'Indoor / Outdoor'], ['Ceiling Lights', 'LED Bulbs & Tubes', 'Lamps', 'Decorative Lights']),
    n('Bath & Cleaning Tools', ['Number of Pieces'], ['Bathroom Accessories', 'Mops & Brooms', 'Buckets & Mugs', 'Laundry Accessories']),
    n('Home Improvement & Tools', ['Warranty'], [
      n('Power Tools', ['Power', 'Power Source']), n('Hand Tools', ['Number of Pieces']), 'Electricals & Switches',
      n('Paint & Wall Care', ['Finish', 'Capacity']), n('Locks & Security', ['Lock Type']), 'Sanitary & Fittings',
    ]),
    n('Garden & Outdoor', ['Indoor / Outdoor'], [n('Plants & Seeds', ['Plant Type', 'Sunlight Needs']), n('Pots & Planters', ['Pot Size']), 'Gardening Tools', n('Fertilizers & Soil', ['Organic', 'Form', 'Pack Size'])]),
  ]),

  n('Beauty & Personal Care', ['Pack Size', 'Ideal For', ORIGIN], [
    n('Skincare', ['Skin Type', 'Concern', 'Key Ingredient', 'Form'], [
      'Face Wash & Cleansers', n('Moisturisers', ['SPF']), 'Serums', n('Sunscreen', ['SPF']), 'Face Masks', n('Body Lotions', ['SPF', 'Fragrance']), n('Lip Care', ['SPF', 'Flavour']),
    ]),
    n('Haircare', ['Hair Type', 'Concern', 'Key Ingredient'], ['Shampoo', 'Conditioner', 'Hair Oil', n('Hair Colour', ['Color', 'Form']), 'Hair Serums & Masks', n('Hair Styling', ['Form'])]),
    n('Makeup', [], [
      n('Face Makeup', ['Finish', 'Skin Type', 'Shade Family', 'Coverage', 'Form', 'SPF']), n('Eye Makeup', ['Finish', 'Form', 'Color']),
      n('Lipstick & Lip Gloss', ['Finish', 'Shade Family', 'Form']), n('Nail Polish', ['Finish', 'Color']), n('Makeup Tools & Brushes', ['Material', 'Number of Pieces']),
    ]),
    n('Fragrances', ['Fragrance', 'Perfume Type', 'Capacity'], ['Perfumes', 'Deodorants', 'Attar']),
    n('Men\'s Grooming', ['Skin Type', 'Form'], ['Shaving & Beard Care', n('Men\'s Face Care', ['Concern', 'Key Ingredient']), 'Men\'s Hair Styling']),
    n('Bath & Body', ['Fragrance', 'Skin Type', 'Form'], ['Soaps & Body Wash', 'Hand Wash & Sanitiser', 'Talc & Powders', n('Oral Care', ['Concern', 'Flavour']), n('Feminine Hygiene', ['Pad Size'])]),
  ]),

  n('Health & Wellness', ['Pack Size', ORIGIN], [
    n('Vitamins & Supplements', ['Form', 'Dietary Preference', 'Flavour', 'Health Concern', 'Veg / Non-Veg', 'Ideal For'], ['Multivitamins', n('Protein Supplements', ['Protein Source']), 'Omega & Fish Oil', 'Herbal Supplements', 'Weight Management']),
    n('Ayurveda', ['Form', 'Health Concern'], ['Chyawanprash', 'Ayurvedic Medicines', 'Herbal Juices']),
    n('Medical Devices', ['Warranty', 'Power Source'], ['Blood Pressure Monitors', 'Glucometers', 'Thermometers', 'Pulse Oximeters', 'Nebulizers', n('Supports & Braces', ['Body Part', 'Clothing Size'])]),
    n('First Aid & Wellness', ['Form'], ['First Aid', n('Pain Relief', ['Body Part']), n('Masks & Gloves', ['Number of Pieces']), 'Sexual Wellness']),
    n('Elderly Care', ['Ideal For'], [n('Adult Diapers', ['Diaper Size', 'Diaper Type']), n('Mobility Aids', ['Material'])]),
  ]),

  n('Baby & Kids', ['Age Group', ORIGIN], [
    n('Baby Care', ['Pack Size'], [
      n('Diapers', ['Diaper Size*', 'Diaper Type']), 'Baby Wipes', n('Baby Skin & Bath', ['Form', 'Fragrance']), n('Baby Food & Formula', ['Formula Stage', 'Flavour', 'Veg / Non-Veg']),
      n('Feeding Bottles & Accessories', ['Capacity', 'Material']), n('Strollers & Carriers', ['Material']),
    ]),
    n('Toys & Games', ['Age Group*', 'Material', 'Ideal For'], [
      n('Educational Toys', ['Learning Skill']), 'Soft Toys', n('Remote Control Toys', ['Power Source']), n('Board Games & Puzzles', ['Number of Players']),
      'Outdoor Play', 'Action Figures & Dolls', n('Ride-ons', ['Power Source']),
    ]),
  ]),

  n('Sports & Fitness', ['Usage', 'Material', ORIGIN], [
    n('Fitness Equipment', [], [
      n('Dumbbells & Weights', ['Equipment Weight']), n('Yoga Mats & Accessories', ['Mat Thickness']), n('Treadmills & Exercise Cycles', ['Motor Power', 'Max User Weight', 'Power Source']),
      n('Resistance Bands', ['Resistance Level']), 'Fitness Accessories',
    ]),
    n('Cricket', ['Skill Level'], [n('Cricket Bats', ['Willow', 'Bat Size']), n('Cricket Balls', ['Ball Type']), n('Protective Gear', ['Ideal For', 'Clothing Size']), n('Cricket Kits', ['Bat Size', 'Ideal For'])]),
    n('Racket Sports', ['Skill Level'], ['Badminton Rackets', n('Shuttlecocks', ['Shuttle Type']), 'Table Tennis', 'Tennis']),
    n('Team Sports', ['Skill Level', 'Ball Size', 'Ball Type'], ['Footballs', 'Basketballs', 'Volleyballs']),
    n('Cycling', ['Ideal For'], [n('Cycles', ['Cycle Type', 'Wheel Size', 'Gears']), 'Cycling Accessories']),
    n('Sportswear', ['Clothing Size*', 'Ideal For', 'Fabric', 'Fit', 'Sleeve Length'], ['Sports T-Shirts', 'Track Suits', 'Sports Bras']),
    n('Outdoor & Adventure', [], [n('Camping & Hiking', ['Tent Capacity', 'Capacity']), n('Swimming', ['Ideal For', 'Clothing Size'])]),
  ]),

  n('Books & Stationery', [ORIGIN], [
    n('Books', ['Language*', 'Binding*', 'Genre'], [
      'Fiction Books', 'Non-fiction Books', n('Academic & School Books', ['Board', 'Class / Level']), n('Competitive Exam Books', ['Exam']),
      n('Children\'s Books', ['Age Group']), 'Comics & Manga', 'Self-help Books', 'Religion & Spirituality Books',
    ]),
    n('Stationery', [], [
      n('Pens & Pencils', ['Pen Type', 'Ink Colour', 'Number of Pieces']), n('Notebooks & Diaries', ['Paper Size', 'Ruling', 'Page Count']),
      n('Art & Craft Supplies', ['Age Group', 'Number of Pieces']), n('Office Supplies', ['Paper Size', 'Number of Pieces']), n('Calculators', ['Calculator Type']),
    ]),
    n('Musical Instruments', ['Skill Level'], [n('Guitars', ['Guitar Type']), n('Keyboards & Pianos', ['Number of Keys']), 'Harmonium & Tabla']),
  ]),

  n('Automotive', ['Vehicle Type*', ORIGIN], [
    n('Car Accessories', ['Material', 'Color'], ['Car Interior', 'Car Exterior', n('Car Care & Cleaning', ['Form']), n('Car Electronics', ['Connectivity', 'Power Source']), n('Car Lighting', ['Wattage', 'Light Colour'])]),
    n('Bike Accessories', [], [n('Helmets', ['Helmet Type', 'Helmet Size', 'Safety Certification', 'Color']), n('Riding Gear', ['Clothing Size', 'Material']), n('Bike Care', ['Form']), n('Bike Covers', ['Material', 'Color'])]),
    n('Tyres & Parts', [], [n('Tyres', ['Tyre Type', 'Rim Size']), n('Lubricants & Oils', ['Engine Oil Type', 'Viscosity', 'Capacity']), 'Spare Parts']),
  ]),

  n('Pet Supplies', ['Pet Type*', 'Pet Life Stage', ORIGIN], [
    n('Pet Food', ['Veg / Non-Veg', 'Pack Size', 'Pet Food Type', 'Breed Size', 'Main Protein'], ['Dog Food', 'Cat Food', 'Pet Treats', 'Bird & Fish Food']),
    n('Pet Care', ['Breed Size', 'Material'], [
      n('Pet Grooming', ['Form']), n('Pet Health & Hygiene', ['Form']), 'Pet Toys', n('Pet Beds & Mats', ['Color']), n('Collars & Leashes', ['Color']), 'Bowls & Feeders',
    ]),
  ]),
];

/**
 * Older names for a category of the tree. When the tree's own name is not
 * there, the seed takes over the first category with one of these names
 * (renaming it, products and subcategories included) instead of adding a
 * second one, so the shop never shows "Grocery" next to "Grocery & Fresh".
 * Departments only take over a top-level category; names that are already
 * subcategories of the tree (Books, Tablets…) are not listed here, because the
 * seed moves a category with the tree's exact name into place anyway.
 * Further top-level matches move under the department, keeping their names.
 */
export const ALIASES = {
  'Grocery': ['Grocery & Fresh', 'Grocery Fresh', 'Groceries', 'Grocery & Gourmet', 'Grocery & Staples', 'Fresh'],
  'Mobiles & Tablets': ['Mobiles', 'Mobile Phones', 'Mobiles & Accessories'],
  'TVs & Appliances': ['Appliances', 'TV & Appliances', 'Kitchen & Appliances'],
  'Home & Kitchen': ['Home & Living', 'Home', 'Home & Furniture', 'Home & Decor', 'Kitchen'],
  'Beauty & Personal Care': ['Body Care', 'Body & Care', 'Beauty', 'Personal Care', 'Beauty & Grooming', 'Cosmetics'],
  'Health & Wellness': ['Health', 'Wellness', 'Health Care', 'Healthcare'],
  'Baby & Kids': ['Kids', 'Baby', 'Kids & Baby', 'Baby & Toys', 'Toys'],
  'Sports & Fitness': ['Sports', 'Fitness', 'Sports & Outdoors', 'Garden & Sports'],
  'Automotive': ['Automotives', 'Automotives & Accessories', 'Car & Bike', 'Car & Motorbike', 'Auto Accessories'],
  'Pet Supplies': ['Pets', 'Pet Care', 'Pet Products'],
  'Fragrances': ['Fragrance', 'Perfume'],
  'Jewellery': ['Jewelry'],
  'Garden & Outdoor': ['Garden', 'Gardening'],
  'Fashion': ['Fashion & Beauty', 'Fashion & Lifestyle', 'Clothing', 'Apparel'],

  // Subcategories of the older live catalog (Dec 2026), so their products land
  // in the matching place of the tree instead of beside it.
  // Grocery Fresh
  'Fresh Fruits': ['Fruits'],
  'Fresh Vegetables': ['Vegetables'],
  'Dairy, Bread & Eggs': ['Dairy & Eggs'],
  'Bakery & Cakes': ['Bakery & Breads'],
  'Cuts & Sprouts': ['Fresh Salads & Sprouts'],
  'Meat, Fish & Frozen': ['Meat & Seafood'],
  'Ready to Cook': ['Ready-to-Cook Fresh Meals'],
  // Electronics
  'Smartphones': ['Mobiles & Smartphones'],
  'Laptops': ['Laptops & Tablets'],
  'Computers & Accessories': ['Computer Accessories'],
  'Audio': ['Headphones & Earphones'],
  'Cameras': ['Cameras & Photography'],
  'Wearables': ['Smart Watches & Wearables'],
  'Gaming': ['Gaming Consoles & Accessories'],
  // Kitchen & Appliances
  'Electric Kettles': ['Electric Kettles & Induction Cooktops'],
  'Gas Stoves': ['Gas Stoves & Burners'],
  'Kitchen Storage & Containers': ['Kitchen Storage Containers'],
  'Microwave Ovens': ['Microwaves & OTGs'],
  'Pressure Cookers': ['Pressure Cookers & Steamers'],
  'Kitchen Appliances': ['Small Kitchen Appliances'],
  'Water Purifiers': ['Water Purifiers & Filters'],
  // Fashion & Beauty
  "Men's Clothing": ['Men', 'Mens Clothing'],
  "Women's Clothing": ['Women', 'Womens Clothing'],
  "Kids' Clothing": ['Kids Fashion', 'Kids Clothing'],
  'Kurtas & Kurtis': ['Kurtis'],
  'Watches': ['Watches & Accessories'],
  'Makeup': ['Beauty & Personal Care'],
  // Home & Living
  'Towels': ['Bath Towels & Mats'],
  'Bedsheets': ['Bedsheets & Bedding Sets'],
  'Bath & Cleaning Tools': ['Cleaning Supplies'],
  'Curtains': ['Curtains & Blinds'],
  'Pillows & Cushions': ['Cushions & Covers'],
  'Showpieces & Idols': ['Decor & Showpieces'],
  'Lighting': ['Lighting & Lamps'],
  'Wall Decor & Clocks': ['Wall Art & Clocks'],
  // Body & Care
  'Body Lotions': ['Body Lotions & Moisturizers'],
  'Deodorants': ['Deodorants & Perfumes'],
  'Face Wash & Cleansers': ['Face Wash & Scrubs'],
  'Feminine Hygiene': ['Feminine Hygiene Products'],
  'Hair Oil': ['Hair Oils & Treatments'],
  'Shampoo': ['Shampoos & Conditioners'],
  'Soaps & Body Wash': ['Soaps & Body Washes'],
  'Sunscreen': ['Sunscreens & After Sun Care'],
  // Garden & Sports
  'Cycling': ['Bicycles & Accessories'],
  'Camping & Hiking': ['Camping & Hiking Gear'],
  'Plants & Seeds': ['Outdoor Plants & Seeds'],
  'Gardening Tools': ['Gardening Tools & Equipment'],
  // Automotives & Accessories
  'Car Care & Cleaning': ['Car Care & Cleaning Supplies'],
  'Helmets': ['Helmets & Safety Gear'],
  'Lubricants & Oils': ['Lubricants & Engine Oils'],
  'Riding Gear': ['Riding Gear & Jackets'],
  'Tyres': ['Tyres & Wheels'],
};
