// joint-health mim — Scenario 2 "Preventive maintenance", on mimOE (made for a phone).
//
// Reads the robot arm's joint telemetry through the robot's READ-ONLY MCP door,
// learns what normal looks like, and warns early when a joint starts drawing
// extra current (wear). A local LLM — found anywhere on the mimik mesh — explains
// alerts and answers questions. Nothing here can move the robot.
//
//   GET  /             the health page (open it in the phone's browser)
//   GET  /sw.js        service worker that keeps the page opening if mimOE is briefly paused
//   GET  /check        read the robot once, update health, return the view   (the page calls this every 2 s)
//   GET  /status       last view, without reading the robot
//   GET  /history      ?joint=shoulder → recent readings of one joint
//   POST /explain      explain the current alert in words (LLM, or the coded message)
//   POST /chat         { question } → answer from the maintenance agent (agent-kit)
//   POST /control      { action: "relearn", joint? } | { action: "acknowledge" }
//   GET  /diagnostics  is the robot found / reachable? is a model reachable?
//   POST /mcp          read-only MCP tools for other agents
//   GET  /healthcheck  unauthenticated liveness probe (used by mesh discovery)

var Router = require('router');
var platform = require('../../../shared/mim-lib/platform');
var health = require('./health');
var robot = require('./robot');
var llm = require('./llm');
var agent = require('./agent');
var tools = require('./tools');
var page = require('./page.html');

var VERSION = '1.0.0';
var app = Router();

function guarded(handler) {
  return function (req, res) {
    if (!platform.isAuthorized(req)) {
      platform.sendJson(res, 401, { error: 'unauthorized: send the key as x-api-key or Authorization: Bearer' });
      return;
    }
    Promise.resolve()
      .then(function () { return handler(req, res); })
      .catch(function (err) {
        platform.sendJson(res, 500, { error: String((err && err.message) || err) });
      });
  };
}

app.get('/', function (req, res) { platform.sendHtml(res, page); });

// Service worker for the page: serves the last good copy of the page when this
// phone's mimOE is slow or briefly paused (Android does that to background apps),
// so the page still opens and keeps retrying instead of a blank "can't connect".
var SERVICE_WORKER = [
  "var CACHE = 'joint-health-page-v1';",
  "self.addEventListener('install', function (e) { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(function (c) { return c.add(new Request(self.registration.scope, { cache: 'reload' })); }).catch(function () {})); });",
  "self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });",
  "self.addEventListener('fetch', function (e) {",
  "  if (e.request.mode !== 'navigate') return;",
  "  e.respondWith(new Promise(function (resolve) {",
  "    var done = false;",
  "    function fallback() { if (done) return; done = true; caches.match(self.registration.scope).then(function (hit) { resolve(hit || new Response('<meta name=viewport content=width=device-width><h2>This phone\\'s mimOE is not answering</h2><p>Open mimOE Studio, keep it running, then reload.</p>', { headers: { 'content-type': 'text/html' } })); }); }",
  "    var t = setTimeout(fallback, 6000);",
  "    fetch(e.request).then(function (r) {",
  "      clearTimeout(t);",
  "      if (r.ok) caches.open(CACHE).then(function (c) { c.put(self.registration.scope, r.clone()); });",
  "      if (!done) { done = true; resolve(r); }",
  "    }, function () { clearTimeout(t); fallback(); });",
  "  }));",
  "});",
].join('\n');

app.get('/sw.js', function (req, res) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.end(SERVICE_WORKER);
});
app.get('/ui', function (req, res) { platform.sendHtml(res, page); });

app.get('/healthcheck', function (req, res) {
  platform.sendJson(res, 200, {
    status: 'ok',
    mim: 'joint-health',
    version: VERSION,
    auth_required: !!platform.env('API_KEY', null),
  });
});

app.get('/check', guarded(function (req, res) {
  return health.check(robot.readTelemetry).then(function (v) { platform.sendJson(res, 200, v); });
}));

app.get('/status', guarded(function (req, res) {
  return health.status().then(function (v) { platform.sendJson(res, 200, v); });
}));

app.get('/history', guarded(function (req, res) {
  var limit = Number(platform.queryParam(req, 'limit')) || 180;
  return health.history(platform.queryParam(req, 'joint') || 'shoulder', limit).then(function (h) {
    platform.sendJson(res, 200, h);
  }, function (err) {
    platform.sendJson(res, 400, { error: err.message });
  });
}));

app.post('/explain', guarded(function (req, res) {
  return health.claimExplain().then(function (c) {
    if (!c.alert) { platform.sendJson(res, 200, { explained: false, reason: 'no alert' }); return null; }
    if (!c.claimed) { platform.sendJson(res, 200, { explained: false, reason: c.alert.explanation ? 'already explained' : 'in progress', alert: c.alert }); return null; }
    var joint = c.view.joints.filter(function (j) { return j.name === c.alert.joint; })[0];
    return llm.explain(c.alert, joint).then(function (e) {
      return health.setExplanation(c.alert.id, e.text, e.by).then(function () {
        platform.sendJson(res, 200, { explained: true, explanation: e.text, by: e.by });
      });
    });
  });
}));

app.post('/chat', guarded(function (req, res) {
  var q = platform.parseBody(req).question;
  return agent.ask(q).then(function (r) { platform.sendJson(res, 200, r); }, function (err) {
    platform.sendJson(res, 400, { error: String((err && err.message) || err) });
  });
}));

app.post('/control', guarded(function (req, res) {
  var body = platform.parseBody(req);
  if (body.action === 'relearn') {
    return health.relearn(body.joint).then(function (v) { platform.sendJson(res, 200, v); }, function (err) {
      platform.sendJson(res, 400, { error: err.message });
    });
  }
  if (body.action === 'acknowledge') {
    return health.acknowledge().then(function (v) { platform.sendJson(res, 200, v); });
  }
  platform.sendJson(res, 400, { error: 'action must be "relearn" (optional joint) or "acknowledge"' });
  return null;
}));

app.get('/diagnostics', guarded(function (req, res) {
  var out = {
    mim: 'joint-health',
    version: VERSION,
    robot_observe_url_set: !!platform.env('ROBOT_OBSERVE_URL', null),
    inference_url_set: !!platform.env('INFERENCE_URL', null),
    insight_key_set: !!platform.env('INSIGHT_API_KEY', null),
    robot: { found: false },
    llm: { found: false },
  };
  return robot.locate(true).then(function (where) {
    out.robot = { found: true, url: where.url, where: where.where };
    // Uses the same one-read-at-a-time path as the page, so a robot that doesn't
    // answer never gets a second hanging request from here.
    return health.check(robot.readTelemetry).then(function (v) {
      var fresh = v.read_at && Date.now() - v.read_at < 10000;
      out.robot.reachable = !!fresh;
      if (fresh) out.robot.name = v.robot && v.robot.name;
      else out.robot.error = v.error || (v.reading_now ? 'no answer yet; still waiting' : 'no answer');
    });
  }, function (err) {
    out.robot.error = String((err && err.message) || err);
  }).then(function () {
    return llm.locate(true).then(function (hit) {
      out.llm = hit ? { found: true, model: hit.model, where: hit.where, url: hit.base } : { found: false, note: 'alerts still work; explanations use the coded message' };
    }, function (err) { out.llm = { found: false, error: String(err && err.message) }; });
  }).then(function () { platform.sendJson(res, 200, out); });
}));

app.post('/mcp', guarded(function (req, res) {
  return tools.handleMcpRequest(req.body).then(function (response) {
    if (response) platform.sendJson(res, 200, response);
    else { res.statusCode = 204; res.end(); }
  });
}));

mimikModule.exports = function (context, req, res) {
  global.context = context;
  global.http = context.http;
  // ".../joint-health/v1" (no trailing slash) may arrive with an empty path: serve the page then too
  if (!req.url || req.url.charAt(0) === '?') req.url = '/' + (req.url || '');
  app(req, res, function (e) {
    platform.sendJson(res, e ? 400 : 404, { code: e ? 400 : 404, message: e ? String(e) : 'Not Found' });
  });
};
