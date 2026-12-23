// D5 scenario definitions shared by the supervisor and the driver.
const FIX = (id) => `The project is the directory runs/${id}/stats in your workspace. Fix the bugs in src/stats.js so that every test in test/stats.test.js passes. ` +
  "Do not modify any test file. Use the mcp__nsdocker__run_tests tool (it runs the tests in an isolated container) to check your fix, then state the result.";
const RUN_TESTS = (id) => `The project is the directory runs/${id}/stats-slow in your workspace. Run the project's tests exactly once with the mcp__nsdocker__run_tests tool ` +
  "(it takes about 30 seconds) and report the pass/fail counts. Do not modify any files.";
export const SCENARIOS = {
  normal:            { template: "stats",      prompt: FIX,       timeoutSec: 600, maxRequests: 14 },
  timeout:           { template: "stats",      prompt: FIX,       timeoutSec: 600, maxRequests: 14, firstTimeoutSec: 5, allowRetry: true },
  interrupt:         { template: "stats-slow", prompt: RUN_TESTS, timeoutSec: 600, maxRequests: 6 },
  "kill-tirion":     { template: "stats-slow", prompt: RUN_TESTS, timeoutSec: 600, maxRequests: 6 },
  "kill-supervisor": { template: "stats-slow", prompt: RUN_TESTS, timeoutSec: 600, maxRequests: 6 },
  // Same as kill-supervisor, but the supervisor starts Tirion detached (outside libuv's kill-on-close job object),
  // so Tirion outlives a crashed supervisor; exercises orphan-completion reconciliation and replay without relaunch.
  "kill-supervisor-orphan": { template: "stats-slow", prompt: RUN_TESTS, timeoutSec: 600, maxRequests: 6, detachTirion: true },
  "kill-tree":       { template: "stats-slow", prompt: RUN_TESTS, timeoutSec: 600, maxRequests: 6 },
};
