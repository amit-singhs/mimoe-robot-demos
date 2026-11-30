// Safety guard: the only code path that moves the robot.
//
// Whoever decides (the on-device agent, the rule fallback, or an external
// agent over MCP), the guard enforces the same thing:
//   - one pick at a time, and only when enabled
//   - the fixed sequence: grip + lift → hold → set down → release → complete
//   - the timings from the shared robot contract
//
// mimOE's JS runtime has no timers, so the sequence advances whenever any
// request arrives (status polls from the overlay arrive ~4x per second).

var state = require('./state');
var robot = require('./robot');

var LOCK_MS = 15000;
var DECIDING_TIMEOUT_MS = 30000;

function now() { return Date.now(); }

function locked(s) {
  return s.stepping && now() - s.stepping < LOCK_MS;
}

function fail(err) {
  return state.load().then(function (s) {
    s.stepping = null;
    s.lastError = String((err && err.message) || err);
    state.setPhase(s, 'error', 'Robot error: ' + s.lastError, now() + robot.timings.error_display);
    return state.save(s);
  });
}

// Called by POST /events before the decision is made.
// While holding, events are still accepted so "let go" can release early;
// the phase stays 'holding' and a grip decision is simply refused as busy.
function beginDeciding(event) {
  return advance().then(function (s) {
    if (!s.enabled) return { accepted: false, reason: 'trigger disabled', state: s };
    if (s.phase === 'holding' && !locked(s)) {
      s.agentEvent = { id: event.id, at: now() };
      state.note(s, 'input during hold: ' + (event.text || event.label));
      return state.save(s).then(function (saved) { return { accepted: true, duringHold: true, state: saved }; });
    }
    if (s.phase !== 'idle') return { accepted: false, reason: 'busy (' + s.phase + ')', state: s };
    s.agentEvent = { id: event.id, at: now() };
    s.event = event;
    s.decidedBy = null;
    s.decision = null;
    s.lastError = null;
    state.setPhase(s, 'deciding', 'Deciding…');
    return state.save(s).then(function (saved) { return { accepted: true, state: saved }; });
  });
}

function decisionApplies(s, eventId) {
  if (s.phase === 'idle') return true;
  return s.phase === 'deciding' && (!eventId || !s.event || s.event.id === eventId);
}

// grip + lift, then hold.
function requestPick(decidedBy, reason, eventId) {
  return advance().then(function (s) {
    if (!s.enabled) return { ok: false, reason: 'trigger disabled' };
    if (!decisionApplies(s, eventId) || locked(s)) return { ok: false, reason: 'busy (' + s.phase + ')' };

    s.decidedBy = decidedBy;
    s.decision = { action: 'grip', reason: reason || '' };
    s.stepping = now();
    state.setPhase(s, 'sent', 'Sent to robot');
    return state.save(s)
      .then(function () { return robot.act('grip'); })
      .then(function (r) { return robot.act('lift').then(function () { return r; }); })
      .then(function (r) {
        return state.load().then(function (s2) {
          s2.stepping = null;
          s2.robotWhere = r.where;
          var holdS = Math.round(robot.timings.hold / 1000);
          state.setPhase(s2, 'holding', 'Sent to robot · holding ' + holdS + ' s', now() + robot.timings.hold);
          return state.save(s2);
        });
      })
      .then(function () { return { ok: true }; }, function (err) {
        return fail(err).then(function () { return { ok: false, reason: String(err.message || err) }; });
      });
  });
}

// Early release while holding; a no-op request otherwise.
function requestRelease(decidedBy, reason) {
  return state.load().then(function (s) {
    if (s.phase === 'holding') {
      s.nextAt = now();
      s.decidedBy = decidedBy;
      s.decision = { action: 'release', reason: reason || '' };
      return state.save(s).then(advance).then(function () { return { ok: true }; });
    }
    if (s.phase === 'deciding') {
      return ignore(decidedBy, 'nothing to release', null).then(function () {
        return { ok: false, reason: 'nothing is being held' };
      });
    }
    return { ok: false, reason: 'nothing is being held (' + s.phase + ')' };
  });
}

// The decider chose to do nothing.
function ignore(decidedBy, reason, eventId) {
  return state.load().then(function (s) {
    if (s.phase !== 'deciding' || (eventId && s.event && s.event.id !== eventId)) return s;
    s.decidedBy = decidedBy;
    s.decision = { action: 'none', reason: reason || '' };
    state.setPhase(s, 'idle', 'No action: ' + (reason || 'not a robot command'));
    return state.save(s);
  });
}

// Moves the sequence forward when its time has come. Safe to call often.
function advance() {
  return state.load().then(function (s) {
    var t = now();
    if (locked(s)) return s;

    if (s.phase === 'holding' && s.nextAt && t >= s.nextAt) {
      s.stepping = t;
      state.setPhase(s, 'placing', 'Setting down');
      return state.save(s)
        .then(function () { return robot.act('set_down'); })
        .then(function () {
          return state.load().then(function (s2) {
            s2.stepping = null;
            s2.nextAt = now() + robot.timings.set_down;
            return state.save(s2);
          });
        }, fail);
    }

    if (s.phase === 'placing' && s.nextAt && t >= s.nextAt) {
      s.stepping = t;
      return state.save(s)
        .then(function () { return robot.act('release'); })
        .then(function () {
          return state.load().then(function (s2) {
            s2.stepping = null;
            state.setPhase(s2, 'complete', 'Pick complete', now() + robot.timings.complete_display);
            return state.save(s2);
          });
        }, fail);
    }

    if ((s.phase === 'complete' || s.phase === 'error') && s.nextAt && t >= s.nextAt) {
      state.setPhase(s, 'idle', 'Ready');
      return state.save(s);
    }

    if (s.phase === 'deciding' && t - s.phaseSince > DECIDING_TIMEOUT_MS) {
      state.setPhase(s, 'idle', 'Ready (decision timed out)');
      return state.save(s);
    }

    return s;
  });
}

// The on-device agent has answered (or failed) for this event.
function endDecision(eventId) {
  return state.load().then(function (s) {
    if (s.agentEvent && s.agentEvent.id === eventId) {
      s.agentEvent = null;
      return state.save(s);
    }
    return s;
  });
}

function isAgentTurn(s) {
  return !!(s.agentEvent && now() - s.agentEvent.at < DECIDING_TIMEOUT_MS);
}

function setEnabled(enabled) {
  return state.load().then(function (s) {
    s.enabled = !!enabled;
    state.note(s, enabled ? 'trigger enabled' : 'trigger disabled');
    return state.save(s);
  });
}

function reset() {
  return state.save(state.fresh());
}

module.exports = {
  beginDeciding: beginDeciding,
  requestPick: requestPick,
  requestRelease: requestRelease,
  ignore: ignore,
  advance: advance,
  endDecision: endDecision,
  isAgentTurn: isAgentTurn,
  setEnabled: setEnabled,
  reset: reset,
};
