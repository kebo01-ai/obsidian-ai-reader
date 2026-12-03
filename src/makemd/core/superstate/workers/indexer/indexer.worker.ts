import { createFormulaContext } from "core/utils/formula/context";
import * as math from 'mathjs';
import { indexAllPaths, parseAllContexts, parseAllPaths, parseContext, parsePath } from "./impl";
const ctx: Worker = self as any;

let runContext: math.MathJsInstance;
function contextFormulas() {
    return runContext ??= createFormulaContext();
}

ctx.onmessage = async evt => {
    const { payload, job } = evt.data;
    try {
        let result;
        if (job.type == 'path') {
            result = parsePath(payload);
        } else if (job.type == 'context') {
            result = parseContext(payload, contextFormulas())
        } else if (job.type == 'contexts') {
            result = parseAllContexts(payload, contextFormulas())
        } else if (job.type == 'paths') {
            result = parseAllPaths(payload)
        } else if (job.type == 'index') {
            result = indexAllPaths(payload);
        }
        (postMessage as any)({ job, result });
    } catch (error) {
        (postMessage as any)({
            job,
            result: {
                $error: `Failed to index ${job.type} ${job.path}: ${error}`,
            },
        });
    }
};