import { en } from './locales/en.ts';
import { tr } from './locales/tr.ts';

export type Language = 'en' | 'tr';
export type TextKey = keyof typeof en;
/** A text that follows a language switch when it is a function. */
export type Text = string | (() => string);

type Names<S extends string> = S extends `${string}<${infer Name}>${infer Rest}` ? Name | Names<Rest> : never;
type Values<K extends TextKey> = [Names<(typeof en)[K]>] extends [never]
  ? []
  : [values: Record<Names<(typeof en)[K]>, string | number>];

const dictionaries: Record<Language, Record<TextKey, string>> = { en, tr };

// public/language.js has set it before the page renders.
let language: Language = globalThis.document?.documentElement.lang === 'tr' ? 'tr' : 'en';

export function getLanguage(): Language {
  return language;
}

export function setLanguage(next: Language): void {
  language = next;
}

/** The text for `key`, with each `<name>` in it replaced by `values.name`. */
export function t<K extends TextKey>(key: K, ...[values]: Values<K>): string {
  const filled = values as Record<string, string | number> | undefined;
  return dictionaries[language][key].replace(/<(\w+)>/g, (_, name: string) => String(filled?.[name]));
}

export function say(text: Text): string {
  return typeof text === 'function' ? text() : text;
}

/** A number with a fixed count of decimals and the decimal sign of the language. */
export function decimal(value: number, digits: number): string {
  const text = value.toFixed(digits);
  return language === 'tr' ? text.replace('.', ',') : text;
}

/** Name and description of a bundled template; undefined for one without texts here. */
export function templateText(id: string, part: 'name' | 'about'): string | undefined {
  const key = `template.${id}.${part}`;
  return key in en ? t(key as 'template.minimal-ats.name') : undefined;
}
