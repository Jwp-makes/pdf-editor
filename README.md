# Folio – a browser PDF editor

No build step, no server code, no uploads. Your PDF never leaves your browser.

## Run it

Easiest: unzip the folder and open `index.html` in Chrome, Edge, Firefox or Safari.

If your browser blocks something when opened from a file, serve the folder instead:

```
cd folio-pdf-editor
python3 -m http.server 8080      # then visit http://localhost:8080
```

## Tech stack

| Part | Choice | Why |
|---|---|---|
| UI | Plain HTML, CSS and JavaScript | Nothing to install or compile; easy to edit |
| Rendering and text reading | [pdf.js](https://mozilla.github.io/pdf.js/) 3.11 | Accurate page rendering, selectable text layer, text positions |
| Saving | [pdf-lib](https://pdf-lib.js.org/) 1.17 | Writes images, text and shapes into a PDF in the browser |

Both libraries are bundled in `vendor/`, so the app works offline.

## Files

```
index.html   page and toolbars
style.css    look and feel
app.js       all editor logic (state, tools, undo/redo, export)
vendor/      pdf.js, its worker, and pdf-lib
```

## Features

- **Open / new**: open a PDF (button or drag and drop with full-window overlay) or start a blank one.
- **Dark mode & Night reading**: toggle light/dark UI theme across every Folio tool (persisted in `localStorage` and respecting OS preference), plus a **Night page filter** in View Mode for comfortable reading without modifying exported PDFs.
- **Signature pad**: draw or type your signature (Script, Classic, or Modern styles with ink color options), save up to 6 signatures locally for quick reuse, and drop them anywhere on a page as transparent PNGs with full drag, resize, rotate, undo/redo, and export support.
- **Add image**: PNG, JPG, GIF, WebP or SVG (button or drag and drop onto an open PDF). Drag to move; drag a corner handle to resize (keeps proportions); drag the rotate control for free rotation or click it for 90° steps.
- **Add image page**: insert a chosen image as a new full-page PDF page.
- **Add text**: click a page and type. Choose font (Helvetica, Times, Courier), size, bold, italic and colour. Double-click text to edit it again.
- **Edit text**: click existing text and change it. The replacement uses a matching standard font (sans, serif or mono, bold or italic where detected) at the same size and position; the old text is covered with a white box.
- **Copy**: select an added object and press Ctrl/Cmd+C, then Ctrl/Cmd+V to duplicate it.
- **Draw**: freehand pen with colour and width. Switch back to Select to select or delete a stroke.
- **Pages**: use the prev/next arrows, page counter, or `[` / `]` keys to navigate; rotate each page 90° left or right, 180°, or reset rotation; "Add blank page" appends one at the end; each page also has "Add blank page after" and "Delete page" in Edit mode.
- **Undo / redo**: Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y, or the buttons. Covers every change, including page deletion.
- **Delete** a selected item with the Delete key or button. Deleting an edited-text box restores the original text.
- **Shortcuts & toasts**: press `?` (or click the keyboard icon) for the shortcuts sheet; non-blocking toast notifications and a custom rename modal replace browser popups.
- **Rename / download**: rename the PDF from the filename control; Download PDF uses that name.

## Known limitations

- **Text editing is an overlay**, not true in-place editing. The original font file cannot be reused, so the replacement uses the closest standard font and detected weight/style. Colour of original text is assumed black, and the cover box is white, so text on coloured backgrounds will show a white patch. Text is edited run by run (a run is usually a line or phrase).
- Standard fonts only cover Latin characters; anything else is saved as `?`.
- **Rotated pages** (pages whose /Rotate is not 0) are saved without your edits, and you are warned.
- Scanned PDFs (images of text) have no text to select or edit; use draw, text and image tools on them instead.
- Password-protected PDFs are not supported.
- Form fields and links in the original may not survive saving, because pages are copied into a new document.
