// Joint health: learn what "normal" looks like, then spot wear early.
//
// For every joint the robot reports what the motor draws (actual current) and
// what a healthy joint needs for that pose, load and motion (target current).
// The difference ("extra current") stays near zero on a healthy joint, whatever
// the arm is doing. Friction from a worn bearing or gearbox makes it grow.
//
//   1. Learn   — the first LEARN_SAMPLES readings per joint set its normal level
//                and spread (kept in mimOE storage, so it survives restarts).
//   2. Watch   — extra current above normal by WATCH_EXTRA_A (or 5× the spread)
//   3. Alert   — above normal by ALERT_EXTRA_A (or 8× the spread), or a large
//                temperature rise.
// A level changes only after 3 readings in a row agree (no flicker); it drops
// back after 5 calm readings. All decisions are plain code — the LLM only
// explains them in words.

var platform = require('../../../shared/mim-lib/platform');

var KEY = 'joint-health:state';
var NAMES = ['base', 'shoulder', 'elbow', 'wrist1', 'wrist2', 'wrist3'];
var LABELS = ['J1 Base', 'J2 Shoulder', 'J3 Elbow', 'J4 Wrist 1', 'J5 Wrist 2', 'J6 Wrist 3'];
var HISTORY_MAX = 180;          // readings kept per joint (6 min at one reading every 2 s)
var MIN_INTERVAL_MS = 900;      // several open pages share one reading per ~second
var UP_AFTER = 3;
var DOWN_AFTER = 5;
var TEMP_WATCH_C = 8;
var TEMP_ALERT_C = 15;
var RANK = { ok: 0, watch: 1, alert: 2 };

function cfg() {
  return {
    learnN: Math.max(5, platform.envNum('LEARN_SAMPLES', 15)),
    watchA: platform.envNum('WATCH_EXTRA_A', 0.12),
    alertA: platform.envNum('ALERT_EXTRA_A', 0.25),
  };
}

function fresh() {
  var s = {
    version: 0, readAt: 0, robot: null, error: null,
    joints: [], alert: null, events: [],
  };
  for (var i = 0; i < 6; i++) s.joints.push(freshJoint(i));
  return s;
}

function freshJoint(i) {
  return {
    name: NAMES[i], label: LABELS[i],
    learn: [], baseline: null,
    smooth: 0, level: 'ok', up: 0, down: 0,
    last: null, history: [],
  };
}

function load() {
  return platform.storageGet(KEY, null).then(function (s) { return s && s.joints && s.joints.length === 6 ? s : fresh(); });
}

function save(s) {
  return platform.storageSet(KEY, s).then(function () { return s; });
}

function round(v, d) { var k = Math.pow(10, d || 0); return Math.round(v * k) / k; }

function meanStd(xs) {
  var n = xs.length, m = 0, v = 0, i;
  for (i = 0; i < n; i++) m += xs[i];
  m = n ? m / n : 0;
  for (i = 0; i < n; i++) v += (xs[i] - m) * (xs[i] - m);
  return { mean: m, std: n > 1 ? Math.sqrt(v / (n - 1)) : 0 };
}

// Least-squares slope of y over t (t in ms) → units per minute.
function slopePerMin(points) {
  var n = points.length;
  if (n < 6) return 0;
  var mt = 0, my = 0, i;
  for (i = 0; i < n; i++) { mt += points[i][0]; my += points[i][1]; }
  mt /= n; my /= n;
  var num = 0, den = 0;
  for (i = 0; i < n; i++) { num += (points[i][0] - mt) * (points[i][1] - my); den += (points[i][0] - mt) * (points[i][0] - mt); }
  return den > 0 ? (num / den) * 60000 : 0;
}

function thresholds(j, c) {
  var sd = j.baseline ? j.baseline.std : 0;
  return { watch: Math.max(c.watchA, 5 * sd), alert: Math.max(c.alertA, 8 * sd) };
}

// Feed one reading for joint j. Returns the joint's new level.
function update(j, r, now, c) {
  var extra = Math.abs(r.actual_current_a) - Math.abs(r.target_current_a);
  j.last = {
    at: now,
    actual: r.actual_current_a, target: r.target_current_a,
    extra: round(extra, 3), temp: r.temperature_c,
    torque: r.torque_nm, position: r.position_deg, velocity: r.velocity_deg_s,
  };
  j.history.push([now, round(Math.abs(r.actual_current_a), 3), round(Math.abs(r.target_current_a), 3), r.temperature_c]);
  if (j.history.length > HISTORY_MAX) j.history.splice(0, j.history.length - HISTORY_MAX);

  if (!j.baseline) {
    j.learn.push([extra, r.temperature_c]);
    if (j.learn.length >= c.learnN) {
      var e = meanStd(j.learn.map(function (p) { return p[0]; }));
      var t = meanStd(j.learn.map(function (p) { return p[1]; }));
      j.baseline = { extra: round(e.mean, 4), std: round(Math.max(e.std, 0.01), 4), temp: round(t.mean, 1), samples: j.learn.length, at: now };
      j.learn = [];
    }
    return 'learning';
  }

  var d = extra - j.baseline.extra;
  j.smooth = round(0.5 * d + 0.5 * j.smooth, 4);
  var dT = r.temperature_c - j.baseline.temp;
  var th = thresholds(j, c);
  var want = 'ok';
  if (j.smooth >= th.alert || dT >= TEMP_ALERT_C) want = 'alert';
  else if (j.smooth >= th.watch || dT >= TEMP_WATCH_C) want = 'watch';

  if (RANK[want] > RANK[j.level]) {
    j.up += 1; j.down = 0;
    if (j.up >= UP_AFTER) { j.level = want; j.up = 0; }
  } else if (RANK[want] < RANK[j.level]) {
    j.down += 1; j.up = 0;
    if (j.down >= DOWN_AFTER) { j.level = want; j.down = 0; }
  } else {
    j.up = 0; j.down = 0;
  }
  return j.level;
}

function trendOf(j) {
  if (!j.baseline) return 0;
  var pts = j.history.slice(-30).map(function (h) { return [h[0], (h[1] - h[2]) - j.baseline.extra]; });
  return round(slopePerMin(pts), 3);
}

function describeJoint(j) {
  var b = j.baseline;
  var extra = j.last ? j.last.extra - (b ? b.extra : 0) : 0;
  return {
    name: j.name, label: j.label,
    level: b ? j.level : 'learning',
    actual_a: j.last ? round(Math.abs(j.last.actual), 2) : null,
    expected_a: j.last ? round(Math.abs(j.last.target), 2) : null,
    extra_a: j.last ? round(extra, 2) : null,
    normal_spread_a: b ? round(b.std, 3) : null,
    temperature_c: j.last ? j.last.temp : null,
    temperature_rise_c: j.last && b ? round(j.last.temp - b.temp, 1) : null,
    trend_a_per_min: trendOf(j),
    learned: !!b,
  };
}

// Plain-language message for a joint, built from the numbers (no LLM).
function messageFor(d) {
  var parts = [];
  parts.push(d.label + ' is drawing ' + d.extra_a.toFixed(2) + ' A more than a healthy joint needs (normally within ±' + Math.max(0.01, d.normal_spread_a * 2).toFixed(2) + ' A).');
  if (d.trend_a_per_min > 0.02) parts.push('It is still rising, about +' + d.trend_a_per_min.toFixed(2) + ' A per minute.');
  if (d.temperature_rise_c >= 3) parts.push('Its temperature is up ' + Math.round(d.temperature_rise_c) + ' °C.');
  parts.push(d.level === 'alert'
    ? 'That points to extra friction, such as a worn bearing or gearbox. Plan a check before it fails.'
    : 'Keep an eye on it.');
  return parts.join(' ');
}

function worst(s) {
  var best = null;
  s.joints.forEach(function (j) {
    if (!j.baseline || j.level === 'ok') return;
    var d = describeJoint(j);
    if (!best || RANK[d.level] > RANK[best.level] || (d.level === best.level && d.extra_a > best.extra_a)) best = d;
  });
  return best;
}

function logEvent(s, now, text) {
  s.events.unshift({ at: now, text: text });
  if (s.events.length > 20) s.events.length = 20;
}

// Keep s.alert in step with the worst joint. A new id whenever the joint or level gets worse.
function refreshAlert(s, now) {
  var w = worst(s);
  var cur = s.alert;
  if (!w) {
    if (cur && !cur.cleared_at) { cur.cleared_at = now; logEvent(s, now, cur.label + ' back to normal'); }
    if (cur && now - cur.cleared_at > 60000) s.alert = null;
    return;
  }
  var worse = !cur || cur.cleared_at || cur.joint !== w.name || RANK[w.level] > RANK[cur.level];
  if (worse) {
    s.alert = {
      id: w.name + '-' + w.level + '-' + now,
      joint: w.name, label: w.label, level: w.level, since: now,
      message: messageFor(w), explanation: null, explained_by: null, explaining_since: 0,
      acknowledged: false,
    };
    logEvent(s, now, (w.level === 'alert' ? 'ALERT: ' : 'Watch: ') + w.label + ' +' + w.extra_a.toFixed(2) + ' A');
  } else {
    if (w.level !== cur.level) { cur.level = w.level; logEvent(s, now, 'Watch: ' + w.label + ' (eased)'); }
    cur.message = messageFor(w);
  }
}

// One reading for all joints, from get_joint_telemetry. Throttled across callers.
function ingest(s, telemetry, where, now) {
  var c = cfg();
  (telemetry.joints || []).forEach(function (r) {
    var i = NAMES.indexOf(r.name);
    if (i >= 0) update(s.joints[i], r, now, c);
  });
  s.robot = {
    name: telemetry.robot || null, mode: telemetry.robot_mode || null,
    moving: !!telemetry.is_moving, holding: telemetry.holding || null,
    where: where.where, url: where.url,
  };
  s.error = null;
  s.readAt = now;
  refreshAlert(s, now);
  s.version += 1;
  return s;
}

var WAIT_WARN_MS = 8000;

function waitingTooLong(s, now) {
  return !!(s.readingSince && now - s.readingSince > WAIT_WARN_MS && now - s.readingSince < READ_STALE_MS);
}

function overall(s, now) {
  if (s.error && (!s.readAt || now - s.readAt > 10000)) return 'offline';
  if (waitingTooLong(s, now) && (!s.readAt || now - s.readAt > 10000)) return 'offline';
  if (s.joints.some(function (j) { return !j.baseline; })) return 'learning';
  var w = worst(s);
  return w ? w.level : 'ok';
}

function view(s, now) {
  var c = cfg();
  var learning = s.joints.filter(function (j) { return !j.baseline; });
  return {
    version: s.version,
    overall: overall(s, now || Date.now()),
    robot: s.robot,
    read_at: s.readAt || null,
    error: waitingTooLong(s, now || Date.now()) && (!s.readAt || (now || Date.now()) - s.readAt > 10000)
      ? 'No answer from the robot yet (waiting ' + Math.round(((now || Date.now()) - s.readingSince) / 1000) + ' s). Check that mimOE and the cobot-sim mim are running; "Check connection" below shows the address used.'
      : s.error,
    learning: {
      done: learning.length === 0,
      samples: learning.length ? learning[0].learn.length : c.learnN,
      needed: c.learnN,
    },
    alert: s.alert,
    reading_now: !!(s.readingSince && (now || Date.now()) - s.readingSince < READ_STALE_MS),
    failures: s.failures || 0,
    next_try_in_ms: s.retryAt ? Math.max(0, s.retryAt - (now || Date.now())) : 0,
    joints: s.joints.map(describeJoint),
    events: s.events.slice(0, 8),
    now: now || Date.now(),
  };
}

// Read the robot (unless another caller did a moment ago) and update health.
// One robot read at a time, and slower retries while the robot can't be reached.
// Without this, a robot that doesn't answer makes every 2-second page poll start
// another hanging request; on a phone those pile up until mimOE stops answering,
// even for the page itself.
var READ_STALE_MS = 20000;   // a read older than this is treated as lost
var BACKOFF_MAX_MS = 30000;

function check(readTelemetry) {
  return load().then(function (s) {
    var now = Date.now();
    if (s.readAt && now - s.readAt < MIN_INTERVAL_MS) return view(s, now);
    if (s.readingSince && now - s.readingSince < READ_STALE_MS) return view(s, now);
    if (s.retryAt && now < s.retryAt) return view(s, now);
    s.readingSince = now;
    return save(s).then(function () {
      return readTelemetry();
    }).then(function (r) {
      return load().then(function (cur) {
        cur.readingSince = 0; cur.failures = 0; cur.retryAt = 0;
        return save(ingest(cur, r.telemetry, r.where, Date.now()));
      }).then(function (x) { return view(x, Date.now()); });
    }, function (err) {
      return load().then(function (cur) {
        var t = Date.now();
        cur.readingSince = 0;
        cur.failures = (cur.failures || 0) + 1;
        cur.retryAt = t + Math.min(BACKOFF_MAX_MS, 2000 * Math.pow(2, cur.failures - 1));
        cur.error = String((err && err.message) || err);
        cur.errorAt = t;
        return save(cur);
      }).then(function (x) { return view(x, Date.now()); });
    });
  });
}

function status() {
  return load().then(function (s) { return view(s, Date.now()); });
}

function history(joint, limit) {
  return load().then(function (s) {
    var i = typeof joint === 'number' ? joint : NAMES.indexOf(String(joint || 'shoulder').toLowerCase().replace(/[\s_-]/g, ''));
    if (i < 0 || i > 5) throw new Error('joint must be one of ' + NAMES.join(', '));
    var j = s.joints[i];
    var pts = j.history.slice(-(limit || HISTORY_MAX));
    return {
      joint: j.name, label: j.label,
      baseline: j.baseline,
      columns: ['time_ms', 'actual_a', 'expected_a', 'temperature_c'],
      points: pts,
    };
  });
}

// Relearn normal for one joint (after a repair) or all of them.
function relearn(joint) {
  return load().then(function (s) {
    var now = Date.now();
    if (joint === undefined || joint === null || joint === '' || joint === 'all') {
      s.joints = s.joints.map(function (j, i) { var f = freshJoint(i); f.history = j.history; return f; });
      s.alert = null;
      logEvent(s, now, 'Relearning normal for all joints');
    } else {
      var i = NAMES.indexOf(String(joint).toLowerCase().replace(/[\s_-]/g, ''));
      if (i < 0) throw new Error('joint must be one of ' + NAMES.join(', '));
      var f = freshJoint(i); f.history = s.joints[i].history; s.joints[i] = f;
      if (s.alert && s.alert.joint === NAMES[i]) s.alert = null;
      logEvent(s, now, 'Relearning normal for ' + LABELS[i]);
    }
    s.version += 1;
    return save(s).then(function (x) { return view(x, now); });
  });
}

function acknowledge() {
  return load().then(function (s) {
    if (s.alert) { s.alert.acknowledged = true; s.version += 1; }
    return save(s).then(function (x) { return view(x, Date.now()); });
  });
}

// Store an explanation for an alert (only if that alert is still current).
function setExplanation(alertId, text, by) {
  return load().then(function (s) {
    if (s.alert && s.alert.id === alertId) {
      s.alert.explanation = text;
      s.alert.explained_by = by;
      s.alert.explaining_since = 0;
      s.version += 1;
    }
    return save(s);
  });
}

// Claim the right to explain the current alert (avoids two LLM calls for one alert).
function claimExplain() {
  return load().then(function (s) {
    var a = s.alert;
    var now = Date.now();
    if (!a || a.explanation || (a.explaining_since && now - a.explaining_since < 45000)) return { claimed: false, alert: a, view: view(s, now) };
    a.explaining_since = now;
    return save(s).then(function () { return { claimed: true, alert: a, view: view(s, now) }; });
  });
}

module.exports = {
  NAMES: NAMES, LABELS: LABELS,
  check: check, status: status, history: history,
  relearn: relearn, acknowledge: acknowledge,
  claimExplain: claimExplain, setExplanation: setExplanation,
  // exposed for tests
  _ingest: ingest, _fresh: fresh, _view: view,
};
