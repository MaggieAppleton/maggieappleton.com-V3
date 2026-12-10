# Local writing editor

Run `npm run dev` and choose **Edit** on an existing note, essay, pattern or talk, including a draft. Create new MDX files through the normal development workflow. The editor and its file-writing API are available only on the local development server; they are absent from production builds.

Edit the title, description, and supported prose in place. Images, code blocks, tables, embeds, and other components retain their rendered appearance but are read-only.

Type `[[` to link to a note, essay, pattern or talk. A picker opens at the caret and narrows as you type, matching titles and aliases loosely. Use ↑/↓ to choose, Enter or Tab to insert `[[Title]]`, and Esc to close it and keep typing a plain `[[`. Click an existing wiki link to see the page it points to, change its target, switch its text between the page's title and aliases, or unlink it to plain words. The site resolves `[[Text]]` by title or alias, ignoring case, so those are the only link texts offered; there is no `[[Target|Text]]` form.

Select a phrase and choose **Add footnote** (or press Cmd/Ctrl+Shift+F at the caret) to add a footnote after it. It is written as `<Footnote idName={N}>…</Footnote>`, with `N` one past the largest number in the file, and the caret moves into it so you can type the note. The page numbers footnotes in order, so the toolbar shows the number you see. Bold, italic and links work inside footnotes. With the caret in a footnote, the toolbar's bin removes it; Backspace in an empty footnote does the same. On screens narrower than 1420px the site folds footnotes behind their number; click the number to open one. Articles get `Footnote` from the shared MDX component map, so no import is added.

**Frontmatter** (the sliders button on the right-hand rail) opens a drawer for the publishing fields: the draft switch, growth stage, topics (suggested from topics the site already uses, or type a new one), the planted and last tended dates (with **Set to today**), and the table of contents switch (notes and essays). Each change rewrites only that field's value in the YAML, keeping its quoting and every other line and comment, and saves with your writing. Turning off draft or the table of contents removes the line rather than writing `false`. Other fields (type, cover, aliases, versions) stay read-only.

A small pill in the top-right corner shows the word count and reading time (at 230 words a minute). It counts prose only: not frontmatter, imports, code, component tags, URLs or bracketed markers such as `[TODO: …]`. It updates in idle moments while you type.

Changes autosave once you have stopped typing for 20 seconds, and straight away when you switch to another window or tab or close the page. Use **Save** or Cmd/Ctrl+S to save immediately. Typing is never held up by saving: a save that finishes while you keep writing leaves your text and caret alone. Writing Assist likewise waits for a pause before it re-reads the document or redraws its highlights, and only asks for new suggestions after 20 seconds (sentences) or 30 seconds (whole document) without typing. The fixed dock shows save status and opens a details panel for errors.

**Checkpoint** saves, then asks for a short message (prefilled with the title) and commits only the open document's file to git. Other staged or changed files are left alone, and it never pushes. It reports "Nothing to commit" when the file matches the last commit, refuses during a merge, rebase, cherry-pick or revert, and shows git's own message in the details panel if git fails. Untracked images under `src/images/posts/<slug>/` are not added; the confirmation mentions how many are left out.

The file can change elsewhere while it is open, for example in another editor, another tab, or through git. If you have no unsaved writing, the editor reloads to show the new file. If you do, it merges your writing with the file on disk, paragraph by paragraph, and saves the result. If both sides changed the same passage, the dock asks you to choose. **Keep my edits** saves your version of that passage and keeps every other change from disk. **Use file on disk** loads the file as it is. Either way, the version you don't keep is set aside in the dock, where you can copy or download it.

Only the main checkout is your writing. An editor served from a lane or any other worktree, or from a folder outside git, shows a red banner ("Test copy from lane <name>. This is not your essay.") and refuses every save, restore and checkpoint. Set `EDITOR_ALLOW_WORKTREE_SAVES=1` to let such a copy save; the banner stays. The main dev server ignores file changes under `.lane/` and `.vercel/`, so other worktrees' builds can't reach it.

Each document is writable in one tab at a time. A second tab on the same document is read-only and says "Already open in another tab". **Take over** asks the first tab to save; once it has (or has kept a browser copy, which the new tab then offers), the first tab goes read-only and the second reloads with the latest text.

Whenever the editor replaces what's on screen (a reload after the file changed on disk, **Use file on disk**, or restoring a browser copy), it first keeps the on-screen text in History, marked "Before a reload" or "Before a browser copy restore". If History can't be reached, a disk change doesn't reload the page; the dock asks you instead.

Unsaved recovery copies are stored in this browser for the current local origin. When you recover one, it is merged with the current file in the same way.

To check changes, run `npm run test:editor`, `npm run test:editor:e2e`, and `npm run build:local`. Browser tests work in disposable project copies; they do not edit authored content in this checkout.
