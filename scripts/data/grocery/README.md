# The shared grocery list

One card per everyday item and pack size, for small shops that don't write listings: a shop picks
"Parle-G 70 g" and types its price, its quantity and, where the card has none, the MRP on its pack.
Loaded by [`scripts/seedSharedCatalog.js`](../../seedSharedCatalog.js) (`npm run catalog:grocery`).

| File | What |
|---|---|
| `cards/<department>--<section>.json` | 4,205 products, one per line, under their category |
| `brands.json` | which brands any shop may sell (`open`) and which need the brand's permission (`authorised`), with other names for the same brand |
| `drawings/` | the neutral drawing a category lends to items without a photo |

## A product

```json
{"key":"tata-salt-1-kg","brand":"Tata","title":"Tata Salt","size":"1 kg","barcode":"8904043901015","photo":"https://images.openfoodfacts.org/…/front_en.34.400.jpg","starter":true,"from":"openfoodfacts"}
```

- `key`: made from the name and the size once. **Never change it**, also when the name changes: the script finds the card by it.
- `brand`: a brand from `brands.json` that is `open`, or `null` for a product without one (a clay diya, loose rice).
- `size`: what the pack says. It is not repeated in the title.
- `barcode`: only with a right check digit and from a source. Leave it out when you don't know it.
- `photo`, `turn`: a front photo from an open collection; `turn` is how far to turn it clockwise (90, 180, 270).
  From another place under a free licence (Wikimedia Commons): add `photo_credit: {source, licence, page}`.
- `starter`: an everyday item almost every small shop has. Shown first when a shop starts.
- `loose`: sold by weight or piece without a printed MRP. The shop only sets a price.
- `draft`: a real product whose size nobody has checked. It is loaded for staff, not for shops.
- `mrp` + `mrp_source`: only when the source can be named. There are none today: MRPs change with every batch,
  and a wrong one would stop a shop from selling at the right price.
- `from`: where the name and the size come from (below).

`node --test src/tests/seed-catalog.test.mjs` checks all of it: categories, check digits, doubles, brands, forbidden goods.

## Where it comes from

| `from` | Products | Source |
|---|---|---|
| `openfoodfacts`, `openbeautyfacts`, `openproductsfacts`, `openpetfoodfacts` | 3,226 | The open product databases of [Open Food Facts](https://openfoodfacts.org) and its sister projects, products sold in India, export of December 2026. Names and categories are cleaned by hand; every match and every photo was looked at. |
| `own` | 706 | Everyday goods without a brand, written by hand: fresh fruit and vegetables, loose dal and rice, clay diyas, brooms, matkas. |
| `shop page` | 263 | Well-known brands that the open databases lack. That the size exists was seen on the public listing page of an online grocer in December 2026. No text, photo or price was taken. |
| `unchecked` | 10 | Well-known products whose size could not be checked. They are drafts. |

### Licences

- **Photos** of the Open … Facts projects: [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/deed.en). We store a copy (turned upright
  where needed, as WebP) and keep the credit with it (`ProductImage.credit`: source, licence, page of the product). The item's page shows it.
  A photo derived from these stays under the same licence. The packs' own designs and trademarks belong to their makers.
- **Facts** (names, sizes, barcodes) of the Open … Facts projects: [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The website needs one line that says
  so ("Some product details come from Open Food Facts, available under the Open Database License"), and whoever asks for this list gets the
  files in `cards/`: they are under ODbL too.
- **Drawings**: icons from [Phosphor](https://phosphoricons.com), MIT, see `drawings/LICENSE.txt`.

## What is left out, on purpose

- Forbidden here or not for small shops: tobacco, pan masala, alcohol, medicines and balms, fireworks; infant formula, baby food and feeding
  bottles (India bans promoting them); banned single-use plastic.
- Loose edible oil and loose powdered spices: India allows them only packed. Loose common salt, khesari dal.
- Photos that show the back of a pack, are too dark, or look like a brand's or a shop's own picture.
- Products with a readable photo but no readable size.

Small packs (₹5, ₹10, ₹20) change weight often. When a pack says another weight, change `size` here, or the card in Admin ▸ Small shops.
