// Reads the robot's joint telemetry — and nothing else.
//
// The robot mim (cobot-sim today, a real arm's driver later) has two MCP doors:
//   …/mcp          every tool, including motion  → never used here
//   …/observe/mcp  read-only tools (telemetry, status) → the only door this mim uses
// So this mim, wherever it runs (a phone), cannot move the arm, even by mistake.
//
// The robot is found on the mimik mesh (this node first, then link-local peers),
// or pinned with ROBOT_OBSERVE_URL. Callers never learn which machine answered.

var platform = require('../../../shared/mim-lib/platform');
var discovery = require('../../../shared/mim-lib/discovery');
var mcp = require('../../../shared/mim-lib/mcp-client');

// The only robot tools this mim ever calls. All are read-only.
var READ_ONLY_TOOLS = ['get_joint_telemetry', 'get_robot_status'];

// Accepts …/v1, …/v1/observe/mcp, …/v1/observe; refuses the full-control …/mcp door.
function normaliseObserveUrl(raw) {
  var u = String(raw || '').trim().replace(/\/+$/, '');
  if (/\/observe\/mcp$/.test(u)) return u;
  if (/\/observe$/.test(u)) return u + '/mcp';
  if (/\/mcp$/.test(u)) {
    throw new Error('ROBOT_OBSERVE_URL points at the robot\'s full-control MCP door (…/mcp). Use its read-only door: …/observe/mcp');
  }
  if (/\/v1$/.test(u)) return u + '/observe/mcp';
  throw new Error('ROBOT_OBSERVE_URL should look like http://<robot-node>:8083/api/cobot-sim/v1/observe/mcp');
}

function mimName() {
  return platform.env('ROBOT_MIM_NAME', 'cobot-sim');
}

// Resolves { url, where } — url is always a read-only …/observe/mcp address.
function locate(forceRefresh) {
  var pinned = platform.env('ROBOT_OBSERVE_URL', null);
  if (pinned) {
    try {
      return Promise.resolve({ url: normaliseObserveUrl(pinned), where: 'configured (ROBOT_OBSERVE_URL)' });
    } catch (e) {
      return Promise.reject(e);
    }
  }
  var name = mimName();
  return discovery.findMim(name, null, forceRefresh).then(function (hit) {
    return { url: hit.base + '/api/' + name + '/v1/observe/mcp', where: hit.where };
  });
}

function call(tool, args, forceRefresh) {
  if (READ_ONLY_TOOLS.indexOf(tool) < 0) {
    return Promise.reject(new Error('joint-health only uses read-only robot tools'));
  }
  return locate(forceRefresh).then(function (where) {
    return mcp.callTool(where.url, null, tool, args || {}).then(function (result) {
      return { result: result, where: where };
    });
  });
}

// Resolves { telemetry, where }. Retries once with fresh discovery if the
// cached robot stopped answering (e.g. the robot moved to another node).
function hostOf(url) {
  var m = /^(https?:\/\/[^/]+)/.exec(url || '');
  return m ? m[1] : String(url || '?');
}

// Turn a low-level failure into one line that says where and what to check.
function explainFailure(err, url, ms) {
  var raw = String((err && err.message) || err || 'no answer');
  var host = hostOf(url);
  if (/Unknown tool|Tool [^ ]+ not found|-32601/i.test(raw)) {
    return 'The robot at ' + host + ' answered but has no get_joint_telemetry tool: redeploy the updated cobot-sim mim on the laptop (' + raw + ')';
  }
  if (/Tool [^ ]+ failed/i.test(raw)) {
    return 'The robot at ' + host + ' answered, but its telemetry tool hit an error: rebuild and redeploy the cobot-sim mim (' + raw + ')';
  }
  return 'Can\'t reach the robot at ' + host + ' (' + raw + (ms > 3000 ? ', after ' + Math.round(ms / 1000) + ' s' : '') + '). ' +
    'Check that mimOE and the cobot-sim mim are running on that computer' +
    (platform.env('ROBOT_OBSERVE_URL', null) ? ', and that ROBOT_OBSERVE_URL has its current address (then redeploy).' : '.');
}

// Resolves { telemetry, where }. With discovery, retries once with a fresh
// lookup (the robot may have moved node); a pinned URL is not retried, so an
// unreachable robot costs one wait, not two.
function readTelemetry() {
  var started = Date.now();
  var pinned = !!platform.env('ROBOT_OBSERVE_URL', null);
  var first = call('get_joint_telemetry', {}, false);
  var attempt = pinned ? first : first.catch(function () { return call('get_joint_telemetry', {}, true); });
  return attempt.then(function (r) {
    if (!r.result || !r.result.joints) throw new Error('The robot sent no joint telemetry');
    return { telemetry: r.result, where: r.where };
  }, function (err) {
    return locate(false).then(function (w) { return w.url; }, function () { return null; }).then(function (url) {
      if (!url) throw err;   // the address itself is the problem (e.g. full-control door refused, nothing discovered)
      throw new Error(explainFailure(err, url, Date.now() - started));
    });
  });
}

module.exports = {
  READ_ONLY_TOOLS: READ_ONLY_TOOLS,
  normaliseObserveUrl: normaliseObserveUrl,
  locate: locate,
  readTelemetry: readTelemetry,
};
