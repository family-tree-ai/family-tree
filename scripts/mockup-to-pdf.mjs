// One tall PDF page per mockup screen (vector, selectable text), printed by headless Edge.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const [edge, profile, file, outDir] = process.argv.slice(2);
const proc = spawn(edge, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9347', `--user-data-dir=${profile}`, 'about:blank']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 40 && !ws; i++) { try { const l = await (await fetch('http://127.0.0.1:9347/json')).json(); const p = l.find((t) => t.type === 'page'); if (p) ws = new WebSocket(p.webSocketDebuggerUrl); } catch { await sleep(250); } }
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pend = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const js = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })).result?.value;

const W = 1300;
await send('Emulation.setDeviceMetricsOverride', { width: W, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-color-scheme', value: 'light' }] });
const SHOTS = [
  ['landing', 'Screen 1 · Landing Page'], ['signin', 'Screen 2 · Sign In (with Invite)'], ['start', 'Screen 3 · Getting Started'], ['tree', 'Screen 4 · Tree View, with Research Tab in Person Sheet'],
  ['family', 'Screen 5 · Family, Roles & Tree Visibility'], ['research', 'Screen 6 · Multi-Key AI Research'],
  ['connect', 'Screen 7 · Cross-Tree Connections'], ['settings', 'Screen 8 · Settings: Personal AI Keys'], ['plan', 'The Plan'],
];
let n = 0;
for (const [v, title] of SHOTS) {
  const [view, state] = v.split(':');
  await send('Page.navigate', { url: `${file}#${view}` });
  await sleep(1800);
  await js(`document.fonts.ready.then(() => true)`);
  await js(`(() => {
    document.querySelector('.top').style.display = 'none';
    const intro = document.querySelector('.intro');
    ${n === 0 ? `intro.querySelector('h1').textContent = 'My Family Tree · Mockup & Plan';` : `intro.innerHTML = '<h1 style="font-size:28px">' + ${JSON.stringify(title)} + '</h1>';`}
    ${n === 0 ? `intro.insertAdjacentHTML('beforeend', '<p style="margin-top:6px"><b>' + ${JSON.stringify(title)} + '</b></p>');` : ''}
    ${state === 'locked' ? `document.querySelector('#gens button[data-g="2"]').click();` : ''}
    document.querySelector('.frame').style.marginBottom = '24px';
    return true; })()`);
  await sleep(500);
  const h = await js(`Math.ceil(document.querySelector("main").getBoundingClientRect().bottom + window.scrollY)`);
  const pdf = await send('Page.printToPDF', { printBackground: true, paperWidth: W / 96, paperHeight: (h + 2) / 96, marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0, preferCSSPageSize: false });
  fs.writeFileSync(`${outDir}/p${String(n).padStart(2, '0')}.pdf`, Buffer.from(pdf.data, 'base64'));
  console.log(title, h);
  n++;
}
ws.close(); proc.kill(); process.exit(0);
