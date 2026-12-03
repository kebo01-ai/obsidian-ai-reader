import type { App } from "obsidian";

import type { CalloutStyle } from "./callout-styles";

export interface EditorPreferences { calloutStyles?: CalloutStyle[]; twitterEmoji: boolean; cardMenu: boolean; cardAutoPaste: boolean; }

export async function importEditorPreferences(app: App): Promise<EditorPreferences> {
  async function read(id: string) {
    const path = app.vault.configDir + "/plugins/" + id + "/data.json";
    if (!await app.vault.adapter.exists(path)) return {};
    return JSON.parse(await app.vault.adapter.read(path)) ?? {};
  }
  const [emoji, cards] = await Promise.all([read("obsidian-emoji-toolbar"), read("auto-card-link")]);
  return {twitterEmoji: emoji.twitterEmojiActive === true, cardMenu: cards.showInMenuItem !== false,
    cardAutoPaste: cards.enhanceDefaultPaste === true};
}
