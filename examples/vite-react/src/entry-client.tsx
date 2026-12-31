import React from 'react';
import { hydrateRoot } from 'react-dom/client';
import { createAppManifest, type AppRouteModule } from '@axrnet/app';
import { hydrateReactRoute, readHydrationState, startReactNavigation } from '@axrnet/react';
import './styles.css';

async function bootstrapAxrnetClient(): Promise<void> {
  const modules = {
    ...import.meta.glob('/app/**/page.{js,jsx,ts,tsx,mjs}'),
    ...import.meta.glob('/app/**/layout.{js,jsx,ts,tsx,mjs}'),
    ...import.meta.glob('/app/**/loading.{js,jsx,ts,tsx,mjs}'),
    ...import.meta.glob('/app/**/error.{js,jsx,ts,tsx,mjs}'),
    ...import.meta.glob('/app/**/not-found.{js,jsx,ts,tsx,mjs}'),
    ...import.meta.glob('/app/**/template.{js,jsx,ts,tsx,mjs}'),
  };
  const manifest = createAppManifest(Object.keys(modules).map((file) => file.replace(/^\//, '')));
  const state = readHydrationState<{ pathname: string; props: unknown }>(document);
  const container = document.getElementById('axrnet-root');

  if (!state || !container) return;

  const loadModule = async (file: string): Promise<AppRouteModule> => {
    const loader = modules['/' + file as keyof typeof modules] as (() => Promise<unknown>) | undefined;
    if (!loader) throw new Error(`AXRNET client module not found: ${file}`);
    return await loader() as AppRouteModule;
  };

  const root = await hydrateReactRoute({
    React,
    ReactDOMClient: { hydrateRoot },
    manifest,
    pathname: state.pathname,
    container,
    props: state.props,
    loadModule,
  });

  startReactNavigation({
    React,
    ReactDOMClient: { hydrateRoot },
    manifest,
    loadModule,
    initialRoot: root,
    prefetch: 'intent',
  });
}

// Keep the browser entry compatible with Vite's default browser targets, which
// do not all support top-level await. Errors are surfaced without aborting module evaluation.
void bootstrapAxrnetClient().catch((error: unknown) => {
  console.error('[AXRNET] Client bootstrap failed:', error);
});
