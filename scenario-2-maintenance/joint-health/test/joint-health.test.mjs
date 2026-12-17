// End-to-end test of the joint-health mim on the offline dev host.
//   npm run build && npm test        (from scenario-2-maintenance/joint-health)
//
// A fake robot serves the same MCP tools as cobot-sim on two doors (full and
// read-only) and records every call, so the test can prove joint-health only
// ever uses the read-only door. Wear on the shoulder is switched on mid-test.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const sample = JSON.parse(fs.readFileSync(path.join(here, 'telemetry-sample.json'), 'utf8'));
const KEY = 'dev-hri-key';

let wear = 0;           // extra amps on the shoulder
const calls = [];       // { door, tool }
const robot = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const door = req.url.includes('/observe/mcp') ? 'observe' : 'full';
    const msg = JSON.parse(body || '{}');
    const tool = msg.params && msg.params.name;
    calls.push({ door, tool });
    const t = JSON.parse(JSON.stringify(sample));
    t.joints[1].actual_current_a = t.joints[1].actual_current_a - wear; // shoulder current is negative here
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify(t) }] } }));
  });
});
await new Promise((r) => robot.listen(0, '127.0.0.1', r));
const robotBase = `http://127.0.0.1:${robot.address().port}/api/cobot-sim/v1`;

function startHost(port, env) {
  const p = spawn(process.execPath, [path.join(repo, 'shared/dev-host/dev-host.js'), '--node', `t:${port}:scenario-2-maintenance/joint-health`], {
    cwd: repo, env: Object.assign({}, process.env, { LEARN_SAMPLES: '5' }, env), stdio: 'ignore',
  });
  return p;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUp(base) {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(base + '/healthcheck')).ok) return; } catch (e) { /* not yet */ }
    await sleep(100);
  }
  throw new Error('dev host did not start');
}
const get = (base, p) => fetch(base + p, { headers: { 'x-api-key': KEY } }).then((r) => r.json());
const post = (base, p, body) => fetch(base + p, { method: 'POST', headers: { 'x-api-key': KEY, 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());

const PORT = 18300 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${PORT}/api/joint-health/v1`;
const host = startHost(PORT, { ROBOT_OBSERVE_URL: robotBase + '/observe/mcp' });
await waitUp(base);

test.after(() => { host.kill(); robot.close(); });

test('learns normal, then flags a worn shoulder: ok → watch/alert', async () => {
  const levels = [];
  let v;
  for (let i = 0; i < 7; i++) { v = await get(base, '/check'); levels.push(v.overall); await sleep(950); }
  assert.equal(levels[0], 'learning');
  assert.equal(levels[levels.length - 1], 'ok', levels.join(' '));
  wear = 0.5;
  for (let i = 0; i < 6; i++) { v = await get(base, '/check'); levels.push(v.overall); await sleep(950); }
  assert.equal(v.overall, 'alert', levels.join(' '));
  assert.equal(v.alert.joint, 'shoulder');
  assert.match(v.alert.message, /J2 Shoulder is drawing 0\.\d\d A more/);
  assert.ok(v.joints.filter((j) => j.name !== 'shoulder').every((j) => j.level === 'ok'), 'only the shoulder is flagged');
});

test('the explanation comes from the model on the mesh (stand-in here)', async () => {
  const e = await post(base, '/explain');
  assert.equal(e.explained, true);
  assert.match(e.by, /local LLM/);
  const v = await get(base, '/status');
  assert.equal(v.alert.explanation, e.explanation);
});

test('chat agent (agent-kit) uses this mim\'s read-only health tool', async () => {
  const r = await post(base, '/chat', { question: 'Is the arm healthy?' });
  assert.deepEqual(r.tools, ['get_robot_health']);
  assert.match(r.answer, /alert/);
});

test('only the robot\'s read-only door was ever used', () => {
  assert.ok(calls.length >= 13);
  assert.ok(calls.every((c) => c.door === 'observe'), JSON.stringify(calls.filter((c) => c.door !== 'observe')));
  assert.ok(calls.every((c) => c.tool === 'get_joint_telemetry'));
});

test('relearn after repair clears the alert', async () => {
  wear = 0;
  const v = await post(base, '/control', { action: 'relearn', joint: 'shoulder' });
  assert.equal(v.alert, null);
  assert.equal(v.joints[1].level, 'learning');
});

test('a full-control robot address is refused', async () => {
  const port = PORT + 1;
  const b = `http://127.0.0.1:${port}/api/joint-health/v1`;
  const bad = startHost(port, { ROBOT_OBSERVE_URL: robotBase + '/mcp' });
  try {
    await waitUp(b);
    const before = calls.length;
    const v = await get(b, '/check');
    assert.equal(v.overall, 'offline');
    assert.match(v.error, /read-only door/);
    assert.equal(calls.length, before, 'no request reached the robot');
  } finally { bad.kill(); }
});

test('needs the key', async () => {
  const r = await fetch(base + '/check');
  assert.equal(r.status, 401);
});

test('a robot that never answers gets one request at a time, and the page stays fast', async () => {
  const net = await import('node:net');
  let opened = 0;
  const sockets = [];
  const hole = net.createServer((sock) => { opened += 1; sockets.push(sock); }); // accepts, never answers
  await new Promise((r) => hole.listen(0, '127.0.0.1', r));
  const port = PORT + 2;
  const b = `http://127.0.0.1:${port}/api/joint-health/v1`;
  const h = startHost(port, { ROBOT_OBSERVE_URL: `http://127.0.0.1:${hole.address().port}/api/cobot-sim/v1/observe/mcp` });
  try {
    await waitUp(b);
    fetch(b + '/check', { headers: { 'x-api-key': KEY } }).catch(() => {}); // this one waits on the robot
    await sleep(300);
    for (let i = 0; i < 6; i++) {
      const t0 = Date.now();
      const v = await get(b, '/check');
      assert.ok(Date.now() - t0 < 1000, 'poll answered quickly');
      assert.equal(v.reading_now, true);
      const p0 = Date.now();
      assert.equal((await fetch(b + '/')).status, 200);
      assert.ok(Date.now() - p0 < 1000, 'page answered quickly');
      await sleep(300);
    }
    assert.equal(opened, 1, 'only one request waited on the robot');
    const d = await get(b, '/diagnostics');
    assert.equal(d.robot.reachable, false);
    assert.match(d.robot.url, /observe\/mcp$/);
  } finally {
    h.kill(); sockets.forEach((s) => s.destroy()); hole.close();
  }
});
