// robot-arm (mock) — a stand-in for the 3D simulator's mim.
//
// Exposes the same MCP tool names as shared/contracts/robot-contract.json so
// the agents can be tested end to end before the simulator is wired in.
// It also keeps a command log, which is the evidence for proof tests
// ("did a command reach the robot?").
//
//   POST /mcp          MCP tools
//   GET  /state        current arm state + command log
//   GET  /healthcheck  unauthenticated liveness probe (used by discovery)

var Router = require('router');
var mcpKit = require('@mimik/mcp-kit');
var platform = require('../../shared/mim-lib/platform');

var McpServer = mcpKit.McpServer;
var z = mcpKit.z;

var KEY = 'arm:state';
var MAX_LOG = 50;

function fresh() {
  return { gripper: 'open', height_mm: 0, holding: false, log: [] };
}

function load() { return platform.storageGet(KEY, null).then(function (s) { return s || fresh(); }); }
function save(s) { return platform.storageSet(KEY, s).then(function () { return s; }); }

function record(command, args, mutate) {
  return load().then(function (s) {
    mutate(s);
    s.log.unshift({ t: Date.now(), command: command, args: args || {} });
    if (s.log.length > MAX_LOG) s.log.length = MAX_LOG;
    return save(s);
  }).then(function (s) {
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, command: command, state: summary(s) }) }] };
  });
}

function summary(s) {
  return { gripper: s.gripper, height_mm: s.height_mm, holding: s.holding };
}

var server = new McpServer({ name: 'robot-arm', version: '1.0.0' });

server.tool('close_gripper', 'Close the gripper on the object.', {}, function () {
  return record('close_gripper', {}, function (s) { s.gripper = 'closed'; s.holding = true; });
});

server.tool('open_gripper', 'Open the gripper.', {}, function () {
  return record('open_gripper', {}, function (s) { s.gripper = 'open'; s.holding = false; });
});

server.tool('lift', 'Lift the end effector by a height in millimetres.',
  { height_mm: z.number().describe('Height to lift, in mm').optional() },
  function (args) {
    var h = (args && args.height_mm) || 80;
    return record('lift', { height_mm: h }, function (s) { s.height_mm = h; });
  });

server.tool('set_down', 'Lower the end effector back to the table.', {}, function () {
  return record('set_down', {}, function (s) { s.height_mm = 0; });
});

server.tool('get_status', 'Current arm state.', {}, function () {
  return load().then(function (s) { return { content: [{ type: 'text', text: JSON.stringify(summary(s)) }] }; });
});

server.tool('get_command_log', 'Most recent commands received by the arm, newest first.', {}, function () {
  return load().then(function (s) { return { content: [{ type: 'text', text: JSON.stringify(s.log) }] }; });
});

var app = Router();

function authed(fn) {
  return function (req, res) {
    if (!platform.isAuthorized(req)) { platform.sendJson(res, 401, { error: 'unauthorized' }); return; }
    Promise.resolve().then(function () { return fn(req, res); }).catch(function (err) {
      platform.sendJson(res, 500, { error: String((err && err.message) || err) });
    });
  };
}

app.get('/healthcheck', function (req, res) {
  platform.sendJson(res, 200, { status: 'ok', mim: 'robot-arm', mock: true });
});

app.get('/state', authed(function (req, res) {
  return load().then(function (s) { platform.sendJson(res, 200, { state: summary(s), log: s.log }); });
}));

app.post('/mcp', authed(function (req, res) {
  return server.handleMcpRequest(req.body).then(function (response) {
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
