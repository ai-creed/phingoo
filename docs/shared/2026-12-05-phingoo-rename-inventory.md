# Rename inventory: ai-14all → Phingoo

> Update 2026-12-11: the Tier 2 internal code names and the localStorage keys were renamed by docs/superpowers/specs/2026-12-11-internal-identifier-rename-design.md.

Date: 2026-12-05 · Scope: repo at master `8b5eb6cd` · Search: case-insensitive `14all`, excluding node_modules/out/dist/release/lockfile.
Totals: ~2,070 hits in 382 files. Most are historical docs/specs (`docs/superpowers/specs` ≈ 90 files) and tests (`tests/e2e` ≈ 65 files) — historical docs stay as-is.

## Tier 1 — Brand surface (safe now; no compatibility impact)
- Window title: `electron/main/windows.ts:22`
- Setup/restore headings: `src/app/App.tsx:2308`, `src/app/App.tsx:2330`, `src/features/repository/RestorePrompt.tsx:17`
- UI copy: `src/features/review/components/IncompleteInstallBanner.tsx:30-31`, `src/features/review/components/AgentInstallModal.tsx:36-45`, `src/features/plugins/components/PluginsPanelDialog.tsx:296-297`
- MCP instructions + tool descriptions wording ("ai-14all desktop app", "ai-14all session note"): `services/mcp/ai14all-mcp-server.ts:23-44,190,217,254,307` — text only; keep server *name* (Tier 3)
- Icons/marks: `assets/ai-14all-icon.{icns,png}`, `assets/ai-14all-mark-{dark,light}.png` (swap artwork; filenames can stay)
- `package.json` homepage, README, current docs, CHANGELOG from next release on

## Tier 2 — Local identity (keep, or migrate with fallback)
| Item | Where | Risk if renamed | Recommendation |
|---|---|---|---|
| macOS bundle / app ID `dev.ai14all.desktop` | `electron-builder.yml:1` | Breaks auto-update continuity, macOS permissions/keychain, Windows install identity | **Never change** (invisible) |
| userData dir name `app.setName("ai-14all")` → `~/Library/Application Support/ai-14all` (+ nested `ai-14all/` for review, xbp, cli-overrides) | `electron/main/index.ts:117,276,669`; `services/review/agent-skill-installer/index.ts:79` | Users lose workspaces/sessions/settings | **Keep** (invisible); or one-time move with old-path fallback |
| `productName: ai-14all` (.app name, installer/artifact names) | `electron-builder.yml:2,64-66` | .app rename vs in-place update; release workflow + manifest expectations | Change with release-pipeline work; verify update from old build |
| git config key `ai14all.repoId` written into users' repos | `services/git/git-service.ts:205,223` | New repo IDs → orphaned per-repo state | **Keep**, or read-old/write-new |
| localStorage keys `ai14all.*` (7) | onboarding-storage, use-terminal-font-size, PluginsPanelDialog, use-collapsed-workspaces, use-expanded-processes, use-install-gap-dismissal | Prefs/tour reset | Keep (invisible) |
| code-nav cache `~/.cache/ai-14all` | `electron/main/ipc.ts:938` | Rebuild only | Free to rename |
| atomic-write suffix `.ai-14all.tmp` | review-comment-store, workspace-persistence-service, mcp-port-config, ezio-provider, skill-version | None | Free / keep |
| Internal code names: `window.ai14all`, `Ai14AllDesktopApi`, `Ai14allMcpServer`, `ai14all-mcp-server.ts`, test env `AI14ALL_E2E*` | preload, src, services, tests (~400 hits) | Pure churn | Keep; optional refactor much later |

## Tier 3 — External contracts (agents, peers, distribution) — need a transition window
| Item | Where | Who depends on it | Migration |
|---|---|---|---|
| MCP server name `ai-14all` (tools surface as `mcp__ai-14all__*`) | `services/mcp/ai14all-mcp-server.ts:368`; installer `serverName` ×6 in `services/review/agent-skill-installer/index.ts:218-293` | Agent configs + users' permission allowlists | Installer uninstalls old name, installs new; warn that allowlists need updating |
| Bundled skills `ai-14all-fix-review`, `ai-14all-session-status` (v0.1.0) | `assets/agent-skills/*` | Installed copies in provider dirs; skill triggers | Rename dirs + `name`, bump `version`, installer removes old dirs; skills-qa CI |
| Terminal env `AI14ALL_TERMINAL_SESSION_ID` | `shared/contracts/terminal-env.ts:3`; MCP instructions; skills | Agents reading it in terminals | Inject both old + new for a release cycle |
| User-facing env overrides `AI14ALL_DEBUG`, `AI14ALL_GIT_PATH`, `AI14ALL_USER_DATA_PATH`, … | electron/main, services | Power users, docs (AGENTS.md) | Accept both names |
| Samantha connector id/label `ai-14all`, ws path `/connectors/ai-14all/*` | `services/plugins/samantha/samantha-driver.ts:290,328-329`; `samantha-connector-client.ts:11-12,89` | Samantha (whisper peer) | Coordinate with peer; dual-register or versioned |
| XBP protocol mentions (19) | `docs/shared/XBP-PROTOCOL.md` (mirror) | ai-xavier (owner), mobile pairing | Raise with ai-xavier; do not edit mirror |
| GitHub repo `ai-creed/ai-14all`, update feed | `shared/update/manifest.ts:23`, `shared/update/rewrite-manifest.ts:3`, `electron-builder.yml:76`, `.github/workflows/release.yml:201` | Shipped builds' auto-update | GitHub redirects renamed repos, but verify old-build → new-repo update before relying on it |
| Website `ai-creed.dev/projects/ai-14all`, `downloads.ai-creed.dev/ai-14all` | package.json, docs | Inbound links | Redirects on the site |

## Suggested sequencing
1. **Brand pass** (Tier 1): ~15 files, no compat risk. Ship whenever the name is secured.
2. **Agent surface** (Tier 3 MCP name + skills + env dual-inject): one release with installer migration; best done before the mobile launch.
3. **Distribution** (productName, repo rename, website): with release-pipeline verification against an old build.
4. Tier 2 "keep" items stay as invisible legacy identifiers.
