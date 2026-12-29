import type { LatexEngine } from './storage';

/** The first % on a line that is not escaped starts a comment. */
const COMMENT = /(?<!\\)((?:\\\\)*)%.*/g;
/** An \if... \fi pair with no other \if... in it. */
const INNER_CONDITIONAL = /\\if[a-zA-Z@]*(?:(?!\\if|\\fi(?![a-zA-Z@]))[\s\S])*\\fi(?![a-zA-Z@])/g;

/** The engine an imported main file needs: fontspec and polyglossia do not run on pdflatex. */
export function detectEngine(tex: string): LatexEngine {
  if (/^\s*%\s*!TEX\s+program\s*=\s*xelatex\b/im.test(tex)) return 'xelatex';
  let code = tex.replace(COMMENT, '$1');
  // From the inside out, because an \if... without \fi (\newif\ifdraft) is not a conditional.
  for (let before = ''; before !== code; ) {
    before = code;
    code = code.replace(INNER_CONDITIONAL, '');
  }
  return /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{[^}]*\b(?:fontspec|polyglossia)\b/.test(code)
    ? 'xelatex'
    : 'pdflatex';
}

/** Whether the main file loads cvstyle, the style of the bundled templates, which prints a % before a digit. */
export function printsPercent(mainTex: string): boolean {
  return /\\usepackage\s*(?:\[[^\]]*\]\s*)?\{[^}]*\bcvstyle\b/.test(mainTex.replace(COMMENT, '$1'));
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
