# Landing product captures

These screenshots are captured from the local app in an isolated Playwright browser context. The capture script intercepts every API request and uses only synthetic data; it blocks external requests and does not access an existing account. The images show the product at capture time and should be regenerated when its screens change.

From `frontend/`, start the development server on `127.0.0.1:5173`, then run `node scripts/capture-landing-showcase.mjs`. If needed, set `SHOWCASE_CHROME_PATH` to a local Chromium executable. The script produces PNGs; convert them to WebP before publishing. The landing carousel loads only the current image.
