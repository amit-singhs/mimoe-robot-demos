// The command flow: decide whether an input is a command, enforce "one command
// at a time", send it to task-skills, and record what the robot reported.

var platform = require('../../../shared/mim-lib/platform');
var state = require('./state');
var target = require('./target');

// A "sent" command older than this is treated as lost (e.g. the mim restarted
// mid-command), so the system can never stay locked forever.
function busyTimeoutMs() { return platform.envNum('BUSY_TIMEOUT_MS', 120000); }

var GRIP_WORD = /\bgrip\b/i;

function normaliseEvent(body, source) {
  var b = body || {};
  return {
    id: String(b.id || ('evt-' + Date.now())),
    modality: b.modality === 'voice' ? 'voice' : (b.modality === 'manual' ? 'manual' : 'gesture'),
    label: String(b.label || (source === 'manual' ? 'manual' : '')),
    text: b.text ? String(b.text).slice(0, 200) : '',
    confidence: Math.max(0, Math.min(1, Number(b.confidence) || 0)),
    keyword_match: !!b.keyword_match,
    source_device: String(b.source_device || source || 'unknown').slice(0, 80),
    ts: Number(b.ts) || 0,
  };
}

// Pinch (or another configured gesture), the word "grip", or a manual trigger.
function isCommand(ev) {
  if (ev.modality === 'manual') return true;
  if (ev.modality === 'gesture') {
    var allowed = String(platform.env('ACCEPT_GESTURES', 'pinch')).split(',').map(function (x) { return x.trim().toLowerCase(); });
    return allowed.indexOf(ev.label.toLowerCase()) >= 0;
  }
  return ev.keyword_match || GRIP_WORD.test(ev.text);
}

function describe(ev) {
  if (ev.modality === 'manual') return 'manual trigger';
  if (ev.modality === 'gesture') return ev.label + ' gesture';
  return 'spoken "' + (ev.text || 'grip') + '"';
}

function isStale(s) {
  return s.phase === 'sent' && Date.now() - s.since > busyTimeoutMs();
}

// Inputs detected while the previous command was running are dropped, even if
// they arrive just after it finished (clock check only when clocks agree).
function arrivedWhileBusy(ev, s) {
  if (!ev.ts || !s.finishedAt) return false;
  if (Math.abs(Date.now() - ev.ts) > 60000) return false;
  return ev.ts < s.finishedAt;
}

function busyReply(s) {
  return { http: 409, body: { accepted: false, busy: true, reason: 'Busy: the previous command is still running on the robot. New commands are ignored until it finishes.', status: state.view(s) } };
}

// Resolves { http, body } for the route handler.
function submit(rawEvent, source) {
  var ev = normaliseEvent(rawEvent, source);
  if (!isCommand(ev)) {
    return state.load().then(function (s) {
      return { http: 200, body: { accepted: false, reason: 'Not a command (only a pinch or the word "grip" moves the robot).', status: state.view(s) } };
    });
  }

  var token = ev.id + ':' + Date.now() + ':' + Math.floor(Math.random() * 1e6);
  return state.load().then(function (s) {
    if (isStale(s)) {
      state.setPhase(s, 'error', 'The previous command never reported back; unlocked.');
      s.finishedAt = Date.now();
    }
    if (s.phase === 'sent') return busyReply(s);
    if (arrivedWhileBusy(ev, s)) {
      return { http: 409, body: { accepted: false, busy: true, reason: 'Ignored: detected while the previous command was still running.', status: state.view(s) } };
    }

    // Take the lock, then re-read to make sure no other request took it at the same moment.
    s.token = token;
    s.event = ev;
    s.result = null;
    state.setPhase(s, 'sent', 'Sent to the robot: ' + describe(ev) + '. Waiting for it to finish…');
    return state.save(s).then(state.load).then(function (s2) {
      if (s2.token !== token) return busyReply(s2);
      var forceRefresh = !!s2.rediscover;
      return target.pickPlace(forceRefresh).then(function (r) {
        return finish(token, r, null);
      }, function (err) {
        return finish(token, null, err);
      });
    });
  });
}

function finish(token, r, err) {
  return state.load().then(function (s) {
    if (s.token !== token) return { http: 200, body: { accepted: true, result: r, status: state.view(s) } };
    s.finishedAt = Date.now();
    s.rediscover = !!err;
    if (err) {
      s.result = { ok: false, summary: 'Could not reach task-skills: ' + String(err.message || err), steps: [] };
      state.setPhase(s, 'error', s.result.summary);
    } else {
      s.target = { where: r.where, url: r.url };
      s.result = { ok: r.ok, summary: r.summary, steps: r.steps };
      if (r.ok) state.setPhase(s, 'complete', 'Action completed');
      else if (r.busy) state.setPhase(s, 'error', 'The robot was busy with another request: ' + r.summary);
      else state.setPhase(s, 'error', r.summary);
    }
    return state.save(s).then(function (saved) {
      return { http: 200, body: { accepted: true, result: saved.result, status: state.view(saved) } };
    });
  });
}

function status() {
  return state.load().then(function (s) {
    if (isStale(s)) {
      state.setPhase(s, 'error', 'The previous command never reported back; unlocked.');
      s.finishedAt = Date.now();
      return state.save(s);
    }
    return s;
  });
}

function reset() {
  return state.save(state.fresh());
}

module.exports = { submit: submit, status: status, reset: reset, isCommand: isCommand, normaliseEvent: normaliseEvent };
