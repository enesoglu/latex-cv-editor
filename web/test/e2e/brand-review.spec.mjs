import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { failedCompileResult, menuClick, okCompileResult, openApp, status } from './helpers.mjs';
import { pngBytes } from './fixtures.mjs';

const output = process.env.CV_BRAND_REVIEW_DIR;
const source = String.raw`\documentclass[11pt]{article}
\usepackage{geometry}

\begin{document}
\name{Alex Morgan}
\title{Senior Software Engineer}

\section{Summary}
Engineer with ten years of experience building
reliable back end systems.

\section{Experience}
\job{Northwind Cloud Systems}{2021 to now}
  \item Led the move to an event based platform.
\job{Contoso Data Labs}{2017 to 2021}
  \item Built the reporting service.

\section{Projects}
  \item Open source log viewer
  \item Command line backup tool`;

const templates = [
  ['minimal-ats', 'Minimal ATS Resume'],
  ['moderncv-classic', 'ModernCV Classic'],
  ['academic-cv', 'Academic & Research'],
  ['unicode-xelatex', 'Unicode Multilingual'],
].map(([id, name]) => ({
  id, name, description: '', defaultEngine: id === 'unicode-xelatex' ? 'xelatex' : 'pdflatex',
  mainFile: 'main.tex',
  files: [{ path: 'main.tex', content: source }, { path: 'sections/skills.tex', content: '% Skills' }],
}));

async function reviewPdf(context) {
  const document = await context.newPage();
  try {
    await document.setContent(`
      <style>
        body { margin: 0; font: 19.5px/1.68 Arial, sans-serif; }
        header { text-align: center; margin-bottom: 33px; }
        h1 { margin: 0; font-size: 47px; line-height: 1.15; }
        h2 { margin: 34px 0 8px; font-size: 25px; border-bottom: 1.5px solid; }
      </style>
      <header><h1>Alex Morgan</h1>Senior Software Engineer, Berlin</header>
      <h2>Summary</h2>Engineer with ten years of experience building<br>reliable back end systems.
      <h2>Experience</h2>Northwind Cloud Systems, 2021 to now<br>Led the move to an event based platform.<br>
      Contoso Data Labs, 2017 to 2021<br>Built the reporting service used by 40 teams.
      <h2>Projects</h2>Open source log viewer<br>Command line backup tool
      <h2>Education</h2>BSc Computer Engineering, 2016
      <h2>Skills</h2>Go, TypeScript, PostgreSQL, Kubernetes`);
    return (await document.pdf({ format: 'A4', margin: { top: '64px', left: '64px', right: '64px' } })).toString('base64');
  } finally {
    await document.close();
  }
}

test('capture branded workspace and New CV review screens', async ({ page, context }) => {
  test.skip(!output, 'Set CV_BRAND_REVIEW_DIR to capture the design review screenshots');
  const pdfBase64 = await reviewPdf(context);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  let broken = false;
  await openApp(page, {
    templates,
    compile: ({ manifest }) => ({ json: broken ? {
      ...failedCompileResult(),
      errors: [{ line: 13, message: 'Undefined control sequence: \\jobb' }, { line: 16, message: 'Missing } inserted' }],
    } : { ...okCompileResult({ manifest }), pdfBase64 } }),
  });
  await page.locator('#asset-upload-input').setInputFiles({
    name: 'photo.png', mimeType: 'image/png', buffer: pngBytes(8, 8),
  });
  await expect(status(page)).toHaveText('Added 1 file to project');
  await page.getByRole('button', { name: 'main.tex', exact: true }).click();
  const capture = async (name) => {
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready.then(() => document.activeElement.blur()));
    await page.screenshot({ path: join(output, `${name}.png`) });
  };
  await capture('desktop-light');
  await page.locator('#project-menu-trigger').click();
  expect(await page.locator('#project-menu-panel').evaluate((menu) => menu.scrollHeight - menu.clientHeight)).toBe(0);
  await expect(page.locator('#project-menu-panel').getByRole('link', { name: 'Privacy' })).toBeInViewport();
  await capture('desktop-project-menu');
  await page.locator('#project-menu-trigger').click();
  await menuClick(page, 'project', 'new-project-btn');
  await expect(page.locator('#template-modal')).toBeVisible();
  await capture('desktop-new-cv');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await capture('phone-code-light');
  await page.getByRole('button', { name: 'Files', exact: true }).click();
  await capture('phone-files');
  await menuClick(page, 'file', 'delete-file-btn');
  await capture('phone-delete-file');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'PDF', exact: true }).click();
  await expect.poll(async () => Math.round((await page.locator('.pdf-page-wrap').boundingBox())?.width ?? 0)).toBeGreaterThan(345);
  await expect.poll(async () => Math.round((await page.locator('.pdf-page-wrap').boundingBox())?.width ?? 0)).toBeLessThan(355);
  await capture('phone-pdf-light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await capture('phone-pdf-dark');
  await page.getByRole('button', { name: 'Code', exact: true }).click();
  await capture('phone-code-dark');
  await page.setViewportSize({ width: 1440, height: 900 });
  broken = true;
  await page.locator('.cm-content').fill(source.split('\n').slice(0, 18).join('\n')
    .replace('\\job', '\\jobb').replace('the reporting', 'the {reporting'));
  await page.locator('#recompile-btn').click();
  await expect(page.locator('#error-count-badge')).toHaveText('2 errors');
  await expect.poll(async () => Math.round((await page.locator('.pdf-page-wrap').boundingBox())?.width ?? 0)).toBeGreaterThan(500);
  await capture('desktop-dark-errors');
  await page.locator('#toggle-full-log-btn').click();
  await expect(page.locator('#compile-meta')).toBeVisible();
  await expect(page.locator('#project-size-label')).toBeVisible();
  await capture('desktop-full-log');
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'projects') throw new DOMException('Synthetic write failure', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  await page.locator('.cm-content').press('End');
  await page.keyboard.insertText('% pending save');
  await expect(page.locator('.bar-status')).toContainText('Save failed');
  await capture('desktop-save-failed');
});
