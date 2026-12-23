import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const LATEX_DOC_FILES = [
  'compliance.md',
  'doc/MUABASE_SPEC.md',
  'doc/src/specifications/blockchain/tapos.md',
  'blueprints/beli-competitor.md',
  'blueprints/irfan-markets.md',
  'blueprints/mizanvest.md',
  'packages/user/Groups/README.md',
];

function stripTextCommands(expr) {
  let out = '';
  let i = 0;
  while (i < expr.length) {
    if (expr.startsWith('\\text{', i) || expr.startsWith('\\texttt{', i)) {
      const openIdx = expr.indexOf('{', i);
      let depth = 1;
      let j = openIdx + 1;
      while (j < expr.length && depth > 0) {
        if (expr[j] === '\\') {
          j += 2;
          continue;
        }
        if (expr[j] === '{') depth += 1;
        else if (expr[j] === '}') depth -= 1;
        j += 1;
      }
      i = j;
      continue;
    }
    out += expr[i];
    i += 1;
  }
  return out;
}

function validateMathExpression(expr, label) {
  // Check balanced braces (ignoring escaped \{ and \})
  let braceDepth = 0;
  for (let i = 0; i < expr.length; i += 1) {
    if (expr[i] === '\\') {
      i += 1;
      continue;
    }
    if (expr[i] === '{') braceDepth += 1;
    else if (expr[i] === '}') braceDepth -= 1;
    assert.ok(braceDepth >= 0, `${label}: unexpected closing '}' in ${expr}`);
  }
  assert.equal(braceDepth, 0, `${label}: unbalanced braces in ${expr}`);

  // Check balanced \left and \right delimiters
  const leftCount = (expr.match(/\\left\b/g) || []).length;
  const rightCount = (expr.match(/\\right\b/g) || []).length;
  assert.equal(leftCount, rightCount, `${label}: unbalanced \\left/\\right in ${expr}`);

  // Check balanced \begin{env} and \end{env}
  const envStack = [];
  for (const m of expr.matchAll(/\\(begin|end)\{([a-zA-Z*]+)\}/g)) {
    if (m[1] === 'begin') {
      envStack.push(m[2]);
    } else {
      const open = envStack.pop();
      assert.equal(open, m[2], `${label}: mismatched \\end{${m[2]}} (expected ${open ?? 'none'})`);
    }
  }
  assert.equal(envStack.length, 0, `${label}: unclosed environment(s): ${envStack.join(', ')}`);

  // Forbid underscores (including \_) inside text-mode commands, because CommonMark unescapes \_ -> _
  // before KaTeX/MathJax runs, triggering "'_' allowed only in math mode".
  for (const m of expr.matchAll(/\\(text|texttt|mathrm|mathbf|textit)\{([^{}]*)\}/g)) {
    assert.ok(
      !m[2].includes('_'),
      `${label}: underscore inside \\${m[1]}{${m[2]}} causes "'_' allowed only in math mode" after Markdown unescaping`,
    );
  }

  // Check non-ASCII characters and thousands commas outside \text{...}
  const mathOnly = stripTextCommands(expr);
  for (const ch of mathOnly) {
    assert.ok(
      ch.codePointAt(0) <= 127,
      `${label}: non-ASCII character '${ch}' in math mode outside \\text{...}`,
    );
  }
  assert.ok(
    !/\d,\d{3}/.test(mathOnly),
    `${label}: use {,} for thousands separator in math mode: ${expr}`,
  );
}

test('GIVEN Markdown documentation with LaTeX WHEN audited THEN delimiters, fences, environments, and math-mode tokens are valid for GitHub GFM and mdBook', () => {
  for (const file of LATEX_DOC_FILES) {
    assert.ok(existsSync(file), `Missing audited file: ${file}`);
    const lines = readFileSync(file, 'utf8').split('\n');

    let inCodeBlock = false;
    let inDisplayMath = false;
    let displayMathStart = 0;
    let displayMathLines = [];

    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineNo = idx + 1;
      const line = lines[idx];

      if (/^\s*```/.test(line)) {
        assert.ok(!inDisplayMath, `${file}:${lineNo}: code fence opened inside unclosed $$ block`);
        inCodeBlock = !inCodeBlock;
        continue;
      }
      if (inCodeBlock) continue;

      const noInlineCode = line.replace(/`[^`]*`/g, '');

      // Disallow double-escaped mdBook-only delimiters \\( ... \\) and \\[ ... \\]
      assert.ok(
        !/\\\\[\(\)\[\]]/.test(noInlineCode),
        `${file}:${lineNo}: use $...$ or $$...$$ instead of double-escaped \\\\( / \\\\[ delimiters`,
      );

      if (noInlineCode.includes('$$')) {
        assert.equal(
          noInlineCode.trim(),
          '$$',
          `${file}:${lineNo}: display math fence '$$' must appear on its own line`,
        );

        if (!inDisplayMath) {
          inDisplayMath = true;
          displayMathStart = lineNo;
          displayMathLines = [];
          if (idx > 0) {
            assert.equal(
              lines[idx - 1].trim(),
              '',
              `${file}:${lineNo}: opening '$$' must be preceded by a blank line`,
            );
          }
        } else {
          inDisplayMath = false;
          validateMathExpression(
            displayMathLines.join('\n'),
            `${file}:${displayMathStart}-${lineNo}`,
          );
          if (idx + 1 < lines.length) {
            assert.equal(
              lines[idx + 1].trim(),
              '',
              `${file}:${lineNo}: closing '$$' must be followed by a blank line`,
            );
          }
        }
        continue;
      }

      if (inDisplayMath) {
        displayMathLines.push(line);
        continue;
      }

      // Check inline $...$ spans on non-display lines
      // Replace escaped \$ first so currency signs do not interfere
      const unescaped = noInlineCode.replace(/\\\$/g, '');
      const dollarIndices = [];
      for (let i = 0; i < unescaped.length; i += 1) {
        if (unescaped[i] === '$') dollarIndices.push(i);
      }
      assert.equal(
        dollarIndices.length % 2,
        0,
        `${file}:${lineNo}: odd number of unescaped '$' signs (escape currency as \\$)`,
      );
      for (let i = 0; i < dollarIndices.length; i += 2) {
        const expr = unescaped.slice(dollarIndices[i] + 1, dollarIndices[i + 1]);
        assert.ok(expr.trim().length > 0, `${file}:${lineNo}: empty inline math span`);
        validateMathExpression(expr, `${file}:${lineNo}`);
      }
    }

    assert.ok(!inDisplayMath, `${file}:${displayMathStart}: unclosed display math block`);
  }
});

test('GIVEN mdBook theme index.hbs WHEN audited THEN MathJax enables $...$ inline math, $$...$$ display math, and escaped currency', () => {
  const hbs = readFileSync('doc/theme/index.hbs', 'utf8');
  assert.match(hbs, /inlineMath:\s*\[\['\$',\s*'\$'\]/);
  assert.match(hbs, /displayMath:\s*\[\['\$\$',\s*'\$\$'\]/);
  assert.match(hbs, /processEscapes:\s*true/);
  assert.match(hbs, /skipTags:.*'code'/);
});
