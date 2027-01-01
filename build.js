// Builds the site into the repository root (GitHub Pages serves it from there). Usage: npm run build
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { build, transform } from 'esbuild';

const read = (f) => fs.readFileSync(f, 'utf8');
const { version } = JSON.parse(read('package.json'));
const bundle = async (entry, o = {}) => (await build({ entryPoints: [entry], bundle: true, minify: true, write: false, target: ['es2022', 'chrome111', 'firefox114', 'safari16.4'], legalComments: 'none', charset: 'utf8', ...o })).outputFiles[0].text;
const safe = (js) => js.replace(/<\/script/gi, '<\\/script');

const app = await bundle('src/app/main.js', { format: 'iife', define: { VERSION: JSON.stringify(version) } });
const early = (await transform(read('src/early.js'), { minify: true })).code;
const css = (await transform(read('src/fonts.css') + read('src/style.css'), { loader: 'css', minify: true, target: ['chrome111', 'firefox114', 'safari16.4'] })).code;
const icons = Object.entries(JSON.parse(read('src/icons.json'))).map(([k, v]) => `<symbol id="i-${k}" viewBox="0 0 24 24">${v.replace(/'/g, '"')}</symbol>`).join('');
const html = read('src/page.html').replace('/*EARLY*/', () => safe(early.trim())).replace('/*CSS*/', () => css.trim()).replace('/*ICONS*/', () => icons).replace('/*APP*/', () => safe(app.trim()));
fs.writeFileSync('index.html', html);

// Each worker is one file; only the two pinned CDN libraries stay outside.
for (const w of ['whisper-worker', 'separator-worker']) fs.writeFileSync(`${w}.js`, await bundle(`src/workers/${w}.js`, { format: 'esm', external: ['https://*'] }));
const id = version + '-' + createHash('sha1').update(html + read('whisper-worker.js') + read('separator-worker.js') + read('helper/youtube_audio_helper.py')).digest('hex').slice(0, 8);
fs.writeFileSync('sw.js', (await transform(read('src/sw.js').replace('/*VERSION*/', id), { minify: true })).code);
fs.writeFileSync('manifest.webmanifest', JSON.stringify({
  name: 'Whisper Lyric Fetcher', short_name: 'Lyric Fetcher', description: 'Word-by-word lyrics for Metrolist, worked out on your own device.', id: './', start_url: './', scope: './', display: 'standalone',
  background_color: '#15111a', theme_color: '#15111a', categories: ['music', 'utilities'],
  icons: [{ src: 'icons/192.png', sizes: '192x192', type: 'image/png' }, { src: 'icons/512.png', sizes: '512x512', type: 'image/png' }, { src: 'icons/maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }, { src: 'icons/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
  share_target: { action: './share', method: 'POST', enctype: 'multipart/form-data', params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'files', accept: ['audio/*', 'video/*', 'text/plain', '.srt', '.vtt', '.lrc'] }] } },
  file_handlers: [{ action: './', accept: { 'audio/*': ['.mp3', '.m4a', '.wav', '.flac', '.ogg', '.opus'], 'text/plain': ['.srt', '.vtt', '.lrc'] } }],
  launch_handler: { client_mode: 'focus-existing' },
}));
console.log(`Built ${id}: index.html ${(html.length / 1024).toFixed(0)} KB, workers ${((fs.statSync('whisper-worker.js').size + fs.statSync('separator-worker.js').size) / 1024).toFixed(0)} KB`);
