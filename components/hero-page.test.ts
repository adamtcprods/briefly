import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext, type AppRouterInstance } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import HeroPage from './hero-page';
import HeroWorkspacePreview from './hero-workspace-preview';
import { LoginView } from './login-view';

const mockRouter: AppRouterInstance = {
  back: () => {},
  bfcacheId: '',
  forward: () => {},
  prefetch: () => {},
  push: () => {},
  refresh: () => {},
  replace: () => {},
};

describe('HeroPage', () => {
  test('renders primary calls to action, navigation, and project-grounded sections', () => {
    const html = renderToStaticMarkup(createElement(HeroPage));

    expect(html).toContain('Read with clarity. Trace every answer.');
    expect(html).toContain('href="/login"');
    expect(html).toContain('href="/login?mode=signup"');
    expect(html).toContain('href="#workflow"');
    expect(html).toContain('href="#capabilities"');
    expect(html).toContain('href="#privacy"');
    expect(html).toContain('Local OCR for scanned PDFs');
    expect(html).toContain('25 MiB · 500 pages · 120 s');
  });

  test('renders the interactive citation preview with default source details', () => {
    const html = renderToStaticMarkup(createElement(HeroWorkspacePreview));

    expect(html).toContain('Watershed Restoration Study');
    expect(html).toContain('urban-watershed-field-notes.pdf');
    expect(html).toContain('[1, p. 14]');
    expect(html).toContain('[2, p. 3]');
    expect(html).toContain('[3, 01:42]');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-selected="true"');
  });
});

describe('LoginView', () => {
  test('supports both sign-in and sign-up initial modes and links back home', () => {
    const renderLogin = (initialSignup: boolean) =>
      renderToStaticMarkup(
        createElement(
          AppRouterContext.Provider,
          { value: mockRouter },
          createElement(LoginView, { initialSignup }),
        ),
      );

    const signInHtml = renderLogin(false);
    const signUpHtml = renderLogin(true);

    expect(signInHtml).toContain('href="/"');
    expect(signInHtml).toContain('Welcome back');
    expect(signUpHtml).toContain('Create an account');
    expect(signUpHtml).toContain('Start a notebook for your research.');
  });
});
