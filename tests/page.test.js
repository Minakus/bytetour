// Author: Minakus
// What the page itself says after a flipped bit, read in a real browser without a window.
// Needs Chrome, Chromium or Edge. Set CHROME to its path if it is not found; without one the test is skipped.
const { test, before, after } = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process'), { pathToFileURL } = require('url');

const program = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p => p && fs.existsSync(p));
const index = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;
let browser, socket, profile, onLoad, count = 0;
const waiting = new Map();

const send = (method, params, sessionId) => new Promise((done, fail) => { waiting.set(++count, { done, fail }); socket.send(JSON.stringify({ id: count, method, params, sessionId })); });

before(async () => {
  if (!program) return;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bytetour-'));
  browser = spawn(program, ['--headless', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`], { stdio: ['ignore', 'ignore', 'pipe'] });
  const address = await new Promise((done, fail) => {
    let said = '';
    browser.stderr.on('data', d => { said += d; const m = /listening on (ws:\S+)/.exec(said); if (m) done(m[1]); });
    browser.on('exit', () => fail(new Error(`The browser stopped: ${said}`)));
  });
  socket = new WebSocket(address);
  socket.onmessage = e => { const m = JSON.parse(e.data), w = waiting.get(m.id); if (m.method === 'Page.loadEventFired') onLoad(); if (w) m.error ? w.fail(new Error(m.error.message)) : w.done(m.result); };
  await new Promise(done => { socket.onopen = done; });
}, { timeout: 60000 });

after(async () => {
  if (!browser) return;
  const gone = new Promise(done => browser.on('exit', done));
  if (socket && socket.readyState === 1) send('Browser.close').catch(() => {}); else browser.kill();
  await gone;
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

// Opens a place such as gif/373/4 and answers with what the expression finds there.
const BOX = `(async () => {
  for (let i = 0; i < 200; i++) { const box = document.querySelector('#broken ul'); if (box) return box.innerText; await new Promise(r => setTimeout(r, 50)); }
  return 'nothing was reported';
})()`;
async function visit(place, { expression = BOX, code = '', width = 1280 } = {}) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: code }, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId);
  const loaded = new Promise(done => { onLoad = done; });
  await send('Page.navigate', { url: `${index}#${place}` }, sessionId);
  await loaded;
  const { result } = await send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression }, sessionId);
  await send('Target.closeTarget', { targetId });
  return result.value;
}

const says = {
  'png/0/7': /became 9, which is wrong\.\nYour browser refuses to draw the picture\.\nThis should be 137, but it is 9\./,
  'png/3700/0': /This checksum is wrong/,
  'gif/373/4': /^Frame width: 120 pixels became 104 pixels\.\nFrame 2 of 12 looks different: 17% of its pixels changed\./,
  'gif/400/0': /\nFrame 2 of 12 breaks off before the end\. Frame 2 of 12 looks different: \d+% of its pixels changed\./,
  'gif/653/6': /\nFrame 3 of 12 looks different/,
  'gif/700/3': /\nFrame 3 of 12 breaks off before the end\./,
  'gif/200/2': /Frame 1 of 12 breaks off before the end\. Frame 1 of 12 looks different: 17% of its pixels changed\./,
  'gif/360/1': /finds 1 frame instead of 12\. The one frame that could be compared looks exactly the same\./,
  'gif/364/0': /All 12 frames look exactly the same\./,
  'gif/10/0': /finds 0 frames instead of 12\. No frame could be compared\./,
  'gif/20/6': /All 12 frames look different\. In the first of them, frame 1, /,
  'zip/577/0': /The directory is 194 bytes long, not 195\./,
  'zip/0/0': /Bytetour no longer knows what kind of file this is/,
  'sqlite/851/0': /not a command SQLite would have written/,
  'sqlite/32/0': /There is no page 16,777,216/,
  'sqlite/2000/0': /Bytetour’s own checks did not notice this change\. Other programs may /,
};
for (const [place, text] of Object.entries(says)) {
  test(`page: ${place}`, { skip: !program && 'no browser found', timeout: 30000 }, async () => {
    const box = await visit(place);
    assert.match(box, text);
    assert.doesNotMatch(box, /nobody would be warned|gives the change away/);
  });
}

test('page: a browser without a decoder for single frames says so', { skip: !program && 'no browser found', timeout: 30000 }, async () => {
  assert.match(await visit('gif/373/4', { code: 'delete globalThis.ImageDecoder' }), /The first frame looks exactly the same\. This browser does not let Bytetour compare the frames after it\./);
});

test('page: frames that cannot be drawn are not called the same', { skip: !program && 'no browser found', timeout: 30000 }, async () => {
  const box = await visit('gif/373/4', { code: 'if (globalThis.ImageDecoder) ImageDecoder.prototype.decode = () => Promise.reject(new Error());' });
  assert.match(box, /No frame could be compared\./);
  assert.doesNotMatch(box, /exactly the same/);
});

test('page: byte pairs never touch, however narrow the screen', { skip: !program && 'no browser found', timeout: 120000 }, async () => {
  const expression = font => `(() => {
    document.documentElement.style.setProperty('--mono', ${JSON.stringify(font)});
    const cell = document.querySelector('.hex span'), pen = document.createElement('canvas').getContext('2d');
    pen.font = getComputedStyle(cell).font;
    return { gap: cell.getBoundingClientRect().width - pen.measureText('6D').width, spill: document.documentElement.scrollWidth - innerWidth };
  })()`;
  // '' keeps the font of the page. On Windows the others are wider, and every system has one of them.
  for (const font of ['', '"Courier New", "DejaVu Sans Mono", Menlo, monospace']) for (const width of [320, 360, 375, 390, 402, 480, 640, 761, 768, 820, 1024, 1181, 1280, 1920]) {
    const { gap, spill } = await visit('sqlite/2000', { expression: expression(font), width }), where = `${width} pixels wide${font && ', wide font'}`;
    assert.ok(gap >= 2, `${where}: ${gap.toFixed(1)} pixels between two pairs`);
    assert.ok(spill <= 0, `${where}: the page is ${spill} pixels too wide`);
  }
});
