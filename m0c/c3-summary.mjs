// Compact view of a C3 driver's stdout (piped in). usage: node c3-supervisor.mjs <scenario> drive | node c3-summary.mjs
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  for (const l of s.split("\n").filter(Boolean)) {
    const m = l.match(/\{.*\}$/); if (!m) { console.log(l.slice(0, 300)); continue; }
    const r = JSON.parse(m[0]);
    const g = r.groundTruth ?? r.groundTruthNow ?? r.groundTruthAfterCancel ?? r.after;
    console.log(r.role.padEnd(9), r.step.padEnd(42), JSON.stringify({
      sessions: (r.sessions ?? (r.session ? [r.session] : r.swept))?.map((x) => x.status + (x.supervisorProcessAlive === false ? "(supDead)" : "") + (x.exitCode != null ? ":" + x.exitCode : "")),
      container: g?.container?.status ?? g?.container, exit: g?.container?.exitCode, done: g?.doneMarker, eff: g?.effects,
      clients: (r.dockerClients ?? r.dockerClientsLeft)?.length, verdict: r.verdict, cleanup: r.cleanup, left: r.ourContainersLeft,
      effects: r.effects?.length, stderr: r.stderr?.slice(0, 60) }));
  }
});
