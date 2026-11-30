// Minimal MCP (JSON-RPC over HTTP) client for calling another mim's /mcp endpoint.
// Compatible with servers built on @mimik/mcp-kit, which are stateless per request.

var platform = require('./platform');

var nextId = 1;

function rpc(url, apiKey, method, params) {
  var headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  return platform.request({
    url: url,
    method: 'POST',
    headers: headers,
    json: { jsonrpc: '2.0', id: nextId++, method: method, params: params || {} },
  }).then(function (res) {
    if (!res.json) throw new Error('MCP server returned non-JSON (HTTP ' + res.status + ')');
    if (res.json.error) throw new Error('MCP error: ' + (res.json.error.message || JSON.stringify(res.json.error)));
    return res.json.result;
  });
}

// Returns the text content of a tool result, parsed as JSON when possible.
function callTool(url, apiKey, name, args) {
  return rpc(url, apiKey, 'tools/call', { name: name, arguments: args || {} }).then(function (result) {
    if (result && result.isError) {
      var t = result.content && result.content[0] && result.content[0].text;
      throw new Error('Tool ' + name + ' failed: ' + (t || 'unknown error'));
    }
    var text = result && result.content && result.content[0] && result.content[0].text;
    if (text === undefined) return result;
    try { return JSON.parse(text); } catch (e) { return text; }
  });
}

function listTools(url, apiKey) {
  return rpc(url, apiKey, 'tools/list', {}).then(function (r) { return (r && r.tools) || []; });
}

module.exports = { rpc: rpc, callTool: callTool, listTools: listTools };
