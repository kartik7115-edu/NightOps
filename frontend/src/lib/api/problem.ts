import { ApiError, BackendUnavailableError, ContractError } from "./errors";

export type ProblemKind = "unavailable" | "not_found" | "conflict" | "upstream" | "contract" | "rejected" | "internal";

/** A backend failure, described without addresses, stack traces, tokens or upstream bodies. */
export interface Problem {
  kind: ProblemKind;
  status: number;
  code: string;
  title: string;
  message: string;
}

/**
 * Classifies an error from the data layer. Returns null for anything that is not a backend error
 * (including Next.js control-flow throws such as notFound()), so callers rethrow it unchanged.
 */
export function problemOf(e: unknown): Problem | null {
  if (!(e instanceof ApiError)) return null;
  if (e instanceof BackendUnavailableError) {
    return { kind: "unavailable", status: 0, code: e.code, title: "NightOps backend is not reachable",
      message: "Start the backend or check NIGHTOPS_API_URL. Mock data is never shown in its place." };
  }
  if (e instanceof ContractError) {
    return { kind: "contract", status: 0, code: e.code, title: "Unexpected response from the backend",
      message: `The response did not match the documented contract (${e.message}). Nothing was guessed or filled in.` };
  }
  if (e.status === 404) return { kind: "not_found", status: 404, code: e.code, title: "Not found", message: e.message };
  if (e.status === 409) return { kind: "conflict", status: 409, code: e.code, title: "Refused: conflict with the current state", message: e.message };
  // 502/503 messages come from the backend's fixed SonarQube table; they carry no URLs or credentials.
  if (e.status === 502 || e.status === 503) return { kind: "upstream", status: e.status, code: e.code, title: e.status === 503 ? "Upstream service unavailable" : "Upstream service error", message: e.message };
  if (e.status >= 500) return { kind: "internal", status: e.status, code: e.code, title: "Backend internal error", message: "The backend reported an internal error. Details are in its own log." };
  return { kind: "rejected", status: e.status, code: e.code, title: `Request refused (${e.status})`, message: e.message };
}
