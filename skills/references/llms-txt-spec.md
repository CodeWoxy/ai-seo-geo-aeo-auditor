# The /llms.txt file — v2.1 (downloaded reference)

> **Provenance:** Downloaded from the official specification at **https://llmstxt.org/** (v2.1).
> This file is kept verbatim-in-substance as the **normative reference** the project's
> `03-schema-geo-aeo` skill must use when validating or drafting `/llms.txt` files.
> Downloaded: 2026-11-30.

---

## Background

Agents now use websites constantly: a coding agent fetches a library's documentation to get an
API call right, and a chat assistant with search reads pages to answer questions about a product.
When this proposal was first written in 2024, this was largely a prediction. Today it is routine.

But web pages are built for people. An HTML page wraps its information in navigation, ads, and
JavaScript, and converting it back into clean text is difficult and imprecise. Context windows,
while larger than they were, are still too small for most websites in their entirety, and every
wasted token costs time and money. Agents are best served by concise, expert-level information
gathered in a single, accessible location.

## Proposal

We propose adding a `/llms.txt` markdown file to websites to provide LLM-friendly content. The
file can be placed at the site root, or at any path within it, covering the pages under that
path. This file offers brief background information, guidance, and links to detailed markdown files.

`llms.txt` markdown is human and LLM readable, but is also in a precise format allowing fixed
processing methods (i.e. classical programming techniques such as parsers and regex).

We furthermore propose that pages with information that agents might need provide a clean
markdown version of those pages at the same URL as the original page, either with `.md` appended
(`page.html.md`) or with the extension replaced by `.md` (`page.md`). (URLs without file names
should append `index.html.md` or `index.md` instead.)

To help clients find these files, we recommend using standard link relations: `rel="alternate"`
`type="text/markdown"` points to the markdown version of a page, and `rel="describedby"` points
to the llms.txt file that covers it. (An llms.txt file describes all pages under its path, so
`/docs/llms.txt` covers everything in `/docs/`.) These links can be provided as HTML `<link>`
elements, or as an HTTP `Link:` response header. The header form also works for non-HTML
resources, such as the markdown files themselves, and can be added in web server or CDN
configuration without modifying any pages. For example:

```
Link: </docs/page.html.md>; rel="alternate"; type="text/markdown", </docs/llms.txt>; rel="describedby"
```

Agents are expected to view or search llms.txt to find the information they need, then follow the
relevant links. The links in an llms.txt file should therefore point to LLM-friendly content, such
as the markdown versions of pages described above. The file itself stays small enough to fit in
context. The detail lives behind the links, and is fetched only when needed.

## Format

The llms.txt file spec is for files named `llms.txt`, at the root path `/llms.txt` of a website or
at any subpath (e.g. `/docs/llms.txt`). A file covers the URLs under its path, and where more than
one file applies, agents should use the most specific one. **A file following the spec contains the
following sections as markdown, in the specific order:**

1. An optional byte-order mark (BOM)
2. An H1 with the name of the project or site. **This is the only required section**
3. A blockquote with a short summary of the project, containing key information necessary for
   understanding the rest of the file
4. An optional standalone `Base URL: https://.../` line in the top section, setting the base URL
   for resolving relative links. Parsers append a trailing `/` if missing. When omitted, relative
   links resolve against the URL the llms.txt file was fetched from
5. Zero or more markdown blocks (paragraphs, lists, code blocks, or H3+ subheadings; H1 and H2 are
   reserved) containing more detailed information about the project and how to interpret the
   provided files
6. Zero or more markdown sections delimited by H2 headers, containing an optional brief summary
   paragraph followed by a "file list" of URLs where further detail is available

Each "file list" is a markdown list, containing a required markdown hyperlink `[name](url)`
(relative to `Base URL:` or the file's own URL, or an absolute URL), then optionally a `:` and
notes about the file.

Here is a mock example:

```markdown
# Title

> Optional description goes here

Base URL: https://example.com/docs/

Optional details go here

### Optional subheading

More guidance goes here

## Section name

Optional short summary of what this section covers.

- [Link title](page.html.md): Optional link details

## External resources

- [External title](https://other.example/guide.md)
```

## Existing standards

`llms.txt` is designed to coexist with current web standards. While sitemaps list all pages for
search engines, llms.txt offers a curated overview for LLMs. It can complement robots.txt by
providing context for allowed content. The file can also reference structured data markup used on
the site, helping LLMs understand how to interpret this information in context.

The approach of using a standard filename follows `/robots.txt` and `/sitemap.xml` at the site
root. And just as `index.html` gives any path a conventional location for its human-readable
entry point, `llms.txt` gives any path a conventional location for its LLM-readable overview.
`robots.txt` and `llms.txt` have different purposes. robots.txt lets automated tools know what
access to a site is considered acceptable, such as for search indexing bots. llms.txt information
is instead used on demand, when an agent needs information about a topic while assisting a user.

`sitemap.xml` is a list of all the indexable human-readable information available on a site. This
isn't a substitute for llms.txt since it:

- Often won't have the LLM-readable versions of pages listed
- Doesn't include URLs to external sites, even though they might be helpful to understand the
  information
- Will generally cover documents that in aggregate are too large to fit an LLM context window,
  and will include a lot of information that isn't necessary to understand the site

## Example

Here's an example of llms.txt, in this case a cut down version of the file used for the FastHTML
project:

```markdown
# FastHTML

> FastHTML is a python library which brings together Starlette, Uvicorn, HTMX, and fastcore's
> `FT` "FastTags" into a library for creating server-rendered hypermedia applications.

Base URL: https://www.fastht.ml/docs/

Important notes:
- Although parts of its API are inspired by FastAPI, it is *not* compatible with FastAPI syntax
  and is not targeted at creating API services
- FastHTML is compatible with JS-native web components and any vanilla JS library, but not with
  React, Vue, or Svelte.

## Docs

- [FastHTML quick start](tutorials/quickstart_for_web_devs.html.md): A brief overview of many
  FastHTML features
- [HTMX reference](https://github.com/bigskysoftware/htmx/blob/master/www/content/reference.md):
  Brief description of all HTMX attributes, CSS classes, headers, events, extensions, js lib
  methods, and config options

## Examples

- [Todo list application](https://github.com/AnswerDotAI/fasthtml/blob/main/examples/adv_app.py):
  Detailed walk-thru of a complete CRUD app in FastHTML showing idiomatic use of FastHTML and
  HTMX patterns.

## Reference

Underlying libraries used for FastHTML.

- [Starlette full documentation](https://gist.githubusercontent.com/jph00/809e4a4808d4510be0e3dc9565e9cbd3/raw/9b717589ca44cedc8aaf00b2b8cacef922964c0f/starlette-sml.md):
  A subset of the Starlette documentation useful for FastHTML.
```

## Authoring guidelines (from the spec)

To create effective llms.txt files, consider these guidelines:

- Use concise, clear language.
- When linking to resources, include brief, informative descriptions.
- Avoid ambiguous terms or unexplained jargon.
- Test your file by asking an agent questions about your content, giving it only your llms.txt as
  a starting point.

## Directories & integrations (as listed by the spec, for context)

Directories that list llms.txt files: `llmstxt.site`, `directory.llmstxt.cloud`, `llmstxthub.com`.
Integrations that generate llms.txt automatically include Mintlify, GitBook, Yoast SEO, AIOSEO,
and Wix.

---

*Source: https://llmstxt.org/ — retrieved 2026-11-30. Refer to the live page for the latest version.*
