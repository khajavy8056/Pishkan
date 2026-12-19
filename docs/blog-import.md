# Blog draft packages (v1)

In Blog Studio, open **ورود از فایل** and download the example. Create a ZIP
using store mode (for example `zip -0 -D articles.zip manifest.json covers/photo.webp`).
Do not include directory entries, absolute paths, or other files. The limit is
20 MiB and 20 articles; article metadata and HTML together must also fit the
API's 1 MiB JSON limit.

`manifest.json` is UTF-8 JSON: `{ "version": 1, "posts": [...] }`. Each post
requires `title`, `slug` (canonical, unique), and `content` (HTML fragment,
not a full document). Optional fields include `subtitle`, `excerpt`, `categoryId`
(existing category ID), `tags`, `coverAlt`, `seoTitle`, `seoDescription`,
`noindex`, `allowComments`, and `featured`. An optional `cover` references an
uploaded entry such as `covers/photo.webp` (JPEG, PNG and WebP allowed).
Use relative `/services/...` links in HTML for related services.

The import tab validates the package and shows a read-only preview. Confirming
uploads the covers through the existing media endpoint and saves the articles
as one batch of drafts. No existing post is intentionally updated or published.
