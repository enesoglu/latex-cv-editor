import { t, type Text, type TextKey } from './i18n.ts';
import { en } from './locales/en.ts';

type ServerKey = Extract<TextKey, `server.${string}`>;

/** The English server texts as patterns: `<name>` in a text captures its value. */
const serverTexts = (Object.keys(en) as TextKey[])
  .filter((key): key is ServerKey => key.startsWith('server.'))
  .map((key) => ({
    key,
    pattern: new RegExp(`^${en[key].replace(/[()]/g, '\\$&').replace(/<(\w+)>/g, '(?<$1>.+)')}$`),
  }));

/** The server answers in English. An answer that is not in the dictionaries stays as it is. */
export function serverText(message: string): Text {
  for (const { key, pattern } of serverTexts) {
    const match = pattern.exec(message);
    if (match) return () => t(key as 'server.rate', match.groups as { seconds: string });
  }
  return message;
}

const hints: Array<[RegExp, Extract<TextKey, `hint.${string}`>]> = [
  [/Missing \\begin\{document\}/, 'hint.document'],
  [/^Undefined control sequence/, 'hint.command'],
  // LaTeX's own .aux file is only missing because of an earlier error.
  [/(?:File|find file) `(?![^']*\.aux')[^']*' ?(?:not found|\.)/, 'hint.file'],
  [/alignment tab|macro parameter character #/, 'hint.symbol'],
  [/^Missing \} inserted|^File ended while scanning|^Paragraph ended before|\\begin\{.*ended by/, 'hint.closing'],
];

/** A short explanation of the most common LaTeX errors, or an empty text. */
export function latexHint(message: string, log = ''): string {
  if (/^Emergency stop/.test(message) && log.includes('no legal \\end found')) return t('hint.closing');
  const key = hints.find(([pattern]) => pattern.test(message))?.[1];
  return key ? t(key) : '';
}

export function countErrors(count: number): string {
  return count === 1 ? t('errors.one') : t('errors.many', { count });
}

export function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
