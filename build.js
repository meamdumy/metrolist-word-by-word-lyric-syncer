// Builds index.html (standalone site, e.g. GitHub Pages) and dist/artifact.html (body-only page) from src/.
// Usage: node build.js
const fs = require('fs');
const path = require('path');

const src = (f) => fs.readFileSync(path.join(__dirname, 'src', f), 'utf8');
const page = src('page.html').replace('/*CORE*/', () => src('core.js').trim());
const [head, body] = page.split('<!--/HEAD-->');
if (body === undefined) throw new Error('src/page.html is missing the <!--/HEAD--> marker');

const favicon = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#14171C"/>' +
  '<rect x="6" y="9" width="20" height="5" rx="2" fill="#F4C542"/><rect x="6" y="18" width="14" height="5" rx="2" fill="#E7EAF0"/></svg>');

const site = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="icon" href="${favicon}">
${head.trim()}
</head>
<body>
${body.trim()}
</body>
</html>
`;

fs.writeFileSync(path.join(__dirname, 'index.html'), site);
for (const f of ['whisper-worker.js', 'separator-worker.js', 'stft.js', 'onnx-patch.js']) {
  fs.copyFileSync(path.join(__dirname, 'src', f), path.join(__dirname, f));
}
fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'dist', 'artifact.html'), head.trim() + '\n' + body.trim() + '\n');
console.log('Built index.html and dist/artifact.html');
