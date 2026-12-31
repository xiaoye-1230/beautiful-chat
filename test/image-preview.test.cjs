const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { dirname, resolve } = require("node:path");
const test = require("node:test");
const { runInThisContext } = require("node:vm");
const ts = require("typescript");

function loadImagePreview() {
  const filename = resolve(__dirname, "..", "client/components/image-preview.tsx");
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const mod = { exports: {} };
  const realRequire = createRequire(filename);
  const localRequire = (id) => {
    if (id === "react-native") {
      return {
        View: "View",
        Text: "Text",
        Pressable: "Pressable",
        StyleSheet: { create: (styles) => styles },
      };
    }
    if (id === "@getpaseo/plugin/client/ui") return { Markdown: "Markdown" };
    if (id === "./glyph") return { Glyph: "Glyph" };
    if (id === "./theme-tokens") return { radius: { block: 8, chip: 5 } };
    if (id === "./selection") return { unselectable: {} };
    if (id === "../markdown-image-source") {
      return { markdownImage: (uri, alt) => `![${alt}](${uri})` };
    }
    return realRequire(id);
  };
  runInThisContext(`(function(require,module,exports){${compiled}\n})`, { filename })(
    localRequire,
    mod,
    mod.exports,
  );
  return mod.exports;
}

test("formatImageLabel shortens content-hash and UUID filenames while keeping real names", () => {
  const { formatImageLabel } = loadImagePreview();
  assert.equal(
    formatImageLabel("d978cb0a7b80b7ac4016d49cf3f1193233c299747d7c7801b955075ffb3f42b2.jpg"),
    "图片",
  );
  assert.equal(
    formatImageLabel("/tmp/550e8400-e29b-41d4-a716-446655440000.png"),
    "图片",
  );
  assert.equal(formatImageLabel("/tmp/架构图.png"), "架构图.png");
  assert.equal(formatImageLabel("overview-demo.jpg"), "overview-demo.jpg");
});

test("computeImagePreviewBox fits landscape and tall portrait images cleanly in single and compact modes", () => {
  const { computeImagePreviewBox } = loadImagePreview();

  const landscapeSingle = computeImagePreviewBox(1440, 900, false);
  assert.equal(landscapeSingle.frameWidth, 400);
  assert.equal(landscapeSingle.frameHeight, 250);
  assert.equal(landscapeSingle.cardWidth, 416);

  const portraitSingle = computeImagePreviewBox(1393, 1999, false);
  assert.equal(portraitSingle.frameHeight, 250);
  assert.ok(portraitSingle.frameWidth < 200);
  assert.equal(portraitSingle.cardWidth, 220);

  const landscapeCompact = computeImagePreviewBox(1440, 900, true);
  assert.equal(landscapeCompact.frameWidth, 220);
  assert.equal(landscapeCompact.frameHeight, 138);
  assert.equal(landscapeCompact.cardWidth, 232);

  const portraitCompact = computeImagePreviewBox(1393, 1999, true);
  assert.equal(portraitCompact.frameHeight, 155);
  assert.ok(portraitCompact.frameWidth < 120);
  assert.equal(portraitCompact.cardWidth, 172);
});
