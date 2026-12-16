`sentry.min.js` is @sentry/browser 8.55.2, bundled from `entry.js` with esbuild 0.24
(`npx esbuild entry.js --bundle --minify --format=iife --target=es2019 --outfile=sentry.min.js`). It exposes only the
functions the app uses on `window.Sentry`. build.py inlines it into the app file.
