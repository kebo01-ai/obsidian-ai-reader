import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { SharedNotes } from './notes';
import type { LatexProjectManager, ProjectScope } from '../latex/projects';
import { buildLatexInstructions, registerLatexMcpTools } from '../latex/mcp-tools';
import type { ReviewJobManager, ReviewScope } from './review';

export interface Envelope {token:string; body:string; accept:string; version?:string; project?:string; author?:string}
export interface LatexMcpContext {manager: LatexProjectManager; scope: ProjectScope}
export interface ReviewMcpContext {manager: ReviewJobManager; scope: ReviewScope}
const {version} = require('../../../manifest.json') as {version:string};
const offset = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0).describe('Character offset to resume from (use nextOffset from the previous response)');
const cursor = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0).describe('Pagination cursor (use nextCursor from the previous response)');
const path = z.string().min(1).max(1024).describe('Vault-relative Markdown path (e.g. Papers/Note.md)');
const annotations = {readOnlyHint:true, destructiveHint:false, openWorldHint:false};

export interface ToolEvent {tool:string; ms:number; outcome:'ok' | 'error'; reason?:string; count?:number; nextCursor?:number | null}

export async function serveRequest(
  request: Envelope,
  notes: SharedNotes,
  onRead:() => void,
  record:(event:ToolEvent) => void,
  latex?: LatexMcpContext,
  review?: ReviewMcpContext
) {
  async function result(tool:string, work: Promise<object>, onRead?:() => void) {
    const start = performance.now();
    try {
      const value = await work;
      const info = value as {hits?:unknown[]; paths?:unknown[]; nextCursor?:number | null};
      const count = (info.hits ?? info.paths)?.length;
      record({tool, ms:Math.round(performance.now()-start), outcome:'ok',
        ...(count !== undefined ? {count, nextCursor:info.nextCursor} : {})});
      onRead?.();
      return {content:[{type:'text' as const, text:JSON.stringify(value)}]};
    }
    catch (e) {
      const unavailable = !!e.code || e.message === 'Note unavailable in this share';
      const reason = unavailable ? 'UNAVAILABLE' : /^(bad_path|outside_share|not_found|REVISION_CONFLICT|TEXT_NOT_FOUND|AMBIGUOUS_TEXT|NOTE_BUSY|NOTE_EXISTS|FILE_LOCKED|LOCK_REQUIRED|LOCK_OWNED_BY_OTHER|STALE_VERSION|PROJECT_REQUIRED|PROJECT_NOT_FOUND|FILE_NOT_FOUND|OUTSIDE_SCOPE|WRITE_DISABLED|TEX_NOT_FOUND|PDF_NOT_FOUND|GIT_ERROR|REVIEW_BUSY|REVIEW_NOT_FOUND|REVIEW_UNAVAILABLE):/.exec(e.message)?.[1] ?? 'TOOL_ERROR';
      record({tool, ms:Math.round(performance.now()-start), outcome:'error', reason});
      let message = unavailable ? 'Note unavailable in this share' : e.message;
      if (unavailable && (tool === 'read_note' || tool === 'read_section')) {
        message += '. Use search_notes with mode=path to find the exact shared Markdown path.';
      }
      return {isError:true, structuredContent:{code:reason,message}, content:[{type:'text' as const, text:message}]};
    }
  }

  const instructionsParts = [
    'Scoped Obsidian vault MCP server for Markdown notes' + (notes.pdfEnabled ? ' and PDFs' : '') + (latex ? ' and LaTeX Studio projects' : '') + '.',
    'For known titles or filenames, call search_notes with mode="path". For content search, follow nextCursor until complete=true (total is null while incomplete).',
    'Use get_document_context to inspect a note outline/links or PDF backlinks, then read_section with a heading or 1-based line number.',
    notes.writeFolder
      ? 'Edits apply only inside ' + notes.writeFolder + ', require the latest whole-note etag from a read/edit, and support dry_run=true. Missing and out-of-scope paths both return "Note unavailable in this share".'
      : 'Read-only access. Missing and out-of-scope paths both return "Note unavailable in this share".',
  ];
  if (latex) {
    instructionsParts.push(buildLatexInstructions({ project: request.project, author: request.author }, Boolean(latex.scope.writeFolder)));
  }
  if (review) {
    instructionsParts.push('Async document review is enabled: call start_document_review(path, rubric?, mode?, save_to_conversation?) to start a read-only AI peer review of a shared .md, .tex, or .pdf document, then poll get_review_result(job_id, wait_ms?, cancel?).');
  }
  const instructions = instructionsParts.join(' ');
  const mcp = new McpServer({name:'ai-reader', version}, {instructions});
  mcp.registerTool('list_notes', {description:'List accessible Markdown paths under a vault-relative folder prefix, recursively. Follow nextCursor until complete.',
    annotations, inputSchema:{prefix:z.string().trim().min(1).max(1024).optional().describe('Vault-relative folder prefix (omit to list from share root)'), cursor}},
    a => result('list_notes', notes.listNotes(a.prefix,a.cursor)));
  mcp.registerTool('search_notes', {description:'Search shared Markdown paths and content. File names are ranked first. Use mode=path for a known title. Continue until complete=true before reporting no match. An empty incomplete page is not a negative result. total is null when the complete match count is unknown. Fenced code and encoded payloads are excluded from content search.',
    annotations, inputSchema:{query:z.string().trim().min(1).max(256).describe('Case-insensitive search query'), cursor, mode:z.enum(['all','path']).default('all').describe('"path" matches filenames/paths only; "all" also searches note text'), folder:z.string().trim().min(1).max(1024).optional().describe('Vault-relative subtree, e.g. Reading/Papers/notes')}}, a => result('search_notes', notes.search(a.query, a.cursor, a.mode, a.folder)));
  mcp.registerTool('get_document_context', {description:'Look up a shared document by exact vault-relative path. For a PDF, backlinks find notes citing it. For Markdown, inspect its note type, outline, and one-hop links. Use heading line numbers with read_section. Continue with nextCursor for more entries.',
    annotations, inputSchema:{path:z.string().min(1).max(1024).describe('Exact vault-relative path to a shared Markdown note or PDF'), cursor}},
    a => result('get_document_context', notes.context(a.path, a.cursor), onRead));
  mcp.registerTool('read_note', {description:'Read a Markdown note and its whole-note etag. Continue with nextOffset when present.',
    annotations, inputSchema:{path, offset}}, a => result('read_note', notes.note(a.path, a.offset), onRead));
  mcp.registerTool('read_section', {description:'Read a Markdown section by unique heading text or its one-based heading line. Returns a whole-note etag, one-based source line and nextOffset.',
    annotations, inputSchema:{path, heading:z.string().min(1).max(512).optional().describe('Exact heading text (without leading #); omit if using line'), line:z.number().int().positive().optional().describe('1-based heading line number from get_document_context (disambiguates duplicate headings)'), offset}}, a => result('read_section', notes.section(a.path, a.heading, a.offset, a.line), onRead));
  if (notes.pdfEnabled) {
    mcp.registerTool('list_pdfs', {description:'Find shared PDFs by filename or path. Continue with nextCursor.',
      annotations, inputSchema:{query:z.string().trim().max(256).default('').describe('Case-insensitive filename or path substring (empty lists all)'), cursor}},
      a => result('list_pdfs', notes.listPdfs(a.query, a.cursor)));
    const pdfPath = z.string().min(1).max(1024).describe('Vault-relative PDF path from list_pdfs');
    const pageNumber = z.number().int().positive();
    mcp.registerTool('read_pdf', {description:'Read PDF text (32 MiB file limit). Supply page (default 1) or pages (1–12 distinct page numbers). maxChars bounds the entire response text. For pages, pass next.pages and next.offset to resume.',
      annotations, inputSchema:{path:pdfPath,page:pageNumber.optional().describe('Single 1-based page number to read (default 1; mutually exclusive with pages)'),pages:z.array(pageNumber).min(1).max(12).optional().describe('1 to 12 distinct 1-based page numbers to read in one call'),offset,maxChars:z.number().int().min(1).max(24000).default(12000).describe('Maximum total characters returned across requested pages (1–24000, default 12000)')}},
      a => result('read_pdf', notes.readPdf(a.path,a.page,a.offset,a.pages,a.maxChars), onRead));
    mcp.registerTool('search_pdf',{description:'Search the PDF text layer for a literal phrase. Returns page numbers and snippets. Scans up to 12 pages per call; pass nextPage as startPage until complete.',
      annotations,inputSchema:{path:pdfPath,query:z.string().trim().min(1).max(256).describe('Literal case-insensitive phrase to search in the PDF text layer'),startPage:pageNumber.default(1).describe('1-based page number to start scanning from (pass nextPage to continue)')}},
      a => result('search_pdf',notes.searchPdf(a.path,a.query,a.startPage),onRead));
  }
  if (notes.writeFolder) {
    const scope = ' Writable scope: ' + notes.writeFolder + ' (vault-relative Markdown notes).';
    const writePath = z.string().min(1).max(1024).describe('Vault-relative Markdown path in the writable folder');
    const etag = z.string().regex(/^[a-f0-9]{64}$/).describe('Latest whole-note etag from a read or edit');
    const content = z.string().min(1).max(30000).describe('Markdown text to write (up to 30000 chars)');
    const anchor = z.string().min(1).max(30000).describe('Exact, unique text including whitespace');
    const dry_run = z.boolean().default(false).describe('Preview the change without writing; diff excerpts are bounded');
    const edit = {path:writePath, etag, dry_run};
    const add = {readOnlyHint:false, destructiveHint:false, openWorldHint:false};
    const remove = {...add, destructiveHint:true};
    mcp.registerTool('create_note', {description:'Create a Markdown note in an existing folder. Existing files are refused.' + scope,
      annotations:add, inputSchema:{path:writePath, content:z.string().max(30000).describe('Initial Markdown content (up to 30000 chars)'), dry_run}}, a => result('create_note', notes.create(a.path, a.content, a.dry_run)));
    mcp.registerTool('append_to_section', {description:'Append a block at the end of a unique heading and its subsections.' + scope,
      annotations:add, inputSchema:{...edit, heading:z.string().min(1).max(512).describe('Exact unique heading text (without leading #)'), content}},
      a => result('append_to_section', notes.append(a.path, a.etag, a.heading, a.content, a.dry_run)));
    mcp.registerTool('insert_text', {description:'Insert literal text immediately before or after a unique anchor. Include any desired newlines.' + scope,
      annotations:add, inputSchema:{...edit, anchor, position:z.enum(['before','after']).describe('Insert immediately before or after anchor'), content}},
      a => result('insert_text', notes.editText(a.path, a.etag, a.anchor, a.position, a.content, a.dry_run)));
    mcp.registerTool('replace_text', {description:'Replace one exact, unique passage atomically using the latest etag.' + scope,
      annotations:remove, inputSchema:{...edit, anchor, content}}, a => result('replace_text', notes.editText(a.path, a.etag, a.anchor, 'replace', a.content, a.dry_run)));
    mcp.registerTool('delete_text', {description:'Remove a unique literal selection from a note.' + scope,
      annotations:remove, inputSchema:{...edit, text:anchor}}, a => result('delete_text', notes.editText(a.path, a.etag, a.text, 'delete', '', a.dry_run)));
    mcp.registerTool('delete_section',{description:'Remove an entire Markdown section including its heading and subsections. Use a one-based heading line to disambiguate.' + scope,
      annotations:remove,inputSchema:{...edit,heading:z.string().min(1).max(512).optional().describe('Exact heading text (without leading #); omit if using line'),line:z.number().int().positive().optional().describe('1-based heading line number from get_document_context')}},
      a => result('delete_section',notes.deleteSection(a.path,a.etag,a.heading,a.line,a.dry_run)));
    mcp.registerTool('delete_range',{description:'Delete from one unique literal anchor through another, including both anchors.' + scope,
      annotations:remove,inputSchema:{...edit,from_anchor:anchor,to_anchor:anchor}},
      a => result('delete_range',notes.deleteRange(a.path,a.etag,a.from_anchor,a.to_anchor,a.dry_run)));
    mcp.registerTool('trash_note', {description:'Move one Markdown note to the vault .trash folder for recovery.' + scope,
      annotations:remove, inputSchema:edit}, a => result('trash_note', notes.trash(a.path, a.etag,a.dry_run)));
  }
  if (latex) {
    registerLatexMcpTools(mcp, latex.manager, latex.scope, { project: request.project, author: request.author }, result, onRead);
  }
  if (review) {
    const reviewAnnotations = {readOnlyHint:true, destructiveHint:false, openWorldHint:true};
    mcp.registerTool('start_document_review', {
      description: 'Start an asynchronous, read-only AI peer review of a shared document (.md, .tex, or .pdf) using the locally configured AI-Reader model. Returns a job_id immediately; poll get_review_result for progress and structured results.',
      annotations: reviewAnnotations,
      inputSchema: {
        path: z.string().min(1).max(1024).describe('Vault-relative path to a shared .md, .tex, or .pdf document'),
        rubric: z.string().trim().min(1).max(2000).optional().describe('Optional custom review rubric or focus areas (up to 2000 chars)'),
        mode: z.enum(['quick', 'deep']).default('quick').describe('"quick" runs a single-shot review (<=60k chars, 90s); "deep" uses a read-only multi-round inspection loop (<=8 rounds, 180s)'),
        save_to_conversation: z.boolean().default(false).describe('If true, persist the completed review as an AI-Reader conversation so the user can open it and click [B<id>] citations'),
      },
    }, a => result('start_document_review', review.manager.startReview(a, review.scope), onRead));
    mcp.registerTool('get_review_result', {
      description: 'Check status/progress or retrieve the final structured result of a document review job. Supports long-polling via wait_ms (0–25000) and cancellation via cancel=true.',
      annotations,
      inputSchema: {
        job_id: z.string().min(1).max(128).describe('Job ID returned by start_document_review'),
        wait_ms: z.number().int().min(0).max(25000).default(0).describe('Optional milliseconds to wait for completion before returning (0–25000)'),
        cancel: z.boolean().default(false).describe('Set true to abort a running review job'),
      },
    }, a => result('get_review_result', review.manager.getResult(a.job_id, a.wait_ms, a.cancel)));
  }
  const transport = new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined, enableJsonResponse:true});
  try {
    await mcp.connect(transport);
    const headers: Record<string,string> = {'Content-Type':'application/json', Accept:request.accept};
    if (request.version) headers['MCP-Protocol-Version'] = request.version;
    const response = await transport.handleRequest(new Request('http://127.0.0.1/mcp',{method:'POST', headers, body:request.body}));
    return {status:response.status, body:await response.text()};
  } finally { await mcp.close(); }
}
