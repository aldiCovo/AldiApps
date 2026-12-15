# CLAUDE.md

Instructions for Claude Code in this repository. This repo is **public**: never write server addresses, SSH users, emails, tokens, or secret values here or in commits.

## Working with the owner

- Reply in **Bahasa Indonesia**.
- Work on a branch and open a PR. **Merge only when the owner literally says "merge PR <n>"** (or "merge dan deploy" right after you asked about that PR). Use squash merge.
- A deploy restarts the app's pod. Before deploying, ask, and check that nothing is running in it (for Studio: no production, render, upload, or autopilot run).
- Report test results honestly: say what was tested (mock, Docker, live) and what was not.

## Layout and deploy

- One folder per app, each with its own `Dockerfile`. Manifests live in the separate repo `aldiCovo/AldiDevOps` under `apps/<same folder name>`.
- Deploy: merge to `main`, then `./build.sh <folder>` (e.g. `./build.sh studio-video`). It builds for linux/amd64, pushes `ghcr.io/aldicovo/<name>:<last commit of the folder>`, and commits the tag to AldiDevOps; ArgoCD deploys it. ArgoCD sometimes needs a hard refresh to pick up the new tag.
- GitHub/GHCR access from the Mac is sometimes flaky (timeouts). Retry `docker push` / `build.sh`. If `build.sh` says "already deployed" after a failed run, check whether AldiDevOps is "ahead 1" and push it.
- Docker Desktop must be running before `build.sh`. With the VPN on, Docker Hub may be unreachable: pull bases from `mirror.gcr.io/library/...` and tag them locally.

## Studio Video (`studio-video/`)

- Node + TypeScript server (`automation/server.ts`) with plain HTML pages in `automation/web/`. Remotion (2D) and Blender (3D) videos are rendered by a separate laptop worker (`RENDER_MODE=remote`); the server only queues renders.
- Claude is called through the Claude Code CLI (owner's subscription) or the API (creators), in `automation/claude.ts`. Prompts for the AI are written in code there, not in `.md` files.
- Typecheck without a local Node: `docker run --rm -v "$PWD":/w -v studio-nm:/w/node_modules -w /w node:22-slim npx tsc --noEmit -p .` from `studio-video/`.
- Test pages with a small mock server that serves `automation/web/*.html` and fakes the `/api/*` responses, then check them in a browser. Never point tests at the live site's data.
- In the pod, `jobs/` and `public/jobs/` are separate mounts: moving files between them must handle `EXDEV` (copy + delete).
- Restarting the pod kills any running task, including the daily autopilot (default schedule in its settings page). Deploy outside that window.
- The server's outbound network is unreliable at times: external calls (Claude, Edge TTS, Gemini, TikTok) need timeouts and retries.
- Video posting is always started by the user (TikTok review rules); never add automatic posting.
