import type { LatexEngine, ProjectRecord } from './storage';

/** The first % on a line that is not escaped starts a comment. */
const COMMENT = /(?<!\\)((?:\\\\)*)%.*/g;
/**
 * An \if... \fi pair with no other \if that opens a conditional in it.
 * \ifthenelse is a command, not a conditional: it never opens one, and inside
 * one it is ordinary content, so it cannot eat the closing \fi.
 */
const INNER_CONDITIONAL = /\\if(?!thenelse(?![a-zA-Z@]))[a-zA-Z@]*(?:(?!\\if(?!thenelse(?![a-zA-Z@]))|\\fi(?![a-zA-Z@]))[\s\S])*\\fi(?![a-zA-Z@])/g;

/**
 * The engine an imported main file needs: fontspec and polyglossia are packages
 * for the Unicode engines, and \babelfont asks for a font by name. Only the
 * text before \begin{document} counts (all of it when the file has none): the
 * body can merely print such names, in \verb or after a line break.
 */
export function detectEngine(tex: string): LatexEngine {
  if (/^\s*%\s*!TEX\s+program\s*=\s*xelatex\b/im.test(tex)) return 'xelatex';
  // Comments go first: a commented \begin{document} must not end the preamble.
  let code = tex.replace(COMMENT, '$1');
  const cut = code.search(/\\begin\s*\{document\}/);
  if (cut >= 0) code = code.slice(0, cut);
  // From the inside out, because an \if... without \fi (\newif\ifdraft) is not a conditional.
  for (let before = ''; before !== code; ) {
    before = code;
    code = code.replace(INNER_CONDITIONAL, '');
  }
  return /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{[^}]*\b(?:fontspec|polyglossia)\b/.test(code)
    // A backslash before \babelfont would make it printed text, not a command.
    || /(?<!\\)((?:\\\\)*)\\babelfont(?![a-zA-Z@])/.test(code)
    ? 'xelatex'
    : 'pdflatex';
}

/** The text of a project's main file; '' when it has no text yet. */
function mainText(project: ProjectRecord): string {
  return project.files.find((f) => f.path === project.mainFile)?.text ?? '';
}

/**
 * `next` with the engine set to what its main file needs, when that need
 * changed against `before`, the project as it was; the same `next` otherwise,
 * so an engine picked by hand stays until the code's own need changes. A
 * brand-new project (no `before`) keeps the engine it was created with.
 */
export function withFollowedEngine(before: ProjectRecord | undefined, next: ProjectRecord): ProjectRecord {
  if (!before) return next;
  const oldText = mainText(before);
  const newText = mainText(next);
  // Only a changed main file can change what the code needs.
  if (oldText === newText) return next;
  const needed = detectEngine(newText);
  return needed === detectEngine(oldText) || needed === next.engine ? next : { ...next, engine: needed };
}

/**
 * Lines of the document body where text is cut off by a % before a digit, as in
 * "grew by %40". A file without \begin{document} is an included one: all body.
 */
export function findPercentCuts(tex: string): number[] {
  const lines = tex.split(/\r?\n/);
  const code = lines.map((line) => line.replace(COMMENT, '$1'));
  const start = code.findIndex((line) => line.includes('\\begin{document}'));
  const end = code.findIndex((line) => line.includes('\\end{document}'));
  const cuts: number[] = [];
  for (let i = start + 1; i < (end < 0 ? lines.length : end); i++) {
    // A % in a link address, such as my%20cv, is printed as it is.
    const text = lines[i].replace(/\\(?:url|href)\s*\{[^{}]*\}/g, '');
    const comment = /(?<!\\)(?:\\\\)*%(.*)/.exec(text)?.[1] ?? '';
    if (/^\d/.test(comment) && !/^\s*%/.test(text)) cuts.push(i + 1);
  }
  return cuts;
}
