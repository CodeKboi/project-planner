import { getLanguage } from "obsidian";
import { type Messages, setLanguage } from "../lib/i18n";

/**
 * Translations by Obsidian's language code. To add one, run `npm run messages`, translate the values
 * of the file it writes, save it here as for example `nl.json`, and add it to this list.
 */
const LANGUAGES: Record<string, Messages> = {};

const language = getLanguage();
// A test build marks every text that can be translated, so that the others stand out.
const mark = process.env.MARK_TEXTS ? (text: string) => `⟦${text}⟧` : null;
setLanguage(language, LANGUAGES[language] ?? LANGUAGES[language.split("-")[0] ?? ""] ?? {}, mark);
