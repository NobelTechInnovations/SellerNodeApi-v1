/*
 * Format checks for the Indian ids a seller gives when signing up. They say
 * whether a number can be real (right shape, right check digit, right state),
 * not whether it belongs to this person: that needs a paid KYC service, which
 * Oykloom doesn't have yet. Each *Problem() returns a sentence for the
 * seller, or null when the value is fine.
 */

const B36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export const cleanId = (v) => String(v ?? '').toUpperCase().replace(/[\s-]+/g, '');

/** GST state codes in use (97 other territory, 99 centre). */
export const GST_STATES = Object.freeze({
    '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
    '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', 10: 'Bihar', 11: 'Sikkim',
    12: 'Arunachal Pradesh', 13: 'Nagaland', 14: 'Manipur', 15: 'Mizoram', 16: 'Tripura', 17: 'Meghalaya',
    18: 'Assam', 19: 'West Bengal', 20: 'Jharkhand', 21: 'Odisha', 22: 'Chhattisgarh', 23: 'Madhya Pradesh',
    24: 'Gujarat', 25: 'Daman and Diu', 26: 'Dadra and Nagar Haveli and Daman and Diu', 27: 'Maharashtra',
    28: 'Andhra Pradesh', 29: 'Karnataka', 30: 'Goa', 31: 'Lakshadweep', 32: 'Kerala', 33: 'Tamil Nadu',
    34: 'Puducherry', 35: 'Andaman and Nicobar Islands', 36: 'Telangana', 37: 'Andhra Pradesh', 38: 'Ladakh',
    97: 'Other territory', 99: 'Centre',
});

// 4th letter of a PAN: person, company, HUF, firm, association, trust …
const PAN_SHAPE = /^[A-Z]{3}[ABCEFGHJLPT][A-Z]\d{4}[A-Z]$/;

export function panProblem(value) {
    const v = cleanId(value);
    if (!v) return 'Add your PAN or GSTIN.';
    return PAN_SHAPE.test(v) ? null : 'The PAN doesn’t look right. It has 10 characters, like ABCPE1234F.';
}

/** The 15th character a GSTIN must end with, from its first 14. */
export function gstinCheckChar(first14) {
    let sum = 0;
    let factor = 2;
    for (let i = 13; i >= 0; i -= 1) {
        const n = factor * B36.indexOf(first14[i]);
        factor = factor === 2 ? 1 : 2;
        sum += Math.floor(n / 36) + (n % 36);
    }
    return B36[(36 - (sum % 36)) % 36];
}

export function gstinProblem(value) {
    const v = cleanId(value);
    if (!v) return 'Add your GSTIN or PAN.';
    if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]{3}$/.test(v)) return 'The GSTIN doesn’t look right. It has 15 characters, like 27ABCPE1234F1ZB.';
    if (!GST_STATES[v.slice(0, 2)]) return `The GSTIN starts with ${v.slice(0, 2)}, which isn’t a state code. Check the number.`;
    if (!PAN_SHAPE.test(v.slice(2, 12)) || gstinCheckChar(v.slice(0, 14)) !== v[14]) return 'The GSTIN has a typing mistake: its last character doesn’t match. Copy it from your GST certificate.';
    return null;
}

export const panOfGstin = (value) => cleanId(value).slice(2, 12);

export function ifscProblem(value) {
    const v = cleanId(value);
    if (!v) return 'Add the IFSC code of your bank branch.';
    return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v) ? null : 'The IFSC code doesn’t look right. It has 11 characters, like HDFC0001234.';
}

export function accountProblem(value) {
    const v = String(value ?? '').replace(/\s+/g, '');
    if (!v) return 'Add your bank account number.';
    if (!/^\d{9,18}$/.test(v) || /^(\d)\1+$/.test(v)) return 'The bank account number doesn’t look right. It has 9 to 18 digits.';
    return null;
}

/**
 * GST states a pincode can be in, from its first digits; null when the PIN
 * isn't a place (army post, or not a PIN). A few PIN areas cross a border, so
 * more than one state can be right.
 */
export function statesForPincode(value) {
    const pin = String(value ?? '').trim();
    if (!/^[1-8]\d{5}$/.test(pin)) return null;
    const two = Number(pin.slice(0, 2));
    const three = Number(pin.slice(0, 3));
    if (two === 11) return ['07'];
    if (two <= 13) return two === 10 ? null : ['06', '07'];
    if (two <= 16) return ['03', '04', '06'];
    if (two === 17) return ['02', '03'];
    if (two <= 19) return ['01', '38'];
    if (two <= 28) return (three >= 244 && three <= 249) || three === 262 || three === 263 ? ['05', '09'] : ['09'];
    if (two === 29) return null;
    if (two <= 34) return ['08'];
    if (two === 35) return null;
    if (two <= 39) return three === 396 || three === 362 ? ['24', '25', '26'] : ['24'];
    if (two <= 44) return three === 403 ? ['30'] : ['27'];
    if (two <= 48) return ['23'];
    if (two === 49) return ['22'];
    if (two === 50) return three === 507 ? ['36', '37'] : ['36'];
    if (two <= 53) return three === 533 ? ['28', '37', '34'] : ['28', '37'];
    if (two <= 59) return two < 56 ? null : ['29'];
    if (two <= 66) return two > 64 ? null : (three === 605 || three === 607 || three === 609 ? ['33', '34'] : ['33']);
    if (two <= 69) return three === 682 ? ['32', '31'] : (three === 673 ? ['32', '34'] : ['32']);
    if (two <= 74) {
        if (three === 737) return ['11'];
        if (three === 744) return ['35'];
        return ['19'];
    }
    if (two <= 77) return ['21'];
    if (two === 78) return ['18'];
    if (two === 79) {
        if (three <= 792) return ['12', '18'];
        if (three <= 794) return ['17'];
        return { 795: ['14'], 796: ['15'], 797: ['13'], 798: ['13'], 799: ['16'] }[three] || null;
    }
    return two <= 85 ? ['10', '20'] : null;
}

export function pincodeProblem(value) {
    const v = String(value ?? '').trim();
    if (!v) return 'Add the pincode of your shop or warehouse.';
    if (!/^[1-9]\d{5}$/.test(v)) return 'The pincode must have 6 digits.';
    return statesForPincode(v) || v.startsWith('9') ? null : `${v} isn’t an Indian pincode. Check the number.`;
}

const NAME_NOISE = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'shri', 'smt', 'm', 's', 'the', 'and', 'of', 'pvt', 'private', 'ltd', 'limited', 'llp', 'co', 'company', 'inc',
    'enterprise', 'enterprises', 'traders', 'trader', 'trading', 'store', 'stores', 'shop', 'mart', 'sons', 'brothers', 'bros', 'agency', 'agencies', 'india', 'prop', 'proprietor']);
const words = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);

/** Do two names share a real word ("K SHARMA" and "Kartik Sharma" do)? Company words like Traders don't count. */
export function namesOverlap(a, b) {
    const real = (s) => words(s).filter((w) => w.length > 1 && !NAME_NOISE.has(w));
    const x = real(a);
    const y = new Set(real(b));
    if (!x.length || !y.size) return words(a).join('') === words(b).join('') && words(a).length > 0;
    return x.some((w) => y.has(w)) || x.join('') === [...y].join('');
}
