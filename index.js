/**
 * v1.12.3 (P8.4) — plugin entry facade.
 *
 * The implementation lives in ./plugin.js; the browser/config projection in ./host/uiConfig.js.
 * This file exists so the host keeps a single import entry point, and so `export *` keeps
 * every public symbol reachable from 'index.js' (tests and profile config rely on it).
 *
 * No build step: the host loads ESM directly, so esbuild would only add a dependency and a
 * generated artifact for zero runtime gain.
 */
export * from './plugin.js';
