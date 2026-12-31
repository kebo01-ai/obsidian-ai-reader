import { isDeepStrictEqual } from "util";
import { readLocalReaderSettings, readerSettingsTarget, writeLocalReaderSettings } from "./ai-reader/local-reader-settings";

import { SPACE_VIEW_TYPE, SpaceViewContainer } from "adapters/obsidian/SpaceViewContainer";
import { DEFAULT_SETTINGS } from "core/schemas/settings";
import {
  App, FileSystemAdapter, MarkdownView, Notice,
  Platform,
  Plugin,
  TAbstractFile,
  TFile,
  TFolder,
  WorkspaceLeaf,
  WorkspaceSplit,
  addIcon,
  normalizePath
} from "obsidian";
import {
  MakeMDPluginSettingsTab
} from "adapters/obsidian/settings";
import {
  FILE_TREE_VIEW_TYPE,
  FileTreeView
} from "adapters/obsidian/ui/navigator/NavigatorView";

import {
  EMBED_SPACE_VIEW_TYPE,
  EmbedSpaceView
} from "adapters/obsidian/ui/editors/EmbedSpaceView";
import {
  HTMLFileViewer,
  HTML_FILE_VIEWER_TYPE
} from "adapters/obsidian/ui/editors/HTMLFileViewer";
import {
  MKitFileViewer,
  MKIT_FILE_VIEWER_TYPE
} from "adapters/obsidian/ui/editors/MKitFileViewer";
import {
  MDBFileViewer,
  MDB_FILE_VIEWER_TYPE
} from "adapters/obsidian/ui/editors/MDBFileViewer";
import { FileLinkView, LINK_VIEW_TYPE } from "adapters/obsidian/ui/editors/markdownView/FileView";
import { ContextExplorerLeafView, FILE_CONTEXT_VIEW_TYPE } from "adapters/obsidian/ui/explorer/ContextExplorerLeafView";


import { chineseUI } from "./ai-reader/ui-language";
import { workspaceSettingsZh } from "./makemd/shared/settings-zh";
import i18n, { i18nLoader } from "shared/i18n";

import {
  defaultConfigFile,
  fileExtensionForFile,
  fileNameForFile,
  getAbstractFileAtPath,
  openTFile,
  openTFolder,
  openTagContext,
  openURL
} from "adapters/obsidian/utils/file";
import { replaceInlineContext } from "adapters/obsidian/utils/markdownPost";
import { convertPathToSpace } from "core/superstate/utils/path";
import { FilesystemMiddleware, FilesystemSpaceAdapter, SpaceManager, UIManager } from "makemd-core";

import { mkLogo } from "adapters/obsidian/ui/icons";
import { patchFilesPlugin, patchWorkspace } from "adapters/obsidian/utils/patches";
import { safelyParseJSON } from "shared/utils/json";
import { modifyFlowDom } from "adapters/obsidian/inlineContextLoader";

import { MDBFileTypeAdapter } from "adapters/mdb/mdbAdapter";
import { ObsidianAssetManager } from "adapters/obsidian/assets/ObsidianAssetManager";
import { ObsidianFileSystem } from "adapters/obsidian/filesystem/filesystem";

import { ObsidianCanvasFiletypeAdapter } from "adapters/obsidian/filetypes/canvasAdapter";
import { ObsidianMarkdownFiletypeAdapter } from "adapters/obsidian/filetypes/markdownAdapter";
import { ObsidianUI } from "adapters/obsidian/ui/ui";

import { modifyTabSticker } from "adapters/obsidian/utils/modifyTabSticker";


import { IconFileTypeAdapter } from "adapters/icons/iconsAdapter";
import { MobileCachePersister } from "adapters/mdb/localCache/localCacheMobile";
import { ObsidianCommands } from "adapters/obsidian/commands/obsidianCommands";
import { CLIManager } from "core/middleware/commands";
import { openBlinkModal } from "core/react/components/Blink/Blink";
import { LocalCachePersister } from "shared/types/persister";

import { ImageFileTypeAdapter } from "adapters/image/imageAdapter";
import { LocalStorageCache } from "adapters/mdb/localCache/localCache";

import { openPathFixer } from "adapters/obsidian/fileSystemPathFixer";
import { JSONFiletypeAdapter } from "adapters/obsidian/filetypes/jsonAdapter";
import { SPACE_FRAGMENT_VIEW_TYPE, SpaceFragmentView } from "adapters/obsidian/ui/editors/SpaceFragmentViewComponent";
import { EVER_VIEW_TYPE, EverLeafView } from "adapters/obsidian/ui/navigator/EverLeafView";
import MakeBasicsPlugin from "basics/basics";
import { attachCommands } from "commands";
import { WebSpaceAdapter } from "core/spaceManager/webAdapter/webAdapter";
import { Superstate } from "core/superstate/superstate";
import { defaultSpace, newPathInSpace } from "core/superstate/utils/spaces";
import { isTouchScreen } from "core/utils/ui/screen";
import "css/DefaultVibe.css";
import "css/Editor/Actions/Actions.css";
import "css/Editor/Context/ContextList.css";
import "css/Editor/Context/FilterBar.css";
import "css/Editor/Flow/FlowEditor.css";
import "css/Editor/Flow/FlowState.css";
import "css/Editor/Flow/Properties.css";
import "css/Editor/Frames/Insert.css";
import "css/Editor/Frames/Node.css";
import "css/Editor/Frames/Overlay.css";
import "css/Editor/Frames/Page.css";
import "css/Editor/Frames/Slides.css";
import "css/Editor/Properties/DatePicker.css";
import "css/Editor/MKitViewer.css";
import "css/Menus/ColorPicker.css";
import "css/Menus/InlineMenu.css";
import "css/Menus/MainMenu.css";
import "css/Menus/MakeMenu.css";
import "css/Menus/Menu.css";
import "css/Menus/StickerMenu.css";
import "css/Modal/Modal.css";
import "css/Obsidian/Mods.css";
import "css/Panels/Blink.css";
import "css/Panels/ContextBuilder.css";
import "css/Panels/FileContext.css";
import "css/Panels/Navigator/EverView.css";
import "css/Panels/Navigator/FileTree.css";
import "css/Panels/Navigator/Focuses.css";
import "css/Panels/Navigator/Navigator.css";
import "css/Panels/SpaceEditor.css";
import "css/SpaceViewer/Calendar.css";
import "css/SpaceViewer/Frame.css";
import "css/SpaceViewer/Layout.css";
import "css/SpaceViewer/Nodes.css";
import "css/SpaceViewer/SpaceView.css";
import "css/SpaceViewer/TableView.css";
import "css/SpaceViewer/Text.css";
import "css/System/GlobalTemplateEditor.css";
import "css/System/Settings.css";
import "css/UI/Buttons.css";
import { IMakeMDPlugin } from "shared/types/makemd";
import { ISuperstate } from "shared/types/superstate";
import { windowFromDocument } from "shared/utils/dom";
import { removeTrailingSlashFromFolder } from "shared/utils/paths";
import { getParentPathFromString } from "utils/path";
import { EditorPreferences, importEditorPreferences } from "./ai-reader/editor-preferences";
import AIReaderPlugin from "./ai-reader/plugin";
import { loadEditingToolbar } from "./ai-reader/editing-toolbar";
import { homeLivePreview } from "./ai-reader/home-live-preview";
import { WorkbenchSettings } from "./ai-reader/workbench-settings";
import { AIReaderSettingTab } from "./settings";
import { registerWorkbenchPalette } from "./ai-reader/palette";
import "./ai-reader/palette.css";
import { registerWorkbenchTools } from "./ai-reader/workbench-tools";
import { VaultMcp } from "./ai-reader/mcp/service";
import { McpSettings } from "./ai-reader/mcp/settings";
import { registerHomeDashboard } from "./ai-reader/home-dashboard";
import "./ai-reader/home-dashboard.css";
import "./ai-reader/home-widget-editor.css";
import "./ai-reader/home-pulse.css";
import "./ai-reader/home-library.css";
import { openHomepage, registerHomepage } from "./ai-reader/homepage";
import type { AIReaderSettings } from "./types";
import "./ai-reader/styles.css";
import "./ai-reader/latex/studio.css";
import { LatexLockManager } from "./ai-reader/latex/locks";
import { LatexProjectManager } from "./ai-reader/latex/projects";
import { LATEX_STUDIO_VIEW_TYPE, LatexStudioView } from "./ai-reader/latex/studio-view";
import { NewLatexProjectModal } from "./ai-reader/latex/modals";
import { DEFAULT_LATEX_SETTINGS, type LatexSettings } from "./ai-reader/latex/types";

const makeMDVersion = 0.999;

export default class MakeMDPlugin extends Plugin implements IMakeMDPlugin {
  app: App;
  files: FilesystemMiddleware;
  obsidianAdapter: ObsidianFileSystem
  mdbFileAdapter: MDBFileTypeAdapter;
  markdownAdapter: ObsidianMarkdownFiletypeAdapter;

  activeEditorView?: MarkdownView;

  superstate: Superstate;
  ui: ObsidianUI;
  aiReader?: AIReaderPlugin;
  vaultMcp: VaultMcp;
  latexManager?: LatexProjectManager;
  private latexSettings: LatexSettings = { ...DEFAULT_LATEX_SETTINGS };
  getLatexSettings(): LatexSettings { return { ...this.latexSettings }; }
  async saveLatexSettings(next: LatexSettings) {
    this.latexSettings = { ...DEFAULT_LATEX_SETTINGS, ...next };
    await this.writeSettings({ latexSettings: this.latexSettings });
  }
  openMcpSettings() { new McpSettings(this.app, this.vaultMcp).open(); }
  openLatexSettings() { this.workbenchSettings.openPage("leafrs"); }
  async openLatexStudio(projectId?: string, filePath?: string) {
    if (!this.latexManager) { new Notice("LeafRS 仅支持桌面本地 Vault。"); return; }
    const existing = this.app.workspace.getLeavesOfType(LATEX_STUDIO_VIEW_TYPE)[0];
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: LATEX_STUDIO_VIEW_TYPE, active: true });
    await this.app.workspace.revealLeaf(leaf);
    const view = leaf.view;
    if (projectId && view instanceof LatexStudioView) {
      await view.selectProject(projectId, filePath);
    }
  }
  private workbenchSettings: WorkbenchSettings;
  openReaderSettings() { this.workbenchSettings.openPage("reader"); }





  disposed = false;
  private everViewPatched = false;
  private settingsWrite: Promise<void> = Promise.resolve();

  get settingsPath() {
    const dir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    return normalizePath(`${dir}/data.json`);
  }

  async readWorkspaceSettings(importLegacy = false) {
    const {aiReader, editorTools, ...workspace} = (await this.loadData()) ?? {};
    if (importLegacy && !Object.keys(workspace).length) {
      const path = normalizePath(`${this.app.vault.configDir}/plugins/make-md/data.json`);
      try {
        if (await this.app.vault.adapter.exists(path)) {
          const legacy = JSON.parse(await this.app.vault.adapter.read(path));
          for (const key of [...Object.keys(DEFAULT_SETTINGS), "makerMode"]) {
            if (Object.prototype.hasOwnProperty.call(legacy, key)) workspace[key] = legacy[key];
          }
        }
      } catch (e) {
        console.warn("AI Reader: failed to import legacy make-md settings", e);
      }
    }
    return Object.assign({}, DEFAULT_SETTINGS, workspace);
  }

  quickOpen(superstate: ISuperstate, mode?: number, onSelect?: (link: string) => void, source?: string) {
    const win = windowFromDocument(this.app.workspace.getLeaf()?.containerEl.ownerDocument)
    openBlinkModal(superstate, mode, win, onSelect, source);
  }





loadSuperState() {
  this.app.workspace.onLayoutReady(() => {
    if (this.disposed) return;
    // Obsidian keeps its inert startup snapshot until layout-ready promises settle.
    // Indexing has its own ready events and can continue after the workspace opens.
    void this.initializeSuperState().catch(error => this.superstate.ui.error(error));
  });
}

private async initializeSuperState() {
    if (this.disposed) return;
    if (this.superstate.settings.cacheIndex) await this.superstate.persister.initialize();
    if (this.disposed) return;
    await this.superstate.initializeIndex();
    if (this.disposed) return;
    if (this.superstate.settings.spacesEnabled) {
      if (this.superstate.settings.navigatorEnabled) {
        await this.openFileTreeLeaf(this.superstate.settings.openSpacesOnLaunch);
        if (this.disposed) return;
      }
      await this.obsidianAdapter.loadCacheFromObsidianCache();
    } else {
      this.registerEvent(this.app.metadataCache.on("changed", this.metadataChange));
    }
    if (this.disposed) return;
    await this.superstate.initialize();
    if (this.disposed) return;
    if (this.superstate.settings.spacesEnabled && this.superstate.settings.homepagePath &&
        !this.app.vault.getConfig?.("openBehavior")) {
      await openHomepage(this).catch(error => this.superstate.ui.error(error));
    }
    if (this.disposed) return;
    this.registerEvent(this.app.vault.on("delete", this.onDelete));
    this.registerEvent(this.app.vault.on("rename", this.onRename));
}

loadViews () {
  this.registerView(EVER_VIEW_TYPE, (leaf) => {
    return new EverLeafView(leaf, this.superstate, this.ui);
  });
  this.registerView(FILE_TREE_VIEW_TYPE, (leaf) => {
    return new FileTreeView(leaf, this.superstate, this.ui);
  });
  this.registerView(SPACE_VIEW_TYPE, (leaf) => {
    return new SpaceViewContainer(leaf, this.superstate, this.ui, SPACE_VIEW_TYPE);
  });

  this.registerView(SPACE_FRAGMENT_VIEW_TYPE, (leaf) => {
    return new SpaceFragmentView(leaf, this);
  });
  this.registerView(EMBED_SPACE_VIEW_TYPE, (leaf) => {
    return new EmbedSpaceView(leaf, this);
  });
  if (this.latexManager) {
    const manager = this.latexManager;
    this.registerView(LATEX_STUDIO_VIEW_TYPE, (leaf) => {
      return new LatexStudioView(leaf, {
        latexManager: manager,
        vaultMcp: this.vaultMcp,
        getLatexSettings: () => this.getLatexSettings(),
        saveLatexSettings: next => this.saveLatexSettings(next),
        openMcpSettings: () => this.openMcpSettings(),
        openLatexSettings: () => this.openLatexSettings(),
        askAi: async (file, prompt, opts) => {
          const view = await this.aiReader?.activateView(file);
          if (prompt && view) void view.send(prompt, opts);
        },
      });
    });
  }
  if (this.superstate.settings.contextEnabled) {

    this.registerView(LINK_VIEW_TYPE, (leaf) => {
      return new FileLinkView(leaf, this.app, LINK_VIEW_TYPE, this.superstate);
    });


    this.registerView(FILE_CONTEXT_VIEW_TYPE, (leaf) => {
      return new ContextExplorerLeafView(leaf, this.superstate, this.ui);
    });

    this.registerView(MDB_FILE_VIEWER_TYPE, (leaf) => {
      return new MDBFileViewer(leaf, this);
    });
    this.registerView(HTML_FILE_VIEWER_TYPE, (leaf) => {
      return new HTMLFileViewer(leaf, this);
    });
    this.registerView(MKIT_FILE_VIEWER_TYPE, (leaf) => {
      return new MKitFileViewer(leaf, this);
    });
  }
}

  setBodyClass(name: string, enabled: boolean) {
    const classes = document.body.classList;
    const previous = classes.contains(name);
    classes.toggle(name, enabled);
    this.register(() => classes.toggle(name, previous));
  }

  async loadSpaces()  {
  const container = document.body.querySelector(".app-container");
    if (container && !container.hasAttribute("vaul-drawer-wrapper")) {
      container.setAttribute("vaul-drawer-wrapper", "");
      this.register(() => container.removeAttribute("vaul-drawer-wrapper"));
    }

    this.setBodyClass("mk-spaces-right", this.superstate.settings.spacesRightSplit);

    this.setBodyClass("mk-readable-line", this.app.vault.getConfig("readableLineLength"));
    this.superstate.settings.readableLineWidth = this.app.vault.getConfig("readableLineLength");
    if (this.superstate.settings.spacesEnabled) {
      this.setBodyClass("mk-hide-tabs", !this.superstate.settings.sidebarTabs);

    this.setBodyClass("mk-hide-ribbon", !this.superstate.settings.showRibbon);
    this.setBodyClass("mk-hide-vault-selector", !this.superstate.settings.vaultSelector);
    this.setBodyClass("mk-mobile-header", this.superstate.settings.mobileMakeHeader);
    // this.setBodyClass("mk-flow-state", this.superstate.settings.flowState);
    this.setBodyClass(
      "mk-folder-lines",
      this.superstate.settings.folderIndentationLines
    );
    if (this.app.vault.config.cssTheme == 'Minimal')
    {this.setBodyClass(
      "mk-minimal-fix", true
    );}


      this.setBodyClass(
        "mk-spaces-enabled",
        this.superstate.settings.spacesEnabled
      );

      if (!this.superstate.settings.spacesDisablePatch && this.superstate.settings.navigatorEnabled) patchFilesPlugin(this);


    }


    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => this.activeFileChange())

    );
    this.registerEvent(this.app.workspace.on('layout-change', () => {
      this.activeFileChange()
    }));
  }


  convertPathToSpace() {
    const activeLeaf = this.app.workspace.activeLeaf;
    if (activeLeaf?.view.getViewType() == "markdown") {
      const view = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (view instanceof MarkdownView && view.file instanceof TFile) {
        convertPathToSpace(this.superstate, view.file.path, true);
      }
    } else {
      this.superstate.ui.notify(i18n.notice.cantConvertNoteToSpace)
    }
  }
  toggleExperimental() {
    this.superstate.settings.experimental = !this.superstate.settings.experimental;
    this.saveSettings();
  }
  getActiveFile() {
    let filePath = null;
    let state = null;
    let leaf = this.app.workspace.getActiveViewOfType(MarkdownView)?.leaf;
    if (!leaf) {
      leaf = this.app.workspace.getActiveViewOfType(SpaceViewContainer)?.leaf;
    }

    const activeView = leaf?.view;
    //@ts-ignore
    if (!activeView || leaf.isFlowBlock) return null;
    if (activeView.getViewType() == SPACE_VIEW_TYPE ) {
      modifyTabSticker(this)
      state = activeView.getState();
      filePath =  activeView.getState().path as string

    } else if (activeView.getViewType() == "markdown") {
      if (!activeView.file) return null;
      filePath = activeView.file.path;
      state = activeView.getState();
      modifyFlowDom(this)
      modifyTabSticker(this)
  }
  if (!filePath || !state) return null;
    return {
      path: filePath,
      state: state
    };
  }

  fixFileWarnings () {
    openPathFixer(this);
  }

  activeFileChange() {

    const activeFile = this.getActiveFile();


    if (activeFile) {
      if (this.superstate.ui.activePath == activeFile?.path) {
        this.superstate.ui.setActiveState(activeFile.state)
        return;
    }
      this.superstate.ui.setActivePath(activeFile.path);
      this.superstate.ui.setActiveState(activeFile.state)
    }
  }

  releaseTheNotes() {
    openURL('https://www.make.md/static/latest.md', this.app, true)
  }
  getStarted() {
    openURL('https://www.make.md/static/GetStarted.md', this.app, true)
  }
  closeExtraFileTabs () {
    let filesFound = false;
          if (Platform.isMobile) {
            this.app.workspace.leftSplit?.children.forEach((g: any) => {
                if (g.view.getViewType() == 'file-explorer') {
                  if (!filesFound) {
                    filesFound = true;
                  } else {
                    this.app.workspace.leftSplit.removeChild(g);
                  }
                }
            })
            return;
          }
          this.app.workspace.leftSplit?.children.forEach((f: WorkspaceSplit) => {
            f?.children.forEach((g) => {
              if (g.view.getViewType() == 'file-explorer') {
                if (!filesFound) {
                  filesFound = true;
                } else {
                f.removeChild(g);
                }
              }
            })
          })
  }
  loadCommands() {
    registerHomepage(this);
    registerWorkbenchPalette(this);
    registerWorkbenchTools(this);
    registerHomeDashboard(this);
    this.registerEditorExtension(homeLivePreview);
    attachCommands(this)
  }
  loadContext() {

    if (this.superstate.settings.contextEnabled) {



      this.app.workspace.onLayoutReady(async () => {
        if (this.disposed) return;
        if (this.superstate.settings.enableDefaultSpaces
        ) {
          await this.files.createFolder(this.superstate.settings.spacesFolder);

        }
      });

      this.registerExtensions(["mdb"], MDB_FILE_VIEWER_TYPE);
      try {
      this.registerExtensions(["html", "htm"], HTML_FILE_VIEWER_TYPE);
      } catch (e) {
              }
      try {
      this.registerExtensions(["mkit"], MKIT_FILE_VIEWER_TYPE);
      } catch (e) {
              }
      this.app.workspace.onLayoutReady(async () => {

        if (this.disposed) return;
        if (this.superstate.settings.autoOpenFileContext) {
          await this.openFileContextLeaf(FILE_CONTEXT_VIEW_TYPE);
        }
        if (this.disposed) return;
        const timer = window.setTimeout(() => this.activeFileChange(), 2000);
        this.register(() => window.clearTimeout(timer));
      });

    }
    if (this.superstate.settings.inlineContext) {
      this.registerMarkdownPostProcessor((element, context) => {
        replaceInlineContext(this, element, context);
      });
      this.setBodyClass(
        "mk-inline-context-enabled",
        this.superstate.settings.inlineContext
      );
    }
  }

  openEverView () {
    const workspace = this.app.workspace;
    const existing = workspace.getLeavesOfType(EVER_VIEW_TYPE).find(leaf => leaf.getRoot() === workspace.rootSplit);
    if (existing) {
      void workspace.revealLeaf(existing);
    } else {
      const leaf = workspace.createLeafBySplit(workspace.getLeaf(), "vertical", true);
      void leaf.setViewState({ type: EVER_VIEW_TYPE });
      leaf.setPinned(true);
    }
    if (!this.everViewPatched) {
      patchWorkspace(this);
      this.everViewPatched = true;
    }
  }



public basics: MakeBasicsPlugin;


  private debouncedRefresh: () => void = () => null;


   openPath = async (
    leaf: WorkspaceLeaf,
    path: string,
    flow?: boolean
  ) => {
    const uri = this.superstate.spaceManager.uriByString(path);
    if (!uri) return;
    if (uri.scheme == 'https' || uri.scheme == 'http') {
      if (this.superstate.spacesIndex.has(path)) {
        const viewType = SPACE_VIEW_TYPE;
        this.app.workspace.setActiveLeaf(leaf, { focus: true });
        await leaf.setViewState({
          type: viewType,
          state: { path: path, flow },
        });
        return;
      } else if (this.superstate.pathsIndex.has(path)) {
        const viewType = LINK_VIEW_TYPE;
        this.app.workspace.setActiveLeaf(leaf, { focus: true });
        await leaf.setViewState({
          type: viewType,
          state: { path: path, flow },
        });
        return;
      }
      window.open(uri.fullPath, '_blank');
      return;
    }
    if (uri.scheme == 'obsidian') {
        await leaf.setViewState({
          type: uri.authority,
        });
      return;
    }

    if (uri.ref) {
      const cache = this.superstate.pathsIndex.get(uri.path);

      if (cache?.type == "space" || uri.scheme == 'spaces') {
        if (flow && uri.ref == 'main') {
        await leaf.setViewState({
          type: EMBED_SPACE_VIEW_TYPE,
          state: { path: uri.fullPath },
        });
      } else {
        await leaf.setViewState({
          type: SPACE_FRAGMENT_VIEW_TYPE,
          state: { path: uri.fullPath, flow },
        });
      }
      return;
    }
    }

    if (uri.scheme == 'spaces' || uri.scheme == 'mk-core') {
      openTagContext(leaf, uri.basePath, this.app)
      return;
    }
    return this.files.getFile(path).then(async f => {
      if (f)
      {
        if (f.isFolder) {
          await openTFolder(leaf, getAbstractFileAtPath(this.app, f.path) as TFolder, this, flow);
        } else if (f) {
          await openTFile(leaf, getAbstractFileAtPath(this.app, f.path) as TFile, this.app);
        } else {
          return;
        }
      } else {
        if (path.contains('/')) {
          const folder = removeTrailingSlashFromFolder(getParentPathFromString(path));
          const spaceFolder = this.superstate.spacesIndex.get(folder);
          if (spaceFolder) {
            newPathInSpace(
              this.superstate,
                  spaceFolder,
                  fileExtensionForFile(path),
                  fileNameForFile(path),
                );
              }
        } else {
          defaultSpace(this.superstate, this.superstate.pathsIndex.get(this.superstate.ui.activePath)).then(f => {
            if (f)
          newPathInSpace(
        this.superstate,
            f,
            fileExtensionForFile(path),
            fileNameForFile(path),
          )});
        }
    }})

  };

  async onload() {
    i18nLoader.setSettingsLanguage(chineseUI() ? workspaceSettingsZh : {});
    const start = Date.now();
    this.vaultMcp = new VaultMcp(this.app);
    const savedData = (await this.loadData()) ?? {};
    if (savedData.latexSettings && typeof savedData.latexSettings === "object") {
      this.latexSettings = { ...DEFAULT_LATEX_SETTINGS, ...savedData.latexSettings };
    }
    if (this.app.vault.adapter instanceof FileSystemAdapter) {
      this.latexManager = new LatexProjectManager(
        this.app.vault.adapter.getBasePath(),
        new LatexLockManager(),
        () => this.latexSettings.texBinPath,
        this.app.vault.configDir
      );
      this.vaultMcp.attachLatexManager(this.latexManager);
      try {
        this.registerExtensions(["tex", "bib", "sty", "cls"], LATEX_STUDIO_VIEW_TYPE);
      } catch { /* another plugin may own these extensions */ }
      this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
        if (file instanceof TFile && ["tex", "bib", "sty", "cls"].includes(file.extension.toLowerCase())) {
          menu.addItem(i => i.setTitle("在 LeafRS 中打开").setIcon("file-code-2").onClick(async () => {
            const match = await this.latexManager?.findProjectForFile(file.path);
            await this.openLatexStudio(match?.projectId, match?.relPath);
          }));
        } else if (file instanceof TFolder) {
          menu.addItem(i => i.setTitle("在此文件夹新建 LeafRS 项目").setIcon("file-code-2").onClick(() => {
            if (!this.latexManager) return;
            new NewLatexProjectModal(this.app, this.latexManager, proj => {
              void this.openLatexStudio(proj.id, proj.main_file);
            }).open();
          }));
        }
      }));
    }
    this.addRibbonIcon("file-code-2", "LeafRS", () => void this.openLatexStudio());
    this.addCommand({id:"open-latex-studio", name:"打开 LeafRS", callback:() => void this.openLatexStudio()});
    this.addCommand({id:"new-latex-project", name:"新建 / 导入 LeafRS 项目", callback:() => {
      if (!this.latexManager) { new Notice("LeafRS 仅支持桌面本地 Vault。"); return; }
      new NewLatexProjectModal(this.app, this.latexManager, proj => {
        void this.openLatexStudio(proj.id, proj.main_file);
      }).open();
    }});
    this.addCommand({id:"manage-mcp", name:"配置 MCP Server", callback:() => this.openMcpSettings()});
    const settings = await this.readWorkspaceSettings(true);
    if (this.disposed) return;
    this.mdbFileAdapter = new MDBFileTypeAdapter(this);

    this.files = FilesystemMiddleware.create();
    this.obsidianAdapter = new ObsidianFileSystem(this, this.files);
    this.files.initiateFileSystemAdapter(this.obsidianAdapter, true);
this.markdownAdapter = new ObsidianMarkdownFiletypeAdapter(this);
    this.files.initiateFiletypeAdapter(this.mdbFileAdapter);
    this.files.initiateFiletypeAdapter(this.markdownAdapter);

    this.files.initiateFiletypeAdapter(new ObsidianCanvasFiletypeAdapter(this));
    this.files.initiateFiletypeAdapter(new JSONFiletypeAdapter(this));
    this.files.initiateFiletypeAdapter(new ImageFileTypeAdapter(this));
    this.files.initiateFiletypeAdapter(new IconFileTypeAdapter(this));

    const filesystemCosmoform = new FilesystemSpaceAdapter(this.files, settings.spaceSubFolder)
    const webSpaceAdapter = new WebSpaceAdapter();
    this.ui = new ObsidianUI(this);
    const uiManager = UIManager.create(this.ui);
    const commandsManager = CLIManager.create(new ObsidianCommands(this));
    this.superstate =
      Superstate.create('0.9',
      () => {
          this.debouncedRefresh();
      },
      new SpaceManager(),
      uiManager,
      commandsManager
      )
    await this.loadSettings(settings);
    if (this.disposed) return;



    this.superstate.spaceManager.addSpaceAdapter(filesystemCosmoform, true);
    this.superstate.spaceManager.addSpaceAdapter(webSpaceAdapter);

    // Load language customizations from .space/lang.json
    try {
      const langPath = normalizePath(`${settings.spaceSubFolder}/lang.json`);
      const content = await (this.obsidianAdapter).readTextFromFile(langPath);
      if (content) {
        const langData = JSON.parse(content);
        i18nLoader.setOverridesFromFile(langData);
      }
    } catch (e) {
      // File doesn't exist yet, that's ok
    }

    if (this.disposed) return;
    addIcon("mk-logo", mkLogo);


  this.superstate.saveSettings = () => this.saveSettings();
  this.loadViews();

  let cachePersister : LocalCachePersister;
    if (Platform.isMobile) {
      cachePersister = new MobileCachePersister('.makemd/superstate.mdc', this.mdbFileAdapter, ['path', 'space', 'frame', 'context', 'icon'])
    } else {
      cachePersister = new LocalStorageCache('.makemd/superstate.mdc', this.mdbFileAdapter, ['path', 'space', 'frame', 'context', 'icon'])
    }
    this.superstate.persister = cachePersister;


    // Replace AssetManager with ObsidianAssetManager for direct filesystem access
    this.superstate.assets = new ObsidianAssetManager(
      this.superstate.spaceManager,
      this.superstate.ui,
      cachePersister,
      this
    );
    // Don't initialize here as it will be called during superstate.initialize()

    this.loadSuperState();

    await this.loadSpaces();
    if (this.disposed) return;
    this.loadContext();

    if (Object.keys(this.superstate.settings as Record<string, any>).some(f => f == "makerMode")){
      this.superstate.settings.basics = (this.superstate.settings as any).makerMode;
      delete (this.superstate.settings as any).makerMode;
      this.saveSettings();
    }

    if (this.superstate.settings.basics) {
    this.basics = new MakeBasicsPlugin(this);
    this.basics.loadBasics();
    }

    this.loadCommands();
    const reader = this.aiReader = new AIReaderPlugin(this);
    await reader.onload();
    if (this.disposed) return;
    (this.vaultMcp as any).attachReader?.(this.aiReader);
    this.workbenchSettings = new WorkbenchSettings(this.app, this, new AIReaderSettingTab(this.app, this.aiReader), new MakeMDPluginSettingsTab(this.app, this));
    this.addSettingTab(this.workbenchSettings);
    this.app.workspace.onLayoutReady(() => {
      if (this.disposed) return;
      void loadEditingToolbar(this, this.workbenchSettings, reader).catch(error => {
        console.error("AI Reader could not load the editing toolbar", error);
        if (!this.disposed) new Notice("编辑工具栏加载失败，请检查工具栏配置。");
      });
    });

    this.superstate.ui.notify(`Make.md - Plugin loaded in ${(Date.now()-start)/1000} seconds`, 'console');

    if (this.superstate.settings.systemName == 'Vault') {
    this.superstate.settings.systemName = this.app.vault.getName();
    this.saveSettings();
    }

  }




  //Spaces Listeners

  metadataChange = (file: TFile) => {

    this.markdownAdapter.metadataChange(file);
  };


  onDelete = async (file: TAbstractFile) => {

    this.activeFileChange();
  };

  onRename = async (file: TAbstractFile, oldPath: string) => {


    this.activeFileChange();
  };

  openFileTreeLeaf = async (showAfterAttach: boolean) => {
    const workspace = this.app.workspace;
    const right = this.superstate.settings.spacesRightSplit;
    const split = right ? workspace.rightSplit : workspace.leftSplit;
    let leaf = workspace.getLeavesOfType(FILE_TREE_VIEW_TYPE)[0];
    if (!leaf) {
      leaf = right ? workspace.getRightLeaf(false) : workspace.getLeftLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type: FILE_TREE_VIEW_TYPE });
    }
    if (this.disposed) return;
    if (showAfterAttach && !split.collapsed) await workspace.revealLeaf(leaf);
    if (isTouchScreen(this.superstate.ui)) split.collapse();
  };

  detachFileTreeLeafs = () => {
    const leafs = this.app.workspace.getLeavesOfType(FILE_TREE_VIEW_TYPE);
    for (const leaf of leafs) {
      if (leaf.view instanceof FileTreeView) (leaf.view as any).destroy();
      leaf.detach();
    }
  };

  detachFileContextLeafs = () => {
    const leafs = this.app.workspace.getLeavesOfType(FILE_CONTEXT_VIEW_TYPE);
    for (const leaf of leafs) {
      if (leaf.view instanceof ContextExplorerLeafView) (leaf.view as any).destroy();
      leaf.detach();
    }
  };

  openFileContextLeaf = async (view: string, reveal?: boolean) => {

    const leafs = this.app.workspace.getLeavesOfType(view);
    if (leafs.length == 0) {
      const leaf = this.app.workspace.getRightLeaf(false);
      await leaf.setViewState({ type: view });
      this.app.workspace.revealLeaf(leaf);
    } else {
      leafs.forEach((leaf) => this.app.workspace.revealLeaf(leaf));
    }
    if (isTouchScreen(this.superstate.ui) && !reveal) {
      this.app.workspace.rightSplit.collapse();
    }
  };

  refreshFileContextLeafs = () => {
    this.detachFileContextLeafs();
    this.openFileContextLeaf(FILE_CONTEXT_VIEW_TYPE);
  };



  async loadSettings(settings: typeof DEFAULT_SETTINGS) {
    this.superstate.settings = settings;
    if (this.superstate.settings.hiddenExtensions.length == 1 && this.superstate.settings.hiddenExtensions[0] == ".mdb") {
      this.superstate.settings.hiddenExtensions = DEFAULT_SETTINGS.hiddenExtensions;
    }
    const userConfig = safelyParseJSON(await defaultConfigFile(this));
    this.superstate.settings.newFileFolderPath = userConfig.newFileFolderPath;
    this.superstate.settings.newFileLocation = userConfig.newFileLocation;
    await this.saveSettings();
  }

  async loadEditorPreferences(): Promise<EditorPreferences> {
    const data = await this.loadData();
    if (data?.editorTools) return data.editorTools;
    try {
      const prefs = await importEditorPreferences(this.app);
      await this.saveEditorPreferences(prefs);
      return prefs;
    } catch (error) {
      console.warn("AI Reader could not import editor preferences", error);
      return {twitterEmoji: false, cardMenu: true, cardAutoPaste: false};
    }
  }

  saveEditorPreferences(prefs: EditorPreferences) {
    return this.writeSettings({ editorTools: {...prefs} });
  }

  private localReaderTarget() {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) return null;
    const dir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
    return readerSettingsTarget(adapter.getFullPath(normalizePath(dir + "/reader-settings.local.json")));
  }

  async loadAIReaderData(): Promise<Partial<AIReaderSettings>> {
    try {
      const local = await this.localReaderTarget();
      if (local) return await readLocalReaderSettings(local);
    } catch {
      new Notice("AI-Reader 无法读取本机模型配置，请检查配置文件链接。");
    }
    const data = (await this.loadData()) || {};
    if (data.aiReader && typeof data.aiReader === "object") return data.aiReader;
    const legacyPath = normalizePath(this.app.vault.configDir + "/plugins/obsidian-ai-reader/data.json");
    try {
      const legacy = JSON.parse(await this.app.vault.adapter.read(legacyPath));
      return legacy && typeof legacy === "object" ? legacy : {};
    } catch {
      return {};
    }
  }

  async saveAIReaderData(settings: AIReaderSettings): Promise<void> {
    const snapshot = {...settings};
    await this.enqueueSettingsWrite(async () => {
      const local = await this.localReaderTarget();
      if (local) await writeLocalReaderSettings(local, snapshot);
      else await this.mergeSettings({aiReader: snapshot});
    });
  }

  private writeSettings(update: Record<string, unknown>) {
    return this.enqueueSettingsWrite(() => this.mergeSettings(update));
  }

  private async mergeSettings(update: Record<string, unknown>) {
    const data = (await this.loadData()) ?? {};
    if (Object.entries(update).every(([key, value]) => isDeepStrictEqual(data[key], value))) return;
    await this.saveData({ ...data, ...update });
    this.obsidianAdapter.pathLastUpdated.set(this.settingsPath, Date.now());
  }

  private enqueueSettingsWrite(operation: () => Promise<void>) {
    const write = this.settingsWrite.then(operation);
    this.settingsWrite = write.catch(() => {});
    return write;
  }

  async saveSettings(refresh = true) {
    await this.writeSettings({ ...this.superstate.settings });
    if (refresh)
    this.superstate.dispatchEvent("settingsChanged", null)

  }

  onunload() {
    this.disposed = true;
    this.vaultMcp?.close();
    this.superstate?.dispose();
    this.aiReader?.onunload();
    this.obsidianAdapter?.persister.unload();
    this.superstate?.persister?.unload();

    this.detachFileTreeLeafs();
  }
}
