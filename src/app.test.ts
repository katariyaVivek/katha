import { describe, expect, it } from 'vitest';
import { appTitle } from './app';

describe('appTitle', () => {
  it('names the app', () => {
    expect(appTitle()).toBe('Katha');
  });
});
