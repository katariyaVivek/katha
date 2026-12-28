import type { Page } from '@playwright/test';
import { getTextAiProviderOption } from '../src/ai/text-provider-catalog';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { runThemeMatrixAxeSweep } from './a11y';
import { expect, test } from './fixtures';
import { closeReadingSettings, openReadingSettings } from './toolbar-helpers';

function createSampleBookEpub(): Buffer {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:77777777-2222-4333-8444-555555555555</dc:identifier>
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
    <p>Captain Rowan stood at the pier with Clara Vance. "Check the lantern," said Captain Rowan.</p>
    <p>"It is burning bright," replied Clara Vance.</p>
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

async function openSampleBookAndAiTab(page: Page): Promise<void> {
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
}

const CLOUD_PROVIDERS = [
  { id: 'anthropic', authHeader: 'x-api-key', bearer: false },
  { id: 'openai', authHeader: 'authorization', bearer: true },
  { id: 'google', authHeader: 'x-goog-api-key', bearer: false },
  { id: 'openrouter', authHeader: 'authorization', bearer: true },
  { id: 'groq', authHeader: 'authorization', bearer: true },
  { id: 'mistral', authHeader: 'authorization', bearer: true },
  { id: 'deepseek', authHeader: 'authorization', bearer: true },
  { id: 'xai', authHeader: 'authorization', bearer: true },
  { id: 'together', authHeader: 'authorization', bearer: true },
].map((entry, index) => {
  const option = getTextAiProviderOption(entry.id as Parameters<typeof getTextAiProviderOption>[0]);
  const key = 'test-key-' + entry.id + '-' + String(index + 1).repeat(4);
  const url =
    entry.id === 'google'
      ? `${option.endpoint}/${encodeURIComponent(option.defaultModel)}:generateContent`
      : option.endpoint;
  return {
    ...entry,
    key,
    expectedAuth: entry.bearer ? `Bearer ${key}` : key,
    url,
    model: option.defaultModel,
  };
});

test.describe('Multi-provider text AI settings and Who\'s who', () => {
  test('tests every cloud provider and local model against mocked routes, isolates per-provider keys, and runs Who\'s who', async ({
    page,
    offlineGuard,
  }) => {
    await openSampleBookAndAiTab(page);

    // Shortcut / custom endpoint note is visible in Settings > AI
    await expect(page.locator('#ai-self-hosted-note')).toBeVisible();
    await expect(page.locator('#ai-self-hosted-note')).toContainText(/Custom \(OpenAI-compatible\)/i);

    const capturedByUrl = new Map<string, { url: string; headers: Record<string, string> }>();

    // Register mocked routes for all cloud providers
    for (const provider of CLOUD_PROVIDERS) {
      await page.route(provider.url, async (route) => {
        const req = route.request();
        capturedByUrl.set(provider.id, {
          url: req.url(),
          headers: req.headers(),
        });

        const bodyText = req.postData() ?? '';
        const isStoryAnalysis = bodyText.includes('Chapter text');

        if (provider.id === 'anthropic') {
          const text = isStoryAnalysis
            ? JSON.stringify({
                provider: 'anthropic',
                model: provider.model,
                source: 'ai',
                speakerSuggestions: [],
                characterSuggestions: [
                  {
                    characterId: 'captain-rowan',
                    mainName: 'Captain Rowan',
                    descriptionSoFar: 'Watches over the pier in the fog.',
                  },
                ],
              })
            : 'OK';
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              id: 'msg_test',
              type: 'message',
              role: 'assistant',
              model: provider.model,
              stop_reason: 'end_turn',
              content: [{ type: 'text', text }],
            }),
          });
          return;
        }

        if (provider.id === 'google') {
          const text = isStoryAnalysis
            ? JSON.stringify({
                provider: 'google',
                model: provider.model,
                source: 'ai',
                speakerSuggestions: [],
                characterSuggestions: [],
              })
            : 'OK';
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              modelVersion: provider.model,
              candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }],
            }),
          });
          return;
        }

        const text = isStoryAnalysis
          ? JSON.stringify({
              provider: provider.id,
              model: provider.model,
              source: 'ai',
              speakerSuggestions: [],
              characterSuggestions: [
                {
                  characterId: 'captain-rowan',
                  mainName: 'Captain Rowan',
                  descriptionSoFar: 'Stands watch at the foggy pier with Clara Vance.',
                },
              ],
            })
          : 'OK';
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            model: provider.model,
            choices: [{ finish_reason: 'stop', message: { content: text } }],
          }),
        });
      });
    }

    // Also mock local Ollama endpoint on localhost:11434
    let localRequests = 0;
    await page.route('http://localhost:11434/v1/chat/completions', async (route) => {
      localRequests += 1;
      const req = route.request();
      capturedByUrl.set('local', { url: req.url(), headers: req.headers() });
      const reqJson = req.postDataJSON() as { max_tokens?: number; messages?: Array<{ content?: string }> };
      const isStoryAnalysis = (reqJson?.max_tokens ?? 0) > 100;
      const userPrompt = reqJson?.messages?.[1]?.content ?? '';
      const rowanIdMatch = userPrompt.match(/"id":\s*"([^"]+)"[^}]*"mainName":\s*"Captain Rowan"/);
      const rowanId = rowanIdMatch?.[1] ?? 'captain-rowan';
      const content = isStoryAnalysis
        ? JSON.stringify({
            provider: 'local',
            model: 'llama3.2',
            source: 'ai',
            speakerSuggestions: [],
            characterSuggestions: [
              {
                characterId: rowanId,
                mainName: 'Captain Rowan',
                descriptionSoFar: 'Local model description: keeps watch at the pier.',
              },
            ],
          })
        : 'OK';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          model: 'llama3.2',
          choices: [{ finish_reason: 'stop', message: { content } }],
        }),
      });
    });

    // Test every single cloud provider
    for (const provider of CLOUD_PROVIDERS) {
      await page.locator('#ai-provider-select').selectOption(provider.id);
      await expect(page.locator('#ai-model-input')).toHaveValue(provider.model);

      await page.locator('#ai-api-key-input').fill(provider.key);
      await page.getByRole('button', { name: 'Save key' }).click();
      await expect(page.locator('#ai-saved-key-mask')).toContainText(provider.key.slice(-4));

      await page.locator('#ai-test-key').click();
      await expect(page.locator('#ai-test-status')).toContainText('Connection succeeded');

      const captured = capturedByUrl.get(provider.id);
      expect(captured).toBeDefined();
      expect(captured!.url).toBe(provider.url);
      expect(captured!.headers[provider.authHeader]).toBe(provider.expectedAuth);
      // Gemini key must NEVER appear in the URL
      if (provider.id === 'google') {
        expect(captured!.url).not.toContain(provider.key);
        expect(captured!.url).not.toContain('key=');
      }
      // Capture screenshot once OpenAI is tested & green
      if (provider.id === 'openai') {
        await page.screenshot({ path: '/tmp/ai-settings-providers.png' });
      }
    }

    // Verify per-provider key isolation: switching back to Anthropic still shows Anthropic's masked key
    await page.locator('#ai-provider-select').selectOption('anthropic');
    await expect(page.locator('#ai-saved-key-mask')).toContainText('1111');

    // Switch to Local model (no API key required!)
    await page.locator('#ai-provider-select').selectOption('local');
    await expect(page.locator('#ai-local-config')).toBeVisible();
    await expect(page.locator('#ai-local-help')).toContainText('OLLAMA_ORIGINS');
    await expect(page.locator('#ai-local-host')).toHaveValue('localhost');
    await expect(page.locator('#ai-local-port')).toHaveValue('11434');

    // Test local connection without any API key
    await page.locator('#ai-test-key').click();
    await expect(page.locator('#ai-test-status')).toContainText('Connection succeeded');
    expect(localRequests).toBe(1);
    expect(capturedByUrl.get('local')?.headers.authorization).toBeUndefined();

    // Capture screenshot of Local model settings with setup help & successful test
    await page.screenshot({ path: '/tmp/ai-settings-local.png' });

    // Enable AI with Local model (no key needed) and open Who's who
    await page.locator('#ai-enabled-toggle').check();
    await expect(page.locator('#ai-enabled-toggle')).toBeChecked();

    await closeReadingSettings(page);
    await page.getByRole('button', { name: "Who's who" }).click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await expect(page.locator('#whos-who-panel')).toContainText('Captain Rowan');
    await expect(page.locator('#whos-who-panel')).toContainText('Local model description: keeps watch at the pier.');
    expect(localRequests).toBeGreaterThanOrEqual(2);

    offlineGuard.assertNoBlockedRequests();
  });

  test('supports Custom (OpenAI-compatible) with URL validation, origin preview, first-request notice, and per-origin key isolation', async ({
    page,
    offlineGuard,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSampleBookAndAiTab(page);

    const originARequests: Array<{ headers: Record<string, string> }> = [];
    const originBRequests: Array<{ headers: Record<string, string> }> = [];

    await page.route('https://custom-a.example.test/v1/chat/completions', async (route) => {
      const req = route.request();
      originARequests.push({ headers: req.headers() });
      const bodyText = req.postData() ?? '';
      const isAnalysis = bodyText.includes('chapterTextUpToPosition');
      const content = isAnalysis
        ? JSON.stringify({
            provider: 'custom',
            model: 'custom-alpha-1',
            source: 'ai',
            speakerSuggestions: [],
            characterSuggestions: [
              {
                characterId: 'char-rowan',
                mainName: 'Captain Rowan',
                descriptionSoFar: 'Custom endpoint description: watches the fog from the pier.',
              },
            ],
          })
        : 'OK';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          model: 'custom-alpha-1',
          choices: [{ finish_reason: 'stop', message: { content } }],
        }),
      });
    });

    await page.route('https://custom-b.example.test/v1/chat/completions', async (route) => {
      originBRequests.push({ headers: route.request().headers() });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          model: 'custom-beta-1',
          choices: [{ finish_reason: 'stop', message: { content: 'OK' } }],
        }),
      });
    });

    await page.locator('#ai-provider-select').selectOption('custom');
    await expect(page.locator('#ai-custom-config')).toBeVisible();

    // Origin preview must not carry aria-live="polite"
    await expect(page.locator('#ai-custom-origin-preview')).not.toHaveAttribute('aria-live', 'polite');

    // Typing partial text "h" must not trigger premature error or aria-invalid
    await page.locator('#ai-custom-url-input').pressSequentially('h');
    await expect(page.locator('#ai-custom-url-error')).toBeHidden();
    await expect(page.locator('#ai-custom-url-input')).not.toHaveAttribute('aria-invalid', 'true');

    // Rejects remote http://, credentials, and fragments on change
    await page.locator('#ai-custom-url-input').fill('http://custom-a.example.test/v1');
    await page.locator('#ai-custom-url-input').dispatchEvent('change');
    await expect(page.locator('#ai-custom-url-error')).toContainText('HTTPS is required');
    await page.locator('#ai-custom-url-input').fill('https://user:pass@custom-a.example.test/v1');
    await page.locator('#ai-custom-url-input').dispatchEvent('change');
    await expect(page.locator('#ai-custom-url-error')).toContainText('credentials');
    await page.locator('#ai-custom-url-input').fill('https://custom-a.example.test/v1#frag');
    await page.locator('#ai-custom-url-input').dispatchEvent('change');
    await expect(page.locator('#ai-custom-url-error')).toContainText('fragment');

    // Shows normalized final origin BEFORE saving on change
    await page.locator('#ai-custom-url-input').fill('HTTPS://Custom-A.Example.Test/v1/');
    await page.locator('#ai-custom-url-input').dispatchEvent('change');
    await expect(page.locator('#ai-custom-origin-preview')).toContainText(
      'Final origin: https://custom-a.example.test',
    );
    await page.locator('#ai-save-custom-url').click();

    // Plain notice appears before first request; Enable & Test key stay disabled until confirmed
    await expect(page.locator('#ai-custom-first-request-notice')).toBeVisible();
    await expect(page.locator('#ai-custom-notice-text')).toContainText('text you have read so far');
    await expect(page.locator('#ai-custom-notice-text')).toContainText('https://custom-a.example.test');
    await expect(page.locator('#ai-enabled-toggle')).toBeDisabled();
    await expect(page.locator('#ai-test-key')).toBeDisabled();

    // Save model and per-origin key for origin A
    await page.locator('#ai-model-input').fill('custom-alpha-1');
    await page.locator('#ai-model-input').dispatchEvent('change');
    const keyForOriginA = ['test', 'key', 'custom-a', '9999'].join('-');
    await page.locator('#ai-api-key-input').fill(keyForOriginA);
    await page.getByRole('button', { name: 'Save key' }).click();
    await expect(page.locator('#ai-saved-key-mask')).toContainText('9999');

    // Confirm notice for origin A -> now Test key and Enable are unlocked
    await page.locator('#ai-custom-consent-checkbox').check();
    await expect(page.locator('#ai-test-key')).toBeEnabled();
    await page.locator('#ai-test-key').click();
    await expect(page.locator('#ai-test-status')).toContainText('Connection succeeded');
    expect(originARequests).toHaveLength(1);
    expect(originARequests[0]!.headers.authorization).toBe(`Bearer ${keyForOriginA}`);

    await page.screenshot({ path: '/tmp/ai-settings-custom.png' });

    // Switch to a DIFFERENT custom origin B: origin A's key MUST NOT be reused, and notice must be re-confirmed
    await page.locator('#ai-custom-url-input').fill('https://custom-b.example.test/v1');
    await page.locator('#ai-save-custom-url').click();
    await expect(page.locator('#ai-custom-consent-checkbox')).not.toBeChecked();
    await expect(page.locator('#ai-test-key')).toBeDisabled();
    await page.locator('#ai-custom-consent-checkbox').check();
    await expect(page.locator('#ai-saved-key-mask')).toContainText('No API key saved for https://custom-b.example.test');
    await page.locator('#ai-test-key').click();
    await expect(page.locator('#ai-test-status')).toContainText('Connection succeeded');
    expect(originBRequests).toHaveLength(1);
    expect(originBRequests[0]!.headers.authorization).toBeUndefined();

    offlineGuard.assertNoBlockedRequests();
  });

  test('passes axe accessibility sweep across all 5 themes for cloud, local, and custom AI settings', async ({
    page,
    offlineGuard,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSampleBookAndAiTab(page);

    // Switch to Custom endpoint with a saved URL so URL input, preview, notice, and key form are all visible
    await page.locator('#ai-provider-select').selectOption('custom');
    await expect(page.locator('#ai-custom-config')).toBeVisible();
    await page.locator('#ai-custom-url-input').fill('https://custom-axe.example.test/v1');
    await page.locator('#ai-save-custom-url').click();
    await expect(page.locator('#ai-custom-first-request-notice')).toBeVisible();

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix Settings › AI (Custom endpoint)', {
      beforeScan: async (p) => {
        await expect(p.locator('#ai-custom-config')).toBeVisible();
        await expect(p.locator('#ai-custom-first-request-notice')).toBeVisible();
      },
    });

    offlineGuard.assertNoBlockedRequests();
  });

  test('defers custom URL validation to change/submit, clears local port error on input, and clears stale errors on provider switch', async ({
    page,
    offlineGuard,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSampleBookAndAiTab(page);

    // Switch to Custom provider
    await page.locator('#ai-provider-select').selectOption('custom');
    await expect(page.locator('#ai-custom-config')).toBeVisible();

    const customUrlInput = page.locator('#ai-custom-url-input');
    const customUrlError = page.locator('#ai-custom-url-error');
    const customOriginPreview = page.locator('#ai-custom-origin-preview');

    // Origin preview does not carry aria-live="polite"
    await expect(customOriginPreview).not.toHaveAttribute('aria-live', 'polite');

    // Typing "h" does not trigger premature error alert or aria-invalid
    await customUrlInput.pressSequentially('h');
    await expect(customUrlError).toBeHidden();
    await expect(customUrlInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(customOriginPreview).toBeHidden();

    // Submitting empty custom URL shows error, sets aria-invalid="true", and focuses input
    await customUrlInput.fill('');
    await page.locator('#ai-save-custom-url').click();
    await expect(customUrlError).toBeVisible();
    await expect(customUrlInput).toHaveAttribute('aria-invalid', 'true');
    await expect(customUrlInput).toBeFocused();

    // Typing into custom URL input clears the error without prematurely validating
    await customUrlInput.pressSequentially('h');
    await expect(customUrlError).toBeHidden();
    await expect(customUrlInput).not.toHaveAttribute('aria-invalid', 'true');

    // Trigger custom URL error on change, then switch to Local model -> clears custom URL error
    await customUrlInput.dispatchEvent('change');
    await expect(customUrlError).toBeVisible();
    await expect(customUrlInput).toHaveAttribute('aria-invalid', 'true');

    await page.locator('#ai-provider-select').selectOption('local');
    await expect(page.locator('#ai-local-config')).toBeVisible();
    await expect(customUrlError).toBeHidden();
    await expect(customUrlInput).not.toHaveAttribute('aria-invalid', 'true');

    // Trigger local port error on change, then type a valid port -> input clears error immediately
    const localPortInput = page.locator('#ai-local-port');
    const localPortError = page.locator('#ai-local-port-error');
    await localPortInput.fill('99999');
    await localPortInput.dispatchEvent('change');
    await expect(localPortError).toBeVisible();
    await expect(localPortInput).toHaveAttribute('aria-invalid', 'true');

    await localPortInput.fill('11434');
    await expect(localPortError).toBeHidden();
    await expect(localPortInput).not.toHaveAttribute('aria-invalid', 'true');

    // Trigger local port error again, switch away to Anthropic and back to Local -> error is cleared
    await localPortInput.fill('0');
    await localPortInput.dispatchEvent('change');
    await expect(localPortError).toBeVisible();
    await expect(localPortInput).toHaveAttribute('aria-invalid', 'true');

    await page.locator('#ai-provider-select').selectOption('anthropic');
    await page.locator('#ai-provider-select').selectOption('local');
    await expect(localPortError).toBeHidden();
    await expect(localPortInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(localPortInput).toHaveValue('11434');

    // Save a valid custom URL, switch away, and switch back -> origin preview is displayed cleanly
    await page.locator('#ai-provider-select').selectOption('custom');
    await customUrlInput.fill('https://saved-origin.example.test/v1');
    await page.locator('#ai-save-custom-url').click();
    await expect(customOriginPreview).toBeVisible();
    await expect(customOriginPreview).toContainText('Final origin: https://saved-origin.example.test');
    await expect(customOriginPreview).not.toHaveAttribute('aria-live', 'polite');

    await page.locator('#ai-provider-select').selectOption('anthropic');
    await page.locator('#ai-provider-select').selectOption('custom');
    await expect(customUrlError).toBeHidden();
    await expect(customOriginPreview).toBeVisible();
    await expect(customOriginPreview).toContainText('Final origin: https://saved-origin.example.test');

    offlineGuard.assertNoBlockedRequests();
  });

  test('wraps long custom AI URLs without sidebar overflow and shows connection-oriented labels for keyless providers', async ({
    page,
    offlineGuard,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSampleBookAndAiTab(page);

    const disclosureTitle = page.locator('#ai-disclosure-summary .ai-disclosure-title');
    const testButton = page.locator('#ai-test-key');

    // Cloud provider (Anthropic) keeps key-oriented copy
    await expect(disclosureTitle).toHaveText('Before you save a key:');
    await expect(testButton).toHaveText('Test key');

    // Local model without an API key uses connection-oriented copy and preserves "Testing…" while in flight
    let releaseLocalTest: (() => void) | null = null;
    let notifyLocalRequestReceived: (() => void) | null = null;
    const localRequestReceived = new Promise<void>((resolve) => {
      notifyLocalRequestReceived = resolve;
    });
    await page.route('http://localhost:11434/v1/chat/completions', async (route) => {
      await new Promise<void>((resolve) => {
        releaseLocalTest = resolve;
        notifyLocalRequestReceived?.();
        notifyLocalRequestReceived = null;
      });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          model: 'llama3.2',
          choices: [{ finish_reason: 'stop', message: { content: 'OK' } }],
        }),
      });
    });

    await page.locator('#ai-provider-select').selectOption('local');
    await expect(disclosureTitle).toHaveText('Before you connect:');
    await expect(testButton).toHaveText('Test connection');

    await testButton.click();
    await expect(testButton).toHaveText('Testing…');
    await expect(testButton).toHaveAttribute('aria-busy', 'true');
    await localRequestReceived;
    releaseLocalTest!();
    releaseLocalTest = null;
    await expect(page.locator('#ai-test-status')).toContainText('Connection succeeded');
    await expect(testButton).toHaveText('Test connection');

    // Saving an optional key on Local transitions button label to "Test key", removing returns to "Test connection"
    await page.locator('#ai-api-key-input').fill('local-optional-key-1234');
    await page.getByRole('button', { name: 'Save key' }).click();
    await expect(testButton).toHaveText('Test key');
    await page.getByRole('button', { name: 'Remove key' }).click();
    await expect(testButton).toHaveText('Test connection');

    // Custom provider with a very long URL wraps cleanly without overflowing notice or .ai-settings
    const longCustomUrl =
      'https://very-long-custom-openai-compatible-gateway-subdomain.internal.example.test/v1';
    await page.locator('#ai-provider-select').selectOption('custom');
    await expect(disclosureTitle).toHaveText('Before you connect:');
    await expect(testButton).toHaveText('Test connection');

    await page.locator('#ai-custom-url-input').fill(longCustomUrl);
    await page.locator('#ai-save-custom-url').click();
    await expect(page.locator('#ai-custom-first-request-notice')).toBeVisible();
    await expect(page.locator('#ai-custom-origin-preview')).toBeVisible();
    await expect(testButton).toHaveText('Test connection');

    const overflow = await page.evaluate(() => {
      const notice = document.querySelector('#ai-custom-first-request-notice') as HTMLElement | null;
      const settings = document.querySelector('.ai-settings') as HTMLElement | null;
      const preview = document.querySelector('#ai-custom-origin-preview') as HTMLElement | null;
      const noticeText = document.querySelector('#ai-custom-notice-text') as HTMLElement | null;
      return {
        noticeScrollWidth: notice?.scrollWidth ?? -1,
        noticeClientWidth: notice?.clientWidth ?? -1,
        settingsScrollWidth: settings?.scrollWidth ?? -1,
        settingsClientWidth: settings?.clientWidth ?? -1,
        previewColor: preview ? getComputedStyle(preview).color : '',
        noticeTextColor: noticeText ? getComputedStyle(noticeText).color : '',
        bodyFgColor: getComputedStyle(document.body).color,
      };
    });

    expect(overflow.noticeScrollWidth).toBeLessThanOrEqual(overflow.noticeClientWidth);
    expect(overflow.settingsScrollWidth).toBeLessThanOrEqual(overflow.settingsClientWidth);
    expect(overflow.previewColor).toBe(overflow.bodyFgColor);
    expect(overflow.noticeTextColor).toBe(overflow.bodyFgColor);

    await page.locator('#ai-custom-consent-checkbox').check();
    await expect(testButton).toBeEnabled();
    await expect(testButton).toHaveText('Test connection');

    await page.screenshot({ path: '/tmp/ai-settings-long-custom-url.png' });

    // Saving an optional key on Custom transitions button label to "Test key", removing returns to "Test connection"
    await page.locator('#ai-api-key-input').fill('custom-optional-key-5678');
    await page.getByRole('button', { name: 'Save key' }).click();
    await expect(testButton).toHaveText('Test key');
    await page.getByRole('button', { name: 'Remove key' }).click();
    await expect(testButton).toHaveText('Test connection');

    // Switching back to Anthropic restores key-oriented disclosure and button labels
    await page.locator('#ai-provider-select').selectOption('anthropic');
    await expect(disclosureTitle).toHaveText('Before you save a key:');
    await expect(testButton).toHaveText('Test key');

    offlineGuard.assertNoBlockedRequests();
  });
});
