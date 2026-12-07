import { ui } from "./ui-language";
import type { Vault } from "obsidian";

let nextList = 0;

// Share the directory snapshot between fields in one open form.
export function folderSuggestions(vault: Vault) {
  let paths: string[];
  return (input: HTMLInputElement, include: (path: string) => boolean = () => true, allowRoot = () => false) => {
    const list = input.ownerDocument.createElement("datalist");
    list.id = "air-folder-list-" + ++nextList;
    input.after(list);
    input.setAttribute("list", list.id);
    const update = () => {
      paths ??= (vault.getAllFolders?.(false) ??
        vault.getAllLoadedFiles().filter(file => file.parent && "children" in file)).map(file => file.path);
      const query = input.value.trim().toLowerCase();
      const options = input.ownerDocument.createDocumentFragment();
      if (allowRoot() && (!query || query === "/")) options.createEl("option", {value: "/", attr: {label: ui("整个笔记库", "Entire vault")}});
      for (const path of paths) {
        if (path.toLowerCase().includes(query) && include(path)) options.createEl("option", {value: path});
        if (options.childElementCount === 32) break;
      }
      list.replaceChildren(options);
    };
    input.addEventListener("focus", update);
    input.addEventListener("input", update);
  };
}
