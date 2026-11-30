// Pick-cycle state, persisted in mim storage so every request sees the same truth.
//
// Phases:  idle → deciding → sent → holding → placing → complete → idle
//                                        └──────────── error ──────┘

var platform = require('../../../shared/mim-lib/platform');

var KEY = 'hri:state';
var MAX_LOG = 20;

function fresh() {
  return {
    version: 0,
    enabled: true,
    phase: 'idle',
    phaseSince: Date.now(),
    nextAt: null,
    label: 'Ready',
    event: null,
    decidedBy: null,
    decision: null,
    robotWhere: null,
    stepping: null,
    lastError: null,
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

function setPhase(s, phase, label, nextAt) {
  s.phase = phase;
  s.phaseSince = Date.now();
  s.label = label;
  s.nextAt = nextAt || null;
  note(s, phase + ': ' + label);
}

function note(s, text) {
  s.log.unshift({ t: Date.now(), text: text });
  if (s.log.length > MAX_LOG) s.log.length = MAX_LOG;
}

// What clients (overlay, other agents) see.
function view(s) {
  return {
    version: s.version,
    enabled: s.enabled,
    phase: s.phase,
    label: s.label,
    phase_since: s.phaseSince,
    next_at: s.nextAt,
    event: s.event,
    decided_by: s.decidedBy,
    decision: s.decision,
    robot: s.robotWhere,
    last_error: s.lastError,
    log: s.log,
    now: Date.now(),
  };
}

module.exports = { load: load, save: save, fresh: fresh, setPhase: setPhase, note: note, view: view };
