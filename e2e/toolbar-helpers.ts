import type { Page } from '@playwright/test';

export async function openMoreMenu(page: Page): Promise<void> {
  const menu = page.locator('#reader-more-menu');
  if (!(await menu.isVisible())) {
    await page.locator('#more-menu-button').click();
    await menu.waitFor({ state: 'visible' });
  }
}

export async function toggleReadingSettings(page: Page): Promise<void> {
  await openMoreMenu(page);
  await page.locator('#typography-toggle').click();
}

export async function openReadingSettings(page: Page): Promise<void> {
  const panel = page.locator('#typography-panel');
  if (!(await panel.isVisible())) {
    await toggleReadingSettings(page);
  }
}

export async function closeReadingSettings(page: Page): Promise<void> {
  const panel = page.locator('#typography-panel');
  if (await panel.isVisible()) {
    await toggleReadingSettings(page);
  }
}

export async function selectReadingLayout(page: Page, layout: 'scrolled' | 'paginated'): Promise<void> {
  await openMoreMenu(page);
  await page.locator(layout === 'paginated' ? '#layout-paginated' : '#layout-scrolled').click();
}

export async function toggleNotesPanel(page: Page): Promise<void> {
  const barBtn = page.locator('#notes-toggle');
  if (await barBtn.isVisible()) {
    await barBtn.click();
  } else {
    await openMoreMenu(page);
    await page.locator('#menu-notes-toggle').click();
  }
}

export async function openNotesTab(page: Page, tab: 'bookmarks' | 'highlights'): Promise<void> {
  const panel = page.locator('#notes-panel');
  if (!(await panel.isVisible())) {
    await toggleNotesPanel(page);
    await panel.waitFor({ state: 'visible' });
  }
  const tabBtn = page.locator(tab === 'bookmarks' ? '#notes-tab-bookmarks' : '#notes-tab-highlights');
  if ((await tabBtn.getAttribute('aria-selected')) !== 'true') {
    await tabBtn.click();
  }
}

export async function clickIllustrateScene(page: Page): Promise<void> {
  await openMoreMenu(page);
  await page.locator('#illustrate-scene-button').click();
}

export async function toggleWhosWho(page: Page): Promise<void> {
  const barBtn = page.locator('#whos-who-toggle');
  if (await barBtn.isVisible()) {
    await barBtn.click();
  } else {
    await openMoreMenu(page);
    await page.locator('#menu-whos-who-toggle').click();
  }
}

export async function toggleSearch(page: Page): Promise<void> {
  const barBtn = page.locator('#search-toggle');
  if (await barBtn.isVisible()) {
    await barBtn.click();
  } else {
    await openMoreMenu(page);
    await page.locator('#menu-search-toggle').click();
  }
}

export async function toggleReadAloud(page: Page): Promise<void> {
  const barBtn = page.locator('#read-aloud-toggle');
  if (await barBtn.isVisible()) {
    await barBtn.click();
  } else {
    await openMoreMenu(page);
    await page.locator('#menu-read-aloud-toggle').click();
  }
}

export async function toggleReadAloudSettings(page: Page): Promise<void> {
  const barBtn = page.locator('#read-aloud-settings-toggle');
  if (await barBtn.isVisible()) {
    await barBtn.click();
  } else {
    await openMoreMenu(page);
    await page.locator('#menu-read-aloud-settings-toggle').click();
  }
}
