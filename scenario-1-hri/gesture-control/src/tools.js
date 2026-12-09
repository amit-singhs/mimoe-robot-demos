// MCP tools (built with @mimik/mcp-kit). Any agent on the mimik mesh that
// discovers this mim can trigger the same command as a pinch, or read the status.

var mcpKit = require('@mimik/mcp-kit');
var commands = require('./commands');
var state = require('./state');

var server = new mcpKit.McpServer({ name: 'gesture-control', version: '1.0.0' });

function text(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj) }] };
}

server.tool('trigger_pick_place',
  'Send one pick-and-place command to the robot, exactly as a pinch or the spoken word "grip" would. Waits until the robot finishes and returns its summary and steps. Refused while a previous command is still running.',
  {},
  function () {
    return commands.submit({ modality: 'manual', label: 'mcp' }, 'mcp').then(function (r) { return text(r.body); });
  });

server.tool('get_gesture_status',
  'Whether a command is running, and the result of the last one (summary and steps).',
  {},
  function () {
    return commands.status().then(function (s) { return text(state.view(s)); });
  });

module.exports = server;
