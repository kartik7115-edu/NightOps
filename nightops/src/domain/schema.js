// @ts-check
// Minimal runtime schema validation (no dependencies). Every domain record is validated before it is persisted or served.

export class ValidationError extends Error {
  /** @param {string[]} problems */
  constructor(type, problems) { super(`${type} invalid: ${problems.join("; ")}`); this.name = "ValidationError"; this.problems = problems; this.code = "validation_error"; }
}

/** Field specs: "string", "string?", "number", "integer?", "boolean", "iso", "iso?", "json", ["enum", ...values], {array: spec}, {ref: "Type"} */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function check(spec, v, path, out) {
  if (typeof spec === "string") {
    const optional = spec.endsWith("?"); const t = optional ? spec.slice(0, -1) : spec;
    if (v === undefined || v === null) { if (!optional) out.push(`${path} is required`); return; }
    if (t === "string" && typeof v !== "string") out.push(`${path} must be a string`);
    else if (t === "number" && (typeof v !== "number" || !Number.isFinite(v))) out.push(`${path} must be a number`);
    else if (t === "integer" && !Number.isInteger(v)) out.push(`${path} must be an integer`);
    else if (t === "boolean" && typeof v !== "boolean") out.push(`${path} must be a boolean`);
    else if (t === "iso" && (typeof v !== "string" || !ISO.test(v))) out.push(`${path} must be an ISO-8601 UTC timestamp`);
    else if (t === "json" && typeof v !== "object") out.push(`${path} must be an object`);
    return;
  }
  if (Array.isArray(spec) && spec[0] === "enum") {
    const opt = spec.includes(undefined);
    if ((v === undefined || v === null) && opt) return;
    if (!spec.slice(1).includes(v)) out.push(`${path} must be one of ${spec.slice(1).filter((x) => x !== undefined).join("|")}`);
    return;
  }
  if (spec && typeof spec === "object" && "array" in spec) {
    if (!Array.isArray(v)) { out.push(`${path} must be an array`); return; }
    v.forEach((x, i) => check(spec.array, x, `${path}[${i}]`, out));
    return;
  }
  if (spec && typeof spec === "object" && "object" in spec) {
    if (v === undefined || v === null) { if (!spec.optional) out.push(`${path} is required`); return; }
    if (typeof v !== "object" || Array.isArray(v)) { out.push(`${path} must be an object`); return; }
    for (const [k, s] of Object.entries(spec.object)) check(s, v[k], `${path}.${k}`, out);
  }
}

/**
 * @template T
 * @param {string} type
 * @param {Record<string, any>} fields
 * @returns {(v: any) => T}
 */
export function schema(type, fields) {
  const fn = (v) => {
    const out = [];
    if (!v || typeof v !== "object") throw new ValidationError(type, ["value must be an object"]);
    for (const [k, s] of Object.entries(fields)) check(s, v[k], k, out);
    const unknown = Object.keys(v).filter((k) => !(k in fields));
    if (unknown.length) out.push(`unknown field(s): ${unknown.join(", ")}`);
    if (out.length) throw new ValidationError(type, out);
    return v;
  };
  fn.type = type; fn.fields = fields;
  return fn;
}
