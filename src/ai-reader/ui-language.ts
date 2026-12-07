import { getLanguage, moment } from "obsidian";

/** The app language is independent of the language used for generated answers. */
export function chineseUI() {
  // getLanguage was added in Obsidian 1.8.7. Older releases expose Moment's locale.
  const locale = getLanguage?.() || moment?.locale?.() || "en";
  return /^zh(?:[-_]|$)/i.test(locale);
}

export function ui(zh: string, en: string) {
  return chineseUI() ? zh : en;
}
