// The maintenance chat agent: built on @mimik/agent-kit, on a model found by
// llm.js (this node or another mimOE node — it doesn't know or care which).
//
// It answers the operator's questions ("why is J2 red?", "is it safe to keep
// running?") by calling this mim's own read-only MCP tools. It has no tool that
// can move or stop the robot.

var agentKit = require('@mimik/agent-kit');
var platform = require('../../../shared/mim-lib/platform');
var llm = require('./llm');
var health = require('./health');

var Agent = agentKit.Agent;
var AGENT_EVENT = agentKit.AGENT_EVENT;

var ALLOWED_TOOLS = ['get_robot_health', 'get_joint_history'];

var INSTRUCTIONS = [
  'You are the maintenance assistant for a 6-joint robot arm, running on the operator\'s phone.',
  'Answer questions about the arm\'s health. Always call get_robot_health first.',
  'Call get_joint_history only if the question is about how one joint changed over time.',
  'Use only numbers returned by the tools. Joints are named J1 Base, J2 Shoulder, J3 Elbow, J4-J6 Wrist.',
  '"Extra current" is how much more a joint draws than a healthy joint needs; a growing value means extra friction (wear).',
  'Answer in 2 to 4 short sentences. You can only read data: you cannot move, stop or repair the robot.',
].join('\n');

function ownMcpEndpoint() {
  var info = platform.ctx().info;
  return {
    url: platform.localBase() + info.apiRoot + '/mcp',
    apiKey: platform.env('API_KEY', undefined),
    options: { toolWhitelist: ALLOWED_TOOLS, whitelistMode: 'include' },
  };
}

function approve(toolCalls) {
  return {
    approvals: toolCalls.map(function (c) {
      var ok = ALLOWED_TOOLS.indexOf(c.function && c.function.name) >= 0;
      return ok ? true : { approve: false, reason: 'Only read-only health tools are allowed' };
    }),
  };
}

// Plain answer when no model is reachable: the coded summary.
function fallbackAnswer() {
  return health.status().then(function (v) {
    if (v.alert && !v.alert.cleared_at) return v.alert.message;
    if (v.overall === 'learning') return 'Still learning what normal looks like (' + v.learning.samples + ' of ' + v.learning.needed + ' readings).';
    if (v.overall === 'offline') return 'The robot is not answering right now: ' + (v.error || 'unknown error');
    return 'All joints are within their normal range.';
  });
}

// Resolves { answer, by, tools, ms }.
async function ask(question) {
  var started = Date.now();
  var q = String(question || '').trim().slice(0, 500);
  if (!q) throw new Error('question is empty');

  var llmConfig = await llm.agentConfig();
  if (!llmConfig) {
    return { answer: await fallbackAnswer(), by: 'monitoring rules (no LLM reachable)', tools: [], ms: Date.now() - started };
  }
  var where = llmConfig._where;
  delete llmConfig._where;

  var agent = new Agent({
    name: 'joint-health-agent',
    instructions: INSTRUCTIONS,
    httpClient: platform.ctx().http,
    mcpEndpoints: [ownMcpEndpoint()],
    maxIterations: 3,
    llm: llmConfig,
  });

  var out = { answer: '', by: 'local LLM (' + llmConfig.model + ', ' + where + ')', tools: [], ms: 0 };
  var stream = await agent.run(q, { toolApproval: approve });
  for await (var ev of stream) {
    if (ev.type === AGENT_EVENT.TOOL_CALLS_DETECTED) {
      (ev.data.toolCalls || []).forEach(function (c) { out.tools.push(c.function && c.function.name); });
      out.answer = '';  // text before a tool call is thinking out loud; keep only the final reply
    } else if (ev.type === AGENT_EVENT.CONTENT_DELTA) {
      out.answer += ev.data.content || '';
    } else if (ev.type === AGENT_EVENT.CONVERSATION_COMPLETE || ev.type === AGENT_EVENT.MAX_ITERATIONS_REACHED) {
      break;
    }
  }
  out.answer = llm.stripThinking(out.answer);
  if (!out.answer) {
    out.answer = await fallbackAnswer();
    out.by = 'monitoring rules (the model gave no answer)';
  }
  out.ms = Date.now() - started;
  return out;
}

module.exports = { ask: ask, ALLOWED_TOOLS: ALLOWED_TOOLS };
