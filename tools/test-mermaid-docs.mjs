import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import vm from 'node:vm';

const VALID_MERMAID_HEADERS = [
  /^flowchart\s+(TB|TD|BT|RL|LR)\b/,
  /^graph\s+(TB|TD|BT|RL|LR)\b/,
  /^sequenceDiagram\b/,
  /^stateDiagram(-v2)?\b/,
  /^classDiagram(-v2)?\b/,
  /^erDiagram\b/,
  /^gantt\b/,
  /^pie\b/,
  /^journey\b/,
  /^gitGraph\b/,
  /^mindmap\b/,
  /^timeline\b/,
  /^xychart-beta\b/,
];

function walkMarkdownFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === '.git' ||
      entry.name === 'external' ||
      entry.name === 'node_modules' ||
      entry.name === 'target' ||
      entry.name.startsWith('build')
    ) {
      continue;
    }
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkMarkdownFiles(fullPath));
    } else if (entry.name.endsWith('.md')) {
      results.push(fullPath);
    }
  }
  return results;
}

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...names) => names.forEach((n) => set.add(n)),
    remove: (...names) => names.forEach((n) => set.delete(n)),
    contains: (name) => set.has(name),
    setAll: (names) => {
      set.clear();
      names.forEach((n) => set.add(n));
    },
  };
}

test('GIVEN doc/theme/js/mermaid-load.js WHEN Mermaid CDN finishes loading after window.load THEN it initializes with startOnLoad: false, normalizes language-mermaid blocks, calls mermaid.run, and re-renders on theme changes', async () => {
  const loaderCode = readFileSync('doc/theme/js/mermaid-load.js', 'utf8');

  const preMermaid = {
    classList: createClassList(['mermaid']),
    dataset: {},
    textContent: 'flowchart LR\n  A --> B',
    attrs: new Map(),
    removeAttribute(k) {
      this.attrs.delete(k);
    },
  };

  const preFallback = {
    classList: createClassList([]),
    dataset: {},
    textContent: '',
    attrs: new Map(),
    removeAttribute(k) {
      this.attrs.delete(k);
    },
  };
  const codeFallback = {
    parentElement: preFallback,
    textContent: 'sequenceDiagram\n  Alice->>Bob: Hi',
  };

  const allPres = [preMermaid, preFallback];
  const htmlClassList = createClassList(['ayu']);
  let appendedScript = null;
  let mutationCallback = null;

  const initCalls = [];
  const runCalls = [];

  const mockWindow = {
    mermaid: {
      initialize(cfg) {
        initCalls.push({ startOnLoad: cfg.startOnLoad, theme: cfg.theme });
      },
      async run(opts) {
        runCalls.push({
          count: opts.nodes.length,
          sources: Array.from(opts.nodes, (n) => n.textContent),
        });
        for (const n of opts.nodes) {
          n.attrs.set('data-processed', 'true');
          n.textContent = '<svg></svg>';
        }
      },
    },
  };

  const mockDocument = {
    readyState: 'complete',
    documentElement: { classList: htmlClassList },
    head: {
      appendChild(el) {
        appendedScript = el;
      },
    },
    createElement(tag) {
      return { tag, src: '', onload: null };
    },
    addEventListener() {
      throw new Error('Should not wait for DOMContentLoaded when readyState is complete');
    },
    querySelectorAll(selector) {
      if (selector === 'pre > code.language-mermaid') {
        return preFallback.classList.contains('mermaid') ? [] : [codeFallback];
      }
      if (selector === '.mermaid') {
        return allPres.filter((el) => el.classList.contains('mermaid'));
      }
      return [];
    },
  };

  class MockMutationObserver {
    constructor(cb) {
      mutationCallback = cb;
    }
    observe() {}
  }

  const sandbox = {
    window: mockWindow,
    document: mockDocument,
    MutationObserver: MockMutationObserver,
  };
  vm.runInNewContext(loaderCode, sandbox, { filename: 'doc/theme/js/mermaid-load.js' });

  assert.ok(appendedScript, 'Expected mermaid-load.js to append a script element to document.head');
  assert.match(appendedScript.src, /^https:\/\/cdn\.jsdelivr\.net\/npm\/mermaid@/);
  assert.equal(typeof appendedScript.onload, 'function');

  // Simulate async CDN script load completing after document.readyState === 'complete'
  appendedScript.onload();
  await new Promise((r) => setImmediate(r));

  assert.equal(initCalls.length, 1);
  assert.deepEqual(initCalls[0], { startOnLoad: false, theme: 'dark' });
  assert.equal(runCalls.length, 1);
  assert.equal(runCalls[0].count, 2);
  assert.deepEqual(runCalls[0].sources, [
    'flowchart LR\n  A --> B',
    'sequenceDiagram\n  Alice->>Bob: Hi',
  ]);
  assert.equal(preFallback.classList.contains('mermaid'), true);

  // Simulate mdBook switching to light theme
  htmlClassList.setAll(['light']);
  assert.equal(typeof mutationCallback, 'function');
  mutationCallback();
  await new Promise((r) => setImmediate(r));

  assert.equal(initCalls.length, 2);
  assert.deepEqual(initCalls[1], { startOnLoad: false, theme: 'default' });
  assert.equal(runCalls.length, 2);
  assert.deepEqual(runCalls[1].sources, [
    'flowchart LR\n  A --> B',
    'sequenceDiagram\n  Alice->>Bob: Hi',
  ]);
});

test('GIVEN mdBook configuration and CSP WHEN audited THEN mermaid-load.js is registered and jsDelivr CDN is allowed', () => {
  const bookToml = readFileSync('doc/book.toml.in', 'utf8');
  assert.match(bookToml, /theme\/js\/mermaid-load\.js/);

  const postinstall = JSON.parse(readFileSync('doc/postinstall.json', 'utf8'));
  const cspEntry = postinstall.find((entry) => entry.method === 'setcsp');
  assert.ok(cspEntry, 'Expected setcsp entry in doc/postinstall.json');
  assert.match(cspEntry.data.csp, /script-src[^;]*cdn\.jsdelivr\.net/);
});

function stripFencedCodeBlocks(markdown) {
  const lines = markdown.split('\n');
  const kept = [];
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) {
      kept.push(line);
    }
  }
  return kept.join('\n');
}

function stripInlineCodeSpans(markdown) {
  return markdown.replace(/`[^`\n]+`/g, '');
}

test('GIVEN Markdown documentation with Mermaid blocks WHEN audited THEN all fences are closed, non-empty, start with a valid Mermaid diagram type, and reuse no node label across distinct IDs', () => {
  const files = walkMarkdownFiles('.');
  let totalBlocks = 0;

  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split('\n');
    let inMermaid = false;
    let startLine = 0;
    let body = [];

    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!inMermaid && trimmed === '```mermaid') {
        inMermaid = true;
        startLine = i + 1;
        body = [];
      } else if (inMermaid && trimmed.startsWith('```')) {
        inMermaid = false;
        totalBlocks += 1;
        const firstLine = body.map((l) => l.trim()).find((l) => l.length > 0 && !l.startsWith('%%'));
        assert.ok(firstLine, `${file}:${startLine}: empty mermaid block`);
        const isValidHeader = VALID_MERMAID_HEADERS.some((re) => re.test(firstLine));
        assert.ok(
          isValidHeader,
          `${file}:${startLine}: unrecognized Mermaid diagram header "${firstLine}"`,
        );

        if (/^(flowchart|graph)\s+/.test(firstLine)) {
          const labelToId = new Map();
          const nodeDefRe = /\b([A-Za-z0-9_]+)\s*(?:\["([^"]+)"\]|\[([^\[\]]+)\])/g;
          for (const blockLine of body) {
            if (/^\s*(subgraph|end|%%|style|classDef|class|click|linkStyle)\b/.test(blockLine)) {
              continue;
            }
            for (const match of blockLine.matchAll(nodeDefRe)) {
              const id = match[1];
              const label = (match[2] ?? match[3]).trim();
              if (labelToId.has(label) && labelToId.get(label) !== id) {
                assert.fail(
                  `${file}:${startLine}: duplicate Mermaid node label "${label}" assigned to both "${labelToId.get(label)}" and "${id}"`,
                );
              }
              labelToId.set(label, id);
            }
          }
        }
      } else if (inMermaid) {
        body.push(lines[i]);
      }
    }

    assert.equal(inMermaid, false, `${file}:${startLine}: unclosed \`\`\`mermaid fence`);
  }

  assert.ok(totalBlocks > 0, 'Expected at least one mermaid block in repository documentation');
});

test('GIVEN mdBook doc/src chapters with {{#include ...}} directives WHEN audited THEN every include target and relative Markdown link resolves from the chapter directory', () => {
  const chapterFiles = walkMarkdownFiles('doc/src');
  let includeCount = 0;

  for (const chapterFile of chapterFiles) {
    const chapterDir = dirname(chapterFile);
    const cleanedChapter = stripFencedCodeBlocks(readFileSync(chapterFile, 'utf8'));
    for (const includeMatch of cleanedChapter.matchAll(/\{\{#include\s+([^}\s]+)\s*\}\}/g)) {
      includeCount += 1;
      const includeRel = includeMatch[1].split(':')[0];
      const includedPath = resolve(chapterDir, includeRel);
      assert.ok(
        existsSync(includedPath),
        `${chapterFile}: {{#include ${includeMatch[1]}}} points to missing file "${includedPath}"`,
      );

      if (!includedPath.endsWith('.md')) {
        continue;
      }

      const includedClean = stripInlineCodeSpans(
        stripFencedCodeBlocks(readFileSync(includedPath, 'utf8')),
      );
      for (const linkMatch of includedClean.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
        const rawTarget = linkMatch[1].trim().split(/\s+/)[0].replace(/^<|>$/g, '');
        if (!rawTarget || rawTarget.startsWith('#') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawTarget)) {
          continue;
        }
        const relFileTarget = rawTarget.split('#')[0];
        if (!relFileTarget) {
          continue;
        }
        const resolvedLink = resolve(chapterDir, relFileTarget);
        assert.ok(
          existsSync(resolvedLink),
          `${chapterFile} includes ${includedPath} with broken mdBook-relative link "${rawTarget}" (resolved "${resolvedLink}")`,
        );
      }
    }
  }

  assert.ok(includeCount > 0, 'Expected at least one {{#include ...}} directive under doc/src');
});
