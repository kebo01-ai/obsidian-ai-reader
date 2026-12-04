import { Plugin } from "obsidian";

/** The toolbar owns its Obsidian registrations. The host supplies its settings store. */
export default class EditingToolbar extends Plugin {
  readerModel?: import("./src/ai/reader-model").ReaderModel;
  settings: { customCommands: { id: string }[] };
  load(): Promise<void>;
}
