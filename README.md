# PixWebp — Multi Image to WebP

Convert multiple JPG, PNG, GIF, BMP or WebP images to WebP entirely in the browser (no server upload).

## Features

- Drag & drop or select multiple files (files added while a conversion is running are queued)
- WebP quality slider and max width / height (aspect ratio preserved)
- Per-image download or one ZIP of all converted files
- Shows original vs WebP size and percentage saved
- Clear errors for corrupt files, oversized images and browsers that cannot encode WebP

## Scripts

```bash
npm install
npm run dev        # start dev server on http://localhost:5173
npm run build      # production build to dist/
npm run preview    # serve the production build
npm run lint       # oxlint
npm run test:self  # unit + Playwright browser tests (needs the dev server running)
```

`test:self` uses `APP_URL` (default `http://localhost:5173/`). To test the production build:
`npm run build && npm run preview` then `APP_URL=http://localhost:4173/ npm run test:self`.

## Notes

- Animated GIFs are converted using their first frame only.
- WebP encoding needs Chrome, Edge or Firefox. Older Safari versions cannot create WebP from a canvas; the app shows an error instead of saving a fake `.webp`.
- Deployed on Vercel via `vercel.json` (Vite build, `dist/` output).
