// Small helpers over the mimOE JS runtime (global.context), shared by our mims.
// The runtime is Duktape (ES5 after Babel): no timers, no Node APIs.
// Everything here only uses what mimOE injects per request.

function ctx() {
  return global.context;
}

function env(name, fallback) {
  var e = (ctx() && ctx().env) || {};
  var v = e[name];
  return v === undefined || v === null || v === '' ? fallback : v;
}

function envBool(name, fallback) {
  var v = env(name, null);
  if (v === null) return fallback;
  return String(v).toLowerCase() === 'true' || v === '1';
}

function envNum(name, fallback) {
  var v = Number(env(name, NaN));
  return isNaN(v) ? fallback : v;
}

function localBase() {
  return 'http://127.0.0.1:' + ctx().info.httpPort;
}

// Promise wrapper over global.context.http.request.
// Resolves { status, data, json } — json is null when the body isn't JSON.
function request(opt) {
  return new Promise(function (resolve, reject) {
    var headers = opt.headers || {};
    var data = opt.json !== undefined ? JSON.stringify(opt.json) : opt.data;
    if (opt.json !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    ctx().http.request({
      url: opt.url,
      type: opt.method || 'GET',
      headers: headers,
      data: data,
      success: function (result) {
        var json = null;
        try { json = JSON.parse(result.data); } catch (e) { json = null; }
        resolve({ status: result.status || 200, data: result.data, json: json });
      },
      error: function (err) {
        var msg = (err && (err.message || err.content)) || 'request failed';
        reject(err instanceof Error ? err : new Error(String(msg)));
      },
    });
  });
}

// Like request(), but a 4xx/5xx reply that carries a JSON body resolves instead
// of rejecting, so callers can read error bodies such as {ok:false, busy:true}.
// Rejects only when there is no usable reply (unreachable host, timeout, …).
// Resolves { status, json, data }.
function requestJson(opt) {
  return new Promise(function (resolve, reject) {
    var headers = opt.headers || {};
    var data = opt.json !== undefined ? JSON.stringify(opt.json) : opt.data;
    if (opt.json !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    function parse(text) {
      if (text === undefined || text === null || text === '') return null;
      if (typeof text === 'object') return text;
      try { return JSON.parse(text); } catch (e) { return null; }
    }
    ctx().http.request({
      url: opt.url,
      type: opt.method || 'GET',
      headers: headers,
      data: data,
      success: function (result) {
        resolve({ status: result.status || result.statusCode || 200, json: parse(result.data), data: result.data });
      },
      error: function (err) {
        var body = err && (err.content !== undefined ? err.content : err.data);
        var json = parse(body);
        if (json) {
          resolve({ status: (err && (err.status || err.statusCode)) || 0, json: json, data: body });
          return;
        }
        var msg = (err && (err.message || err.content)) || 'request failed';
        reject(err instanceof Error ? err : new Error(String(msg)));
      },
    });
  });
}

// Storage may be sync or async depending on runtime version; normalise to promises.
function storageGet(key, fallback) {
  return Promise.resolve(ctx().storage.getItem(key)).then(function (raw) {
    if (raw === undefined || raw === null || raw === '') return fallback;
    try { return JSON.parse(raw); } catch (e) { return fallback; }
  });
}

function storageSet(key, value) {
  return Promise.resolve(ctx().storage.setItem(key, JSON.stringify(value)));
}

function header(req, name) {
  var h = req.headers || {};
  return h[name] || h[name.toLowerCase()] || null;
}

// Accepts `x-api-key: <key>` or `Authorization: Bearer <key>`.
// If the mim was deployed without an API_KEY, auth is off (local dev only).
function isAuthorized(req) {
  var expected = env('API_KEY', null);
  if (!expected) return true;
  var key = header(req, 'x-api-key');
  if (!key) {
    var auth = header(req, 'authorization') || '';
    var m = /^bearer\s+(.+)$/i.exec(auth);
    key = m ? m[1] : null;
  }
  return key === expected;
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

function sendHtml(res, html) {
  res.statusCode = 200;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(html);
}

function parseBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'object') return req.body;
  try { return JSON.parse(req.body); } catch (e) { return {}; }
}

function queryParam(req, name) {
  var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(req.url || '');
  return m ? decodeURIComponent(m[1]) : null;
}

module.exports = {
  ctx: ctx,
  env: env,
  envBool: envBool,
  envNum: envNum,
  localBase: localBase,
  request: request,
  requestJson: requestJson,
  storageGet: storageGet,
  storageSet: storageSet,
  header: header,
  isAuthorized: isAuthorized,
  sendJson: sendJson,
  sendHtml: sendHtml,
  parseBody: parseBody,
  queryParam: queryParam,
};
