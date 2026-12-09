/**
 * A small catalogue with real photos, for reviewing the shop as a buyer sees it:
 * one product with every detail filled in (a white ceramic mug, with an HTML
 * description) and 14 more kitchen and decor items from the same demo pottery
 * shop in Jaipur, so the home page offers, related rows and category grids have
 * something to show. Also one sponsored-listing campaign for them.
 *
 *   node scripts/seedShowcaseProduct.js            dry run: prints what it would add
 *   node scripts/seedShowcaseProduct.js --write    adds / refreshes them (safe to run again)
 *   node scripts/seedShowcaseProduct.js --remove   deletes everything it added (--remove --write to apply)
 *
 * Writes the seller database only (SELLER_DB_URI). A running seller-service passes it to
 * buyer-service through the catalog change feed. Every document carries seed_tag
 * "oykloom-showcase" so it can be removed cleanly. The shop and brand are made up.
 *
 * Photos: Unsplash, free to use under the Unsplash License (https://unsplash.com/license),
 * shown straight from images.unsplash.com. Each product lists its photo pages (`credits`).
 */
export const SEED_TAG = 'oykloom-showcase';

const photo = (id) => `https://images.unsplash.com/photo-${id}?auto=format&fit=max&w=1000&q=80`;
const page = (id) => `https://unsplash.com/photos/${id}`;

export const SHOWCASE_SHOP = {
    key: 'showcase-jaipur', name: 'Kumhar Craft Studio', phone: '7000009001',
    address: 'Malviya Industrial Area, Jaipur', city: 'Jaipur', pincode: '302017',
    at: [26.8540, 75.8200], km: 12, // [lat, lng]: covers central Jaipur for same-day delivery
};

const BRAND = 'Kumhar Craft';
const MAKER = 'Kumhar Craft Studio, Malviya Industrial Area, Jaipur, Rajasthan 302017';
const DEMO_NOTE = '<p><em>Demo listing for reviewing the shop. Photos: Unsplash.</em></p>';

/** The fully detailed product. */
const MUG = {
    product_id: 'SHOWCASE-MUG-350',
    title: 'Kumhar Craft Classic White Ceramic Coffee Mug, 350 ml, Microwave and Dishwasher Safe',
    category: 'Glassware & Drinkware', // Home & Kitchen › Kitchen & Dining (seedTaxonomy.js)
    mrp: 399, price: 299, stock: 25,
    weight: 420, // packed weight in grams: decides the delivery fee
    images: [
        '1643946404043-178456b0e3f8', '1616241673111-508b4662c707', '1605714363694-cb8b2aac4be6',
        '1616241673347-67fb5dfa3167', '1605714196241-00bf7a8fe7bb', '1655174570909-48d061c2e882',
    ],
    credits: ['6TjDbd5PNTU', 'he_xuL-CyyI', 'mNuh3Sy-3QI', 'zYs06jGwx7Y', 'VVcggzlkYgE', 'aZF_YlN7wL4'],
    // Shown under Specifications, in this order.
    attributes: [
        ['Material', 'Stoneware ceramic'],
        ['Color', 'White'],
        ['Finish', 'Glossy glaze'],
        ['Capacity', '350 ml'],
        ['Number of Pieces', '1'],
        ['Dimensions', '8.5 cm wide (12 cm with handle) × 10 cm high'],
        ['Item Weight', '330 g'],
        ['Microwave Safe', 'Yes'],
        ['Dishwasher Safe', 'Yes'],
        ['Lead-free Glaze', 'Yes'],
        ['Net Quantity', '1 mug'],
        ['Generic Name', 'Coffee mug'],
        ['Country of Origin', 'India'],
    ],
    keywords: ['coffee mug', 'tea mug', 'chai cup', 'ceramic mug', 'white mug', 'microwave safe mug', 'kitchen', 'drinkware'],
    description: [
        '<p>A classic everyday mug for your morning coffee, evening chai or hot chocolate. Thick stoneware walls keep drinks warm for longer, and the rounded C-shaped handle fits three fingers comfortably.</p>',
        '<h3>Why you will like it</h3>',
        '<ul>',
        '<li><strong>350 ml capacity:</strong> a full cup of coffee or a large chai, with room for milk.</li>',
        '<li><strong>Microwave and dishwasher safe:</strong> reheat and clean it without a second thought.</li>',
        '<li><strong>Lead-free, food-safe glaze:</strong> a smooth glossy finish that does not hold stains or smells.</li>',
        '<li><strong>Steady base:</strong> a wide, flat foot that sits firmly on a desk or tray.</li>',
        '<li><strong>Plain white:</strong> matches any kitchen and is easy to personalise with paint or print.</li>',
        '</ul>',
        '<h3>What is in the box</h3>',
        '<p>1 white ceramic mug, 350 ml, wrapped in a paper sleeve inside a corrugated box.</p>',
        '<h3>Care</h3>',
        '<ul>',
        '<li>Wash before first use.</li>',
        '<li>Avoid sudden temperature changes, such as pouring boiling water into a mug straight from the fridge.</li>',
        '<li>Do not heat on a stove or open flame.</li>',
        '</ul>',
        DEMO_NOTE,
    ].join(''),
    // The seller's own HTML section ("From the seller" on the product page).
    html_description: [
        '<h2>Made for slow mornings</h2>',
        '<div class="cols-2">',
        `<figure><img src="${photo('1605714363694-cb8b2aac4be6')}" alt="The white mug on a wooden board"><figcaption>Thick stoneware keeps your chai hot for longer.</figcaption></figure>`,
        '<div><h3>Thick walls, warm drinks</h3><p>Each mug is pressed from stoneware clay and glazed twice, so the walls are thick enough to hold heat and the surface stays smooth.</p>',
        '<ul><li>Holds a full 350 ml</li><li>Handle fits three fingers</li><li>Flat, glazed base that does not scratch tables</li></ul></div>',
        '</div>',
        '<div class="cols-3">',
        '<div><h4>Microwave safe</h4><p>Reheat your coffee in the same cup.</p></div>',
        '<div><h4>Dishwasher safe</h4><p>The glaze stays glossy wash after wash.</p></div>',
        '<div><h4>Lead-free glaze</h4><p>Food-safe, with no lead or cadmium.</p></div>',
        '</div>',
        '<h3>Size guide</h3>',
        '<table><thead><tr><th>Capacity</th><th>Height</th><th>Width</th><th>Weight</th></tr></thead>',
        '<tbody><tr><td>350 ml</td><td>10 cm</td><td>8.5 cm (12 cm with handle)</td><td>330 g</td></tr></tbody></table>',
    ].join(''),
};

// [product_id, title, category, mrp, price, stock, packed g, [photo ids], [photo pages], [[spec, value]], intro, [highlights]]
const MORE = [
    ['SHOWCASE-MUG-GREY-300', 'Kumhar Craft Stoneware Coffee Mug, Ash Grey, 300 ml', 'Glassware & Drinkware', 449, 349, 30, 400,
        ['1495100497150-fe209c585f50'], ['n42ogaQn32o'],
        [['Material', 'Stoneware ceramic'], ['Color', 'Ash grey'], ['Capacity', '300 ml'], ['Number of Pieces', '1'], ['Microwave Safe', 'Yes'], ['Dishwasher Safe', 'Yes']],
        'A speckled ash-grey glaze over a raw clay base, for a mug that feels hand-made.', ['300 ml', 'Microwave and dishwasher safe', 'Speckled matte glaze']],
    ['SHOWCASE-TUMBLER-6', 'Kumhar Craft Clear Glass Tumblers, 300 ml, Set of 6', 'Glassware & Drinkware', 699, 499, 40, 1400,
        ['1643114451805-f14ea7bb0dfb'], ['fiN073Jt5L8'],
        [['Material', 'Soda-lime glass'], ['Color', 'Clear'], ['Capacity', '300 ml'], ['Number of Pieces', '6'], ['Dishwasher Safe', 'Yes']],
        'Tall, thin-rimmed tumblers for water, juice or lassi.', ['Set of 6, 300 ml each', 'Dishwasher safe', 'Heavy base that does not tip']],
    ['SHOWCASE-COPPER-JUG', 'Kumhar Craft Hammered Copper Jug, 1.5 L', 'Glassware & Drinkware', 1799, 1299, 15, 900,
        ['1788713082189-a6f9672df7f4'], ['dvbe-3Q6jMU'],
        [['Material', 'Pure copper'], ['Finish', 'Hand-hammered'], ['Capacity', '1.5 L'], ['Number of Pieces', '1']],
        'A hand-hammered copper jug for drinking water, or for flowers on the table.', ['1.5 L', 'Hand-hammered pure copper', 'Wash by hand; polish with lemon and salt']],
    ['SHOWCASE-PLATE-WHITE-4', 'Kumhar Craft White Stoneware Dinner Plates, 10.5 inch, Set of 4', 'Dinnerware & Serveware', 1299, 899, 20, 3200,
        ['1591632288574-a387f820a1ca', '1614548539644-ef528186523a'], ['Z2zmQlZL_3U', 'LSph4t5At1k'],
        [['Material', 'Stoneware ceramic'], ['Color', 'White'], ['Size', '10.5 inch (27 cm)'], ['Number of Pieces', '4'], ['Microwave Safe', 'Yes'], ['Dishwasher Safe', 'Yes']],
        'Plain white dinner plates with a low rim, for everyday meals and for guests.', ['Set of 4, 10.5 inch', 'Microwave and dishwasher safe', 'Chip-resistant rim']],
    ['SHOWCASE-PLATE-RIM-2', 'Kumhar Craft Brown-Rim Stoneware Dinner Plates, 10 inch, Set of 2', 'Dinnerware & Serveware', 899, 649, 18, 1700,
        ['1705948731485-6e4c6c180d0d'], ['CYOHbJ4L03s'],
        [['Material', 'Stoneware ceramic'], ['Color', 'White with brown rim'], ['Size', '10 inch (25 cm)'], ['Number of Pieces', '2'], ['Dishwasher Safe', 'Yes']],
        'A white glaze that stops short of a raw brown rim, for a rustic table.', ['Set of 2, 10 inch', 'Dishwasher safe', 'Raw clay rim']],
    ['SHOWCASE-BOWL-WHITE', 'Kumhar Craft White Ceramic Serving Bowl, 1.2 L', 'Dinnerware & Serveware', 599, 449, 25, 900,
        ['1761830476467-0ff86dbcc75d', '1530006498959-b7884e829a04'], ['ka8gj7iAMMk', 'bgIO-u4GEfI'],
        [['Material', 'Ceramic'], ['Color', 'White'], ['Capacity', '1.2 L'], ['Number of Pieces', '1'], ['Microwave Safe', 'Yes'], ['Dishwasher Safe', 'Yes']],
        'A deep serving bowl for dal, curries or salad.', ['1.2 L', 'Microwave and dishwasher safe', 'Wide rim, easy to hold']],
    ['SHOWCASE-BOWL-PAINTED', 'Kumhar Craft Hand-painted Ceramic Salad Bowl, 2 L', 'Dinnerware & Serveware', 1099, 799, 12, 1300,
        ['1552740844-4f8a8206c68d'], ['BgIOYG835og'],
        [['Material', 'Ceramic'], ['Color', 'Terracotta and white'], ['Capacity', '2 L'], ['Number of Pieces', '1'], ['Dishwasher Safe', 'No, wash by hand']],
        'Painted by hand, so no two bowls are quite the same.', ['2 L', 'Hand-painted', 'Wash by hand']],
    ['SHOWCASE-TEAPOT-WHITE', 'Kumhar Craft White Ceramic Teapot, 800 ml', 'Dinnerware & Serveware', 999, 699, 16, 1000,
        ['1683558654439-8b9986cbf1dd'], ['IFPMKh8C02I'],
        [['Material', 'Ceramic'], ['Color', 'White'], ['Capacity', '800 ml'], ['Number of Pieces', '1'], ['Dishwasher Safe', 'Yes']],
        'A round teapot that pours four cups of chai without dripping.', ['800 ml, about 4 cups', 'Drip-free spout', 'Lid stays put while pouring']],
    ['SHOWCASE-TEAPOT-FLORAL', 'Kumhar Craft Floral Porcelain Teapot, 600 ml', 'Dinnerware & Serveware', 1199, 899, 10, 900,
        ['1787074632746-e00acb657954'], ['jXDp_Qd3iQI'],
        [['Material', 'Porcelain'], ['Color', 'White with floral print'], ['Capacity', '600 ml'], ['Number of Pieces', '1']],
        'A white porcelain teapot with a hand-applied floral print, for afternoon tea.', ['600 ml, about 3 cups', 'Floral print', 'Wash by hand']],
    ['SHOWCASE-VASE-SET3', 'Kumhar Craft Clay Bud Vases, Set of 3', 'Showpieces & Idols', 799, 599, 22, 1200,
        ['1631125915902-d8abe9225ff2'], ['zeGT9j4ltRA'],
        [['Material', 'Terracotta clay'], ['Color', 'Natural brown'], ['Size', '12, 15 and 18 cm'], ['Number of Pieces', '3']],
        'Three small clay vases in different heights, for single stems or dried flowers.', ['Set of 3', 'Natural terracotta', 'For dried or fresh stems']],
    ['SHOWCASE-VASE-RING', 'Kumhar Craft Ring Ceramic Vase, White, 20 cm', 'Showpieces & Idols', 999, 749, 14, 900,
        ['1643569556871-91ec60671ed7'], ['giRMqme_f-Q'],
        [['Material', 'Ceramic'], ['Color', 'Matte white'], ['Size', '20 cm'], ['Number of Pieces', '1']],
        'A doughnut-shaped vase that looks good with or without flowers.', ['20 cm', 'Matte white finish', 'Water-tight inside']],
    ['SHOWCASE-VASE-ROUND', 'Kumhar Craft Round Ceramic Vase, Matte White, 22 cm', 'Showpieces & Idols', 899, 649, 14, 1000,
        ['1612196808214-b8e1d6145a8c'], ['WUrXahlyjBo'],
        [['Material', 'Ceramic'], ['Color', 'Matte white'], ['Size', '22 cm'], ['Number of Pieces', '1']],
        'A rounded vase with a narrow neck, for a few long leaves or branches.', ['22 cm', 'Matte white finish', 'Water-tight inside']],
    ['SHOWCASE-PLANTER-8', 'Kumhar Craft Terracotta Planter with Drainage Hole, 8 inch', 'Pots & Planters', 549, 399, 35, 1800,
        ['1762755647813-017e128a4ba0'], ['TSKYvXf1d4M'],
        [['Material', 'Terracotta clay'], ['Color', 'Natural terracotta'], ['Size', '8 inch (20 cm)'], ['Number of Pieces', '1']],
        'A breathable clay pot with a drainage hole, for indoor plants.', ['8 inch', 'Drainage hole', 'Breathable clay keeps roots healthy']],
    ['SHOWCASE-AMPHORA', 'Kumhar Craft Terracotta Amphora Pot, 40 cm', 'Pots & Planters', 1499, 1099, 8, 3500,
        ['1618722060945-b87f7326995b'], ['7JqR7Vdv8aQ'],
        [['Material', 'Terracotta clay'], ['Color', 'Brown'], ['Size', '40 cm'], ['Number of Pieces', '1']],
        'A tall amphora-shaped pot for a corner of the living room or the balcony.', ['40 cm tall', 'Hand-thrown terracotta', 'For indoor or covered outdoor use']],
    ['SHOWCASE-DIYA-12', 'Kumhar Craft Handmade Clay Diyas, Set of 12', 'Candles & Diyas', 399, 249, 60, 900,
        ['1759927576675-995b95ff53ed', '1761472602429-303198849d12'], ['172BvYJ4IwY', 'CanSw6eIdpM'],
        [['Material', 'Terracotta clay'], ['Color', 'Natural terracotta'], ['Size', '7 cm across'], ['Number of Pieces', '12']],
        'Wheel-thrown clay diyas for Diwali, puja or an evening on the balcony.', ['Set of 12', 'Hand-thrown and kiln-fired', 'Soak in water before first use so the clay holds the oil']],
    ['SHOWCASE-DIYA-AKHAND', 'Kumhar Craft Large Clay Akhand Diya, 4 inch', 'Candles & Diyas', 299, 199, 40, 500,
        ['1794991771414-8e81b7ff5bde'], ['R2UcE41oEFw'],
        [['Material', 'Terracotta clay'], ['Color', 'Natural terracotta'], ['Size', '4 inch (10 cm)'], ['Number of Pieces', '1']],
        'A deep, wide diya that holds enough oil to burn through the night.', ['4 inch', 'Deep bowl, burns for hours', 'Kiln-fired clay']],
    ['SHOWCASE-HANDI-2L', 'Kumhar Craft Clay Cooking Handi with Lid, 2 L', 'Cookware', 899, 649, 20, 2200,
        ['1790173907491-9246272c776d'], ['RudE0lOoDHs'],
        [['Material', 'Terracotta clay'], ['Color', 'Natural brown'], ['Capacity', '2 L'], ['Number of Pieces', '2']],
        'A clay handi with a lid for slow-cooked dal, biryani and curries, on gas or in the oven.', ['2 L, with lid', 'For gas, oven and microwave', 'Season with oil before first use']],
    ['SHOWCASE-CLAY-BOWLS-4', 'Kumhar Craft Terracotta Cooking Bowls, 500 ml, Set of 4', 'Cookware', 799, 599, 24, 1600,
        ['1792842519624-884433864f9b'], ['vLDDn-iGckY'],
        [['Material', 'Terracotta clay'], ['Color', 'Terracotta with black inside'], ['Capacity', '500 ml'], ['Number of Pieces', '4']],
        'Small clay bowls that go from the stove to the table, for curd, kheer and single servings.', ['Set of 4, 500 ml each', 'Oven and microwave safe', 'Glazed black inside']],
    ['SHOWCASE-CANISTER-2', 'Kumhar Craft Stoneware Storage Canisters with Lids, Grey, Set of 2', 'Kitchen Storage & Containers', 999, 749, 18, 1500,
        ['1523976714396-3ee195e3b3a1'], ['oiZAQvxTcYQ'],
        [['Material', 'Stoneware ceramic'], ['Color', 'Grey'], ['Capacity', '750 ml and 1 L'], ['Number of Pieces', '2']],
        'Two lidded stoneware canisters for tea, sugar, coffee or dry snacks.', ['Set of 2: 750 ml and 1 L', 'Tight-fitting lids', 'Food safe glaze inside']],
    ['SHOWCASE-BLUE-JAR', 'Kumhar Craft Jaipur Blue Pottery Storage Jar, 1 L', 'Kitchen Storage & Containers', 1299, 949, 10, 1100,
        ['1723779233992-74944a7c21ba'], ['D-r9BfWwiW0'],
        [['Material', 'Ceramic'], ['Color', 'Blue and white'], ['Capacity', '1 L'], ['Number of Pieces', '1']],
        'A hand-painted blue and white jar in the Jaipur blue pottery style, for pickles, dry fruit or the shelf.', ['1 L', 'Hand-painted', 'Wash by hand']],
    ['SHOWCASE-LAMP-WHITE', 'Kumhar Craft Ceramic Table Lamp, White, with Linen Shade', 'Lamps', 2499, 1899, 8, 2400,
        ['1579326882518-21eaa7893b02'], ['nPyUKODwjD8'],
        [['Material', 'Ceramic base, linen shade'], ['Color', 'White'], ['Size', '45 cm tall'], ['Wattage', 'Up to 40 W (E27 bulb, not included)'], ['Number of Pieces', '1']],
        'A white ceramic lamp with a soft linen shade, for a bedside table or a reading corner.', ['45 cm tall', 'E27 holder, bulb not included', '1.5 m cable with switch']],
    ['SHOWCASE-LAMP-BLUE', 'Kumhar Craft Table Lamp with Blue Fabric Shade', 'Lamps', 1999, 1499, 9, 2000,
        ['1735807026641-dc0b979564bd'], ['JjYpCtJ7GIs'],
        [['Material', 'Ceramic base, cotton shade'], ['Color', 'Blue'], ['Size', '40 cm tall'], ['Wattage', 'Up to 40 W (E27 bulb, not included)'], ['Number of Pieces', '1']],
        'A table lamp with a deep blue shade that throws a warm pool of light.', ['40 cm tall', 'E27 holder, bulb not included', '1.5 m cable with switch']],
    ['SHOWCASE-SOAP-BLUE', 'Kumhar Craft Ceramic Soap Dispenser, White and Blue, 350 ml', 'Bathroom Accessories', 699, 499, 30, 600,
        ['1616622236995-cb00e537365e'], ['x-lYWjCwgcc'],
        [['Material', 'Ceramic, steel pump'], ['Color', 'White and blue'], ['Capacity', '350 ml'], ['Number of Pieces', '1']],
        'A ceramic pump bottle for hand wash, lotion or dish soap.', ['350 ml', 'Rust-proof pump', 'Refill from the top']],
    ['SHOWCASE-SOAP-BLACK', 'Kumhar Craft Ceramic Soap Dispenser, White with Black Pump, 300 ml', 'Bathroom Accessories', 649, 449, 30, 550,
        ['1607077880250-e0102204c804'], ['op5CITfOc5w'],
        [['Material', 'Ceramic, steel pump'], ['Color', 'White with black pump'], ['Capacity', '300 ml'], ['Number of Pieces', '1']],
        'A plain white pump bottle with a matte black pump, for the bathroom or kitchen sink.', ['300 ml', 'Matte black pump', 'Refill from the top']],
    ['SHOWCASE-CUSHION-EMB', 'Kumhar Craft Embroidered Cushion Covers, 16 x 16 inch, Set of 2', 'Pillows & Cushions', 1199, 799, 20, 400,
        ['1785064038559-10e0ad8036de'], ['0PUbOF67oUc'],
        [['Material', 'Cotton with zari embroidery'], ['Color', 'Multicolour'], ['Size', '16 x 16 inch (40 x 40 cm)'], ['Number of Pieces', '2']],
        'Cushion covers embroidered with birds and flowers in gold thread.', ['Set of 2 covers, fillers not included', 'Hidden zip', 'Dry clean or gentle hand wash']],
    ['SHOWCASE-CUSHION-STRIPE', 'Kumhar Craft Striped Cotton Cushion Cover, 16 x 16 inch', 'Pillows & Cushions', 499, 349, 25, 250,
        ['1575276510804-32118376a853'], ['j1-jgAUUjQk'],
        [['Material', 'Cotton'], ['Color', 'White, red and black'], ['Size', '16 x 16 inch (40 x 40 cm)'], ['Number of Pieces', '1']],
        'A woven cotton cover with bold red and black stripes.', ['1 cover, filler not included', 'Hidden zip', 'Machine wash cold']],
    ['SHOWCASE-CLOCK-ROUND', 'Kumhar Craft Round Wall Clock, Silent Sweep, 30 cm', 'Wall Decor & Clocks', 1299, 899, 12, 900,
        ['1563861826100-9cb868fdbe1c'], ['L0xOtAnv94Y'],
        [['Material', 'Metal frame, glass front'], ['Color', 'Black and white'], ['Size', '30 cm across'], ['Number of Pieces', '1']],
        'A clean, easy-to-read wall clock with a silent sweep movement that does not tick.', ['30 cm', 'Silent, no ticking', 'Runs on one AA battery (not included)']],
    ['SHOWCASE-CLOCK-MIN', 'Kumhar Craft Minimal Wall Clock, 25 cm', 'Wall Decor & Clocks', 999, 699, 12, 700,
        ['1564091880021-bb02f2b2928d'], ['1RGvrDGu9kA'],
        [['Material', 'Wood and metal'], ['Color', 'White'], ['Size', '25 cm across'], ['Number of Pieces', '1']],
        'A minimal clock face with slim hands, for a study or a bedroom.', ['25 cm', 'Silent sweep movement', 'Runs on one AA battery (not included)']],
    ['SHOWCASE-LANTERN-PAIR', 'Kumhar Craft Moroccan Metal Lanterns, Set of 2', 'Decorative Lights', 1999, 1499, 10, 1800,
        ['1789500154681-c4f844eb2b86'], ['zHlK_aMLRQ4'],
        [['Material', 'Iron with cut-out pattern'], ['Color', 'Antique black'], ['Size', '25 and 32 cm tall'], ['Number of Pieces', '2']],
        'Cut-metal lanterns that throw patterned light on the walls, for a tea-light or an LED candle.', ['Set of 2', 'Hang or stand', 'Tea-light or LED candle (not included)']],
    ['SHOWCASE-LANTERN-BRASS', 'Kumhar Craft Hanging Brass Lantern, 30 cm', 'Decorative Lights', 1699, 1299, 8, 1200,
        ['1760727467204-981086f6adfc'], ['OMYGXKutgas'],
        [['Material', 'Brass'], ['Color', 'Antique brass'], ['Size', '30 cm tall'], ['Number of Pieces', '1']],
        'A hand-finished brass lantern with a hanging chain, for a balcony, porch or puja corner.', ['30 cm, with 50 cm chain', 'E14 holder, bulb not included', 'Wipe with a dry cloth']],
    ['SHOWCASE-RUG-STRIPE', 'Kumhar Craft Handwoven Cotton Dhurrie, Striped, 4 x 6 ft', 'Carpets & Rugs', 2499, 1799, 10, 2500,
        ['1762356317094-5826049a3641'], ['a1tgG6CLEyw'],
        [['Material', 'Cotton'], ['Color', 'Black and natural'], ['Size', '4 x 6 ft (120 x 180 cm)'], ['Number of Pieces', '1']],
        'A flat-woven cotton dhurrie from Jaipur weavers, reversible and easy to wash.', ['4 x 6 ft', 'Handwoven, reversible', 'Machine wash cold or dry clean']],
    ['SHOWCASE-RUG-ROUND', 'Kumhar Craft Round Cotton Rug with Fringe, 4 ft', 'Carpets & Rugs', 1999, 1399, 10, 1800,
        ['1745905308908-25f35bacd146'], ['XHAcarASJJE'],
        [['Material', 'Cotton'], ['Color', 'Multicolour'], ['Size', '4 ft (120 cm) across'], ['Number of Pieces', '1']],
        'A bright round rug with a tassel fringe, for a reading nook or a kid\'s room.', ['4 ft across', 'Handwoven cotton', 'Shake out; spot clean']],
].map(([product_id, title, category, mrp, price, stock, weight, images, credits, attributes, intro, highlights]) => ({
    product_id, title, category, mrp, price, stock, weight, images, credits,
    attributes: [...attributes, ['Country of Origin', 'India']],
    keywords: [category.toLowerCase(), ...title.toLowerCase().replace(/^kumhar craft /, '').split(/,\s*/).slice(0, 1)],
    description: `<p>${intro}</p><ul>${highlights.map((h) => `<li>${h}</li>`).join('')}</ul>${DEMO_NOTE}`,
    html_description: '',
}));

export const SHOWCASE_PRODUCTS = [MUG, ...MORE];

/** A sponsored-listing campaign from the demo shop: real campaign data, sandbox only. */
export const SHOWCASE_CAMPAIGN = {
    name: 'Kitchen & dining picks',
    product_ids: ['SHOWCASE-TUMBLER-6', 'SHOWCASE-COPPER-JUG', 'SHOWCASE-TEAPOT-WHITE', 'SHOWCASE-PLATE-WHITE-4', 'SHOWCASE-VASE-RING'],
    keywords: ['mug', 'glass', 'teapot', 'plates', 'vase'],
    cpc_bid: 5, daily_budget: 500,
};

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** db: a MongoDB driver Db for the seller database. bson: { ObjectId, Decimal128 } from that driver. */
export async function seedShowcaseProduct(db, { write = false, bson, log = console.log } = {}) {
    const { ObjectId, Decimal128 } = bson;
    const col = (n) => db.collection(n);
    const now = new Date();
    const shop = SHOWCASE_SHOP;

    const catCache = new Map();
    const categoryOf = async (name) => {
        if (!catCache.has(name)) {
            catCache.set(name, await col('categories').findOne({ name, status: 'active' })
                || await col('categories').findOne({ status: 'active', name: { $regex: /kitchen|home/i } }));
        }
        return catCache.get(name);
    };
    const attrCache = new Map();
    const attributeId = async (name) => {
        if (!attrCache.has(name)) {
            const a = await col('attributes').findOne({ name: { $regex: `^${escapeRe(name)}$`, $options: 'i' } }, { projection: { _id: 1 } });
            attrCache.set(name, a?._id ?? null);
        }
        return attrCache.get(name);
    };

    log(`${write ? '+' : '~'} ${shop.name}, ${shop.city} (${shop.km} km same-day zone)`);
    for (const p of SHOWCASE_PRODUCTS) {
        const category = await categoryOf(p.category);
        log(`${write ? '+' : '~'} ${p.product_id}: ₹${p.price} (MRP ₹${p.mrp}), ${p.images.length} photo(s), ${p.attributes.length} specs, ${category?.name || 'no category found'}`);
    }
    log(`${write ? '+' : '~'} sponsored campaign "${SHOWCASE_CAMPAIGN.name}" for ${SHOWCASE_CAMPAIGN.product_ids.length} products`);
    if (!write) return { products: SHOWCASE_PRODUCTS.length };

    await col('users').updateOne({ seed_key: `seller:${shop.key}` }, {
        $setOnInsert: { _id: new ObjectId(), phone: shop.phone, createdAt: now },
        $set: { name: shop.name, email: `demo.${shop.key}@example.com`, status: 'active', profile_complete: true, seed_tag: SEED_TAG, updatedAt: now },
    }, { upsert: true });
    const seller = await col('users').findOne({ seed_key: `seller:${shop.key}` });
    const point = { type: 'Point', coordinates: [shop.at[1], shop.at[0]] };
    await col('sellerbusinessdetails').updateOne({ seller_id: seller._id }, {
        $set: { seller_id: seller._id, business_name: shop.name, store_name: shop.name, business_address: shop.address, city: shop.city, pincode: shop.pincode, location: point, seed_tag: SEED_TAG, updatedAt: now },
        $setOnInsert: { createdAt: now },
    }, { upsert: true });
    await col('serviceablezones').updateOne({ seller_id: seller._id }, {
        $set: { seller_id: seller._id, seller_info: { name: shop.name, business_address: shop.address, pincode: shop.pincode }, location: point, radius: shop.km * 1000, is_active: true, status: 'active', seed_tag: SEED_TAG, updatedAt: now },
        $setOnInsert: { createdAt: now },
    }, { upsert: true });

    for (const p of SHOWCASE_PRODUCTS) {
        const pid = p.product_id;
        const category = await categoryOf(p.category);
        await col('products').updateOne({ product_id: pid }, {
            $setOnInsert: { _id: new ObjectId(), product_id: pid, createdAt: now },
            $set: { unified_sku: `U-${pid}`, slug: `${slugify(p.title)}-${pid.toLowerCase()}`, slug_hash: pid.toLowerCase().replace(/-/g, ''), brand: BRAND, status: 'published', type: 'simple', condition: 'new', category_id: category?._id ?? null, deleted_at: null, seed_tag: SEED_TAG, updatedAt: now },
        }, { upsert: true });
        const product = await col('products').findOne({ product_id: pid }, { projection: { _id: 1 } });
        const set = (c, doc) => col(c).updateOne({ product_id: pid }, { $set: { product_id: pid, ...doc, seed_tag: SEED_TAG, updatedAt: now }, $setOnInsert: { createdAt: now } }, { upsert: true });
        await set('productdescriptions', { title: p.title, description: p.description, html_description: p.html_description || '', meta_details: p.keywords, language: 'en' });
        await set('productprices', { mrp: Decimal128.fromString(p.mrp.toFixed(2)), selling_price: Decimal128.fromString(p.price.toFixed(2)) });
        const attributes = [];
        for (const [name, value] of p.attributes) attributes.push({ attributeId: await attributeId(name), name, value });
        await set('productmetas', {
            stock: p.stock, weight: p.weight, has_variations: false,
            brand_details: { name: BRAND, manufacturer: MAKER, packer: MAKER },
            attributes,
        });
        const urls = p.images.map(photo);
        await set('productimages', { thumbnail_image: urls[0], gallery_images: urls.slice(1), credits: p.credits.map(page) });
        await set('productsellerskus', { product: product._id, seller_id: seller._id, snapzo_sku: `SNPZ-${pid}` });
    }

    const c = SHOWCASE_CAMPAIGN;
    await col('adcampaigns').updateOne({ seed_tag: SEED_TAG, seller_id: seller._id }, {
        $set: { name: c.name, product_ids: c.product_ids, placements: ['search', 'category'], keywords: c.keywords, cpc_bid: c.cpc_bid, daily_budget: c.daily_budget, status: 'active', end_date: null, budget_exhausted_on: null, quality_score: 1, seed_tag: SEED_TAG, updatedAt: now },
        $setOnInsert: { _id: new ObjectId(), seller_id: seller._id, start_date: now, createdAt: now },
    }, { upsert: true });

    log(`Seeded ${SHOWCASE_PRODUCTS.length} showcase products, their shop and one sponsored campaign.`);
    return { products: SHOWCASE_PRODUCTS.length };
}

export async function removeShowcaseProduct(db, { write = false, log = console.log } = {}) {
    const collections = ['users', 'sellerbusinessdetails', 'serviceablezones', 'products', 'productdescriptions', 'productprices', 'productmetas', 'productimages', 'productsellerskus', 'adcampaigns'];
    let total = 0;
    for (const c of collections) {
        const count = await db.collection(c).countDocuments({ seed_tag: SEED_TAG });
        if (!count) continue;
        total += count;
        log(`${write ? '-' : '~'} ${c}: ${count}`);
        if (write) await db.collection(c).deleteMany({ seed_tag: SEED_TAG });
    }
    log(`${write ? 'Removed' : 'Would remove'} ${total} showcase documents.`);
    return total;
}

// CLI
if (import.meta.url === `file://${process.argv[1]}`) {
    const { default: mongoose } = await import('mongoose');
    await import('dotenv/config');
    const uri = process.env.SELLER_DB_URI || process.env.MONGO_URI;
    if (!uri) { console.error('SELLER_DB_URI (or MONGO_URI) is not set'); process.exit(1); }
    const write = process.argv.includes('--write');
    await mongoose.connect(uri);
    const db = mongoose.connection.db;
    try {
        if (process.argv.includes('--remove')) await removeShowcaseProduct(db, { write });
        else await seedShowcaseProduct(db, { write, bson: mongoose.mongo });
        if (!write) console.log('Dry run. Add --write to apply.');
    } finally {
        await mongoose.disconnect();
    }
}
