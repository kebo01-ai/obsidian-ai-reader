import { Notice, TFile, type WorkspaceLeaf } from "obsidian";
import type MakeMDPlugin from "../main";

export function registerHomepage(plugin: MakeMDPlugin) {
  let opening: Promise<void> | undefined;
  const open = () => opening ??= openHomepage(plugin)
    .catch(() => { new Notice("打开首页失败，请检查首页路径。"); })
    .finally(() => { opening = undefined; });

  plugin.addRibbonIcon("house", "回到首页", open);
  plugin.addCommand({ id: "open-homepage", name: "回到首页", callback: open });
}

export async function openHomepage(plugin: MakeMDPlugin) {
  const { vault, workspace } = plugin.app;
  const override = plugin.superstate.settings.homepagePath?.trim();
  const startup = vault.getConfig?.("openBehavior");
  const nativePath = typeof startup === "string" && startup.startsWith("file:") ? startup.slice(5) : "";
  const path = override || nativePath || "Home.md";
  const target = vault.getAbstractFileByPath(path) ?? vault.getAbstractFileByPath(path + ".md");
  const space = !!override && (plugin.superstate.spacesIndex.has(path) ||
    /^(?:spaces|mk-core|obsidian|https?):\/\//i.test(path));
  if (!target && !space) {
    new Notice(`找不到首页「${path}」。可在目标笔记中运行「将当前文件或空间设为首页」。`);
    return;
  }

  let existing: WorkspaceLeaf | undefined;
  workspace.iterateAllLeaves(leaf => {
    if (existing) return;
    const root = leaf.getRoot();
    if (root === workspace.leftSplit || root === workspace.rightSplit) return;
    const state = leaf.getViewState().state;
    if (target instanceof TFile ? state?.file === target.path : state?.path === path) existing = leaf;
  });
  const leaf = existing ?? workspace.getLeaf("tab");
  if (!existing) {
    if (target instanceof TFile) await leaf.openFile(target);
    else await plugin.openPath(leaf, path);
  }
  await workspace.revealLeaf(leaf);
  workspace.setActiveLeaf(leaf, { focus: true });
}
