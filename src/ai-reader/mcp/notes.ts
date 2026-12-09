import { loadPdfJs, type App } from 'obsidian';
import { open, realpath, stat, lstat, link, unlink } from 'fs/promises';
import { constants } from 'fs';
import { dirname, join, resolve } from 'path';
import { createHash, randomUUID } from 'crypto';
import { fromMarkdown } from 'mdast-util-from-markdown';

import { inside, safePath, sharedDocument, sharedMarkdown } from './scope';

const maxBytes = 1024 * 1024;
const pageSize = 12000;
function page(text: string, offset: number, limit = pageSize) {
  let end = Math.min(offset + limit, text.length);
  if (end < text.length) {
    const newline = text.lastIndexOf('\n', end - 1);
    if (newline >= offset) end = newline + 1;
  }
  const truncated = end < text.length;
  return {text:text.slice(offset, end), nextOffset:truncated ? end : null, truncated};
}

function searchableText(text: string, isExcalidraw = false) {
  let fence = '';
  const lines = [];
  for (const line of text.split(/\r?\n/)) {
    if (isExcalidraw && /^#{1,6}\s+Drawing\s*$/i.test(line)) break;
    const marker = /^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].replace(/%%/g, '').trim()) fence = '';
    } else if (marker) fence = marker[1];
    else if (!/[A-Za-z\d+/=]{100,}/.test(line)) lines.push(line);
  }
  return lines.join('\n');
}

function subtreePath(folder?: string) {
  if (!folder || folder === '/') return '';
  const subtree = folder.replace(/\/+$/, '');
  if (!safePath(subtree)) throw Error('bad_path: use a vault-relative folder path');
  return subtree;
}

function receipt(path: string, next: string, index: number) {
  return {path, etag:revision(next), line:next.slice(0,index).split('\n').length, offset:index, snippet:next.slice(index,index + 80) || next.slice(Math.max(0,index - 80),index)};
}

function preview(removed: string, added: string) {
  return {removed:removed.slice(0,500), added:added.slice(0,500), truncated:removed.length > 500 || added.length > 500};
}

function revision(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

function sectionBounds(text: string, heading?: string, line?: number) {
  if (!heading && !line) throw Error('Provide a heading or a one-based heading line from get_document_context');
  const headings = fromMarkdown(text).children.filter(node => node.type === 'heading');
  function label(node: any): string {
    if (typeof node.value === 'string') return node.value;
    return node.children?.map(label).join('') ?? node.alt ?? '';
  }
  const matches = headings.filter(node => (!heading || label(node) === heading) && (!line || node.position.start.line === line));
  if (matches.length !== 1) throw Error(matches.length ? 'Duplicate heading; pass its line from get_document_context' : 'Heading not found');
  const start = matches[0];
  const next = headings.slice(headings.indexOf(start) + 1).find(node => node.depth <= start.depth);
  return {heading:label(start), start:start.position.start.offset, end:next?.position.start.offset ?? text.length, line:start.position.start.line};
}

function uniqueAnchor(current: string, anchor: string) {
  const at = current.indexOf(anchor);
  if (at < 0) throw Error('TEXT_NOT_FOUND: read the note again');
  if (current.indexOf(anchor,at+1) >= 0) throw Error('AMBIGUOUS_TEXT: include more surrounding text');
  return at;
}

function checkVersion(text: string, etag: string) {
  if (revision(text) !== etag) throw Error('REVISION_CONFLICT: read the note again before editing');
}

function assertSize(text: string) {
  if (Buffer.byteLength(text) > maxBytes) throw Error('Only Markdown notes up to 1 MiB are supported');
}

// Check the actual OS path as well as the vault path: Obsidian can index symlinked notes.
export class SharedNotes {
  constructor(private app: App, private base: string, private folder: string, private allowed: () => boolean,
    readonly writeFolder: string | undefined, private editing: Set<string>, readonly pdfEnabled: boolean) {}
  private extension(path: string) {
    const config = this.app.vault.configDir;
    if (sharedMarkdown(path, this.folder, config)) return '.md';
    if (this.pdfEnabled && sharedDocument(path, this.folder, config, '.pdf')) return '.pdf';
    return null;
  }

  private async openDocument(path: string, extension: '.md' | '.pdf') {
    if (!this.allowed()) throw Error('Access revoked');
    if (!safePath(path) || !path.toLowerCase().endsWith(extension)) throw Error('bad_path: expected a vault-relative ' + extension + ' file');
    if (this.extension(path) !== extension) throw Error('outside_share: path is outside the configured share');
    const full = resolve(this.base, path);
    const canonical = await realpath(full).catch(async error => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      // A missing descendant of a symlink must give the same scope error as an existing one.
      for (let ancestor = full; ancestor !== this.base; ancestor = dirname(ancestor)) {
        const entry = await lstat(ancestor).catch(e => {
          if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
          return null;
        });
        if (!entry) continue;
        if (entry.isSymbolicLink() || await realpath(ancestor) !== ancestor) throw Error('outside_share: linked paths are not shared');
        break;
      }
      throw Error('not_found: no file at that shared path');
    });
    if (canonical !== full) throw Error('outside_share: linked paths are not shared');
    const file = await open(full, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    try {
      const info = await file.stat();
      const limit = extension === '.pdf' ? 32 * maxBytes : maxBytes;
      if (!info.isFile() || info.size > limit) throw Error('File must be a regular file up to ' + limit / maxBytes + ' MiB');
      return {file, size:info.size};
    } catch (error) { await file.close(); throw error; }
  }

  private async accessible(path: string) {
    const extension = this.extension(path);
    if (!extension) return false;
    try {
      const {file} = await this.openDocument(path, extension);
      await file.close();
      return this.allowed();
    } catch { return false; }
  }

  private async readBytes(path: string, extension: '.md' | '.pdf') {
    const {file, size} = await this.openDocument(path, extension);
    try {
      const buffer = Buffer.alloc(size);
      let filled = 0;
      while (filled < buffer.length) {
        const {bytesRead} = await file.read(buffer, filled, buffer.length - filled, null);
        if (!bytesRead) break;
        filled += bytesRead;
      }
      if (!this.allowed()) throw Error('Access revoked');
      return buffer.subarray(0, filled);
    } finally { await file.close(); }
  }

  private async read(path: string) {
    return (await this.readBytes(path, '.md')).toString('utf8');
  }

  async listPdfs(query: string, cursor: number) {
    if (!this.pdfEnabled || !this.allowed()) throw Error('PDF access unavailable');
    const term = query.toLowerCase();
    const matches = this.app.vault.getFiles().map(file => file.path).filter(path =>
      sharedDocument(path, this.folder, this.app.vault.configDir, '.pdf') && path.toLowerCase().includes(term)).sort();
    const end = Math.min(cursor + 32, matches.length);
    const paths: string[] = [];
    for (const path of matches.slice(cursor, end)) {
      if (await this.accessible(path)) paths.push(path);
    }
    if (!this.allowed()) throw Error('Access revoked');
    return {paths, nextCursor: end < matches.length ? end : null};
  }

  private async withPdf<T>(path: string, action: (count:number, readPage:(n:number) => Promise<string>) => Promise<T>) {
    const bytes = await this.readBytes(path, '.pdf');
    const pdfjs = await loadPdfJs();
    const task = pdfjs.getDocument({data:new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), isEvalSupported:false});
    try {
      const doc = await task.promise;
      const result = await action(doc.numPages, async number => {
        if (!this.allowed()) throw Error('Access revoked');
        if (number > doc.numPages) throw Error('Page out of range. Total pages: ' + doc.numPages);
        const pdfPage = await doc.getPage(number);
        try {
          const content = await pdfPage.getTextContent();
          return content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim();
        } finally { pdfPage.cleanup?.(); }
      });
      if (!this.allowed()) throw Error('Access revoked');
      return result;
    } catch (error) {
      if (error.name === 'PasswordException') throw Error('Password-protected PDF');
      throw error;
    } finally { await task.destroy(); }
  }

  readPdf(path: string, number: number | undefined, offset: number, requested?: number[], maxChars = pageSize) {
    return this.withPdf<object>(path, async (totalPages,readPage) => {
      if (!requested) {
        const text = await readPage(number ?? 1);
        return {path,page:number ?? 1,totalPages,hasText:!!text,...page(text,offset,maxChars)};
      }
      if (number !== undefined || new Set(requested).size !== requested.length || requested.some(n => n > totalPages))
        throw Error('Supply distinct valid pages, or one page, not both. Total pages: ' + totalPages);
      const pages = [];
      let remaining = maxChars;
      for (const [i,n] of requested.entries()) {
        const text = await readPage(n);
        const chunk = page(text,i === 0 ? offset : 0,remaining);
        pages.push({page:n,hasText:!!text,...chunk});
        remaining -= chunk.text.length;
        if (chunk.truncated || (!remaining && i + 1 < requested.length)) {
          return {path,totalPages,pages,truncated:true,next:{pages:requested.slice(chunk.truncated ? i : i+1),offset:chunk.nextOffset ?? 0}};
        }
      }
      return {path,totalPages,pages,truncated:false,next:null};
    });
  }

  searchPdf(path: string, query: string, start: number) {
    return this.withPdf(path, async (totalPages,readPage) => {
      const hits = [];
      const term = query.toLowerCase().replace(/\s+/g,' ');
      const end = Math.min(start + 11,totalPages);
      if (start > totalPages) throw Error('Page out of range. Total pages: ' + totalPages);
      for (let n=start; n<=end; n++) {
        const text = (await readPage(n)).replace(/\s+/g,' ');
        const at = text.toLowerCase().indexOf(term);
        if (at >= 0) hits.push({page:n,snippet:text.slice(Math.max(0,at-60),at+term.length+100)});
      }
      return {path,totalPages,hits,complete:end === totalPages,nextPage:end < totalPages ? end+1 : null};
    });
  }

  async note(path: string, offset: number) {
    const text = await this.readWithSuggestions(path);
    return {path, etag:revision(text), ...page(text, offset)};
  }

  private async readWithSuggestions(path: string) {
    try { return await this.read(path); }
    catch (e) {
      if (!e.message.startsWith('not_found:')) throw e;
      const pairs = (path: string) => {
        const name = path.split('/').pop().toLowerCase().replace(/\.md$/, '');
        return new Set(Array.from(name, (_,i) => name.slice(i,i+2)));
      };
      const target = pairs(path);
      const ranked = this.app.vault.getMarkdownFiles().filter(f => this.extension(f.path) === '.md').map(f => {
        const other = pairs(f.path);
        const common = [...target].filter(pair => other.has(pair)).length;
        return {path:f.path, score:2*common/(target.size + other.size)};
      }).filter(f => f.score >= 0.3).sort((a,b) => b.score-a.score || a.path.localeCompare(b.path)).slice(0,12);
      const suggestions: string[] = [];
      for (const f of ranked) {
        if (await this.accessible(f.path)) suggestions.push(f.path);
        if (suggestions.length === 3) break;
      }
      if (!this.allowed()) throw Error('Access revoked');
      throw Error(e.message + (suggestions.length ? '. Similar shared paths: ' + JSON.stringify(suggestions) : '') + '. Use list_notes or search_notes with mode=path.');
    }
  }

  async listNotes(prefix: string | undefined, cursor: number) {
    const folder = subtreePath(prefix);
    const paths = this.app.vault.getMarkdownFiles().map(f => f.path)
      .filter(p => this.extension(p) === '.md' && (!folder || inside(p,folder))).sort();
    const candidates = paths.slice(cursor,cursor + 32);
    const visible = await Promise.all(candidates.map(p => this.accessible(p)));
    if (!this.allowed()) throw Error('Access revoked');
    const end = cursor + candidates.length;
    return {paths:candidates.filter((_,i) => visible[i]), nextCursor:end < paths.length ? end : null, complete:end >= paths.length};
  }

  async context(path: string, cursor: number) {
    const {file} = await this.openDocument(path,path.toLowerCase().endsWith('.pdf') ? '.pdf' : '.md');
    await file.close();
    const cache = this.app.metadataCache;
    const markdown = path.toLowerCase().endsWith('.md');
    const meta = markdown ? cache.getCache(path) : null;
    if (markdown && !meta) throw Error('Metadata not indexed yet; retry once Obsidian finishes indexing');
    const end = cursor + 24;
    const headings = meta?.headings ?? [];
    const outline = headings.slice(cursor, end).map(h => ({
      heading:h.heading.slice(0,512), level:h.level, line:h.position.start.line + 1
    }));
    const graph = cache.resolvedLinks;
    const outgoing = Object.keys(graph[path] ?? {}).filter(p => p !== path && this.extension(p)).sort();
    const incoming = Object.keys(graph).filter(p => p !== path && Object.hasOwn(graph[p], path) && this.extension(p)).sort();
    const visible = async (paths:string[]) => {
      const batch = paths.slice(cursor, end);
      const allowed = await Promise.all(batch.map(p => this.accessible(p)));
      return batch.filter((_,i) => allowed[i]);
    };
    const [backlinks, links] = await Promise.all([visible(incoming),visible(outgoing)]);
    if (!this.allowed()) throw Error('Access revoked');
    return {path, kind:markdown ? 'markdown' : 'pdf',
      noteType: typeof meta?.frontmatter?.type === 'string' ? meta.frontmatter.type.slice(0,128) : undefined,
      outline, backlinks, links, nextCursor: Math.max(headings.length,incoming.length,outgoing.length) > end ? end : null};
  }

  async section(path: string, heading: string | undefined, offset: number, line?: number) {
    const text = await this.readWithSuggestions(path);
    const section = sectionBounds(text, heading, line);
    return {path, heading:section.heading, etag: revision(text), line:section.line, ...page(text.slice(section.start, section.end), offset)};
  }

  private async write<T>(path: string, creating: boolean, operation: (full: string) => Promise<T>) {
    const configDir = this.app.vault.configDir;
    if (!this.allowed() || !this.writeFolder || !sharedMarkdown(path, this.writeFolder, configDir) ||
        !sharedMarkdown(path, this.folder, configDir)) throw Error('Note outside writable scope');
    const full = resolve(this.base, path);
    if (this.editing.has(full)) throw Error('NOTE_BUSY: retry after reading the note');
    this.editing.add(full);
    try {
      const target = creating ? dirname(full) : full;
      if (await realpath(target).catch(() => '') !== target) throw Error('Note or parent unavailable');
      if (!creating) {
        const info = await stat(full);
        if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes) throw Error('Note unavailable for editing');
      }
      if (!this.allowed()) throw Error('Access revoked');
      return await operation(full);
    } finally { this.editing.delete(full); }
  }

  create(path: string, text: string, dryRun = false) {
    return this.write(path, true, async full => {
      assertSize(text);
      if (dryRun) {
        const exists = await lstat(full).catch(e => { if (e.code !== 'ENOENT') throw e; return null; });
        if (exists) throw Error('NOTE_EXISTS: choose a new path');
        if (!this.allowed()) throw Error('Access revoked');
        return {path, dry_run:true, line:1, diff:preview('',text)};
      }
      // Publish the complete file exclusively, even when another process creates the same path.
      const temp = join(dirname(full), '.ai-reader-' + randomUUID());
      const staged = await open(temp, 'wx', 0o600);
      try {
        try { await staged.writeFile(text); } finally { await staged.close(); }
        if (!this.allowed()) throw Error('Access revoked');
        await link(temp, full);
      } catch (e) {
        if (e.code === 'EEXIST') throw Error('NOTE_EXISTS: choose a new path');
        throw e;
      } finally { await unlink(temp).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
      return receipt(path,text,0);
    });
  }

  private edit(path: string, etag: string, dryRun: boolean,
    change: (current: string) => {at:number; end:number; added:string; contentOffset?:number}) {
    return this.write(path, false, async () => {
      let at: number;
      let diff: ReturnType<typeof preview>;
      const update = (current: string) => {
        if (!this.allowed()) throw Error('Access revoked');
        checkVersion(current, etag);
        const edit = change(current);
        at = edit.at + (edit.contentOffset ?? 0);
        const next = current.slice(0,edit.at) + edit.added + current.slice(edit.end);
        assertSize(next);
        if (dryRun) diff = preview(current.slice(edit.at,edit.end), edit.added);
        return next;
      };
      if (dryRun) {
        const next = update(await this.read(path));
        return {...receipt(path,next,at), etag, dry_run:true, diff};
      }
      const next = await this.app.vault.adapter.process(path,update);
      return receipt(path,next,at);
    });
  }

  append(path: string, etag: string, heading: string, content: string, dryRun = false) {
    return this.edit(path, etag, dryRun, current => {
      const {end} = sectionBounds(current, heading);
      const eol = current.includes('\r\n') ? '\r\n' : '\n';
      const block = content.replace(/\r?\n/g, eol);
      const separator = end > 0 && current[end-1] !== '\n' ? eol : '';
      return {at:end, end, contentOffset:separator.length, added:separator + block +
        (end < current.length && !block.endsWith('\n') ? eol : '')};
    });
  }

  editText(path: string, etag: string, anchor: string, position: 'before' | 'after' | 'delete' | 'replace', content: string, dryRun = false) {
    return this.edit(path, etag, dryRun, current => {
      const at = uniqueAnchor(current,anchor);
      const start = position === 'after' ? at + anchor.length : at;
      return {at:start, end:position === 'delete' || position === 'replace' ? at + anchor.length : start, added:content};
    });
  }

  deleteSection(path: string, etag: string, heading: string | undefined, line: number | undefined, dryRun: boolean) {
    return this.edit(path, etag, dryRun, current => {
      const section = sectionBounds(current,heading,line);
      return {at:section.start,end:section.end,added:''};
    });
  }

  deleteRange(path: string, etag: string, from: string, to: string, dryRun: boolean) {
    return this.edit(path, etag, dryRun, current => {
      const at = uniqueAnchor(current,from), last = uniqueAnchor(current,to);
      if (last < at + from.length) throw Error('Range anchors must be distinct, ordered and non-overlapping');
      return {at,end:last + to.length,added:''};
    });
  }

  trash(path: string, etag: string, dryRun = false) {
    return this.write(path, false, async () => {
      const text = await this.read(path);
      checkVersion(text, etag);
      if (!this.allowed()) throw Error('Access revoked');
      if (dryRun) return {path,etag,dry_run:true,action:'move_to_trash',diff:preview(text,'')};
      // Re-check version immediately before trashing to narrow TOCTOU window.
      checkVersion(await this.read(path), etag);
      await this.app.vault.adapter.trashLocal(path);
      return {path, trashed:true};
    });
  }

  async search(query: string, cursor: number, mode: 'all' | 'path' = 'all', folder?: string) {
    const subtree = subtreePath(folder);
    const term = query.toLowerCase();
    const normalize = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, '');
    const key = normalize(query);
    const matches = (value: string) => value.toLowerCase().includes(term) || (!!key && normalize(value).includes(key));
    const byName: string[] = [], byFolder: string[] = [], others: string[] = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      if ((subtree && !inside(file.path, subtree)) || !sharedMarkdown(file.path, this.folder, this.app.vault.configDir)) continue;
      const name = file.path.slice(file.path.lastIndexOf('/') + 1);
      if (matches(name)) byName.push(file.path);
      else if (matches(file.path)) byFolder.push(file.path);
      else if (mode === 'all') others.push(file.path);
    }
    const named = byName.length + byFolder.length;
    const paths = byName.sort().concat(byFolder.sort(), others.sort());
    const hits: {path:string; snippet:string; matchedBy:'filename' | 'path' | 'content'}[] = [];
    let i = cursor;
    for (; i < Math.min(paths.length, cursor + 24) && hits.length < 10; i++) {
      if (!this.allowed()) throw Error('Access revoked');
      const path = paths[i];
      const matchedBy = i < byName.length ? 'filename' : i < named ? 'path' : 'content';
      if (mode === 'path') {
        if (await this.accessible(path)) hits.push({path, matchedBy, snippet:''});
        continue;
      }
      let text: string;
      try { text = searchableText(await this.read(path), path.toLowerCase().endsWith('.excalidraw.md')); } catch { continue; }
      const at = text.toLowerCase().indexOf(term);
      if (at >= 0 || i < named) hits.push({path, matchedBy, snippet:text.slice(Math.max(0, at - 50), Math.max(0, at) + 150)});
    }
    if (!this.allowed()) throw Error('Access revoked');
    const nextCursor = i < paths.length ? i : null;
    return {hits, nextCursor, complete: nextCursor === null, total: cursor === 0 && nextCursor === null ? hits.length : null,
      status:hits.length ? 'matches' : nextCursor === null ? 'no_matches_on_final_page' : 'continue_search',
      ...(nextCursor !== null && !hits.length ? {hint:'Search incomplete. Repeat with the same query and mode using nextCursor.'} : {})};
  }
}
