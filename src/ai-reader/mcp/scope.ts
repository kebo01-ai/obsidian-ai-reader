export function safePath(path: string) {
  return typeof path === 'string' && path.length <= 1024 && !/[\\:\x00-\x1f]/.test(path) &&
    path.split('/').every(part => part && !part.startsWith('.'));
}

export function inside(path:string, folder:string) {
  return path === folder || path.startsWith(folder + '/');
}

// The root is a scope selector only. Note paths must always be vault-relative.
export const vaultRootScope = '/';

export function sharedDocument(path: string, folder: string, configDir: string, extension: ".md" | ".pdf") {
  return safePath(path) && path.toLowerCase().endsWith(extension) && !inside(path, configDir) &&
    (folder === vaultRootScope || (safePath(folder) && path.startsWith(folder + '/')));
}

export function sharedMarkdown(path: string, folder: string, configDir: string) {
  return sharedDocument(path, folder, configDir, '.md');
}

export function validWriteFolder(writeFolder: string, readFolder: string, configDir: string) {
  if (writeFolder === vaultRootScope) return readFolder === vaultRootScope;
  return safePath(writeFolder) && !inside(writeFolder, configDir) &&
    (readFolder === vaultRootScope || inside(writeFolder, readFolder));
}
