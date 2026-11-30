// Find a mim by name anywhere on the local mimOE mesh.
//
// Order: explicit override → this node → nodes from mimOE link-local discovery.
// Callers never learn (or care) which machine answered. Results are cached
// in mim storage so discovery runs only when the cache is stale or the
// cached endpoint stops answering.

var platform = require('./platform');

var CACHE_TTL_MS = 60 * 1000;

// Insight's node format can vary between mimOE versions, so collect every
// http(s)://host:port base URL found anywhere inside a node record.
function extractBases(node) {
  var found = {};
  function walk(v) {
    if (!v) return;
    if (typeof v === 'string') {
      var re = /https?:\/\/[^\s"'/]+/g;
      var m;
      while ((m = re.exec(v)) !== null) found[m[0]] = true;
      return;
    }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (typeof v === 'object') {
      Object.keys(v).forEach(function (k) { walk(v[k]); });
      // Some records split ip and port
      if (v.ip && v.port) found['http://' + v.ip + ':' + v.port] = true;
    }
  }
  walk(node);
  return Object.keys(found);
}

function listMeshNodes() {
  var key = platform.env('INSIGHT_API_KEY', '');
  return platform.request({
    url: platform.localBase() + '/mimik-mesh/insight/v1/nodes?type=linkLocal',
    headers: key ? { Authorization: 'Bearer ' + key } : {},
  }).then(function (res) {
    var body = res.json || {};
    var nodes = body.data || body.nodes || (Array.isArray(body) ? body : []);
    return Array.isArray(nodes) ? nodes : [];
  }).catch(function () { return []; });
}

function probe(base, mimName) {
  var url = base + '/api/' + mimName + '/v1/healthcheck';
  return platform.request({ url: url }).then(function (res) {
    var ok = res.json && res.json.status === 'ok' && (!res.json.mim || res.json.mim === mimName);
    return ok ? base : null;
  }).catch(function () { return null; });
}

// Probe candidates one at a time (keeps load low on the Duktape runtime).
function firstAlive(bases, mimName) {
  var i = 0;
  function next() {
    if (i >= bases.length) return Promise.resolve(null);
    var b = bases[i++];
    return probe(b, mimName).then(function (hit) { return hit || next(); });
  }
  return next();
}

// Resolves { base, mcpUrl, where } or throws if the mim can't be found.
function findMim(mimName, overrideMcpUrl, forceRefresh) {
  if (overrideMcpUrl) {
    return Promise.resolve({ base: null, mcpUrl: overrideMcpUrl, where: 'override' });
  }
  var cacheKey = 'discovery:' + mimName;
  return platform.storageGet(cacheKey, null).then(function (cached) {
    if (!forceRefresh && cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.hit;

    var local = platform.localBase();
    return probe(local, mimName).then(function (hit) {
      if (hit) return { base: hit, where: 'this node' };
      return listMeshNodes().then(function (nodes) {
        var bases = [];
        nodes.forEach(function (n) {
          extractBases(n).forEach(function (b) { if (bases.indexOf(b) < 0 && b !== local) bases.push(b); });
        });
        return firstAlive(bases, mimName).then(function (remote) {
          return remote ? { base: remote, where: 'mesh peer' } : null;
        });
      });
    }).then(function (hit) {
      if (!hit) throw new Error('Could not find a "' + mimName + '" mim on this node or the local mesh');
      hit.mcpUrl = hit.base + '/api/' + mimName + '/v1/mcp';
      return platform.storageSet(cacheKey, { at: Date.now(), hit: hit }).then(function () { return hit; });
    });
  });
}

module.exports = { findMim: findMim, listMeshNodes: listMeshNodes, extractBases: extractBases };
