import type * as math from "mathjs";
import { formulas } from "./formulas";

const programs = new WeakMap<math.MathJsInstance, Map<string, math.EvalFunction>>();

export function formulaMath(): typeof import("./math-runtime") {
  return require("./math-runtime");
}

// Space formulas historically allow JS string addition and coercive comparisons.
export function createFormulaContext() {
  const math = formulaMath();
  const context = math.create({
    ...math.all,
    createAdd: math.factory("add", [], () => (a: any, b: any) => a + b),
    createEqual: math.factory("equal", [], () => (a: unknown, b: unknown) => a == b),
    createUnequal: math.factory("unequal", [], () => (a: unknown, b: unknown) => a != b),
  }, {matrix: "Array"});
  context.import(formulas, {override: true});
  const compiled = new Map<string, math.EvalFunction>();
  programs.set(context, compiled);
  // mathjs emits these when extensions replace operators, functions or configuration.
  const events = context as typeof context & {on(name: string, fn: () => void): void};
  events.on("import", () => compiled.clear());
  events.on("config", () => compiled.clear());
  return context;
}

export function evaluateInScope(context: math.MathJsInstance, expression: string, scope: Map<string, any>) {
  const cache = programs.get(context);
  if (!cache) return context.evaluate(expression, scope);
  let program = cache.get(expression);
  if (!program) {
    program = context.compile(expression);
    if (cache.size >= 64) cache.delete(cache.keys().next().value);
    cache.set(expression, program);
  }
  return program.evaluate(scope);
}
