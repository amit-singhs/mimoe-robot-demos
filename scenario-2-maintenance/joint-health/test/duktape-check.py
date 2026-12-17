# Runs the built joint-health bundle in Duktape — the JavaScript engine inside mimOE —
# with a stubbed mimOE context (storage, http). Catches code that works in Node
# but not on mimOE. Usage (from scenario-2-maintenance/joint-health):
#   npm run build && npm run test:duktape        (needs: pip install dukpy)
import json, os, sys
try:
    import dukpy
except ImportError:
    sys.exit('Install dukpy first:  pip install dukpy')
here = os.path.dirname(os.path.abspath(__file__))
bundle_path = os.path.join(here, '..', 'build', 'index.js')
if not os.path.exists(bundle_path):
    sys.exit('Build the mim first:  npm run build')
bundle = open(bundle_path).read()
tele = json.load(open(os.path.join(here, 'telemetry-sample.json')))
js = dukpy.JSInterpreter()
js.evaljs('''
// mimOE's Duktape is ES5: remove the ES2015 Math functions this test engine has, so using them fails here too.
(function () { var m = ['tanh','sinh','cosh','asinh','acosh','atanh','sign','hypot','cbrt','log2','log10','log1p','expm1','trunc','fround','clz32','imul']; for (var i = 0; i < m.length; i++) { try { delete Math[m[i]]; } catch (e) {} } })();
var mimikModule = {}; var global = this; var __store = {}; var __out = []; var __tele = %s; var __n = 0;
var __ctx = {
  env: { API_KEY: 'k', ROBOT_OBSERVE_URL: 'http://robot:8083/api/cobot-sim/v1/observe/mcp', LEARN_SAMPLES: '5', LLM_ENABLED: 'false' },
  info: { httpPort: 8083, apiRoot: '/api/joint-health/v1' },
  storage: { getItem: function (k) { return __store[k] === undefined ? null : __store[k]; }, setItem: function (k, v) { __store[k] = String(v); } },
  http: { request: function (o) {
    if (o.url.indexOf('/observe/mcp') > 0) {
      var t = JSON.parse(JSON.stringify(__tele)); __n++;
      if (__n > 6) { t.joints[1].actual_current_a = t.joints[1].actual_current_a - 0.6; }   // worn shoulder (current is negative)
      t.time = __n;
      o.success({ status: 200, data: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(t) }] } }) });
    } else { o.error({ message: 'no route ' + o.url }); }
  } }
};
function __call(method, url, body) {
  var res = { statusCode: 200, headers: {}, setHeader: function (k, v) { this.headers[k] = v; },
    end: function (b) { __out.push({ status: this.statusCode, body: b, type: this.headers['content-type'] }); } };
  mimikModule.exports(__ctx, { method: method, url: url, body: body ? JSON.stringify(body) : '', headers: { 'x-api-key': 'k', 'content-type': 'application/json' } }, res);
}
''' % json.dumps(tele) + bundle + '\n;1')

def call(method, url, body=None):
    n0 = js.evaljs('__out.length')
    js.evaljs('__call(%s,%s,%s); 1' % (json.dumps(method), json.dumps(url), json.dumps(body)))
    for _ in range(2000):
        if js.evaljs('__out.length') > n0: break
    else: raise RuntimeError('no response ' + url)
    return json.loads(js.evaljs('JSON.stringify(__out[__out.length-1])'))

ok = True
def check(label, cond):
    global ok; ok = ok and cond; print(('  ok   ' if cond else '  FAIL ') + label)

r = call('GET', '/healthcheck'); check('healthcheck', json.loads(r['body'])['status'] == 'ok')
r = call('GET', '/'); check('page served (%d bytes html)' % len(r['body']), r['type'].startswith('text/html') and 'Robot health' in r['body'])
levels = []
for i in range(14):
    v = json.loads(call('GET', '/check')['body']); levels.append(v['overall'])
    js.evaljs('var __s = JSON.parse(__store["joint-health:state"]); __s.readAt = 0; __store["joint-health:state"] = JSON.stringify(__s); 1')  # skip the 0.9 s throttle
check('learning → ok → watch/alert: ' + ' '.join(levels), levels[0] == 'learning' and 'ok' in levels and levels[-1] == 'alert')
check('alert names J2 Shoulder', 'J2 Shoulder' in v['alert']['message'])
r = call('POST', '/explain'); e = json.loads(r['body'])
check('explain falls back to the coded message without an LLM', e['explained'] and 'monitoring rules' in e['by'])
r = call('POST', '/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'})
check('MCP tools: ' + ', '.join(t['name'] for t in json.loads(r['body'])['result']['tools']), True)
r = call('POST', '/mcp', {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'get_robot_health', 'arguments': {}}})
check('get_robot_health via MCP', json.loads(json.loads(r['body'])['result']['content'][0]['text'])['overall'] == 'alert')
r = call('POST', '/chat', {'question': 'how is it?'}); c = json.loads(r['body'])
check('chat without a model answers from the rules', 'monitoring rules' in c['by'])
r = call('POST', '/control', {'action': 'relearn', 'joint': 'shoulder'})
check('relearn shoulder', json.loads(r['body'])['joints'][1]['level'] == 'learning')
print('\nAll good — joint-health runs in Duktape.' if ok else '\nSome checks failed.'); sys.exit(0 if ok else 1)
