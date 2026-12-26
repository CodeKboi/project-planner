/**
 * Texts for the user. The English text is the key, so the code stays readable and a text
 * without a translation shows in English.
 *
 * Write the English text as a plain string in the call itself: `npm run messages` collects them from the source.
 */

/** A translation. Texts with a count have one for each plural form of the language. */
export type Messages = Record<string, string | Partial<Record<Intl.LDMLPluralRule, string>>>;
type Values = Record<string, string | number>;

let messages: Messages = {};
let rules = new Intl.PluralRules("en");
let decorate: ((text: string) => string) | null = null;

/** To be called before anything else is loaded, as constants hold translated texts too. */
export function setLanguage(language: string, translated: Messages, wrap: ((text: string) => string) | null = null): void {
  messages = translated;
  rules = new Intl.PluralRules(Object.keys(translated).length ? language : "en");
  decorate = wrap;
}

function fill(text: string, values: Values): string {
  const filled = text.replace(/\{(\w+)\}/g, (all, name: string) => (name in values ? String(values[name]) : all));
  return decorate ? decorate(filled) : filled;
}

/** The text in the user's language. `{name}` stands for a value. */
export function t(text: string, values: Values = {}): string {
  const translated = messages[text];
  return fill(typeof translated === "string" ? translated : text, values);
}

/** A text that depends on a count, which is `{n}` in it. The plural is the key. */
export function plural(count: number, one: string, other: string, values: Values = {}): string {
  const translated = messages[other];
  const english = count === 1 ? one : other;
  const text = typeof translated === "object" ? (translated[rules.select(count)] ?? translated.other ?? english) : english;
  return fill(text, { n: count, ...values });
}
