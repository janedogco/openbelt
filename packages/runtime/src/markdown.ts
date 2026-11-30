/** Render Markdown to HTML with GFM tables, autolinks, and heading IDs via Bun's built-in parser. */
export const markdownHtml = (markdown: string) =>
  Bun.markdown.html(markdown, { tables: true, autolinks: true, headings: { ids: true } })
