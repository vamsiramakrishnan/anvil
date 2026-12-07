/**
 * @anvil/compiler — the compiler loop. Parses source specs, normalizes them
 * into AIR, enriches the model with agent-critical semantics, and validates the
 * result for safety. Build-time only; never on the runtime hot path.
 */

export * from "./adopt/index.js";
export * from "./approval-digest.js";
export * from "./business.js";
export * from "./capabilities.js";
export * from "./capability/index.js";
export * from "./capability-authoring.js";
export * from "./capability-review.js";
export * from "./classify.js";
export * from "./compile.js";
export * from "./contract/index.js";
export * from "./decycle.js";
export * from "./disclosure-bom.js";
export * from "./disclosure-cost.js";
export * from "./disclosure-metric.js";
export * from "./drift.js";
export * from "./gateway/index.js";
export * from "./input-names.js";
export * from "./manifest.js";
export * from "./manifest-parse.js";
export * from "./manifest-schema.js";
export * from "./naming.js";
export * from "./normalize.js";
export * from "./pagination-inference.js";
export * from "./parse.js";
export * from "./path-grammar.js";
export * from "./profile.js";
export * from "./protocols/index.js";
export * from "./schema-bounds.js";
export * from "./source/index.js";
export * from "./validate.js";
