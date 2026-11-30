// The only place that knows a robot exists. It maps logical actions
// (grip, lift, set_down, release) to the robot mim's MCP tools using the
// shared contract, and finds the robot through mimOE discovery.

var platform = require('../../../shared/mim-lib/platform');
var mcp = require('../../../shared/mim-lib/mcp-client');
var discovery = require('../../../shared/mim-lib/discovery');
var contract = require('../../../shared/contracts/robot-contract.json');

function mimName() {
  return platform.env('ROBOT_MIM_NAME', contract.robot_mim_name);
}

function locate(forceRefresh) {
  return discovery.findMim(mimName(), platform.env('ROBOT_MCP_URL', null), forceRefresh);
}

function act(action, extraArgs) {
  var spec = contract.actions[action];
  if (!spec) return Promise.reject(new Error('Unknown robot action: ' + action));
  var args = Object.assign({}, spec.args, extraArgs || {});
  var key = platform.env('ROBOT_API_KEY', null);

  return locate(false).then(function (where) {
    return mcp.callTool(where.mcpUrl, key, spec.tool, args).then(function (result) {
      return { where: where.where, result: result };
    }, function (err) {
      // Cached endpoint may be stale (robot moved/restarted): rediscover once.
      if (where.where === 'override') throw err;
      return locate(true).then(function (again) {
        return mcp.callTool(again.mcpUrl, key, spec.tool, args).then(function (result) {
          return { where: again.where, result: result };
        });
      });
    });
  });
}

module.exports = { act: act, locate: locate, timings: contract.timings_ms };
