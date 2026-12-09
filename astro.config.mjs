// @ts-check
import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import { unified } from "@astrojs/markdown-remark";
import react from "@astrojs/react";
import icon from "astro-icon";
import { remarkWikiLink } from "./src/plugins/remark-wiki-link";
import { remarkLongBlockquote } from "./src/plugins/remark-long-blockquote";
import { localWritingEditor } from "./src/editor/integration.mjs";
import { remarkSourceMarkers } from "./src/editor/rendering/remark-source-markers.mjs";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";

// Anchored to this checkout: a dev server running inside .lane/trees/<name>
// must still watch its own files.
const projectGlob = `${realpathSync(fileURLToPath(new URL(".", import.meta.url)))}/`.replace(/[()[\]{}*?!+@]/g, "\\$&");

// https://astro.build/config
export default defineConfig({
  site: "https://maggieappleton.com",
  trailingSlash: "never",
  compressHTML: true,
  markdown: {
    processor: unified({
      remarkPlugins: [remarkSourceMarkers, remarkWikiLink, remarkLongBlockquote],
    }),
  },
  image: {
    domains: ["res.cloudinary.com"],
  },
  integrations: [
    localWritingEditor(),
    mdx({
      shikiConfig: {
        theme: "night-owl",
        wrap: true,
      },
    }),
react(),
    icon(),
  ],
  vite: {
    server: {
      cors: false,
      // Other threads' lane worktrees and build output must never trigger
      // reloads or file events in the main dev server where Maggie writes.
      watch: { ignored: ["**/.local-writing-editor/**", `${projectGlob}.lane/**`, `${projectGlob}.vercel/**`] },
    },
    optimizeDeps: {
      // The editor suppresses Vite reloads while a document is open. Prebundle
      // its client stack and the site-wide dev island before the first page load.
      include: [
        "three", "agentation", "@astrojs/react/client.js", "tippy.js", "@phosphor-icons/react", "@radix-ui/react-popover",
        "react", "react/jsx-runtime", "react/jsx-dev-runtime", "react-dom", "react-dom/client",
        "@mdxeditor/editor", "@lexical/react/LexicalComposerContext.js", "@lexical/list", "@lexical/link", "@lexical/rich-text", "lexical",
        "js-yaml", "yaml", "unified", "diff", "micromark-util-decode-string",
        "remark-parse", "remark-mdx", "remark-frontmatter", "remark-gfm",
        "mdast-util-to-markdown", "mdast-util-mdx", "mdast-util-gfm",
      ],
    },
  },
});
