// Where the agent's "brain" comes from — resolved entirely by mimOE.
//
// The agent never names a model or a machine. It asks mimOE's local
// OpenAI-compatible inference service which chat model is being served and
// uses that. INFERENCE_MODEL can pin one (e.g. for a speed benchmark), but
// nothing in the agent changes either way.

var platform = require('../../../shared/mim-lib/platform');

var CACHE_KEY = 'llm:model';
var CACHE_TTL_MS = 5 * 60 * 1000;
var NON_CHAT = /embed|whisper|clip|vision-encoder|rerank/i;

function baseUri() {
  return platform.env('INFERENCE_BASE_URI', '/mimik-ai/openai/v1');
}

function authHeader() {
  var key = platform.env('INFERENCE_API_KEY', '');
  return key ? 'Bearer ' + key : undefined;
}

function pickChatModel(list) {
  var chat = list.filter(function (m) {
    var kind = (m.kind || m.type || '').toLowerCase();
    if (kind && kind !== 'llm' && kind !== 'vlm') return false;
    return !NON_CHAT.test(m.id || '');
  });
  return chat.length ? chat[0].id : null;
}

function resolveModel() {
  var pinned = platform.env('INFERENCE_MODEL', null);
  if (pinned) return Promise.resolve(pinned);

  return platform.storageGet(CACHE_KEY, null).then(function (cached) {
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.id;
    return platform.request({
      url: platform.localBase() + baseUri() + '/models',
      headers: authHeader() ? { Authorization: authHeader() } : {},
    }).then(function (res) {
      var list = (res.json && (res.json.data || res.json.models)) || [];
      var id = pickChatModel(Array.isArray(list) ? list : []);
      if (!id) throw new Error('mimOE is not serving a chat model — install one in mimOE Studio');
      return platform.storageSet(CACHE_KEY, { at: Date.now(), id: id }).then(function () { return id; });
    });
  });
}

// agent-kit llm config. The model id is passed through, never interpreted.
function config() {
  return resolveModel().then(function (model) {
    return {
      endpoint: platform.localBase() + baseUri() + '/chat/completions',
      apiKey: authHeader(),
      model: model,
      temperature: 0.1,
      max_tokens: 256,
      no_think: true,
    };
  });
}

module.exports = { config: config, resolveModel: resolveModel };
