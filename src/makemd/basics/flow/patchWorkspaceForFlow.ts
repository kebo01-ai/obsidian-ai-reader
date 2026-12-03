import { around } from "monkey-around";
import { EphemeralState, PaneType, ViewState, WorkspaceLeaf } from "obsidian";

import { FlowEditor } from "shared/FlowEditor";
import MakeBasicsPlugin from "../basics";


export const patchWorkspaceForFlow = (plugin: MakeBasicsPlugin) => {
  const uninstaller = around(plugin.app.workspace, {
    getLeaf(old) {
      //Patch get leaf to always return root leaf if leaf is a flow block
      return function (newLeaf?: PaneType | boolean) {

        let leaf: WorkspaceLeaf = old.call(this, newLeaf);


        if (leaf.isFlowBlock) {
          const currentLeafId = leaf.id;
          let foundLeaf = false;
          plugin.app.workspace.iterateLeaves((_leaf) => {
            if (_leaf.flowEditors && !foundLeaf) {
              _leaf.flowEditors.forEach((f) => {
                f.leaves().forEach((l: any) => {
                  if (l.id == currentLeafId) {
                    foundLeaf = true;
                    leaf = _leaf;
                    return;
                  }
                });

              });
            }
            return;
          }, plugin.app.workspace["rootSplit"]!);
        }

        return leaf;
      };
    },

    
    setActiveLeaf(old) {
      return function setActiveLeaf(leaf, params) {
        if (leaf.view.getViewType() == 'markdown') {
          this.activeEditor = leaf.view;
          if (leaf.view.file) {
            
          }
        }
        return old.call(this, leaf, params);
      };
    },

    getDropLocation(old) {
      return function getDropLocation(event: MouseEvent) {
        for (const popover of FlowEditor.activePopovers(plugin.app)) {
          const dropLoc = this.recursiveGetTarget(event, popover.rootSplit);
          if (dropLoc) {
            return dropLoc;
          }
        }
        return old.call(this, event);
      };
    },
  });
  plugin.plugin.register(uninstaller);
};
export const patchWorkspaceLeafForFlow = (plugin: MakeBasicsPlugin) => {
  plugin.plugin.register(
    around(WorkspaceLeaf.prototype, {
      setViewState(old) {
        return async function (viewState: ViewState, eState?: unknown) {
          const result = await old.call(this, viewState, eState);
          if (!this.flowEditors?.length) return result;
          try {
            if (this.flowEditors) {
              for (const he of this.flowEditors) {
                he.hide();
              }
            }
            this.flowEditors = [];
          } catch { }
          return result;
        };
      },
      setEphemeralState(old) {
        return function (state: EphemeralState) {
          old.call(this, state);
          if (this.isFlowBlock && state.focus && this.view?.getViewType() === "empty") {
            // Force empty (no-file) view to have focus so dialogs don't reset active pane
            this.view.contentEl.tabIndex = -1;
            this.view.contentEl.focus();
          }
        };
      },
    })
  );
};
