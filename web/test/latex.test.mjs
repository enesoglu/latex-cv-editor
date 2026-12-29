import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { detectEngine, findPercentCuts } from '../src/latex.ts';

const template = (id) => readFileSync(new URL(`../../templates/${id}/main.tex`, import.meta.url), 'utf8');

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
