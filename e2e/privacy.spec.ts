import { expect, test } from './fixtures';

interface RecordedCspViolation {
  violatedDirective: string;
  effectiveDirective: string;
  blockedURI: string;
}

test.describe('privacy and Content Security Policy', () => {
  test('loads with zero off-origin requests, strict security meta tags, and zero CSP violations', async ({
    page,
    baseURL,
  }) => {
    expect(baseURL).toBeDefined();
    const expectedOrigin = new URL(baseURL!).origin;

    const observedRequests: string[] = [];
    const offOriginRequests: string[] = [];
    const cspConsoleMessages: string[] = [];

    page.on('request', (request) => {
      const url = request.url();
      observedRequests.push(url);
      try {
        const parsed = new URL(url);
        if (parsed.origin !== expectedOrigin) {
          offOriginRequests.push(url);
        }
      } catch {
        offOriginRequests.push(url);
      }
    });

    page.on('console', (message) => {
      const text = message.text();
      if (/content security policy|csp/i.test(text)) {
        cspConsoleMessages.push(`${message.type()}: ${text}`);
      }
    });

    await page.addInitScript(() => {
      const violations: RecordedCspViolation[] = [];
      (window as unknown as { __cspViolations: RecordedCspViolation[] }).__cspViolations = violations;
      document.addEventListener('securitypolicyviolation', (event) => {
        violations.push({
          violatedDirective: event.violatedDirective,
          effectiveDirective: event.effectiveDirective,
          blockedURI: event.blockedURI,
        });
      });
    });

    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page).toHaveTitle('Katha');

    expect(observedRequests.length).toBeGreaterThan(0);
    expect(offOriginRequests).toEqual([]);
    expect(cspConsoleMessages).toEqual([]);

    const cspMeta = page.locator('head meta[http-equiv="Content-Security-Policy"]');
    await expect(cspMeta).toHaveCount(1);
    const cspContent = (await cspMeta.getAttribute('content')) ?? '';

    const directives = new Map<string, string>();
    for (const rawDirective of cspContent.split(';')) {
      const trimmed = rawDirective.trim();
      if (!trimmed) continue;
      const [name, ...values] = trimmed.split(/\s+/);
      if (name) {
        directives.set(name.toLowerCase(), values.join(' '));
      }
    }

    expect(directives.get('default-src')).toBe("'self'");
    expect(directives.get('script-src')).toBe("'self'");
    expect(directives.get('style-src')).toBe("'self' blob:");
    expect(directives.get('connect-src')).toBe(
      "'self' https://api.anthropic.com https://api.openai.com https://generativelanguage.googleapis.com https://api.stability.ai https://openrouter.ai https://api.groq.com https://api.mistral.ai https://api.deepseek.com https://api.x.ai https://api.together.xyz http://localhost:* http://127.0.0.1:*",
    );
    expect(directives.get('base-uri')).toBe("'self'");
    expect(directives.get('form-action')).toBe("'self'");
    expect(directives.get('object-src')).toBe("'none'");
    expect(directives.get('img-src')).toBe("'self' blob: data:");
    expect(directives.get('font-src')).toBe("'self' blob: data:");
    expect(directives.get('frame-src')).toBe('blob:');
    expect(directives.get('media-src')).toBe('blob:');
    expect(directives.has('frame-ancestors')).toBe(false);
    expect(directives.has('report-uri')).toBe(false);
    expect(directives.has('sandbox')).toBe(false);

    const referrerMeta = page.locator('head meta[name="referrer"]');
    await expect(referrerMeta).toHaveCount(1);
    await expect(referrerMeta).toHaveAttribute('content', 'no-referrer');

    const violations = await page.evaluate(
      () => (window as unknown as { __cspViolations: RecordedCspViolation[] }).__cspViolations,
    );
    expect(violations).toEqual([]);
  });

  test('actively blocks off-origin fetch requests via Content Security Policy', async ({ page }) => {
    await page.goto('/');

    const result = await page.evaluate(async () => {
      const violationPromise = new Promise<RecordedCspViolation>((resolve) => {
        document.addEventListener(
          'securitypolicyviolation',
          (event) => {
            resolve({
              violatedDirective: event.violatedDirective,
              effectiveDirective: event.effectiveDirective,
              blockedURI: event.blockedURI,
            });
          },
          { once: true },
        );
      });

      let rejected = false;
      try {
        await fetch('https://example.com/telemetry');
      } catch {
        rejected = true;
      }

      const violation = await violationPromise;
      return { rejected, violation };
    });

    expect(result.rejected).toBe(true);
    expect(result.violation.effectiveDirective).toBe('connect-src');
    expect(result.violation.blockedURI).toBe('https://example.com/telemetry');
  });

  test('actively blocks inline <style> elements on the parent document via Content Security Policy', async ({
    page,
  }) => {
    await page.goto('/');

    const result = await page.evaluate(async () => {
      const violationPromise = new Promise<RecordedCspViolation>((resolve) => {
        document.addEventListener(
          'securitypolicyviolation',
          (event) => {
            resolve({
              violatedDirective: event.violatedDirective,
              effectiveDirective: event.effectiveDirective,
              blockedURI: event.blockedURI,
            });
          },
          { once: true },
        );
      });

      const probe = document.createElement('div');
      probe.id = 'csp-inline-style-probe';
      document.body.appendChild(probe);

      const inlineStyle = document.createElement('style');
      inlineStyle.textContent = '#csp-inline-style-probe { color: rgb(255, 0, 128) !important; }';
      document.head.appendChild(inlineStyle);

      const violation = await violationPromise;
      const computedColor = getComputedStyle(probe).color;
      probe.remove();
      inlineStyle.remove();

      return { violation, computedColor };
    });

    expect(result.violation.effectiveDirective).toMatch(/^style-src(?:-elem)?$/);
    expect(result.violation.blockedURI).toBe('inline');
    expect(result.computedColor).not.toBe('rgb(255, 0, 128)');
  });
});
