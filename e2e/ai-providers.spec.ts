import type { Page } from '@playwright/test';
import { getTextAiProviderOption } from '../src/ai/text-provider-catalog';
import { buildZipBuffer, ZIP_METHOD_DEFLATE, ZIP_METHOD_STORE } from '../test/security/zip-builder';
import { runThemeMatrixAxeSweep } from './a11y';
import { expect, test } from './fixtures';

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
  await page.getByRole('button', { name: 'Reading settings' }).click();
  await page.getByRole('tab', { name: 'AI' }).click();
  await expect(page.locator('#ai-provider-select')).toBeVisible();
}

const CLOUD_PROVIDERS = [
  {
    id: 'anthropic',
    key: 'sk-ant-e2e-multi-1111',
    authHeader: 'x-api-key',
    expectedAuth: 'sk-ant-e2e-multi-1111',
  },
  {
    id: 'openai',
    key: 'sk-proj-e2e-multi-2222',
    authHeader: 'authorization',
    expectedAuth: 'Bearer sk-proj-e2e-multi-2222',
  },
  {
    id: 'google',
    key: 'AIzaSyE2eGeminiHeaderOnly3333',
    authHeader: 'x-goog-api-key',
    expectedAuth: 'AIzaSyE2eGeminiHeaderOnly3333',
  },
  {
    id: 'openrouter',
    key: 'sk-or-v1-e2e-multi-4444',
    authHeader: 'authorization',
    expectedAuth: 'Bearer sk-or-v1-e2e-multi-4444',
  },
  {
    id: 'groq',
    key: 'gsk_e2e_multi_5555555555',
    authHeader: 'authorization',
    expectedAuth: 'Bearer gsk_e2e_multi_5555555555',
  },
  {
    id: 'mistral',
    key: 'mistral-e2e-multi-6666',
    authHeader: 'authorization',
    expectedAuth: 'Bearer mistral-e2e-multi-6666',
  },
  {
    id: 'deepseek',
    key: 'deepseek-e2e-multi-7777',
    authHeader: 'authorization',
    expectedAuth: 'Bearer deepseek-e2e-multi-7777',
  },
  {
    id: 'xai',
    key: 'xai-e2e-multi-8888888888',
    authHeader: 'authorization',
    expectedAuth: 'Bearer xai-e2e-multi-8888888888',
  },
  {
    id: 'together',
    key: 'together-e2e-multi-9999',
    authHeader: 'authorization',
    expectedAuth: 'Bearer together-e2e-multi-9999',
  },
].map((entry) => {
  const option = getTextAiProviderOption(entry.id as Parameters<typeof getTextAiProviderOption>[0]);
  const url =
    entry.id === 'google'
      ? `${option.endpoint}/${encodeURIComponent(option.defaultModel)}:generateContent`
      : option.endpoint;
  return {
    ...entry,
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

    // Self-hosted note is visible in Settings > AI
    await expect(page.locator('#ai-self-hosted-note')).toBeVisible();
    await expect(page.locator('#ai-self-hosted-note')).toContainText(/self-hosted copy/i);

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

    await page.getByRole('button', { name: 'Reading settings' }).click();
    await page.getByRole('button', { name: "Who's who" }).click();
    await expect(page.locator('#whos-who-panel')).toBeVisible();
    await expect(page.locator('#whos-who-panel')).toContainText('Captain Rowan');
    await expect(page.locator('#whos-who-panel')).toContainText('Local model description: keeps watch at the pier.');
    expect(localRequests).toBeGreaterThanOrEqual(2);

    offlineGuard.assertNoBlockedRequests();
  });

  test('passes axe accessibility sweep across all 5 themes for cloud and local AI settings', async ({
    page,
    offlineGuard,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSampleBookAndAiTab(page);

    // Switch to Local model so host/port/help/self-hosted-note are all visible for theme contrast sweep
    await page.locator('#ai-provider-select').selectOption('local');
    await expect(page.locator('#ai-local-config')).toBeVisible();

    await runThemeMatrixAxeSweep(page, testInfo, 'theme-matrix Settings › AI (Local model)', {
      beforeScan: async (p) => {
        await expect(p.locator('#ai-local-config')).toBeVisible();
      },
    });

    offlineGuard.assertNoBlockedRequests();
  });
});
