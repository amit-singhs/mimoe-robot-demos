// gesture-control mim — Scenario 1 "Pinch or say grip", on mimOE.
//
// Any capture client (the desktop capture app, this mim's own browser page on a
// phone or tablet, or another agent) reports a pinch or the word "grip". This mim
// accepts one command at a time, sends it to the task-skills mim (found on the
// mimik mesh), waits for the robot to finish and keeps the result.
//
//   GET  /             browser capture page (camera + microphone, any device)
//   POST /events       a detected input (pinch / "grip")    → waits for the robot
//   POST /trigger      a manual command (same as a pinch)   → waits for the robot
//   GET  /status       running? last result (summary + steps)
//   POST /control      { action: "reset" }
//   POST /mcp          MCP tools for other agents
//   GET  /healthcheck  unauthenticated liveness probe (used by mesh discovery)

var Router = require('router');
var platform = require('../../../shared/mim-lib/platform');
var commands = require('./commands');
var state = require('./state');
var tools = require('./tools');
var target = require('./target');
var page = require('./page.html');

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

function reply(res) {
  return function (r) { platform.sendJson(res, r.http, r.body); };
}

app.get('/', function (req, res) { platform.sendHtml(res, page); });
app.get('/ui', function (req, res) { platform.sendHtml(res, page); });

app.get('/healthcheck', function (req, res) {
  platform.sendJson(res, 200, {
    status: 'ok',
    mim: 'gesture-control',
    version: '1.0.0',
    auth_required: !!platform.env('API_KEY', null),
  });
});

app.post('/events', guarded(function (req, res) {
  return commands.submit(platform.parseBody(req), 'event').then(reply(res));
}));

app.post('/trigger', guarded(function (req, res) {
  var body = platform.parseBody(req);
  body.modality = 'manual';
  return commands.submit(body, 'manual').then(reply(res));
}));

app.get('/status', guarded(function (req, res) {
  return commands.status().then(function (s) {
    var since = Number(platform.queryParam(req, 'since'));
    if (!isNaN(since) && since === s.version) {
      platform.sendJson(res, 200, { unchanged: true, version: s.version, phase: s.phase, now: Date.now() });
      return;
    }
    platform.sendJson(res, 200, state.view(s));
  });
}));

app.post('/control', guarded(function (req, res) {
  var action = platform.parseBody(req).action;
  if (action !== 'reset') {
    platform.sendJson(res, 400, { error: 'action must be "reset"' });
    return null;
  }
  return commands.reset().then(function (s) { platform.sendJson(res, 200, state.view(s)); });
}));

// What this mim sees: is task-skills found, and does it answer? Used by `hri_sidecar --check`.
app.get('/diagnostics', guarded(function (req, res) {
  var out = {
    mim: 'gesture-control',
    task_skills_url_set: !!platform.env('TASK_SKILLS_URL', null),
    insight_key_set: !!platform.env('INSIGHT_API_KEY', null),
    task_skills: { found: false },
  };
  return target.locate(true).then(function (t) {
    out.task_skills = { found: true, url: t.base, where: t.where };
    return platform.requestJson({ url: t.base + '/healthcheck', method: 'GET' }).then(function (r) {
      out.task_skills.reachable = r.status >= 200 && r.status < 300;
      out.task_skills.http = r.status;
    }, function (err) {
      out.task_skills.reachable = false;
      out.task_skills.error = String((err && err.message) || err);
    });
  }, function (err) {
    out.task_skills.error = String((err && err.message) || err);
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
  app(req, res, function (e) {
    platform.sendJson(res, e ? 400 : 404, { code: e ? 400 : 404, message: e ? String(e) : 'Not Found' });
  });
};
