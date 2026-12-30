import { expect, test } from '@playwright/test';
import { editName, failedCompileResult, fileItem, menuClick, openApp, status } from './helpers.mjs';

const lang = (page) => page.locator('html').getAttribute('lang');
const recompile = (page) => page.locator('#recompile-btn');

async function chooseLanguage(page, value) {
  await page.locator('#project-menu-trigger').click();
  await page.locator('#language-select').selectOption(value);
}

/** openApp waits for the English texts, so a Turkish page waits for its own. */
async function openTurkish(page, opts = {}) {
  const api = await openApp(page, { loaded: 'açıldı', settle: 'PDF hazır', ...opts });
  await expect(recompile(page)).toBeEnabled();
  return api;
}

for (const [locale, expected] of [['tr-TR', 'tr'], ['tr', 'tr'], ['en-US', 'en'], ['de-DE', 'en']]) {
  test.describe(`browser language ${locale}`, () => {
    test.use({ locale });
    test(`starts in ${expected}`, async ({ page }) => {
      await (expected === 'tr' ? openTurkish(page) : openApp(page));
      expect(await lang(page)).toBe(expected);
      await expect(recompile(page)).toHaveText(expected === 'tr' ? 'PDF oluştur' : 'Recompile');
      // A guess is not stored: only a choice is.
      expect(await page.evaluate(() => localStorage.getItem('latex-cv-editor:language'))).toBeNull();
    });
  });
}

test('the switch changes every part at once, keeps the text and undo, and survives a reload', async ({ page }) => {
  const api = await openApp(page, { compile: () => ({ json: failedCompileResult() }), settle: 'Compile failed' });
  await page.locator('.cm-content').click();
  await page.keyboard.insertText('MARKER ');
  await expect(page.locator('.bar-status')).toContainText('2 errors');

  await chooseLanguage(page, 'tr');
  expect(await lang(page)).toBe('tr');
  await expect(recompile(page)).toHaveText('PDF oluştur');
  await expect(page.locator('.bar-status')).toContainText('2 hata');
  await expect(page.locator('#error-count-badge')).toHaveText('2 hata');
  await expect(page.locator('#compile-meta')).toContainText('(2,3s) · 20 MB bellek');
  await expect(page.locator('#pdf-message')).toContainText('CV içinde bir hata var');
  await expect(page.locator('#pdf-zoom-fit')).toHaveAttribute('aria-label', 'Genişliğe sığdır');
  await expect(page.locator('#pdf-zoom-label')).toHaveText('Sığdır');
  await expect(page.locator('#project-menu-trigger')).toBeFocused();
  expect(api.requests).toHaveLength(1);

  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+f');
  await expect(page.locator('.cm-search [name="search"]')).toHaveAttribute('placeholder', 'Bul');
  await page.keyboard.press('Escape');
  await expect(page.locator('.cm-content')).toContainText('MARKER');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.cm-content')).not.toContainText('MARKER');

  await page.reload();
  await expect(recompile(page)).toHaveText('PDF oluştur');
  await chooseLanguage(page, 'en');
  await expect(recompile(page)).toHaveText('Recompile');
  expect(await lang(page)).toBe('en');
});

test.describe('Turkish', () => {
  test.use({ locale: 'tr-TR' });

  test('a LaTeX message stays English with a Turkish explanation', async ({ page }) => {
    await openTurkish(page, { compile: () => ({ json: failedCompileResult() }), settle: 'PDF oluşturulamadı, 2 hata' });
    const first = page.locator('.error-item').first();
    await expect(first.locator('.error-line')).toHaveText('Satır 4');
    await expect(first.locator('.error-message')).toHaveText('Undefined control sequence.');
    await expect(first.locator('.error-message')).toHaveAttribute('lang', 'en');
    await expect(first.locator('.error-hint')).toContainText('bir komut tanınmadı');
    await expect(page.locator('.error-item').nth(1).locator('.error-hint')).toHaveCount(0);
  });

  test('the automatic engine switch and bidi rewrite are explained in Turkish', async ({ page }) => {
    const api = await openTurkish(page);
    await editName(page, 'file', 'new-file-btn', 'ek.tex');
    await page.locator('.cm-content').fill([
      '\\documentclass{article}',
      '\\usepackage[turkish,bidi=basic]{babel}',
      '\\babelfont{rm}{Noto Sans}',
      '\\begin{document}Örnek\\end{document}',
    ].join('\n'));

    await menuClick(page, 'file-actions', 'set-main-btn');
    await expect(page.locator('.bar-status')).toHaveText('Yeni ana dosya: ek.tex. PDF motoru değişti: xelatex');
    await expect(page.locator('#engine-select')).toHaveValue('xelatex');

    await recompile(page).click();
    const compiled = 'PDF hazır: ek.tex. bidi=basic için LuaLaTeX gerekiyor, bu yüzden bidi=bidi kullanıldı.';
    await expect(page.locator('.bar-status')).toHaveText(compiled);
    await expect(status(page)).toHaveText(compiled);
    expect(api.requests.at(-1).manifest.engine).toBe('xelatex');
    expect(api.requests.at(-1).body).toContain('bidi=bidi');
  });

  test('an old PDF and a cut-off text are explained in Turkish', async ({ page }) => {
    await openTurkish(page);
    const download = page.locator('#pdf-download-btn');
    await expect(download).toHaveText('PDF indir');
    await page.locator('#project-import-input').setInputFiles({
      name: 'cv.tex',
      mimeType: 'application/x-tex',
      buffer: Buffer.from('\\documentclass{article}\n\\begin{document}\nHız %40 arttı\nGider %5 azaldı\n\\end{document}\n'),
    });
    const warning = page.locator('#percent-warning');
    await expect(warning).toHaveText('⚠ 3. satırda % işaretinden sonraki yazı PDF’te görünmez. % yerine \\% yaz. (1 tane daha)');
    await chooseLanguage(page, 'en');
    await expect(warning).toHaveText('⚠ Text after % on line 3 will not appear. Write \\% instead. (1 more)');
    await chooseLanguage(page, 'tr');
    await expect(download).toHaveText('PDF indir');

    await page.locator('.cm-content').click();
    await page.keyboard.insertText('% not\n');
    await expect(download).toHaveText('Son PDF’i indir');
    await download.click();
    const dialog = page.locator('.action-dialog');
    await expect(dialog).toContainText('Şu anki metninle aynı olmayabilir.');
    const saved = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'İndir', exact: true }).click();
    await saved;
  });

  test('a rate limit answer and a lost connection are in Turkish', async ({ page }) => {
    await openTurkish(page, {
      settle: 'Çok sık denedin. 1 sn sonra yeniden dene.',
      compile: ({ index }) => (index === 0
        ? { status: 429, retryAfter: 1, error: 'rate limit exceeded; retry in 1s' }
        : { abort: true }),
    });
    await recompile(page).click();
    await expect(status(page)).toHaveText('PDF oluşturulamadı: Sunucuya ulaşılamadı. İnternet bağlantını kontrol et.');
  });

  test('the empty-field bubble uses the language of the page', async ({ page }) => {
    await openTurkish(page);
    await menuClick(page, 'project', 'rename-project-btn');
    const input = page.locator('.action-dialog input');
    await input.fill('');
    await page.locator('.action-dialog [type="submit"]').click();
    expect(await input.evaluate((node) => node.validationMessage)).toBe('Bu alanı doldur.');
    await input.fill('Iğdır İşi');
    await page.locator('.action-dialog [type="submit"]').click();
    await expect(page.locator('.project-title')).toHaveText('Iğdır İşi');

    const download = page.waitForEvent('download');
    await menuClick(page, 'project', 'export-zip-btn');
    expect((await download).suggestedFilename()).toBe('igdir-isi.zip');
  });

  test('templates and file dialogs are in Turkish', async ({ page }) => {
    await openTurkish(page, {
      templates: [{ id: 'minimal-ats', name: 'Minimal ATS Resume', description: '', defaultEngine: 'pdflatex',
        mainFile: 'main.tex', files: [{ path: 'main.tex', content: 'x' }] }],
    });
    await expect(page.locator('.project-title')).toHaveText('Sade CV');
    await menuClick(page, 'project', 'new-project-btn');
    await expect(page.locator('.template-card strong')).toHaveText('Sade CV');
    await page.getByRole('button', { name: 'Kapat', exact: true }).click();
    await editName(page, 'file', 'new-file-btn', 'ek.tex');
    await expect(fileItem(page, 'ek.tex')).toBeVisible();
    await expect(page.locator('.bar-status')).toContainText('ek.tex oluşturuldu');
  });

  test('the privacy page follows the browser and then the choice', async ({ page }) => {
    await page.goto('/privacy.html');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Gizlilik');
    await expect(page).toHaveTitle('Gizlilik, cv.enesoglu.com');
    await page.evaluate(() => localStorage.setItem('latex-cv-editor:language', 'en'));
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy');
    await expect(page).toHaveTitle('Privacy, cv.enesoglu.com');
  });
});

for (const locale of ['tr-TR', 'en-US']) {
  test.describe(`layout in ${locale}`, () => {
    test.use({ locale });
    for (const width of [360, 390, 768, 1440]) {
      test(`nothing sticks out at ${width} px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await (locale === 'tr-TR' ? openTurkish(page) : openApp(page));
        const outside = () => page.evaluate(() => [...document.querySelectorAll('.topbar *, .error-panel *, .file-menus *')]
          .filter((node) => !node.closest('.menu-panel, .status-msg') && node.getClientRects().length)
          .filter((node) => {
            const box = node.getBoundingClientRect();
            return box.left < -0.5 || box.right > innerWidth + 0.5;
          }).map((node) => node.id || node.className || node.textContent));
        expect(await outside()).toEqual([]);
        // The longer download text and the warning about % come after an edit.
        await page.locator('.cm-content').click();
        await page.keyboard.press('Control+a');
        await page.keyboard.insertText('Hız %40 arttı');
        await expect(page.locator('#percent-warning')).toBeVisible();
        expect(await outside()).toEqual([]);
        if (width < 768) {
          for (const index of [1, 2]) {
            await page.locator('.phone-views button').nth(index).click();
            expect(await outside()).toEqual([]);
          }
        }
      });
    }
  });
}
