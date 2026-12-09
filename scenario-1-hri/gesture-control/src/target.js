// Finds the task-skills service and asks it to run the gesture pick-and-place.
//
// Where task-skills runs is not hard-coded. In order:
//   1. TASK_SKILLS_URL, if set (e.g. http://192.168.1.5:8083/api/task-skills/v1)
//   2. this mimOE node
//   3. any other mimOE node on the local mimik mesh (link-local discovery)
//
// task-skills drives the simulator today and a real arm's driver tomorrow;
// this mim doesn't need to change for that.

var platform = require('../../../shared/mim-lib/platform');
var discovery = require('../../../shared/mim-lib/discovery');

var PICK_PLACE_PATH = '/gesture/pick-place';

function mimName() {
  return platform.env('TASK_SKILLS_MIM_NAME', 'task-skills');
}

// Accepts a base URL, or the full pick-place URL pasted from the task-skills docs.
function normaliseBase(url) {
  var u = String(url).replace(/\/+$/, '');
  if (u.slice(-PICK_PLACE_PATH.length) === PICK_PLACE_PATH) u = u.slice(0, -PICK_PLACE_PATH.length);
  return u;
}

// Resolves { base, where } — base ends in /api/<name>/v1
function locate(forceRefresh) {
  var override = platform.env('TASK_SKILLS_URL', null);
  if (override) return Promise.resolve({ base: normaliseBase(override), where: 'configured URL' });
  var name = mimName();
  return discovery.findMim(name, null, forceRefresh).then(function (hit) {
    return { base: hit.base + '/api/' + name + '/v1', where: hit.where };
  });
}

// Runs one gesture pick-and-place and waits for the robot to finish.
// Always resolves with a task-skills-shaped body: { ok, summary, steps, busy? }
// plus `where` (which node answered). Rejects only if task-skills can't be reached.
function pickPlace(forceRefresh) {
  var object = platform.env('TARGET_OBJECT', '');
  return locate(forceRefresh).then(function (t) {
    return platform.requestJson({
      url: t.base + PICK_PLACE_PATH,
      method: 'POST',
      json: object ? { object: object } : {},
    }).then(function (res) {
      var body = res.json;
      if (!body || typeof body !== 'object') {
        return { ok: false, summary: 'task-skills replied without a JSON body (HTTP ' + res.status + ').', steps: [], where: t.where, url: t.base };
      }
      return {
        ok: body.ok === true,
        busy: !!body.busy,
        summary: body.summary || (body.ok ? 'Done.' : (body.error || 'The robot reported an error.')),
        steps: Array.isArray(body.steps) ? body.steps : [],
        where: t.where,
        url: t.base,
      };
    });
  });
}

module.exports = { pickPlace: pickPlace, locate: locate, normaliseBase: normaliseBase };
