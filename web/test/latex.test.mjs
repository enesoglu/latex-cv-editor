import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { detectEngine, findPercentCuts, rewriteBidi, withFollowedEngine } from '../src/latex.ts';

const template = (id) => readFileSync(new URL(`../../templates/${id}/main.tex`, import.meta.url), 'utf8');

const PLAIN = '\\documentclass{article}\n\\begin{document}\nDeniz Yılmaz — Ankara\n\\end{document}\n';
const FONT_SPEC = '\\documentclass{article}\n\\usepackage{fontspec}\n\\begin{document}\nDeniz Yılmaz\n\\end{document}\n';

/** A minimal project; `files` maps paths to text, `mainFile` picks the main one. */
function proj({ engine = 'pdflatex', mainFile = 'main.tex', files = { 'main.tex': PLAIN } } = {}) {
  return {
    id: 'p1',
    name: 'CV',
    engine,
    mainFile,
    updatedAt: 0,
    files: Object.entries(files).map(([path, text]) => ({
      path,
      kind: 'text',
      text,
      size: Buffer.byteLength(text),
      updatedAt: 0,
    })),
  };
}

describe('detectEngine', () => {
  it('chooses xelatex when fontspec or polyglossia is loaded outside a conditional', () => {
    assert.equal(detectEngine('\\documentclass{article}\n\\usepackage{fontspec}\n'), 'xelatex');
    assert.equal(detectEngine('\\usepackage[no-math]{geometry, fontspec}\n'), 'xelatex');
    assert.equal(detectEngine('\\usepackage{polyglossia}\n'), 'xelatex');
    assert.equal(
      detectEngine('\\newif\\ifphoto\n\\usepackage{fontspec}\n\\ifphoto\\usepackage{graphicx}\\fi\n'),
      'xelatex',
    );
  });

  it('chooses xelatex for the TEX program comment', () => {
    assert.equal(detectEngine('% !TEX program = xelatex\n\\documentclass{article}\n'), 'xelatex');
  });

  it('keeps pdflatex when fontspec is only loaded inside a conditional', () => {
    for (const id of ['minimal-ats', 'moderncv-classic', 'academic-cv']) {
      assert.match(template(id), /fontspec/);
      assert.equal(detectEngine(template(id)), 'pdflatex', id);
    }
    assert.equal(
      detectEngine('\\ifPDFTeX\n\\ifdraft a\\else b\\fi\n\\else\n\\usepackage{fontspec}\n\\fi\n'),
      'pdflatex',
    );
  });

  it('keeps pdflatex when fontspec is absent or commented out', () => {
    assert.equal(detectEngine('\\documentclass{article}\n\\usepackage{geometry}\n'), 'pdflatex');
    assert.equal(detectEngine('\\documentclass{article}\n% \\usepackage{fontspec}\n'), 'pdflatex');
  });

  it('answers xelatex for a real \\babelfont and pdflatex for its imitations', () => {
    assert.equal(detectEngine('\\usepackage[turkish]{babel}\n\\babelfont{rm}{Noto Sans}\n'), 'xelatex');
    assert.equal(detectEngine('\\babelfont[Ligatures=TeX]{rm}{Noto Sans}\n'), 'xelatex');
    // A comment.
    assert.equal(detectEngine('% \\babelfont{rm}{Noto Sans}\n'), 'pdflatex');
    // A call that only happens inside a conditional.
    assert.equal(detectEngine('\\ifPDFTeX\\else\\babelfont{rm}{Noto Sans}\\fi\n'), 'pdflatex');
    // Commands that merely look like it.
    assert.equal(detectEngine('\\babelprovide[import]{turkish}\n\\babelhyphenation{turkish}\n'), 'pdflatex');
    // A line break before the word: printed text, not a command.
    assert.equal(detectEngine('Loaded \\\\babelfont{rm}{Noto Sans} above\n'), 'pdflatex');
  });

  it('reads only the prelude, and all of a file without \\begin{document}', () => {
    const doc = (body) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
    // The body can only print such names, in \verb or as plain text.
    assert.equal(detectEngine(doc('\\verb|\\babelfont{rm}{Noto Sans}|')), 'pdflatex');
    assert.equal(detectEngine(doc('\\usepackage{fontspec}')), 'pdflatex');
    assert.equal(detectEngine('Included file with \\babelfont{rm}{Noto Sans}\n'), 'xelatex');
    // A commented \begin{document} must not end the preamble.
    assert.equal(detectEngine('% \\begin{document}\n\\usepackage{fontspec}\n'), 'xelatex');
    // Spaces in \begin {document} must not defeat the cut.
    assert.equal(detectEngine('\\begin {document}\n\\verb|\\babelfont{rm}{Noto Sans}|\n'), 'pdflatex');
  });

  it('treats \\ifthenelse as a command, not as a conditional', () => {
    // The guarded block keeps its closing \fi, so the call inside stays guarded.
    assert.equal(
      detectEngine('\\iffalse\n\\babelfont{rm}{Noto Sans}\n\\ifthenelse{1=1}{}{}\n\\fi\n\\documentclass{article}\n'),
      'pdflatex',
    );
    // Outside a conditional its argument is ordinary code to the detection.
    assert.equal(detectEngine('\\usepackage{ifthen}\n\\ifthenelse{\\boolean{photo}}{\\usepackage{fontspec}}{}\n'), 'xelatex');
  });
});

describe('withFollowedEngine', () => {
  it('switches to xelatex when the edited main file starts needing it', () => {
    const next = withFollowedEngine(proj(), proj({ files: { 'main.tex': FONT_SPEC } }));
    assert.equal(next.engine, 'xelatex');
  });

  it('switches back to pdflatex when the main file stops needing xelatex', () => {
    const before = proj({ engine: 'xelatex', files: { 'main.tex': FONT_SPEC } });
    const next = withFollowedEngine(before, proj({ engine: 'xelatex', files: { 'main.tex': PLAIN } }));
    assert.equal(next.engine, 'pdflatex');
  });

  it('leaves a hand-picked engine alone when the need did not change', () => {
    // xelatex picked by hand on code that needs pdflatex, then an ordinary edit.
    const before = proj({ engine: 'xelatex' });
    const edited = proj({ engine: 'xelatex', files: { 'main.tex': `${PLAIN}% a note\n` } });
    assert.equal(withFollowedEngine(before, edited), edited);
  });

  it('leaves the engine alone when the new need is already the project engine', () => {
    const before = proj();
    const next = proj({ engine: 'xelatex', files: { 'main.tex': FONT_SPEC } });
    assert.equal(withFollowedEngine(before, next), next);
  });

  it('ignores edits of files other than the main file', () => {
    const before = proj({ files: { 'main.tex': PLAIN, 'other.tex': 'x' } });
    const next = proj({ files: { 'main.tex': PLAIN, 'other.tex': FONT_SPEC } });
    assert.equal(withFollowedEngine(before, next), next);
  });

  it('follows a newly chosen main file', () => {
    const before = proj();
    const next = proj({
      mainFile: 'other.tex',
      files: { 'main.tex': PLAIN, 'other.tex': FONT_SPEC },
    });
    assert.equal(withFollowedEngine(before, next).engine, 'xelatex');
  });

  it('leaves a brand-new project alone, whatever engine it was created with', () => {
    const fontspec = proj({ engine: 'xelatex', files: { 'main.tex': FONT_SPEC } });
    assert.equal(withFollowedEngine(undefined, fontspec), fontspec);
    // The engine a new project comes with may be picked against its own code,
    // like a template default or a duplicated hand-picked engine.
    const handPickedAgainstItsCode = proj({ engine: 'pdflatex', files: { 'main.tex': FONT_SPEC } });
    assert.equal(withFollowedEngine(undefined, handPickedAgainstItsCode), handPickedAgainstItsCode);
  });
});

describe('rewriteBidi', () => {
  const DOC = (prelude) => `\\documentclass{article}\n${prelude}\\begin{document}\nDeniz Yılmaz\n\\end{document}\n`;

  it('replaces bidi=basic in babel options for xelatex, keeping the line count', () => {
    const tex = DOC('\\usepackage[turkish, bidi=basic, provide=*]{babel}\n');
    const out = rewriteBidi(tex, 'xelatex');
    assert.equal(out, DOC('\\usepackage[turkish, bidi=bidi, provide=*]{babel}\n'));
    assert.equal(out.split('\n').length, tex.split('\n').length);
  });

  it('also replaces basic-r and spaced forms across a multi-line option list', () => {
    const tex = [
      '\\documentclass{article}',
      '\\usepackage[turkish,',
      '  bidi = basic-r,',
      '  provide=*]{babel}',
      '\\begin{document}',
      'Deniz',
      '\\end{document}',
      '',
    ].join('\n');
    // Only the value changes; the spaces around = stay.
    assert.equal(rewriteBidi(tex, 'xelatex').split('\n')[2], '  bidi = bidi,');
  });

  it('keeps the text between bidi and the value: newlines and % stay', () => {
    const across = [
      '\\documentclass{article}',
      '\\usepackage[turkish,',
      '  bidi=',
      '  basic]{babel}',
      '\\begin{document}',
      'Deniz',
      '\\end{document}',
      '',
    ].join('\n');
    const outAcross = rewriteBidi(across, 'xelatex');
    assert.equal(outAcross.split('\n').length, across.split('\n').length);
    assert.equal(outAcross.split('\n')[2], '  bidi=');
    assert.equal(outAcross.split('\n')[3], '  bidi]{babel}');
    // A % protecting the line break stays as it is.
    const continued = across.replace('  bidi=', '  bidi=%');
    const outContinued = rewriteBidi(continued, 'xelatex');
    assert.equal(outContinued.split('\n')[2], '  bidi=%');
    assert.equal(outContinued.split('\n')[3], '  bidi]{babel}');
  });

  it('rewrites only the exact option name and value', () => {
    // The option name must be exactly bidi.
    const myBidi = DOC('\\usepackage[mybidi=basic]{babel}\n');
    assert.equal(rewriteBidi(myBidi, 'xelatex'), myBidi);
    // The value must be exactly basic or basic-r.
    const fooValue = DOC('\\usepackage[bidi=basicfoo]{babel}\n');
    assert.equal(rewriteBidi(fooValue, 'xelatex'), fooValue);
  });

  it('rewrites only when the package is exactly babel', () => {
    // Padding and company inside the braces still name babel.
    assert.equal(rewriteBidi(DOC('\\usepackage[bidi=basic]{ babel }\n'), 'xelatex'), DOC('\\usepackage[bidi=bidi]{ babel }\n'));
    assert.equal(rewriteBidi(DOC('\\usepackage[bidi=basic]{fontspec,babel}\n'), 'xelatex'), DOC('\\usepackage[bidi=bidi]{fontspec,babel}\n'));
    // Lookalike package names stay unchanged.
    const fooBabel = DOC('\\usepackage[bidi=basic]{foo-babel}\n');
    assert.equal(rewriteBidi(fooBabel, 'xelatex'), fooBabel);
    const babelFoo = DOC('\\usepackage[bidi=basic]{babel-foo}\n');
    assert.equal(rewriteBidi(babelFoo, 'xelatex'), babelFoo);
  });

  it('replaces only the uncommented option of a babel list', () => {
    const tex = [
      '\\documentclass{article}',
      '\\usepackage[turkish,',
      '  % bidi=basic,',
      '  bidi=basic]{babel}',
      '\\begin{document}',
      'Deniz',
      '\\end{document}',
      '',
    ].join('\n');
    const out = rewriteBidi(tex, 'xelatex');
    assert.equal(out.split('\n')[2], '  % bidi=basic,');
    assert.equal(out.split('\n')[3], '  bidi=bidi]{babel}');
  });

  it('touches nothing for pdflatex, comments, the body or other packages', () => {
    const load = '\\usepackage[turkish, bidi=basic, provide=*]{babel}\n';
    // pdfLaTeX: no replacement at all.
    assert.equal(rewriteBidi(`\\documentclass{article}\n${load}`, 'pdflatex'), `\\documentclass{article}\n${load}`);
    // A commented load stays commented.
    const commented = `% ${load}\\begin{document}\n`;
    assert.equal(rewriteBidi(commented, 'xelatex'), commented);
    // After the preamble, a load is not the document's own.
    const inBody = `\\documentclass{article}\n\\begin{document}\n${load}\\end{document}\n`;
    assert.equal(rewriteBidi(inBody, 'xelatex'), inBody);
    // babel-turkish is a different package.
    const otherPkg = '\\usepackage[bidi=basic]{babel-turkish}\n';
    assert.equal(rewriteBidi(`\\documentclass{article}\n${otherPkg}`, 'xelatex'), `\\documentclass{article}\n${otherPkg}`);
    // Already rewritten.
    const done = DOC('\\usepackage[turkish, bidi=bidi, provide=*]{babel}\n');
    assert.equal(rewriteBidi(done, 'xelatex'), done);
  });
});

describe('findPercentCuts', () => {
  const body = (line) => `\\documentclass{article}\n\\begin{document}\n${line}\n\\end{document}\n`;

  it('reports the line where an unescaped % is followed by a digit', () => {
    assert.deepEqual(findPercentCuts(body('Ar-Ge ekibinde %40 hızlanma sağladım')), [3]);
    assert.deepEqual(findPercentCuts(body('Line break \\\\%40 faster')), [3]);
  });

  it('accepts an escaped %', () => {
    assert.deepEqual(findPercentCuts(body('Ar-Ge ekibinde \\%40 hızlanma sağladım')), []);
  });

  it('accepts comments', () => {
    assert.deepEqual(findPercentCuts(body('  %40 is a comment line')), []);
    assert.deepEqual(findPercentCuts(body('Text % a note about %40')), []);
  });

  it('accepts an encoded character in a link', () => {
    assert.deepEqual(findPercentCuts(body('\\href{https://example.com/my%20cv}{My CV}')), []);
  });

  it('looks only at the document body, and at all of an included file', () => {
    assert.deepEqual(findPercentCuts('\\hfuzz=1pt %1\n% \\begin{document}\n\\hfuzz=2pt %2\n\\begin{document}\n\\end{document}\nx %3\n'), []);
    assert.deepEqual(findPercentCuts('\\section{Work}\r\nSaved %15 of costs\r\n'), [2]);
  });
});
