import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppManifest } from '../packages/app/dist/index.js';
import { startReactNavigation } from '../packages/react/dist/index.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeReactRuntime() {
  return {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
  };
}

function makeResponse(pathname) {
  return new Response(`PAGE:${pathname}`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function makeParsedDocument(html) {
  const pathname = html.slice('PAGE:'.length);
  return {
    head: { querySelectorAll: () => [] },
    documentElement: { lang: 'en' },
    getElementById(id) {
      if (id === 'axrnet-root') return { innerHTML: `<main>${pathname}</main>` };
      if (id === '__AXRNET_DATA__') return { textContent: JSON.stringify({ pathname, props: { pathname } }) };
      return undefined;
    },
  };
}

function makeClick(anchor) {
  return {
    target: { closest: () => anchor },
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault() { this.defaultPrevented = true; },
  };
}

function waitFor(predicate, message) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > 1_000) return reject(new Error(message));
      setTimeout(check, 0);
    };
    check();
  });
}

test('stale React navigation cannot commit after a newer navigation or trigger a stale full-page fallback', async () => {
  const manifest = createAppManifest(['app/page.tsx', 'app/about/page.tsx', 'app/team/page.tsx']);
  const root = { innerHTML: '<main>Home</main>' };
  const documentListeners = new Map();
  const windowListeners = new Map();
  const assignments = [];
  const historyCalls = [];
  const location = {
    href: 'https://site.example/',
    origin: 'https://site.example',
    assign(url) { assignments.push(String(url)); },
    reload() { assignments.push('reload'); },
  };
  const doc = {
    head: { querySelectorAll: () => [], appendChild() {} },
    documentElement: { lang: 'en' },
    getElementById(id) { return id === 'axrnet-root' ? root : undefined; },
    importNode(node) { return node; },
    addEventListener(name, callback) { documentListeners.set(name, callback); },
    removeEventListener(name) { documentListeners.delete(name); },
    dispatchEvent() { return true; },
  };
  const win = {
    location,
    history: {
      pushState(state, _title, url) {
        historyCalls.push({ state, url: String(url) });
        location.href = String(url);
      },
      replaceState(state, _title, url) {
        historyCalls.push({ replace: true, state, url: String(url) });
        location.href = String(url);
      },
    },
    scrollX: 0,
    scrollY: 0,
    addEventListener(name, callback) { windowListeners.set(name, callback); },
    removeEventListener(name) { windowListeners.delete(name); },
    scrollTo() {},
  };

  const aboutResponse = deferred();
  const teamResponse = deferred();
  const aboutModule = deferred();
  let aboutModuleStarted = false;
  const fetcher = (input) => {
    const pathname = new URL(String(input)).pathname;
    if (pathname === '/about') return aboutResponse.promise;
    if (pathname === '/team') return teamResponse.promise;
    throw new Error(`Unexpected navigation ${pathname}`);
  };
  const hydratedRoutes = [];
  let unmounted = 0;
  const controller = startReactNavigation({
    React: makeReactRuntime(),
    ReactDOMClient: {
      hydrateRoot(_container, tree) {
        hydratedRoutes.push(tree);
        return { unmount() { unmounted += 1; } };
      },
    },
    manifest,
    document: doc,
    window: win,
    fetcher,
    parseDocument: makeParsedDocument,
    loadModule: async (file) => {
      if (file === 'app/about/page.tsx') {
        aboutModuleStarted = true;
        return aboutModule.promise;
      }
      return { default: (props) => ({ type: 'Page', props: { file, ...props } }) };
    },
    initialRoot: { unmount() { unmounted += 1; } },
  });

  const aboutAnchor = {
    href: 'https://site.example/about', target: '', dataset: {},
    relList: { contains: () => false }, hasAttribute: () => false,
  };
  const teamAnchor = {
    href: 'https://site.example/team', target: '', dataset: {},
    relList: { contains: () => false }, hasAttribute: () => false,
  };

  documentListeners.get('click')(makeClick(aboutAnchor));
  aboutResponse.resolve(makeResponse('/about'));
  await waitFor(() => aboutModuleStarted, 'The first route never began loading its module.');

  documentListeners.get('click')(makeClick(teamAnchor));
  teamResponse.resolve(makeResponse('/team'));
  await waitFor(() => root.innerHTML === '<main>/team</main>', 'The newer navigation did not commit.');

  // Let the superseded route's delayed module finish after /team has committed.
  aboutModule.resolve({ default: (props) => ({ type: 'Page', props }) });
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(root.innerHTML, '<main>/team</main>');
  assert.equal(location.href, 'https://site.example/team');
  assert.equal(hydratedRoutes.length, 1, 'only the current route should hydrate');
  assert.equal(historyCalls.length, 1, 'only the current route should update history');
  assert.deepEqual(assignments, [], 'superseded clicks must not force a document navigation');
  assert.equal(unmounted, 1, 'the previous React root should be unmounted once');

  controller.stop();
  assert.equal(documentListeners.size, 0);
  assert.equal(windowListeners.size, 0);
});
