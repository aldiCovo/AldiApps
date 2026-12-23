# CR-001: Add assistant-service to the CV

| | |
|---|---|
| Status | In progress |
| Application | `cvaldi` |
| Size | Small |
| Requested by | Aldi |
| Created | 2026-12-23 |
| Spec affected | None (`cvaldi` has no spec); part of milestone M3 in `ecommerce/assistant-service/SPEC.md` |
| PR | See the pull request that adds this file |

## 1. Background

The RAG assistant is live in the shop, but the online CV does not mention it.

## 2. Proposed change

A new first entry under Projects, matching skills, and a mention in the profile summary, in English and Indonesian.

## 3. Scope

| In scope | Out of scope |
|---|---|
| Project entry, skills, summary, both languages; slightly tighter print spacing to stay at 2 pages | Work experience, on-screen layout, the .docx CV |

## 4. Acceptance criteria

- [x] AC1 The project shows in English and in Indonesian (`?lang=id`).
- [x] AC2 The PDF stays at 2 pages in both languages.
- [ ] AC3 The live site shows the project after the deploy.

## 8. Test plan

| Test | Type | Result |
|---|---|---|
| Print to PDF with headless Chrome, `en` and `id` | Manual | 2 pages in both languages |
| Open the live site after the deploy | Manual | After the deploy |
