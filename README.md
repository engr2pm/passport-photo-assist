# Passport Photo Assist

A phone web app (PWA) that shows a framing guide over the live camera view, gives live directions to the person taking the picture, then auto-crops a compliant passport photo and checks it. Version 1 supports **US passport** photos.

## What it does

- **Live guide.** Shows the 2 × 2 in photo area, a 1/8 in ruler, the allowed eye band (1⅛–1⅜ in from the bottom) and a head-size ring (1–1⅜ in).
- **Live face tracking.** Marks the top of the head, chin and eyes on screen, and tells the photographer what to fix: *Move closer*, *Aim a little left*, *Straighten the head*, *Keep both eyes open* and so on.
- **Capture.** Auto-capture after the framing holds steady for 1.2 s, a 3-second self-timer, or a manual shutter. You can also upload an existing photo.
- **Auto-crop.** Scales and positions the photo so the head height and eye line land on the spec, then reports the measured values in mm.
- **Automatic checks.** Head height, eye height, resolution, pose (tilt, turn, chin), eyes open and mouth closed, white background, even lighting, exposure and sharpness.
- **Manual checklist.** Covers what a camera can't judge reliably: glasses, head coverings, uniforms, hair over the eyes, and a photo taken within 6 months.
- **Output.**
  - A square digital JPEG (600–1200 px) for online renewal.
  - A 4 × 6 in print sheet at 300 dpi with two copies and cut marks. Print it at 100% size.
- **Offline use.** Works with no connection after the first load. Everything runs on the device and no photo is uploaded anywhere.

## Run it

The camera needs **HTTPS** (or `localhost`). It's a static site with no build step.

```bash
# Local test on a computer with a webcam
cd passport-photo
python3 -m http.server 8000
# open http://localhost:8000
```

To use it on a phone, host the folder on any HTTPS static host:

- **GitHub Pages:** push this folder to a repo, then go to Settings → Pages → deploy from branch.
- **Netlify Drop:** drag the folder onto app.netlify.com/drop.
- **Cloudflare Pages** and **Vercel** also work.

Then open the URL on the phone. In Safari, Share → *Add to Home Screen*; in Chrome, ⋮ → *Install app*.

## Adding a country

Every guide, check and crop is driven by `js/specs.js`. Add an entry with the photo size, head-height range, eye-line range, digital limits, rules and manual checklist. Non-square photos such as 35 × 45 mm need a small change in `solveCrop` and `renderCrop`, which currently assume a square crop.

## Project layout

| Path | Purpose |
|---|---|
| `index.html`, `styles.css` | App shell: home, camera and review screens |
| `js/specs.js` | Country specifications (data) |
| `js/analysis.js` | Face measurement, top-of-hair detection, crop solver, compliance checks, live feedback |
| `js/overlay.js` | Viewfinder guide and the measurement overlay |
| `js/output.js` | Digital JPEG, 4 × 6 sheet, save and share |
| `js/app.js` | Camera, detection loop, screens |
| `vendor/mediapipe/` | MediaPipe Tasks Vision 0.10 (Apache 2.0) with its WASM runtime |
| `models/face_landmarker.task` | MediaPipe Face Landmarker model |
| `models/selfie_multiclass_256x256.tflite` | MediaPipe hair and skin segmentation model, used to find the top of the head |
| `sw.js`, `manifest.webmanifest`, `icons/` | PWA install and offline cache |

## Known limits

- **Top of hair.** The saved photo uses MediaPipe hair and skin segmentation to find it. The live guide scans up from the forehead to where the wall starts, comparing each side of the head to the wall on that side. If neither works, it guesses on the high side, and the head-height check says it was estimated.
- **Glasses.** Not detected automatically; they're on the manual checklist.
- **Browser camera control.** The browser picks focus and exposure. Good light matters more than in the native camera app.
- **Final acceptance.** The State Department decides. Confirm current rules at travel.state.gov before printing.
