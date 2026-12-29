import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { say, setLanguage, t } from '../src/i18n.ts';
import { en } from '../src/locales/en.ts';
import { tr } from '../src/locales/tr.ts';
import { latexHint, serverText } from '../src/messages.ts';
import { formatBytes, formatProjectLimits, validateRelativePath } from '../src/validation.ts';

afterEach(() => setLanguage('en'));

describe('dictionaries', () => {
  it('use the same values in both languages', () => {
    const values = (text) => (text.match(/<\w+>/g) ?? []).sort();
    for (const key of Object.keys(en)) assert.deepEqual(values(tr[key]), values(en[key]), key);
  });

  it('fill in values and follow the language', () => {
    assert.equal(t('files.renamed', { from: 'a.tex', to: 'b$&.tex' }), 'Renamed a.tex to b$&.tex');
    setLanguage('tr');
    assert.equal(t('files.renamed', { from: 'a.tex', to: 'b.tex' }), 'Dosyanın adı değişti: a.tex → b.tex');
    assert.equal(formatBytes(1536), '1,5 KB');
    assert.equal(formatProjectLimits(4, 1536).sizeText, '1,5 KB / 10 MB');
    assert.equal(validateRelativePath('a:b.tex'), 'Dosya adında iki nokta (:) olamaz.');
  });
});

describe('server answers', () => {
  it('are translated with their values, and unknown ones stay as they are', () => {
    const limited = serverText('rate limit exceeded; retry in 12s');
    assert.equal(say(limited), 'rate limit exceeded; retry in 12s');
    setLanguage('tr');
    assert.equal(say(limited), 'Çok sık denedin. 12 sn sonra yeniden dene.');
    assert.equal(say(serverText('compilation exceeded wall timeout (25s)')), 'PDF oluşturmak çok uzun sürdü (sınır: 25s)');
    assert.equal(serverText('Undefined control sequence.'), 'Undefined control sequence.');
  });
});

describe('LaTeX hints', () => {
  // Messages of real TeX Live 2025 runs.
  const cases = [
    ['LaTeX Error: Missing \\begin{document}.', 'hint.document'],
    ['Undefined control sequence.', 'hint.command'],
    ["LaTeX Error: File `nosuch.sty' not found.", 'hint.file'],
    ["Package pdftex.def Error: File `no.png' not found: using draft setting.", 'hint.file'],
    ["I can't find file `nofile2'.", 'hint.file'],
    ['Misplaced alignment tab character &.', 'hint.symbol'],
    ['Extra alignment tab has been changed to \\cr.', 'hint.symbol'],
    ["You can't use `macro parameter character #' in horizontal mode.", 'hint.symbol'],
    ['File ended while scanning use of \\textbf .', 'hint.closing'],
    ['LaTeX Error: \\begin{itemize} on input line 3 ended by \\end{document}.', 'hint.closing'],
  ];
  for (const [message, key] of cases) {
    it(message, () => assert.equal(latexHint(message), t(key)));
  }

  it('explains an emergency stop only when the log names a missing \\end', () => {
    assert.equal(latexHint('Emergency stop.', '*** (job aborted, no legal \\end found)'), t('hint.closing'));
    assert.equal(latexHint('Emergency stop.'), '');
  });

  it('says nothing about other messages', () => {
    for (const message of ["I can't find file `main.aux'.", "Too many }'s.", 'Missing $ inserted.']) {
      assert.equal(latexHint(message), '', message);
    }
  });
});
