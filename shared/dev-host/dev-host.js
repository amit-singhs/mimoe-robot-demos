#!/usr/bin/env node
// Dev host: runs built mim bundles the way mimOE does, for offline testing.
//
// NOT a replacement for mimOE — it only fakes the bits our mims touch:
//   - per-request `context` (env, info, storage, http)
//   - /api/<mim>/v1/* routing
//   - /mimik-mesh/insight/v1/nodes   (link-local discovery: lists the other nodes)
//   - /mimik-ai/openai/v1/models + /chat/completions  (rule-based stand-in model)
//
// Usage (from repo root, after `npm run build` in each mim):
//   node shared/dev-host/dev-host.js \
//     --node a:18083:scenario-1-hri/mim \
//     --node b:18084:robot-arm-mock
// Each node gets its own port, storage and mims; node a discovers node b.
// Extra options:
//   --peer http://host:port   list an outside mimOE-style service (e.g. a real
//                             task-skills) as a mesh peer, to test discovery
//   TASK_SKILLS_URL=…         passed to the mims as their TASK_SKILLS_URL
//   ROBOT_OBSERVE_URL=…, INFERENCE_URL=…, LEARN_SAMPLES=…   passed to joint-health (scenario 2)
// Optional: MOCK_LLM_DELAY_MS=3000 to test the fallback watchdog,
//           MOCK_NO_MODEL=1 to simulate mimOE serving no chat model.

const http = require('http');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const args = process.argv.slice(2);
const nodes = [];
const peers = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--peer') { peers.push(args[++i]); continue; }
  if (args[i] === '--node') {
    const [name, port, ...dirs] = args[++i].split(':');
    nodes.push({ name, port: Number(port), dirs });
  }
}
if (!nodes.length) {
  console.error('usage: dev-host.js --node <name>:<port>:<mimDir>[:<mimDir>...] ...');
  process.exit(1);
}

const DEV_ENV = {
  API_KEY: 'dev-hri-key',          // used only for this offline host
  ROBOT_API_KEY: 'dev-robot-key',
  INFERENCE_API_KEY: 'dev-infer',
  INSIGHT_API_KEY: 'dev-insight',
  LLM_ENABLED: process.env.LLM_ENABLED || 'true',
};
if (process.env.TASK_SKILLS_URL) DEV_ENV.TASK_SKILLS_URL = process.env.TASK_SKILLS_URL;
// scenario 2 (joint-health): pin the robot's read-only door / the model's node
if (process.env.ROBOT_OBSERVE_URL) DEV_ENV.ROBOT_OBSERVE_URL = process.env.ROBOT_OBSERVE_URL;
if (process.env.INFERENCE_URL) DEV_ENV.INFERENCE_URL = process.env.INFERENCE_URL;
if (process.env.LEARN_SAMPLES) DEV_ENV.LEARN_SAMPLES = process.env.LEARN_SAMPLES;
if (process.env.DEV_NO_AUTH) DEV_ENV.API_KEY = '';

function loadMim(dir, node) {
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config', 'mim.json'), 'utf8'));
  const code = fs.readFileSync(path.join(dir, 'build', 'index.js'), 'utf8');
  const sandbox = { mimikModule: {}, console, Date, Math, JSON };
  sandbox.global = sandbox; sandbox.self = sandbox; sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: `${cfg.name}.js` });
  const store = new Map();
  const env = Object.assign({}, cfg.env, DEV_ENV);
  if (cfg.name === 'robot-arm') env.API_KEY = DEV_ENV.ROBOT_API_KEY;
  return {
    name: cfg.name,
    handler: sandbox.mimikModule.exports,
    env,
    storage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    },
    node,
  };
}

// context.http.request, as used by mimik kits (success/error callbacks, optional stream mode)
function mimikHttpRequest(opt) {
  const headers = Object.assign({}, opt.headers || {});
  Object.keys(headers).forEach((k) => headers[k] === undefined && delete headers[k]);
  let body = opt.data;
  if (body && typeof body === 'object') { body = JSON.stringify(body); headers['Content-Type'] = headers['Content-Type'] || 'application/json'; }
  fetch(opt.url, { method: opt.type || 'GET', headers, body })
    .then(async (r) => {
      if (opt.mode === 'stream') {
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          opt.success({ done: false, data: dec.decode(value) });
        }
        opt.success({ done: true });
        return;
      }
      const text = await r.text();
      if (r.status >= 400) opt.error && opt.error({ message: `HTTP ${r.status}`, content: text });
      else opt.success({ status: r.status, data: text });
    })
    .catch((e) => opt.error && opt.error(e));
}

// Stand-in "model": keyword rules, but it answers through the real OpenAI
// streaming tool-call protocol so agent-kit is exercised for real.
// Scenario 2 (joint-health): plain answers, and its read-only health tools.
function mockMaintenanceLlm(body, res) {
  const msgs = body.messages || [];
  const toolMsg = [...msgs].reverse().find((m) => m.role === 'tool');
  const send = (text) => {
    if (body.stream === false) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }] }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  };
  if (!body.tools || !body.tools.length) {
    const user = [...msgs].reverse().find((m) => m.role === 'user');
    let facts = {};
    try { facts = JSON.parse(user.content); } catch (e) { /* not JSON */ }
    send(`[stand-in model] ${facts.joint || 'A joint'} needs attention: it draws more current than normal, which suggests extra friction. Schedule an inspection.`);
    return;
  }
  if (!toolMsg) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta, finish) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish || null }] })}\n\n`);
    chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_h', type: 'function', function: { name: 'get_robot_health', arguments: '' } }] });
    chunk({ tool_calls: [{ index: 0, function: { arguments: '{}' } }] });
    chunk({}, 'tool_calls');
    res.end('data: [DONE]\n\n');
    return;
  }
  let overall = 'unknown';
  try { overall = (JSON.parse(JSON.parse(toolMsg.content).content[0].text)).overall; } catch (e) {
    try { overall = JSON.parse(toolMsg.content).overall || overall; } catch (x) { /* keep */ }
  }
  send(`[stand-in model] Overall health is "${overall}", based on get_robot_health.`);
}

function mockLlm(reqBody, res) {
  const body = JSON.parse(reqBody || '{}');
  const toolNames = (body.tools || []).map((t) => t.function && t.function.name);
  if (!body.tools || !body.tools.length || toolNames.includes('get_robot_health')) { mockMaintenanceLlm(body, res); return; }
  const user = [...(body.messages || [])].reverse().find((m) => m.role === 'user');
  const text = String(user ? user.content : '').toLowerCase();
  let tool = 'no_action'; let reason = 'not a robot command';
  if (/pinch|grip|grab|pick|take|hold/.test(text)) { tool = 'grip_object'; reason = 'operator asked to grip'; }
  else if (/release|let go|drop|put .*down|open/.test(text)) { tool = 'release_object'; reason = 'operator asked to release'; }
  const delay = Number(process.env.MOCK_LLM_DELAY_MS || 0);
  setTimeout(() => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta, finish) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish || null }] })}\n\n`);
    chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: tool, arguments: '' } }] });
    chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ reason }) } }] });
    chunk({}, 'tool_calls');
    res.end('data: [DONE]\n\n');
  }, delay);
}

for (const node of nodes) {
  node.mims = node.dirs.map((d) => loadMim(path.resolve(d), node));
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      const url = req.url;
      if (url.startsWith('/mimik-mesh/insight/v1/nodes')) {
        const list = nodes.filter((n) => n !== node).map((n) => ({
          id: `node-${n.name}`, addresses: [{ type: 'local', url: { href: `http://127.0.0.1:${n.port}` } }],
        }));
        peers.forEach((p, i) => list.push({ id: `peer-${i}`, addresses: [{ type: 'local', url: { href: p } }] }));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: list }));
        return;
      }
      if (url.startsWith('/mimik-ai/openai/v1/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        const list = [{ id: 'nomic-embed', kind: 'embed' }];
        if (!process.env.MOCK_NO_MODEL) list.push({ id: 'stand-in-chat-model', kind: 'llm' });
        res.end(JSON.stringify({ data: list }));
        return;
      }
      if (url.startsWith('/mimik-ai/openai/v1/chat/completions')) { mockLlm(data, res); return; }

      const m = /^\/api\/([^/]+)\/v1(\/[^?]*)?(\?.*)?$/.exec(url);
      const mim = m && node.mims.find((x) => x.name === m[1]);
      if (!mim) { res.writeHead(404); res.end('{"error":"no such mim"}'); return; }

      const mreq = { url: (m[2] || '/') + (m[3] || ''), method: req.method, headers: req.headers, body: data };
      const mres = {
        statusCode: 200, _h: {},
        setHeader(k, v) { this._h[k] = v; },
        write(c) { if (!res.headersSent) res.writeHead(this.statusCode, this._h); res.write(c); },
        end(c) { if (!res.headersSent) res.writeHead(this.statusCode, this._h); res.end(c); },
      };
      const context = {
        env: mim.env,
        info: { httpPort: node.port, apiRoot: `/api/${mim.name}/v1`, nodeId: `node-${node.name}` },
        storage: mim.storage,
        http: { request: mimikHttpRequest },
      };
      try { mim.handler(context, mreq, mres); } catch (e) { res.writeHead(500); res.end(String(e.stack || e)); }
    });
  });
  server.listen(node.port, '127.0.0.1', () => {
    console.log(`[dev-host] node ${node.name} on :${node.port} → ${node.mims.map((x) => x.name).join(', ')}`);
  });
}
