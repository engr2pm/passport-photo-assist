// Country photo specifications.
// Adding a country = adding one object here. All lengths are in millimetres
// and measured on the finished print. The app derives every guide,
// check and crop from these numbers.

export const SPECS = {
  us: {
    id: 'us',
    country: 'United States',
    document: 'Passport',
    flag: '🇺🇸',
    source: 'https://travel.state.gov/content/travel/en/passports/how-apply/photos.html',

    // Finished photo size
    photo: { widthMm: 51, heightMm: 51, label: '2 × 2 in (51 × 51 mm)' },

    // Head height: bottom of chin to top of hair
    head: { minMm: 25, maxMm: 35, targetMm: 30, label: '1 to 1⅜ in (25–35 mm)' },

    // Eye line: measured up from the bottom edge of the photo
    eyes: { fromBottomMinMm: 28, fromBottomMaxMm: 35, label: '1⅛ to 1⅜ in (28–35 mm) from the bottom' },

    background: { color: 'white', label: 'Plain white or off-white, no shadows or patterns' },

    // Digital file rules (online renewal / digital upload)
    digital: { minPx: 600, maxPx: 1200, format: 'image/jpeg', label: 'Square JPEG, 600×600 to 1200×1200 px' },

    rules: {
      glasses: false,      // glasses not allowed since 2016
      neutralExpression: true, // neutral or natural smile, both eyes open
      maxYawDeg: 8,
      maxRollDeg: 5,
      maxPitchDeg: 12,
    },

    // Things the camera cannot check reliably; shown as a checklist
    manualChecks: [
      'Glasses removed',
      'No hat or head covering (unless religious or medical, with a signed statement)',
      'No uniform, camouflage or headphones',
      'Hair not covering the eyes',
      'Photo taken within the last 6 months',
    ],

    // Print layout for a 4 × 6 in drugstore print
    print: { sheetWIn: 6, sheetHIn: 4, dpi: 300, copies: 2 },
  },
};

export const DEFAULT_SPEC = 'us';

// Convert spec millimetres into fractions of the photo (0 = top, 1 = bottom)
export function specGeometry(spec) {
  const H = spec.photo.heightMm;
  return {
    aspect: spec.photo.widthMm / spec.photo.heightMm,
    headMin: spec.head.minMm / H,
    headMax: spec.head.maxMm / H,
    headTarget: spec.head.targetMm / H,
    // eye line as a fraction from the top
    eyeTopMin: 1 - spec.eyes.fromBottomMaxMm / H,
    eyeTopMax: 1 - spec.eyes.fromBottomMinMm / H,
    eyeTarget: 1 - (spec.eyes.fromBottomMinMm + spec.eyes.fromBottomMaxMm) / 2 / H,
  };
}
