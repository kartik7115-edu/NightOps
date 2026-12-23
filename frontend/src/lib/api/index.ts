import { cookies } from "next/headers";
import { connection } from "next/server";
import type { NightOpsApi } from "./contract";
import { createHttpApi } from "./http/adapter";
import { createMockApi } from "./mock/adapter";

export const SCENARIO_COOKIE = "nightops-mock-scenario";

export function dataSource(): "mock" | "http" {
  return process.env.NEXT_PUBLIC_NIGHTOPS_DATA_SOURCE === "http" ? "http" : "mock";
}

/** Server-side entry point. Pages and components never import fixtures or adapters directly. */
export async function getApi(): Promise<NightOpsApi> {
  // Backend data is never prerendered at build time: every request reads the backend.
  if (dataSource() === "http") {
    await connection();
    return createHttpApi(process.env.NIGHTOPS_API_URL ?? "http://127.0.0.1:8787");
  }
  const jar = await cookies();
  return createMockApi(jar.get(SCENARIO_COOKIE)?.value === "morning" ? "morning" : "night");
}

export type { NightOpsApi } from "./contract";
