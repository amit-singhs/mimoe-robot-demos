// Where the words come from: a chat model served by mimOE's AI Foundation
// (OpenAI-compatible /mimik-ai/openai/v1), wherever one is available.
//
// A phone usually can't run a model itself, so this looks, in order:
//   1. INFERENCE_URL, if set   (e.g. http://<laptop>:8083/mimik-ai/openai/v1)
//   2. this node's mimOE
//   3. other mimOE nodes on the local mesh (link-local discovery)
// and uses the first one that serves a chat model. The agent never names a
// model or a machine; INFERENCE_MODEL can pin a model id if needed.
//
// The LLM only explains findings and answers questions. Detection is plain code
// (health.js), so alerts still work when no model can be reached.

var platform = require('../../../shared/mim-lib/platform');
var discovery = require('../../../shared/mim-lib/discovery');

var CACHE_KEY = 'joint-health:llm';
var CACHE_TTL_MS = 5 * 60 * 1000;
var NON_CHAT = /embed|whisper|clip|vision-encoder|rerank/i;

function authHeader() {
  var key = platform.env('INFERENCE_API_KEY', '');
  return key ? 'Bearer ' + key : undefined;
}

function baseUri() {
  return platform.env('INFERENCE_BASE_URI', '/mimik-ai/openai/v1');
}

function pickChatModel(list) {
  var pinned = platform.env('INFERENCE_MODEL', null);
  var chat = list.filter(function (m) {
    var kind = (m.kind || m.type || '').toLowerCase();
    if (kind && kind !== 'llm' && kind !== 'vlm') return false;
    return !NON_CHAT.test(m.id || '');
  });
  if (pinned) {
    for (var i = 0; i < chat.length; i++) if (chat[i].id === pinned) return pinned;
    return null; // pinned model not served here: try the next node
  }
  return chat.length ? chat[0].id : null;
}

function probe(base) {
  var headers = authHeader() ? { Authorization: authHeader() } : {};
  return platform.request({ url: base + '/models', headers: headers }).then(function (res) {
    var list = (res.json && (res.json.data || res.json.models)) || [];
    var id = pickChatModel(Array.isArray(list) ? list : []);
    return id ? { base: base, model: id } : null;
  }).catch(function () { return null; });
}

function candidates() {
  var out = [];
  var pinned = platform.env('INFERENCE_URL', null);
  if (pinned) out.push({ base: String(pinned).replace(/\/+$/, ''), where: 'configured (INFERENCE_URL)' });
  out.push({ base: platform.localBase() + baseUri(), where: 'this node' });
  return discovery.listMeshNodes().then(function (nodes) {
    var local = platform.localBase();
    nodes.forEach(function (n) {
      discovery.extractBases(n).forEach(function (b) {
        if (b === local) return;
        var base = b + baseUri();
        if (!out.some(function (c) { return c.base === base; })) out.push({ base: base, where: 'mesh peer' });
      });
    });
    return out;
  });
}

// Resolves { base, model, where } or null if no chat model is reachable.
function locate(forceRefresh) {
  if (!platform.envBool('LLM_ENABLED', true)) return Promise.resolve(null);
  return platform.storageGet(CACHE_KEY, null).then(function (cached) {
    if (!forceRefresh && cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.hit;
    return candidates().then(function (list) {
      var i = 0;
      function next() {
        if (i >= list.length) return Promise.resolve(null);
        var c = list[i++];
        return probe(c.base).then(function (hit) {
          if (hit) { hit.where = c.where; return hit; }
          return next();
        });
      }
      return next();
    }).then(function (hit) {
      return platform.storageSet(CACHE_KEY, { at: Date.now(), hit: hit }).then(function () { return hit; });
    });
  });
}

function stripThinking(text) {
  return String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^\s+|\s+$/g, '');
}

// One short completion (no tools). Resolves { text, model, where } or rejects.
function complete(system, user, maxTokens) {
  return locate(false).then(function (hit) {
    if (!hit) throw new Error('no chat model reachable on this node or the mesh');
    var headers = { 'Content-Type': 'application/json' };
    if (authHeader()) headers.Authorization = authHeader();
    return platform.request({
      url: hit.base + '/chat/completions',
      method: 'POST',
      headers: headers,
      json: {
        model: hit.model,
        messages: [{ role: 'system', content: system + '\n/no_think' }, { role: 'user', content: user }],
        temperature: 0.2,
        max_tokens: maxTokens || 160,
        stream: false,
      },
    }).then(function (res) {
      var m = res.json && res.json.choices && res.json.choices[0] && res.json.choices[0].message;
      var text = stripThinking(m && m.content);
      if (!text) {
        // the cached model may have gone away: look again next time
        return platform.storageSet(CACHE_KEY, null).then(function () { throw new Error('the model returned no text'); });
      }
      return { text: text, model: hit.model, where: hit.where };
    });
  });
}

// agent-kit llm config for the chat agent, using the same discovered model.
function agentConfig() {
  return locate(false).then(function (hit) {
    if (!hit) return null;
    return {
      endpoint: hit.base + '/chat/completions',
      apiKey: authHeader(),
      model: hit.model,
      temperature: 0.2,
      max_tokens: 320,
      no_think: true,
      _where: hit.where,
    };
  });
}

var EXPLAIN_SYSTEM = [
  'You explain robot arm maintenance findings to an operator, in plain words.',
  'You get the findings as JSON, already measured and checked by the monitoring software.',
  'Write 2 or 3 short sentences: what is happening, the most likely cause, and what to do next.',
  'Use only numbers that appear in the findings. Do not invent part names or numbers.',
  'You cannot move or stop the robot, so never say you will.',
].join('\n');

// Explanation for an alert. Resolves { text, by } — falls back to the coded message.
function explain(alert, joint) {
  var facts = {
    joint: alert.label,
    level: alert.level,
    finding: alert.message,
    extra_current_a: joint && joint.extra_a,
    normal_spread_a: joint && joint.normal_spread_a,
    rising_a_per_min: joint && joint.trend_a_per_min,
    temperature_c: joint && joint.temperature_c,
    temperature_rise_c: joint && joint.temperature_rise_c,
  };
  return complete(EXPLAIN_SYSTEM, JSON.stringify(facts), 160).then(function (r) {
    return { text: r.text, by: 'local LLM (' + r.model + ', ' + r.where + ')' };
  }, function (err) {
    return { text: alert.message, by: 'monitoring rules (no LLM: ' + String((err && err.message) || err) + ')' };
  });
}

module.exports = { locate: locate, complete: complete, agentConfig: agentConfig, explain: explain, stripThinking: stripThinking };
