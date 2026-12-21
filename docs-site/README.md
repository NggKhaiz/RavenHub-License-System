# docs-site/ — Public docs (Starlight → GitHub Pages)

Site docs công khai: **Astro + Starlight**, deploy bởi
`.github/workflows/pages.yml` →
https://nggkhaiz.github.io/RavenHub-License-System/ · server trả `302` cho `/docs/`.

## Chạy & build

```bash
npm ci
npm run build          # → dist/ (CI: weight budget ≤5MB qua scripts/docs-weight.mjs)
npm run dev            # preview local (Astro dev)
```

> Gate build là **CI-only** — local thiếu env Astro không được phép
> downgrade version để "chạy được".

## Cấu trúc

```
src/content/docs/    index · setup · protocol · api · errors · sdk · cli ·
                     dav · security · red-team · ios · keyless · migration ·
                     faq · troubleshooting (+404)
src/styles/          custom.css (theme Mocha)
src/assets/          logo.png · og
astro.config.mjs     site/base ghim theo repo · sidebar3 nhóm · head og
```

## Quy tắc nội dung (test `docs.test.js` chốt)

- **Không leak internal**: `/server/src` · `foxforge.db` · `.ffmaster` ·
  `sessionPepper` · `process.env` — cấm trong mọi trang.
- `api.md` phải liệt kê đủ endpoint contract · `index.md` có FF1 + quickstart.
- Số trang ≥6 · sidebar/astro config đúng `base: '/RavenHub-License-System'`.

Thêm trang mới = thêm file `.md` vào `src/content/docs/` **và** entry
sidebar trong `astro.config.mjs`.
