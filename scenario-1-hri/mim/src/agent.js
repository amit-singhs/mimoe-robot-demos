// The intent agent: built on @mimik/agent-kit, running on mimOE's local model.
//
// It reads one operator input (a gesture or what was said) and answers by
// calling exactly one tool on this mim's own MCP server:
//   grip_object · release_object · no_action
// Those tools go through the safety guard, so the agent can choose *what*
// to do but never *how* the robot moves. It has no idea where the robot or
// the model actually run.

var agentKit = require('@mimik/agent-kit');
var platform = require('../../../shared/mim-lib/platform');
var llm = require('./llm');

var Agent = agentKit.Agent;
var AGENT_EVENT = agentKit.AGENT_EVENT;

var ALLOWED_TOOLS = ['grip_object', 'release_object', 'no_action'];

var INSTRUCTIONS = [
  'You turn a human operator\'s input into one command for a robot gripper.',
  'You receive either a hand gesture or a spoken transcript.',
  '',
  'Rules:',
  '- A "pinch" gesture always means grip: call grip_object.',
  '- Speech asking the robot to grip, grab, pick up, take or hold the object: call grip_object.',
  '- Speech asking to release, drop, let go, put down or open: call release_object.',
  '- Anything else (chatter, questions, unclear speech): call no_action.',
  '- Always call exactly one tool. Put a short reason (under 12 words) in its "reason" argument.',
  '- Never reply with text only.',
].join('\n');

function describe(event) {
  if (event.modality === 'gesture') {
    return 'Operator input: hand gesture "' + event.label + '" (confidence ' + Number(event.confidence).toFixed(2) + ').';
  }
  return 'Operator input: speech transcript "' + (event.text || '') + '" (confidence ' + Number(event.confidence).toFixed(2) + ').';
}

function ownMcpEndpoint() {
  var info = platform.ctx().info;
  return {
    url: platform.localBase() + info.apiRoot + '/mcp',
    apiKey: platform.env('API_KEY', undefined),
    options: { toolWhitelist: ALLOWED_TOOLS, whitelistMode: 'include' },
  };
}

// Layer 2 of agent-kit security: approve only our three tools, and stop
// after the first execution (one decision, one LLM round trip).
function approve(toolCalls) {
  return {
    stopAfterExecution: true,
    approvals: toolCalls.map(function (c, i) {
      var allowed = i === 0 && ALLOWED_TOOLS.indexOf(c.function && c.function.name) >= 0;
      return allowed ? true : { approve: false, reason: 'Only one of ' + ALLOWED_TOOLS.join(', ') + ' is allowed' };
    }),
  };
}

// agent-kit wraps the MCP result as a JSON string; unwrap to our tool's own JSON.
function toolOutcome(content) {
  try {
    var mcpResult = JSON.parse(content);
    if (mcpResult && mcpResult.error) return { ok: false, reason: mcpResult.error };
    var t = mcpResult && mcpResult.content && mcpResult.content[0] && mcpResult.content[0].text;
    return t ? JSON.parse(t) : mcpResult;
  } catch (e) {
    return { ok: false, reason: 'unreadable tool result' };
  }
}

// Resolves { tool, args, result, text, ms }.
async function decide(event) {
  var started = Date.now();
  var llmConfig = await llm.config();

  var agent = new Agent({
    name: 'hri-intent-agent',
    instructions: INSTRUCTIONS,
    httpClient: platform.ctx().http,
    mcpEndpoints: [ownMcpEndpoint()],
    maxIterations: 2,
    llm: llmConfig,
  });

  var out = { tool: null, args: null, result: null, text: '', ms: 0 };
  var stream = await agent.run(describe(event), { toolApproval: approve });

  for await (var ev of stream) {
    if (ev.type === AGENT_EVENT.TOOL_CALLS_DETECTED && !out.tool) {
      var call = ev.data.toolCalls[0];
      out.tool = call.function.name;
      try { out.args = JSON.parse(call.function.arguments || '{}'); } catch (e) { out.args = {}; }
    } else if (ev.type === AGENT_EVENT.TOOL_RESULTS) {
      out.result = toolOutcome(ev.data.results && ev.data.results[0] && ev.data.results[0].content);
    } else if (ev.type === AGENT_EVENT.CONTENT_DELTA) {
      out.text += ev.data.content || '';
    } else if (ev.type === AGENT_EVENT.CONVERSATION_COMPLETE || ev.type === AGENT_EVENT.MAX_ITERATIONS_REACHED) {
      break;
    }
  }
  out.ms = Date.now() - started;
  return out;
}

module.exports = { decide: decide, ALLOWED_TOOLS: ALLOWED_TOOLS };
