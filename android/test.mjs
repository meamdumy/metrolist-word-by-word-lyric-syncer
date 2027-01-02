// Installs the app on a running emulator and uses it, through the same debugging port Chrome uses.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', maxBuffer: 1e8 }), sh = (c) => adb('shell', c), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const APP = 'io.github.meamdumy.lyricfetcher';
fs.mkdirSync('shots', { recursive: true });
const shot = (n) => fs.writeFileSync(`shots/${n}.png`, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1e8 }));
const ok = (v, what) => { if (!v) throw new Error('FAILED: ' + what); console.log('ok   ' + what); };
async function until(fn, what, s = 60) { for (let i = 0; i < s * 2; i++) { try { const v = await fn(); if (v) { console.log('ok   ' + what); return v; } } catch { /* not yet */ } await wait(500); } throw new Error('FAILED: ' + what); }
let ws, page;
/** The debugging protocol, straight: an Android web view has no browser around it for Playwright to hold on to. */
async function attach(url) {
  ws = new WebSocket(url); await new Promise((r, no) => { ws.onopen = r; ws.onerror = no; });
  let id = 0; const asked = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (asked.has(d.id)) { asked.get(d.id)(d); asked.delete(d.id); } };
  return { evaluate: async (fn) => { const n = ++id, r = await new Promise((res, no) => { asked.set(n, res); setTimeout(() => no(new Error('no answer')), 20000); ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression: `(${fn})()`, awaitPromise: true, returnByValue: true, userGesture: true } })); }); if (r.error || r.result.exceptionDetails) throw new Error(JSON.stringify(r.error || r.result.exceptionDetails.exception)); return r.result.result.value; } };
}
async function connect() {
  const pid = await until(() => sh(`pidof ${APP}`).trim(), 'the app is running', 30);
  await until(() => sh('cat /proc/net/unix').includes(`webview_devtools_remote_${pid}`), 'its page is up', 90);
  adb('forward', 'tcp:9333', `localabstract:webview_devtools_remote_${pid}`);
  const target = await until(async () => (await (await fetch('http://127.0.0.1:9333/json')).json()).find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1')), 'the page can be reached');
  if (ws) ws.close(); page = await attach(target.webSocketDebuggerUrl);
  await until(() => page.evaluate(() => document.querySelector('h1') && document.getElementById('usingText').textContent !== '…'), 'home is ready');
}
try {
  sh('settings put global hide_error_dialogs 1');               // the emulator's own home screen sometimes freezes and covers the app
  adb('install', '-r', process.argv[2]); sh(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`);
  sh(`am start -W -n ${APP}/.MainActivity`); await connect(); await wait(2500); shot('1-home');
  const env = await page.evaluate(async () => ({ app: !!window.wlfApp, iso: self.crossOriginIsolated, secure: isSecureContext, gpu: !!navigator.gpu, cores: navigator.hardwareConcurrency, ua: navigator.userAgent, status: await (await fetch('/status')).json(), opfs: !!(await navigator.storage.getDirectory()), using: document.getElementById('usingText').textContent + ': ' + document.getElementById('usingNote').textContent, wide: document.documentElement.scrollWidth - innerWidth }));
  console.log(env); ok(env.app && env.secure && env.opfs && env.status.ok, 'the page, its storage and the helper work'); ok(env.wide <= 0, 'it fits the screen');
  await page.evaluate(() => document.getElementById('sample').click()); await until(() => page.evaluate(() => !!document.getElementById('audio').src), 'the sample has sound');
  await page.evaluate(() => document.querySelectorAll('.at')[1].click()); await until(() => page.evaluate(() => document.querySelectorAll('.ln')[1].querySelectorAll('.sung').length > 1), 'it plays and words fill in', 15); shot('2-sample');
  await page.evaluate(() => { document.getElementById('play').click(); document.querySelectorAll('#sheet .w')[3].click(); }); await wait(700); ok(await page.evaluate(() => !document.getElementById('pop').hidden), 'a pressed word opens its menu'); await until(() => page.evaluate(() => { const r = document.getElementById('pop').getBoundingClientRect(), b = document.querySelector('#pop .danger').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1 && b.bottom <= innerHeight && b.height > 20; }), 'the whole menu is on the screen', 8); await wait(1500); shot('3-word');
  sh('input keyevent 4'); await until(() => page.evaluate(() => document.getElementById('pop').hidden), 'Back closes the menu', 10);
  sh('input keyevent 4'); await until(() => page.evaluate(() => document.getElementById('song').hidden), 'Back goes home', 10);
  ok(await page.evaluate(() => wlfApp.save('Lyrics test.txt', 'hello')), 'a file is saved'); ok(sh('ls /sdcard/Download').includes('Lyrics test.txt'), 'and it is in Downloads');
  sh(`am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT 'https://music.youtube.com/watch?v=NXeAMPea3zk' -n ${APP}/.MainActivity`);
  await until(() => page.evaluate(() => document.querySelector('.job') || document.querySelector('.toast')), 'a shared link starts a song', 20); await wait(1500); shot('4-shared');
  await wait(1500); ok(sh(`dumpsys activity services ${APP}`).includes('WorkService'), 'it keeps working in the background');
  // YouTube may turn a data centre away; either the sound arrives or the app says so in plain words.
  const told = await until(() => page.evaluate(() => { const t = document.querySelector('.toast p'), j = document.querySelector('.job .note'); return (t && t.textContent) || (j && !/^Getting the sound from|^$/.test(j.textContent) && 'sound received: ' + j.textContent); }), 'YouTube answered inside the app', 100); console.log('     ' + told); shot('5-youtube');
  await page.evaluate(() => { const b = document.querySelector('.job button'); if (b) b.click(); document.querySelectorAll('.toast').forEach((t) => t.remove()); });
  if (process.argv[3]) {                                          // real listening with the smallest model, on a song handed over by another app and worked on in pieces
    adb('push', process.argv[3], '/data/local/tmp/clip.m4a'); sh(`run-as ${APP} mkdir -p files/site/shared`); sh(`run-as ${APP} cp /data/local/tmp/clip.m4a files/site/shared/clip.m4a`);
    const t = Date.now(); await until(() => page.evaluate(() => !document.querySelector('.job')), 'the last song is put away', 20);
    await page.evaluate(() => { const r = document.getElementById('pieceMb'); r.value = 0.5; r.dispatchEvent(new Event('input')); window.saw = []; new MutationObserver(() => { const t = document.querySelector('.job .note'); if (t && /piece/.test(t.textContent) && !window.saw.includes(t.textContent)) window.saw.push(t.textContent); }).observe(document.getElementById('jobs'), { childList: true, subtree: true, characterData: true }); wlfFile('/shared/clip.m4a', 'Someone - Harbour.m4a', 'audio/mp4'); return 1; }); await wait(6000); shot('6-listening');
    await until(() => page.evaluate(() => !document.getElementById('song').hidden), 'it listens and opens the song', 420); console.log(`     in ${Math.round((Date.now() - t) / 1000)} s: ` + await page.evaluate(() => [...document.querySelectorAll('#sheet .ln p')].map((x) => x.innerText.replace(/\s+/g, ' ')).join(' / '))); await wait(600); shot('7-song');
    console.log('     ' + JSON.stringify(await page.evaluate(() => ({ memory: navigator.deviceMemory, cores: navigator.hardwareConcurrency }))));
    const saw = await page.evaluate(() => window.saw); console.log('     ' + saw.join(' | ')); ok(saw.length > 1, 'it worked in pieces, as phones do');
    ok(await page.evaluate(() => /every boat is drifting home/i.test(document.getElementById('sheet').innerText)), 'and heard the words'); await wait(1500);
    if (process.argv[4]) {                                        // the heaviest choice, on the one core a web view gets
      adb('push', process.argv[4], '/data/local/tmp/short.m4a'); sh(`run-as ${APP} cp /data/local/tmp/short.m4a files/site/shared/short.m4a`); const t2 = Date.now();
      await page.evaluate(() => { document.getElementById('back').click(); document.querySelector('#openModels').click(); }); await until(() => page.evaluate(() => { const r = document.querySelector('#models input[value=elysy]'); if (r) { r.click(); return true; } }), 'ELYSY can be picked', 20);
      await page.evaluate(() => { document.querySelector('#dModels [data-close]').click(); wlfFile('/shared/short.m4a', 'Someone - Short.m4a', 'audio/mp4'); return 1; });
      await until(() => page.evaluate(() => !document.getElementById('song').hidden), 'ELYSY finishes on Android', 900); const how = await page.evaluate(() => document.getElementById('matchNote').textContent + ' | ' + ((document.querySelector('.toast p') || {}).textContent || '') + ' | ' + document.querySelectorAll('#sheet .ln').length + ' lines'); console.log(`     in ${Math.round((Date.now() - t2) / 1000)} s: ${how}`); shot('9-elysy');
      ok(!/couldn.t run|didn.t fit/.test(how), 'with the voice model itself, not a stand-in'); ok(await page.evaluate(() => document.documentElement.dataset.engine) === 'native', 'on the app’s own engine, outside the browser');
    }
  }
  const engine = sh(`run-as ${APP} sh -c 'ls files/site; ls files/updates 2>/dev/null'`); console.log(engine);
  const lib = sh(`pm path ${APP}`).trim().replace('package:', '').replace('base.apk', 'lib/x86_64/libqjs.so'); ok(sh(`run-as ${APP} ${lib} -e 'console.log(6*7)'`).includes('42'), 'the JavaScript engine runs');
  sh(`am force-stop ${APP}`); sh(`am start -W -n ${APP}/.MainActivity`); await connect(); ok(true, 'it opens again');
  sh('settings put system user_rotation 1; settings put system accelerometer_rotation 0'); await wait(2500); shot('8-sideways'); ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'it fits sideways');
  console.log('ALL OK');
} catch (e) { console.error(e); shot('failed'); console.log(sh('logcat -d -t 400 *:W').split('\n').filter((l) => /lyric|python|chromium|AndroidRuntime/i.test(l)).slice(-60).join('\n')); process.exitCode = 1; }
finally { if (ws) ws.close(); }
