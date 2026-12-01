import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const main = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function start({ saved = null, systemDark = false, blocked = false, matchMedia = true } = {}) {
  const storage = new Map(saved === null ? [] : [["sb_dark", saved]]);
  const classes = new Set();
  const listeners = new Set();
  const media = {
    matches: systemDark,
    addEventListener(type, fn) { assert.equal(type, "change"); listeners.add(fn); },
    removeEventListener(type, fn) { assert.equal(type, "change"); listeners.delete(fn); },
  };
  let options;
  const context = {
    document: { documentElement: { classList: {
      contains(name) { return classes.has(name); },
      toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); },
    } } },
    window: matchMedia ? { matchMedia: () => media } : {},
    localStorage: {
      getItem(key) { if (blocked) throw new Error("Blocked"); return storage.get(key) ?? null; },
      setItem(key, value) { if (blocked) throw new Error("Blocked"); storage.set(key, value); },
    },
    Vue: { createApp(value) { options = value; return { mount() {} }; } },
  };
  runInNewContext(bootstrap, context);
  runInNewContext(main, context);
  const app = options.data();
  // Exercise the actual app methods and theme watcher without a DOM dependency.
  let dark = app.dark;
  Object.defineProperty(app, "dark", {
    get() { return dark; },
    set(value) { dark = value; options.watch.dark.call(app, value); },
  });
  for (const [name, method] of Object.entries(options.methods)) app[name] = method.bind(app);
  app.$refs = {};
  app.$nextTick = (fn) => fn();
  options.mounted.call(app);
  return { app, classes, storage, listeners, options };
}

test("defaults to the system theme before app mounting", () => {
  for (const systemDark of [true, false]) {
    const { app, classes, storage } = start({ systemDark });
    assert.equal(app.dark, systemDark);
    assert.equal(classes.has("dark"), systemDark);
    assert.equal(storage.has("sb_dark"), false);
  }
});

test("saved light and dark preferences override the system", () => {
  for (const dark of [true, false]) {
    const { app, classes } = start({ saved: JSON.stringify(dark), systemDark: !dark });
    assert.equal(app.dark, dark);
    assert.equal(classes.has("dark"), dark);
  }
});

test("invalid stored preferences fall back to the system", () => {
  for (const saved of ["invalid", '"false"', "42", "{}", "null"]) {
    assert.equal(start({ saved, systemDark: true }).app.dark, true);
  }
});

test("toggle updates the page and persists both modes across reloads", () => {
  const { app, classes, storage } = start();
  for (const dark of [true, false]) {
    app.toggleTheme();
    assert.equal(app.dark, dark);
    assert.equal(classes.has("dark"), dark);
    assert.equal(storage.get("sb_dark"), JSON.stringify(dark));
    assert.equal(start({ saved: storage.get("sb_dark"), systemDark: !dark }).app.dark, dark);
  }
});

test("follows live system changes only until a manual choice", () => {
  const { app, listeners, storage, options } = start();
  const change = (matches) => listeners.forEach((fn) => fn({ matches }));
  change(true);
  assert.equal(app.dark, true);
  assert.equal(storage.has("sb_dark"), false);
  change(false);
  assert.equal(app.dark, false);
  app.toggleTheme();
  change(false);
  assert.equal(app.dark, true);
  options.beforeUnmount.call(app);
  assert.equal(listeners.size, 0);
});

test("saved preference ignores live system changes", () => {
  const { app, listeners } = start({ saved: "false" });
  listeners.forEach((fn) => fn({ matches: true }));
  assert.equal(app.dark, false);
});

test("blocked storage does not prevent theme changes", () => {
  const { app, classes } = start({ blocked: true, systemDark: true });
  assert.equal(app.dark, true);
  app.toggleTheme();
  assert.equal(classes.has("dark"), false);
});

test("missing matchMedia falls back to light and still allows toggling", () => {
  const { app } = start({ matchMedia: false });
  assert.equal(app.dark, false);
  app.toggleTheme();
  assert.equal(app.dark, true);
});

test("theme control exposes its state and the entry is bundled", () => {
  assert.match(html, /role="switch" :aria-checked="dark"/);
  assert.match(html, /aria-label="Dark mode"/);
  assert.match(html, /@click="toggleTheme"/);
  assert.match(html, /<script type="module" src="\.\/src\/main.js"><\/script>/);
});