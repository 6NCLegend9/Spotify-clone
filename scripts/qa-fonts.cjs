// Browser harnesses abort every request they don't fixture. The app CSS they
// inject loads the self-hosted fonts from /fonts/, so serve those from public/
// instead of letting each aborted load surface as a console error.
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function serveAppFonts(page, root = path.resolve(__dirname, '..')) {
  // Registered after the catch-all route, so Playwright runs this one first.
  await page.route('**/fonts/*', (route) => {
    const file = path.join(root, 'public', 'fonts', path.basename(new URL(route.request().url()).pathname));
    return fs.existsSync(file) ? route.fulfill({ path: file, contentType: 'font/woff' }) : route.abort();
  });
};
