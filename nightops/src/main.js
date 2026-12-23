// @ts-check
// Entry point. NIGHTOPS_MODE=fixture (default) serves fixture data for frontend work; live wires the real adapters.
//   NIGHTOPS_PORT (8787)  NIGHTOPS_DB (nightops/data/nightops-<mode>.db)  NIGHTOPS_ALLOWED_ORIGINS (comma list)
//   NIGHTOPS_SONAR_URL (live)  NIGHTOPS_SONAR_TOKEN (live, optional; else DPAPI secret sonar-reader-token; never logged)
//   NIGHTOPS_DEMO=1 (fixture: seed demo runs)
import { join, resolve } from "node:path";
import { Store } from "./persistence/db.js";
import { NightOps } from "./services/app.js";
import { createApi } from "./api/server.js";
import { SonarQubeHttpAdapter } from "./adapters/sonarqube.js";
import { TirionHeadlessAdapter } from "./adapters/tirion.js";
import { HardenedDockerAdapter } from "./adapters/docker.js";
import { DryRunGitHubAdapter } from "./adapters/github.js";
import { MarkdownReportRenderer } from "./adapters/report.js";
import { takeEnvSecret, readStoredSecret } from "./config/secrets.js";

/** The only live repository in M1-B: the labelled fixture sample, analysed by the LOCAL SonarQube. Its issues are real (origin live);
 *  its code is a synthetic sample (codeProvenance fixture-sample), not a customer repository. */
export const LIVE_REPOSITORY = Object.freeze({ id: "repo_live_sample", name: "sample-service", provider: "local", defaultBranch: "main",
  sonarProjectKey: process.env.NIGHTOPS_SONAR_PROJECT ?? "nightops-sample-service", language: "javascript", origin: "live",
  codeProvenance: "fixture-sample", sourcePath: "fixtures/repos/sample-service" });

export async function build({ mode = process.env.NIGHTOPS_MODE ?? "fixture", db } = {}) {
  const dbFile = db ?? process.env.NIGHTOPS_DB ?? join(resolve(import.meta.dirname, ".."), "data", `nightops-${mode}.db`);
  const store = new Store(dbFile);
  let adapters;
  if (mode === "fixture") {
    const { SonarFixtureAdapter, FakeTirionAdapter, FakeDockerAdapter, loadFixture } = await import("./adapters/fixtures/index.js");
    adapters = { sonar: new SonarFixtureAdapter(), tirion: new FakeTirionAdapter(), docker: new FakeDockerAdapter(), github: new DryRunGitHubAdapter(), report: new MarkdownReportRenderer() };
    const app = new NightOps({ store, mode, adapters });
    const fx = loadFixture();
    app.addRepository(fx.repository);
    await app.syncIssues(fx.repository.id);
    if (process.env.NIGHTOPS_DEMO === "1" && !store.list("Run").length) await (await import("../fixtures/demo.js")).seedDemo(app);
    return app;
  }
  if (mode !== "live") throw new Error("NIGHTOPS_MODE must be fixture or live");
  if (!process.env.NIGHTOPS_SONAR_URL) throw new Error("live mode needs NIGHTOPS_SONAR_URL (a local SonarQube; nothing is created there)");
  // token: env var (captured and removed from process.env so no child inherits it) or the local DPAPI store; never logged
  const token = takeEnvSecret("NIGHTOPS_SONAR_TOKEN") ?? readStoredSecret("sonar-reader-token");
  if (!token) throw new Error("live mode needs a SonarQube token (NIGHTOPS_SONAR_TOKEN or the DPAPI secret sonar-reader-token); see README");
  adapters = { sonar: new SonarQubeHttpAdapter({ baseUrl: process.env.NIGHTOPS_SONAR_URL, token, repositoryId: LIVE_REPOSITORY.id }), tirion: new TirionHeadlessAdapter(),
    docker: new HardenedDockerAdapter(), github: new DryRunGitHubAdapter(), report: new MarkdownReportRenderer() };
  const app = new NightOps({ store, mode, adapters });
  if (!store.get("Repository", LIVE_REPOSITORY.id)) app.addRepository({ ...LIVE_REPOSITORY, createdAt: new Date().toISOString() });
  return app;
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, "/")}`) {
  const app = await build();
  const allowedOrigins = process.env.NIGHTOPS_ALLOWED_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean);
  const { server } = createApi(app, { allowedOrigins });
  const port = Number(process.env.NIGHTOPS_PORT ?? 8787);
  server.listen(port, "127.0.0.1", () => console.log(`NightOps API (${app.mode}) on http://127.0.0.1:${port}/api/health`));
}
