import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { detectEngine, findPercentCuts, printsPercent } from '../src/latex.ts';

const read = (path) => readFileSync(new URL(`../../templates/${path}`, import.meta.url), 'utf8');
const templates = JSON.parse(read('manifest.json'));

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
    const style = read('shared/cvstyle.sty');
    assert.match(style, /fontspec/);
    assert.equal(detectEngine(style), 'pdflatex');
    assert.equal(
      detectEngine('\\ifPDFTeX\n\\ifdraft a\\else b\\fi\n\\else\n\\usepackage{fontspec}\n\\fi\n'),
      'pdflatex',
    );
  });

  it('agrees with the engine of every bundled template', () => {
    assert.equal(templates.length, 6);
    for (const { id, defaultEngine } of templates) {
      assert.equal(detectEngine(read(`${id}/main.tex`)), defaultEngine, id);
    }
  });

  it('keeps pdflatex when fontspec is absent or commented out', () => {
    assert.equal(detectEngine('\\documentclass{article}\n\\usepackage{geometry}\n'), 'pdflatex');
    assert.equal(detectEngine('\\documentclass{article}\n% \\usepackage{fontspec}\n'), 'pdflatex');
  });
});

describe('printsPercent', () => {
  it('is true for every bundled template', () => {
    for (const { id } of templates) assert.equal(printsPercent(read(`${id}/main.tex`)), true, id);
  });

  it('is false without cvstyle, or when it is commented out', () => {
    assert.equal(printsPercent('\\documentclass{article}\n\\usepackage{geometry}\n'), false);
    assert.equal(printsPercent('\\documentclass{article}\n% \\usepackage{cvstyle}\n'), false);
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
