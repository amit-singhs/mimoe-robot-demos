// Command state, kept in mim storage so every request (and every client) sees
// the same truth.
//
//   idle ──pinch/"grip"──▶ sent ──robot replied──▶ complete | error ──▶ (next command)
//
// While the phase is "sent", every new command is refused: only one command
// can be running on the robot at a time.

var platform = require('../../../shared/mim-lib/platform');

var KEY = 'gesture-control:state';
var MAX_LOG = 20;

function fresh() {
  return {
    version: 0,
    phase: 'idle',
    label: 'Ready: pinch or say "grip"',
    since: Date.now(),
    token: null,
    event: null,
    result: null,
    target: null,
    finishedAt: 0,
    rediscover: false,
    log: [],
  };
}

function load() {
  return platform.storageGet(KEY, null).then(function (s) { return s || fresh(); });
}

function save(s) {
  s.version += 1;
  return platform.storageSet(KEY, s).then(function () { return s; });
}

function note(s, text) {
  s.log.unshift({ t: Date.now(), text: text });
  if (s.log.length > MAX_LOG) s.log.length = MAX_LOG;
}

function setPhase(s, phase, label) {
  s.phase = phase;
  s.label = label;
  s.since = Date.now();
  note(s, phase + ': ' + label);
}

// What clients (the capture app, the browser page, other agents) see.
function view(s) {
  return {
    version: s.version,
    phase: s.phase,
    label: s.label,
    busy: s.phase === 'sent',
    accepting_commands: s.phase !== 'sent',
    since: s.since,
    event: s.event,
    result: s.result,
    robot: s.target,
    log: s.log,
    now: Date.now(),
  };
}

module.exports = { load: load, save: save, fresh: fresh, setPhase: setPhase, note: note, view: view };
