// hri-intent mim — Scenario 1 "Pinch or speak to grip".
//
//   POST /events       an intent event from any perception source
//   POST /fallback     watchdog: rule decides if the agent is too slow
//   GET  /status       pick-cycle state (also advances the sequence)
//   POST /control      { action: enable | disable | reset }
//   POST /mcp          MCP tools (agents on the mesh, and our own agent)
//   GET  /healthcheck  unauthenticated liveness probe (used by discovery)

var Router = require('router');
var platform = require('../../../shared/mim-lib/platform');
var guard = require('./guard');
var state = require('./state');
var agent = require('./agent');
var tools = require('./tools');

var app = Router();

function guarded(handler) {
  return function (req, res) {
    if (!platform.isAuthorized(req)) {
      platform.sendJson(res, 401, { error: 'unauthorized' });
      return;
    }
    Promise.resolve()
      .then(function () { return handler(req, res); })
      .catch(function (err) {
        platform.sendJson(res, 500, { error: String((err && err.message) || err) });
      });
  };
}

function ruleDecision(event, decidedBy, why) {
  if (event.keyword_match) return guard.requestPick(decidedBy, why, event.id);
  return guard.ignore(decidedBy, why || 'no rule matched', event.id);
}

function normaliseEvent(body) {
  return {
    id: String(body.id || ('evt-' + Date.now())),
    modality: body.modality === 'voice' ? 'voice' : 'gesture',
    label: String(body.label || ''),
    text: body.text ? String(body.text).slice(0, 300) : '',
    confidence: Math.max(0, Math.min(1, Number(body.confidence) || 0)),
    keyword_match: !!body.keyword_match,
    source_device: body.source_device ? String(body.source_device).slice(0, 80) : 'unknown',
    ts: Number(body.ts) || Date.now(),
  };
}

app.get('/healthcheck', function (req, res) {
  platform.sendJson(res, 200, { status: 'ok', mim: 'hri-intent', version: '1.0.0' });
});

app.post('/events', guarded(function (req, res) {
  var event = normaliseEvent(platform.parseBody(req));
  return guard.beginDeciding(event).then(function (begin) {
    if (!begin.accepted) {
      platform.sendJson(res, 200, { accepted: false, reason: begin.reason, status: state.view(begin.state) });
      return null;
    }

    var useAgent = platform.envBool('LLM_ENABLED', true);
    var decision = useAgent
      ? agent.decide(event).then(function (d) {
        // Agent answered in text instead of a tool call: apply the rule.
        if (!d.tool) return ruleDecision(event, 'rule (agent gave no tool call)').then(function () { return d; });
        return d;
      }, function (err) {
        return ruleDecision(event, 'rule fallback', 'agent unavailable: ' + err.message)
          .then(function () { return { tool: null, error: err.message }; });
      })
      : ruleDecision(event, 'rule (LLM disabled)').then(function () { return { tool: null }; });

    return decision.then(function (d) {
      return guard.endDecision(event.id).then(function () { return state.load(); }).then(function (s) {
        var r = d.result || {};
        platform.sendJson(res, 200, {
          accepted: true,
          during_hold: !!begin.duringHold,
          agent: {
            tool: d.tool,
            reason: d.args && d.args.reason,
            applied: r.ok === true,
            refused: r.ok === false ? r.reason : undefined,
            ms: d.ms,
            error: d.error,
          },
          status: state.view(s),
        });
      });
    });
  });
}));

app.post('/fallback', guarded(function (req, res) {
  var body = platform.parseBody(req);
  return state.load().then(function (s) {
    var stillDeciding = s.phase === 'deciding' && s.event && s.event.id === String(body.event_id);
    if (!stillDeciding || !s.event.keyword_match) {
      platform.sendJson(res, 200, { applied: false, status: state.view(s) });
      return null;
    }
    return guard.requestPick('rule fallback (agent too slow)', 'watchdog', s.event.id).then(function (r) {
      return state.load().then(function (s2) {
        platform.sendJson(res, 200, { applied: !!r.ok, status: state.view(s2) });
      });
    });
  });
}));

app.get('/status', guarded(function (req, res) {
  return guard.advance().then(function (s) {
    var since = Number(platform.queryParam(req, 'since'));
    if (!isNaN(since) && since === s.version) {
      platform.sendJson(res, 200, { unchanged: true, version: s.version, now: Date.now() });
      return;
    }
    platform.sendJson(res, 200, state.view(s));
  });
}));

app.post('/control', guarded(function (req, res) {
  var action = platform.parseBody(req).action;
  var op;
  if (action === 'enable') op = guard.setEnabled(true);
  else if (action === 'disable') op = guard.setEnabled(false);
  else if (action === 'reset') op = guard.reset();
  else {
    platform.sendJson(res, 400, { error: 'action must be enable, disable or reset' });
    return null;
  }
  return op.then(function (s) { platform.sendJson(res, 200, state.view(s)); });
}));

app.post('/mcp', guarded(function (req, res) {
  return tools.handleMcpRequest(req.body).then(function (response) {
    if (response) {
      platform.sendJson(res, 200, response);
    } else {
      res.statusCode = 204;
      res.end();
    }
  });
}));

mimikModule.exports = function (context, req, res) {
  global.context = context;
  global.http = context.http;
  app(req, res, function (e) {
    platform.sendJson(res, e ? 400 : 404, { code: e ? 400 : 404, message: e ? String(e) : 'Not Found' });
  });
};
