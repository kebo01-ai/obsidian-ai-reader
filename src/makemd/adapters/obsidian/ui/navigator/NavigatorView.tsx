import { ItemView, TAbstractFile, TFolder, WorkspaceLeaf } from "obsidian";
import React from "react";
import { FILE_TREE_VIEW_TYPE } from "./viewTypes";
export { FILE_TREE_VIEW_TYPE };
export const VIEW_DISPLAY_TEXT = "Navigator";
export const ICON = "layout-grid";

import { SPACE_VIEW_TYPE } from "adapters/obsidian/SpaceViewContainer";

import { getLeaf } from "adapters/obsidian/utils/file";
import { SpaceManagerProvider } from "core/react/context/SpaceManagerContext";
import { eventTypes } from "core/types/types";
import { Navigator, Superstate } from "makemd-core";
import { Root } from "react-dom/client";
import { ObsidianUI } from "../ui";

export class FileTreeView extends ItemView {
  ui: ObsidianUI;
  root: Root;
  superstate: Superstate;
  currentFolderPath: string;
  navigation = false;

  constructor(leaf: WorkspaceLeaf, superstate: Superstate, ui: ObsidianUI) {
    super(leaf);
    this.superstate = superstate;
    this.ui = ui;
  }

  revealInFolder(file: TAbstractFile) {
    if (file instanceof TFolder) {
      const leaf = getLeaf(this.leaf.view.app, false);
      leaf.setViewState({
        type: SPACE_VIEW_TYPE,
        state: { path: file.path },
      });
      this.leaf.view.app.workspace.requestSaveLayout();
    } else {
      const evt = new CustomEvent(eventTypes.revealPath, {
        detail: { path: file.path },
      });
      window.dispatchEvent(evt);
    }
  }
  getViewType(): string {
    return FILE_TREE_VIEW_TYPE;
  }

  getDisplayText(): string {
    return VIEW_DISPLAY_TEXT;
  }

  getIcon(): string {
    return ICON;
  }

  async onClose() {
    this.destroy();
  }

  destroy() {
    this.ui.manager.eventsDispatch.removeListener("windowReady", this.onWindowReady);
    this.root?.unmount();
    this.root = undefined;
  }

  async onOpen(): Promise<void> {
    this.destroy();
    this.constructFileTree();
  }

  private onWindowReady = () => this.constructFileTree();

  constructFileTree() {
    this.destroy();
    this.root = this.ui.createRoot(this.contentEl);
    if (this.root) {
      this.root.render(
        <SpaceManagerProvider superstate={this.superstate}>
          <Navigator superstate={this.superstate} />
        </SpaceManagerProvider>
      );
    } else {
      this.ui.manager.eventsDispatch.addOnceListener("windowReady", this.onWindowReady);
    }
  }
}
