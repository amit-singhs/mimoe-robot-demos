// MCP tools served by hri-intent (built with @mimik/mcp-kit).
//
// The intent agent is whitelisted to the first three. All of them are also
// available to any other mimOE agent on the mesh, so this mim is both a
// trigger for humans and a tool for agents.

var mcpKit = require('@mimik/mcp-kit');
var guard = require('./guard');
var state = require('./state');

var McpServer = mcpKit.McpServer;
var z = mcpKit.z;

var server = new McpServer({ name: 'hri-intent', version: '1.0.0' });

function text(obj) {
  return { content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] };
}

// While an operator event is being decided, the caller is the on-device agent.
function whoIsCalling() {
  return state.load().then(function (s) {
    return guard.isAgentTurn(s) ? 'on-device agent' : 'external agent';
  });
}

var reasonArg = { reason: z.string().describe('Short reason for this decision').optional() };

server.tool('grip_object', 'Grip the object in front of the robot, hold it, then set it down safely.', reasonArg,
  function (args) {
    return whoIsCalling().then(function (who) {
      return guard.requestPick(who, args && args.reason);
    }).then(text);
  });

server.tool('release_object', 'Release the object the robot is holding (sets it down first).', reasonArg,
  function (args) {
    return whoIsCalling().then(function (who) {
      return guard.requestRelease(who, args && args.reason);
    }).then(text);
  });

server.tool('no_action', 'Do nothing: the input was not a robot command.', reasonArg,
  function (args) {
    return whoIsCalling().then(function (who) {
      return guard.ignore(who, args && args.reason, null);
    }).then(function () { return text({ ok: true }); });
  });

server.tool('get_hri_status', 'Current pick-cycle status of the human-robot interaction trigger.', {},
  function () {
    return guard.advance().then(function (s) { return text(state.view(s)); });
  });

server.tool('set_trigger_enabled', 'Arm or disarm the pinch/voice trigger.',
  { enabled: z.boolean().describe('true to arm, false to disarm') },
  function (args) {
    return guard.setEnabled(args.enabled).then(function (s) { return text({ enabled: s.enabled }); });
  });

module.exports = server;
