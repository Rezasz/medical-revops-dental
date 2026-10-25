Captured 2026-10-25 from the real inventory MCP server (MCP Inventory Qualibot at 8fe810a), served by uvicorn
on its local test stack over Streamable HTTP, holding its `tests/test_segments.py` inventory: two listings per
segment parsed from captured Bayut detail pages. `*.json` are the tools' `structuredContent`; `*.raw.json` keep
the `content` blocks too (a list result arrives as one text block per item).

`detail_*.json` (LD-24) come from the same stack with that inventory's photos synced through the project's own
mocked image fetch (`tests/test_media_urls.py:sync_photos`), one photo set back to pending, two brochures and a
YouTube link added with its `tests/test_links.py` SQL, and the rental's photos marked removed. Photo links point at
that run's test server (long gone) and are signed with the project's test key. `detail_missing.raw.json` and
`detail_bad_id.raw.json` are the error answers for an unknown id and a non-UUID.
