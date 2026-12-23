import type { ReactNode } from "react";
import { BackendProblem } from "@/components/ui/BackendProblem";
import { problemOf } from "./problem";

/**
 * Renders a page body, turning backend failures into a classified panel instead of an opaque error.
 * Non-backend errors (bugs, notFound(), redirects) are rethrown unchanged.
 */
export async function withBackend(render: () => Promise<ReactNode>): Promise<ReactNode> {
  try {
    return await render();
  } catch (e) {
    const p = problemOf(e);
    if (!p) throw e;
    return <BackendProblem problem={p} />;
  }
}
