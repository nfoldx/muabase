(() => {
  const MERMAID_CDN_URL =
    "https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js";

  function getMermaidTheme() {
    const cls = document.documentElement.classList;
    return cls.contains("light") || cls.contains("rust") ? "default" : "dark";
  }

  function collectMermaidBlocks() {
    // Support both mdbook-mermaid (<pre class="mermaid">) and standard markdown
    // fenced blocks (<pre><code class="language-mermaid">) as a fallback.
    document.querySelectorAll("pre > code.language-mermaid").forEach((code) => {
      const pre = code.parentElement;
      if (!pre || pre.classList.contains("mermaid")) return;
      const source = code.textContent || "";
      pre.classList.add("mermaid");
      pre.textContent = source;
    });

    const blocks = Array.from(document.querySelectorAll(".mermaid"));
    for (const el of blocks) {
      if (el.dataset.mermaidSource === undefined) {
        el.dataset.mermaidSource = el.textContent || "";
      }
    }
    return blocks;
  }

  let currentTheme = null;

  async function renderMermaid(force = false) {
    if (typeof window.mermaid === "undefined") return;
    const theme = getMermaidTheme();
    if (!force && currentTheme === theme) return;
    currentTheme = theme;

    const blocks = collectMermaidBlocks();
    if (blocks.length === 0) return;

    for (const el of blocks) {
      el.removeAttribute("data-processed");
      el.textContent = el.dataset.mermaidSource || "";
    }

    window.mermaid.initialize({
      startOnLoad: false,
      theme,
    });
    await window.mermaid.run({ nodes: blocks });
  }

  function init() {
    const runWhenReady = () => {
      void renderMermaid(true);
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", runWhenReady, { once: true });
    } else {
      runWhenReady();
    }

    const observer = new MutationObserver(() => {
      void renderMermaid(false);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }

  const mermaidScript = document.createElement("script");
  mermaidScript.src = MERMAID_CDN_URL;
  mermaidScript.onload = init;
  document.head.appendChild(mermaidScript);
})();
