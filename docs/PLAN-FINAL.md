# PLAN-FINAL — Hoàn thiện nốt · Debug · CVE liên tục

> Branch `arena/76b5e178` (từ `3194c46` = main sau PR #49). User mandate:
> "tự lên plan để hoàn thiện nốt, code và nhất quyết phải debugs, check CVE
> liên tục". Mỗi mục = code → test → gate xanh; không merge khi đỏ.

## A. CVE / audit LIÊN TỤC (mục trọng tâm của request)

| # | Hạng mục | Hiện trạng (đã audit2026-11-20) | Hành động |
|---|---|---|---|
| A1 | **docs-site vulnerabilities** | `npm audit` root = **0** nhưng **docs-site =6 moderate**: `css-what@7.0.0` (GHSA-4x64-245j-54h4 CSS-injection · GHSA-2xp8-p559-r942 stack-overflow · GHSA-9j36-46c5-8qff stack-exhaust) ← css-select← svgo@4.1.0← astro@7.4.14 (pin giữ nguyên) | `overrides: {"css-what":"^8.1.0"}` (8.1.0 = bản fix) + functional smoke svgo import/require + `npm audit` =0 + CI docs job verify build |
| A2 | **ci.yml thiếu `audit` job** | PLAN-P8-MAX §WS-C `audit-gate` **chưa từng được implement** (grep0) | Thêm job `audit`: root + docs-site `npm audit --audit-level=high` — chạy song song, gate mỗi push/PR |
| A3 | **Không có scheduled CVE scan** | Chỉ có dependency-review (PR) + codeql (push) + dependabot weekly (bump PR) — **không gì scan định kỳ theo lịch** | Workflow mới `vuln-scan.yml`: **cron weekly + manual** → npm audit (root+docs-site, `--audit-level=low` = mọi severity) + **govulncheck** `server-go/...` → fail = GitHub email |
| A4 | **Dependabot alerts bị tắt** | API403 "disabled for this repository" | Thử `PUT /repos/…/vulnerability-alerts` (enable)1 lần;403 → ghi note "user toggle ở Settings → Code security" |
| A5 | **CVE research deps pinned** | npm audit =0 (registry DB) nhưng cần đối chiếu CVE chưa vào npm DB + runtime deps | Web-search CVE/GHSA cho: better-sqlite313.2.0 · express5.3 · fengari0.1.5 · javascript-obfuscator5.12 · bytenode2.2 · esbuild0.28.2 · express-rate-limit8.7.6 · astro7.4.14 → ghi `docs/CVE-REVIEW.md` (bảng: dep × version × CVE × severity × biện pháp/accepted-risk) |
| A6 | Giữ nguyên | dependency-review.yml ✓ · dependabot.yml (npm/docs-site/gomod/docker/actions, weekly) ✓ · codeql.yml ✓ · root `npm audit`0 ✓ | Không đụng |

## B. Obf Lua/Luau — nốt độ phủ CFF (mảng trọng tâm còn dư)

| # | Hạng mục | Hiện trạng | Hành động |
|---|---|---|---|
| B1 | **CFF chỉ flatten function bodies + chunk top-level** | Loop/do/if bodies chưa bao giờ được flatten → độ khó deobf thấp hơn crawled state-of-art (Bias/Prometheus flatten mọi block) | `cffPass`: BFS **mọi statement list** (While/Repeat/NumFor/GenFor/Do/If-clause/Function) — collect children **trước** flatten (không đụng dispatcher internals) · safety rules giữ nguyên: `hasUnsafeJump` (break/continue thoát block → skip — semantics break chính xác vì dispatcher là while mới) · `hasEarlyRef`/`hasRedeclaration`/`vmBodies`/`<2 segment` |
| B2 | Tests | — | Corpus equivalence3 profile · loop-with-break PHẢI skip nhưng vẫn đúng · do/if body flattened (stats) · self-ref/redecl trong loop body → skip · sau đó fuzz |
| B3 | Fuzz | luaprotect10 targets ✓ | ≥5 seeds ×30s sau khi đổi |

## C. Debug liên tục (bắt buộc trước khi merge)

1. `npm test` full suite (baseline450/447/0/3 → sau B kỳ vọng ≥).
2. Fuzz `node test/fuzz/run.mjs` ×≥5 seeds (mỗi cái30s nếu budget cho).
3. Re-run hardening + studio + p4 suites.
4. (Soak `/tmp/soak.log` PASS — **không restart**.)

## D. Docs & ship

1. `docs/CVE-REVIEW.md` (A5) + SECURITY.md §6 bổ sung link.
2. STANDARDS entry (audit-gate + vuln-scan + css-what override + CFF coverage).
3. README test count cập nhật nếu đổi.
4. PR → **14 checks xanh** → `gh pr merge --merge` → sync ff-only.

## Thứ tự thực thi

```
A1 docs-site fix → A2 audit job → A3 vuln-scan → A4 alerts → A5 research/CVE doc
→ B1 CFF coverage → B2 tests → C debug (suite+fuzz) → D docs → PR → merge
```

## Rủi ro & giảm thiểu

| Rủi ro | Giảm thiểu |
|---|---|
| css-what8 ESM-only phá CJS consumer | Node ≥22 `require(ESM)` hoạt động · smoke test cả import+require · CI docs job là oracle cuối |
| CFF mở rộng đổi semantics | safety rules có proof ở trên · corpus equivalence trước/sau · fuzz crash-hunt |
| govulncheck cần network CI | chạy trong workflow scheduled (CI có network) — không cần local |
| Audit job đỏ do advisory mới | đúng mục đích "check liên tục" — dependabot weekly PR sẽ sửa, job chỉ bắt regression |

---

## TRẠNG THÁI THỰC THI (cập nhật trong phiên)

| Hạng mục | Trạng thái | Bằng chứng |
|---|---|---|
| A1 docs-site css-what | ✅ XONG | overrides → lock8.1.0 · audit0/0 · svgo ESM+CJS smoke ✓ (`4b7162f`) |
| A2 ci.yml `audit` job | ✅ XONG | job `audit` root high + docs-site high (`4b7162f`) |
| A3 vuln-scan.yml | ✅ XONG | cron T2 + npm low + govulncheck + sqlite gate (`4b7162f`) |
| A4 dependabot alerts | ⚠️ BLOCKED (token403) | owner toggle — CVE-REVIEW §5 |
| A5 CVE research | ✅ XONG | `docs/CVE-REVIEW.md` (sqlite embedded = phát hiện lớn nhất) |
| A6 giữ nguyên | ✅ | không đụng |
| B1 CFF coverage | ✅ XONG | BFS mọi block list + dispatcher seen-mark (`1db003b`) |
| B2 tests | ✅ XONG | hardening **29/29** (+3: coverage/skeleton/break-skip) |
| C debug | 🔄 ĐANG CHẠY | full suite (background) + fuzz ≥5 seeds |
| D docs/PR/merge | ⏳ | STANDARDS entry ✓ · README count chờ số suite · PR sau C |
