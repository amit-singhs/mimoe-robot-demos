// MCP tools of the joint-health mim (built with @mimik/mcp-kit). All read-only.
//
// Used by this mim's own chat agent, and by any other agent on the mimik mesh
// that wants to know whether the robot is healthy — e.g. a planner on the laptop
// could check before starting a long job.

var mcpKit = require('@mimik/mcp-kit');
var health = require('./health');

var server = new mcpKit.McpServer({ name: 'joint-health', version: '1.0.0' });

function text(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj) }] };
}

function compactView(v) {
  return {
    overall: v.overall,
    robot: v.robot && { name: v.robot.name, mode: v.robot.mode, moving: v.robot.moving, holding: v.robot.holding },
    learning: v.learning,
    alert: v.alert && { joint: v.alert.label, level: v.alert.level, finding: v.alert.message, since_ms: v.alert.since },
    joints: v.joints.map(function (j) {
      return {
        joint: j.label, level: j.level,
        actual_a: j.actual_a, expected_a: j.expected_a, extra_a: j.extra_a,
        normal_spread_a: j.normal_spread_a, rising_a_per_min: j.trend_a_per_min,
        temperature_c: j.temperature_c, temperature_rise_c: j.temperature_rise_c,
      };
    }),
    recent_events: v.events,
  };
}

server.tool('get_robot_health',
  'Health of every robot joint right now: level (ok, watch, alert or learning), actual vs expected motor current in A, extra current, how fast it is rising, temperature, and the current alert if any. Read-only.',
  { type: 'object', properties: {}, required: [] },
  function () {
    return health.status().then(function (v) { return text(compactView(v)); });
  });

server.tool('get_joint_history',
  'Recent readings of one joint (up to the last 6 minutes): actual and expected current in A and temperature, plus its learned normal level. Read-only.',
  {
    type: 'object',
    properties: {
      joint: { type: 'string', enum: health.NAMES, description: 'base, shoulder, elbow, wrist1, wrist2 or wrist3' },
    },
    required: ['joint'],
  },
  function (args) {
    return health.history((args && args.joint) || 'shoulder', 180).then(function (h) {
      // summarise so a small model gets the shape, not 180 rows
      var pts = h.points;
      var step = Math.max(1, Math.floor(pts.length / 12));
      var sample = [];
      for (var i = 0; i < pts.length; i += step) sample.push({ seconds_ago: Math.round((Date.now() - pts[i][0]) / 1000), actual_a: pts[i][1], expected_a: pts[i][2], temperature_c: pts[i][3] });
      return text({ joint: h.label, normal: h.baseline, readings: pts.length, sample: sample });
    }, function (err) {
      return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
    });
  });

module.exports = server;
