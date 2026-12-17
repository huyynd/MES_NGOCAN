// backend/src/extensions/film-bag/index.js — extension cho khách IN BAO BÌ MÀNG (thổi màng → cắt bao).
// P2-08 (2026-12-08). Được bật trong extensions/registry.js.
const { stepCompleted, stepReopened } = require('./stockHooks');

function register(hooks) {
  hooks.register('production.stepCompleted', stepCompleted);
  hooks.register('production.stepReopened', stepReopened);
}

module.exports = { register };
