import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { runThemeMatrixAxeSweep } from './a11y';
import { expect, test } from './fixtures';
import { openReadingSettings } from './toolbar-helpers';

const EXPECTED_RELOAD_MESSAGE =
  'Katha was updated while this page was open. Reload to finish updating, then try again.';

function createSampleBookEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:88888888-2222-4333-8444-555555555555</dc:identifier>
    <dc:title>Harbor Watch</dc:title>
    <dc:creator>Mira Solis</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
  <head><title>Navigation</title></head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="chapter1.xhtml">Chapter 1: Fog at the Pier</a></li>
      </ol>
    </nav>
  </body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
  <head><title>Chapter 1</title></head>
  <body>
    <h1>Chapter 1: Fog at the Pier</h1>
    <p>Captain Rowan stood at the pier with Clara Vance.</p>
  </body>
</html>`;

  return buildZipBuffer([
    { name: 'mimetype', data: 'application/epub+zip', method: ZIP_METHOD_STORE },
    { name: 'META-INF/container.xml', data: containerXml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/content.opf', data: contentOpf, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/nav.xhtml', data: navXhtml, method: ZIP_METHOD_DEFLATE },
    { name: 'OEBPS/chapter1.xhtml', data: ch1, method: ZIP_METHOD_DEFLATE },
  ]);
}

test.describe('Stale hashed chunk recovery on Test key', () => {
  // Block SW so the simulated 404 on hashed chunks is not satisfied from precache.
  test.use({ serviceWorkers: 'block' });

  test('shows polite reload message and Reload button for both Test key buttons when chunks 404, never leaks keys, and passes axe in every theme', async ({
    page,
  }, testInfo) => {
    const textApiKey = 'AIzaSyTestGeminiKeyNeverShow1234567890';
    const imageApiKey = 'sk-test-illustration-key-never-show-987654';

    // Simulate a deploy having replaced the hashed text-providers and image-providers chunks
    await page.route('**/assets/text-providers-*.js', async (route) => {
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' });
    });
    await page.route('**/assets/image-providers-*.js', async (route) => {
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' });
    });

    await page.goto('/');
    await page.locator('#epub-file-input').setInputFiles({
      name: 'harbor-watch.epub',
      mimeType: 'application/epub+zip',
      buffer: createSampleBookEpub(),
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Harbor Watch' })).toBeVisible();

    await openReadingSettings(page);
    await page.getByRole('tab', { name: 'AI' }).click();
    await expect(page.locator('#ai-provider-select')).toBeVisible();

    // 1. Text AI: select Google Gemini, save key, press Test key
    await page.locator('#ai-provider-select').selectOption('google');
    await page.locator('#ai-api-key-input').fill(textApiKey);
    await page.locator('#ai-save-key').click();
    await expect(page.locator('#ai-test-key')).toBeEnabled();
    await page.locator('#ai-test-key').click();

    const aiTestStatus = page.locator('#ai-test-status');
    const aiTestError = page.locator('#ai-test-error');
    const aiTestReload = page.locator('#ai-test-reload');

    await expect(aiTestStatus).toBeVisible();
    await expect(aiTestStatus).toHaveAttribute('role', 'status');
    await expect(aiTestStatus).toHaveAttribute('aria-live', 'polite');
    await expect(aiTestStatus).toHaveText(EXPECTED_RELOAD_MESSAGE);
    await expect(aiTestError).toBeHidden();
    await expect(aiTestReload).toBeVisible();
    await expect(aiTestReload).toHaveText('Reload');

    // Keyboard reachability: Tab from Test key reaches Reload button
    await page.locator('#ai-test-key').focus();
    await page.keyboard.press('Tab');
    await expect(aiTestReload).toBeFocused();

    // 2. Illustrations: expand section, save key, press Test key
    await page.getByRole('button', { name: /Illustrations/i }).click();
    await page.locator('#ai-illustrations-api-key-input').fill(imageApiKey);
    await page.locator('#ai-illustrations-save-key').click();
    await expect(page.locator('#ai-illustrations-test-key')).toBeEnabled();
    await page.locator('#ai-illustrations-test-key').click();

    const illTestStatus = page.locator('#ai-illustrations-test-status');
    const illTestError = page.locator('#ai-illustrations-test-error');
    const illTestReload = page.locator('#ai-illustrations-test-reload');

    await expect(illTestStatus).toBeVisible();
    await expect(illTestStatus).toHaveAttribute('role', 'status');
    await expect(illTestStatus).toHaveAttribute('aria-live', 'polite');
    await expect(illTestStatus).toHaveText(EXPECTED_RELOAD_MESSAGE);
    await expect(illTestError).toBeHidden();
    await expect(illTestReload).toBeVisible();
    await expect(illTestReload).toHaveText('Reload');

    // Keyboard reachability: Tab from Illustration Test key reaches Illustration Reload button
    await page.locator('#ai-illustrations-test-key').focus();
    await page.keyboard.press('Tab');
    await expect(illTestReload).toBeFocused();

    // Neither API key is ever shown in the DOM, and neither blames the key
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toContain(textApiKey);
    expect(bodyText).not.toContain(imageApiKey);
    expect(bodyText).not.toContain('Could not verify your');

    // Axe clean across all themes (light, sepia, dark, high-contrast) and forced-colors active
    await runThemeMatrixAxeSweep(page, testInfo, 'stale-chunk reload prompt in AI settings');

    // Clicking Reload triggers a real page reload
    const reloadPromise = page.waitForEvent('load');
    await aiTestReload.click();
    await reloadPromise;
  });
});
