import { Fragment } from "react";

/** File path that wraps only after a slash, never in the middle of a name. */
export function PathText({ path }: { path: string }) {
  const parts = path.split("/");
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>
          {p}
          {i < parts.length - 1 ? <>/<wbr /></> : null}
        </Fragment>
      ))}
    </>
  );
}
