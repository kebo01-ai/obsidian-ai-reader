import { execTool, toolSchemas, type ToolBlockSpec, type ToolCtx } from "../agent";
import type { LLM } from "../llm";
import type { AnnotationRun, ChatMessage } from "../types";
import { captureEvidence } from "./citation-evidence";
import { evidenceProgress, isFigure } from "./evidence";

export const annotationRunTitle = (deep: boolean) => deep ? "深读并标注全文" : "阅读并标注重点章节";

export function annotationSummary(run: AnnotationRun) {
  const status = { running: "阅读中", interrupted: "阅读中断", completed: "阅读完成",
    partial: "部分完成", cancelled: "已停止", failed: "阅读失败" }[run.status];
  const counts = [`已读 ${run.sectionsRead}/${run.sectionsTotal} 章`];
  if (run.blocksRead && run.sectionsRead < run.sectionsTotal) counts.push(`正文 ${run.blocksRead}/${run.blocksTotal} 块`);
  if (run.figuresTotal) counts.push(`图表与公式 ${run.figuresRead}/${run.figuresTotal}`);
  counts.push(run.undone ? `已撤销 ${run.applied.length} 处标注` : `标注 ${run.applied.length} 处`);
  return `${status} · ${counts.join(" · ")}${run.reason ? "（" + run.reason + "）" : ""}`;
}

// Obsidian requestUrl has no abort signal. Release the interaction on stop and
// discard the eventual provider reply; a source write already started must settle.
function cancellable<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("已停止"));
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Error("已停止"));
    signal.addEventListener("abort", stop, { once: true });
    request.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

const MAX_RUN_HISTORY_CHARS = 180000;
function trimOldToolOutputs(messages: ChatMessage[]) {
  let total = messages.reduce((sum, m) => sum + JSON.stringify(m).length, 0);
  if (total <= MAX_RUN_HISTORY_CHARS) return;
  const keepTail = Math.max(2, messages.length - 6);
  for (let i = 2; i < keepTail && total > MAX_RUN_HISTORY_CHARS; i++) {
    const m: any = messages[i];
    if (m.role === "tool" && typeof m.content === "string" && m.content.length > 400) {
      total -= m.content.length - 40;
      m.content = JSON.stringify({ compacted: true });
    } else if (m.type === "function_call_output" && typeof m.output === "string" && m.output.length > 400) {
      total -= m.output.length - 40;
      m.output = JSON.stringify({ compacted: true });
    } else if (m.role === "user" && Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part.type === "tool_result" && typeof part.content === "string" && part.content.length > 400) {
          total -= part.content.length - 40;
          part.content = JSON.stringify({ compacted: true });
        }
      }
    }
  }
}

export async function executeAnnotationRun(run: AnnotationRun, ctx: ToolCtx, llm: LLM, options: {
  deep: boolean; language: string; digest?: string; signal: AbortSignal;
  trace: (entry: ToolBlockSpec) => void; checkpoint: () => Promise<void>;
}) {
  const {deep, signal} = options;
  const limits = deep ? {turns: 80, marks: 120, reads: 200} : {turns: 30, marks: 60, reads: 40};
  run.sectionsTotal = ctx.sections.length;
  run.blocksTotal = ctx.sections.reduce((n, section) => n + section.blockIds.length, 0);
  run.figuresTotal = ctx.blocks.filter(isFigure).length;
  if (!run.sectionsTotal && !run.figuresTotal) throw new Error("无法提取正文结构。");
  const fmt = llm.fmt(), tools = toolSchemas(fmt, {serper: ctx.serper, highlight: true});
  const messages: ChatMessage[] = [{role: "system", content:
    `用${options.language}精读论文。list_sections 查看大纲，read_section 逐页阅读并跟随 nextCursor 到 null。` +
    "对读到的关键句按 contribution/method/result/limitation/keyterm 类别 highlight 并简短说明理由。精选关键句，避免过度标注。" +
    "list_figures 列出图表与公式，view_figure 返回图像描述或表格、公式原文。跟随 nextOffset 可读完长材料。" +
    (deep ? "读完每章以及所有图、表、公式后调用 finish。" : "读完重点章节后调用 finish。")},
    {role: "user", content: "请开始阅读并标注。"}];
  const progress = evidenceProgress(ctx);
  const failedWrites = new Set<number>();
  let finished = false;
  let stopReason = "已达步骤上限";
  for (let turn = 0; turn < limits.turns && !signal.aborted; turn++) {
    trimOldToolOutputs(messages);
    const reply = await cancellable(llm.toolTurn(messages, tools, signal), signal);
    if (!reply.calls.length) {
      if (turn === 0) {
        llm.pushAssistantToolTurn(fmt, messages, reply);
        messages.push({role: "user", content: "请用 read_section 阅读原文，结束时调用 finish。"});
        continue;
      }
      stopReason = "模型未确认完成"; break;
    }
    llm.pushAssistantToolTurn(fmt, messages, reply);
    let savedCoverage = run.pagesRead + run.figuresRead;
    const results = [];
    let reachedLimit = false;
    for (const call of reply.calls) {
      if (signal.aborted) break;
      if ((call.name === "read_section" && ctx.reads >= limits.reads) ||
          (call.name === "highlight" && run.applied.length >= limits.marks)) {
        stopReason = call.name === "highlight" ? "已达标注上限" : "已达读取上限";
        reachedLimit = true; break;
      }
      if (call.name === "highlight" && (!progress.readBlocks.has(call.args.id) || ctx.byId.get(call.args.id)?.type !== "paragraph")) {
        const error = "只能标注已经 read_section 读到的正文句子";
        options.trace({label: "高亮", outcome: "✕ " + error});
        results.push({id: call.id, name: call.name, output: JSON.stringify({error})});
        continue;
      }
      const action = execTool(ctx, call);
      const result = call.name === "highlight" ? await action : await cancellable(action, signal);
      if (call.name === "highlight") {
        if (JSON.parse(result.output).error) failedWrites.add(call.args.id);
        else failedWrites.delete(call.args.id);
        if (result.applied) {
          const applied = result.applied;
          run.applied.push(applied);
          const ref = captureEvidence(`[B${applied.blockId}]`, ctx.blocks, options.digest);
          if (ref) {
            if (run.evidence) run.evidence.anchors.push(...ref.anchors);
            else run.evidence = ref;
          }
          await options.checkpoint();
          savedCoverage = run.pagesRead + run.figuresRead;
        }
      }
      run.sectionsRead = progress.sections.size;
      run.figuresRead = progress.figures.size;
      run.blocksRead = progress.readBlocks.size;
      run.pagesRead = ctx.reads;
      options.trace(result.render);
      results.push({id: call.id, name: call.name, output: result.output});
      if (result.finish) { finished = true; break; }
    }
    if (run.pagesRead + run.figuresRead !== savedCoverage) await options.checkpoint();
    if (finished || reachedLimit || signal.aborted) break;
    llm.pushToolResults(fmt, messages, results);
  }
  if (signal.aborted) { if (run.status === "running") run.status = "cancelled"; return; }
  const sufficient = deep
    ? run.sectionsRead === run.sectionsTotal && run.figuresRead === run.figuresTotal
    : run.sectionsRead > 0 || (!run.sectionsTotal && run.figuresRead > 0);
  run.status = finished && sufficient && !failedWrites.size ? "completed" : "partial";
  if (run.status === "partial") run.reason = !finished ? stopReason : failedWrites.size ? "部分标注未写入" : "原文尚未读完";
}
