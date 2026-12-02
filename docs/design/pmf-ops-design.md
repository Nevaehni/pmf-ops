# PMF Ops — Design System

> Connect. Monitor. Operate.

This document defines the product identity, visual language, design tokens, and interface conventions for PMF Ops, a PM Factory-branded infrastructure operations workstation based on OpsMaxx. It is the reference for designers, developers, and AI coding agents working on the application.

## 1. Product identity

| Property | Value |
| --- | --- |
| Product name | PMF Ops |
| Parent brand | PM Factory |
| Tagline | Connect. Monitor. Operate. |
| Product descriptor | Infrastructure Operations |
| Product positioning | Unified infrastructure operations workstation for PM Factory engineers |
| Current repository (rebranding target) | `Nevaehni/OpsMaxx` |
| Required repository name | `Nevaehni/pmf-ops` |
| Package name | `pmf-ops` |
| Proposed CLI command | `pmf-ops` |
| Proposed application ID | `nl.pmfactory.ops` |
| Default appearance | Dark mode, with full light-mode support |
| Corporate website | https://pmfactory.nl/ |
| Current repository URL | https://github.com/Nevaehni/OpsMaxx |
| Target repository URL (after rename) | https://github.com/Nevaehni/pmf-ops |
| Original OpsMaxx project / upstream attribution | https://github.com/OpsMaxx/OpsMaxx |

Always write the product name as **PMF Ops** in user-facing content. Use `pmf-ops` for new machine-readable identifiers where appropriate. Preserve upstream attribution and identifiers where required for compatibility or licensing.

PMF Ops is intended for SSH, remote access, networking, monitoring, database management, containers, credential management, and controlled AI-agent access. The identity must not be restricted to a single protocol, mobile network generation, or technical feature.

## 2. Design principles

- **Professional:** enterprise engineering software, not a consumer or gaming product.
- **Functional:** information hierarchy, readability, and operational efficiency take precedence over decoration.
- **Technical:** compact layouts, clear iconography, monospace terminal output, and precise visual feedback.
- **Consistent:** use shared semantic tokens and reusable components throughout the application.
- **Accessible:** preserve readable contrast, keyboard navigation, visible focus, and non-color status indicators in both themes.
- **Brand-aligned:** use PM Factory teal as the foundation; extend it with navy, slate, and restrained cyan accents.
- **Low distraction:** avoid decorative gradients, excessive shadows, glass effects, neon glows, unnecessary animations, and oversized marketing-style headings inside the application.

## 3. Logo and wordmark

### 3.1 Wordmark

The wordmark consists of `PMF` and `Ops`, separated by a single space, with contrasting colors. Use a bold, clean sans-serif typeface. Do not write the name as `PMFOps`, `PMFOPS`, or `PMF-OPS` in UI text.

| Background | PMF | Ops |
| --- | --- | --- |
| White/light | Core Navy `#0D1720` | Deep Teal `#08758C` |
| Navy/dark | White `#FFFFFF` | Signal Cyan `#37B9D2` |
| Deep teal | White `#FFFFFF` | White `#FFFFFF` |
| Monochrome | Same foreground color | Same foreground color |

The tagline is optional in documentation, onboarding, and distribution pages. Omit it from compact headers, the taskbar, the system tray, and small icons.

### 3.2 Approved symbol

The approved symbol is the **Ops Gear**: PM Factory's six-tooth gear in Factory Teal, with the antenna disc of the corporate mark replaced by a Core Navy terminal screen carrying a Signal Cyan prompt and cursor. It ties the product to the parent brand and says what it is for at a glance.

| File | Use |
| --- | --- |
| `build/icon.svg` | Vector master, used from 40 px up |
| `build/icon-small.svg` | The same symbol with deeper teeth and a heavier prompt, used from 16 to 32 px |
| `build/icon.png`, `build/icon.ico`, `build/icon.icns` | Linux, Windows and macOS app icons |
| `resources/icon.png`, `resources/tray.png` | Window and notification icon; notification-area icon |
| `src/renderer/src/assets/pmf-ops-mark.svg` | Title bar, beside the wordmark |
| `docs/images/brand/` | Icon-only (default, light, dark, monochrome, monochrome white) and horizontal lockups (dark, light, monochrome) |

`scripts/export-icons.mjs` writes every raster file from the two SVG masters. Change a master, then run it; do not edit the PNG, ICO or ICNS files by hand.

### 3.3 Concepts considered

These directions were considered before the Ops Gear was chosen and are kept for reference only.

| Concept | Visual direction | Meaning |
| --- | --- | --- |
| Circuit monogram (recommended) | Interlocking P/F letterforms with restrained circuit endpoints | PM Factory, infrastructure engineering, connectivity |
| Connected terminal (alternative) | Terminal chevron merging into two network branches | Remote access, networking, operational control |
| Network hub | Hexagonal enclosure with a central node and connected endpoints | Distributed infrastructure and interconnects |
| Modular infrastructure | Three geometric blocks or connected cubes | Containers, services, and modular architecture |
| Command centre | Simple segmented ring around a central point | Monitoring, precision, and operational oversight |
| Secure network | Minimal shield with a connected node structure | Credential management and controlled access |
| Signal path | Terminal prompt integrated with ascending signal bars | Telecom, diagnostics, and observability |

Use the single approved symbol consistently across the product; do not combine concepts.

### 3.4 Asset requirements

- Use flat, geometric shapes with strong negative space and consistent stroke weight.
- The symbol must remain identifiable at 16 × 16 and 32 × 32 px.
- Avoid gradients, lettering inside small app icons, excessive detail, and decorative effects.
- Produce horizontal, icon-only, light, dark, and monochrome variants after approval.
- Maintain clear space of at least one-quarter of the symbol width around the full logo.
- Provide SVG as the vector master, PNG for raster uses, ICO for Windows, and ICNS for macOS. Export platform-appropriate icon sizes from the approved master.
- Use the original PM Factory corporate logo on the About screen and other parent-brand attribution surfaces, subject to internal approval. Do not alter the corporate logo.

## 4. Brand color palette

Hex values are authoritative. Factory Teal is derived from the PM Factory website; the remaining colors extend the brand for a technical desktop application.

| Color | Hex | Purpose |
| --- | --- | --- |
| Factory Teal | `#1997B2` | Primary corporate identity, logo accents, brand graphics |
| Signal Cyan | `#37B9D2` | Dark-mode actions, links, focus rings, and active elements |
| Deep Teal | `#08758C` | Light-mode actions, links, focus rings, and active elements |
| Core Navy | `#0D1720` | Dark canvas, terminal background, dark brand lettering |
| Infrastructure Slate | `#152630` | Dark sidebars, title bars, panels, and toolbars |
| Elevated Slate | `#1C303C` | Dark dialogs, popovers, and elevated surfaces |
| Soft White | `#DFE8ED` | Primary dark-mode text |
| Pure White | `#FFFFFF` | Light-mode surfaces and inverted branding |
| Mist | `#F3F7F9` | Light-mode application background |

Factory Teal must not be used indiscriminately for interactive text. Its contrast against white is approximately 3.44:1. Deep Teal provides approximately 5.34:1 against white, and Signal Cyan provides approximately 7.78:1 against Core Navy. Use those variants for accessible normal-sized text and action controls in their respective themes.

## 5. Semantic color tokens

Do not hardcode brand or theme colors inside individual components. Map the following roles to the existing shared CSS token architecture. Token names are proposed semantic names; adapt them to existing equivalents rather than creating duplicate token systems.

| Token / role | Dark mode | Light mode |
| --- | --- | --- |
| `--bg-app` | `#0D1720` | `#F3F7F9` |
| `--bg-sidebar` | `#152630` | `#FFFFFF` |
| `--bg-surface` | `#152630` | `#FFFFFF` |
| `--bg-elevated` | `#1C303C` | `#FFFFFF` |
| `--bg-input` | `#0D1720` | `#FFFFFF` |
| `--bg-hover` | `#203440` | `#EAF1F4` |
| `--bg-selected` | `#193A45` | `#E6F4F7` |
| `--text` | `#DFE8ED` | `#142D39` |
| `--text-muted` | `#AAB9C4` | `#526875` |
| `--text-disabled` | `#718694` | `#82949F` |
| `--accent` | `#37B9D2` | `#08758C` |
| `--accent-hover` | `#64CDE0` | `#086579` |
| `--accent-pressed` | `#1997B2` | `#075568` |
| `--accent-foreground` | `#0D1720` | `#FFFFFF` |
| `--accent-soft` | `#193A45` | `#E6F4F7` |
| `--border-subtle` | `#2B414F` | `#D6E1E7` |
| `--border-strong` | `#718694` | `#82949F` |
| `--focus-ring` | `#37B9D2` | `#08758C` |
| `--terminal-bg` | `#0D1720` | `#0D1720` |
| `--terminal-fg` | `#DFE8ED` | `#DFE8ED` |

Use subtle borders for decorative separators. Use strong borders when the outline is necessary to identify an interactive control. Disabled colors are reserved for genuinely disabled controls, not normal secondary text.

### 5.1 Component application

| Component | Color rules |
| --- | --- |
| Main window | `--bg-app` and `--text` |
| Title bar, activity bar, sidebar | `--bg-sidebar`; use subtle separators |
| Panels, cards, toolbars, status bar | `--bg-surface`; avoid heavy shadows |
| Modal dialogs, popovers, menus | `--bg-elevated` with appropriate borders and overlay |
| Primary button | `--accent` background, `--accent-foreground` text |
| Secondary button | Neutral surface, primary text, strong border as needed |
| Ghost button | Transparent background; hover uses `--bg-hover` |
| Destructive button | Error foreground or error fill; maintain label contrast |
| Links | `--accent`; underline where not otherwise identifiable |
| Text inputs and selects | `--bg-input`, `--text`, identifiable border, focus ring |
| Active navigation | Accent icon/text and selected background |
| Selected table row | `--bg-selected`, primary text, optional accent indicator |
| Table hover | `--bg-hover` |
| Tabs | Neutral inactive labels; accent indicator for active tab |
| Icons | Muted by default; accent for active controls; semantic status colors for state |
| Progress bar | Accent fill for ordinary progress; semantic color only for status |
| Terminal | Separate terminal background and ANSI theme; preserve user customization |

Use filled primary buttons sparingly. A dialog or local workflow should generally have one dominant primary action.

## 6. Operational status colors

Status colors are semantic, not decorative. Their meaning must remain consistent across SSH sessions, service checks, monitoring, database connections, containers, and AI-agent controls.

| State | Dark mode | Light mode | Usage |
| --- | --- | --- | --- |
| Success / healthy | `#4ADE80` | `#167347` | Connected hosts, successful operations, healthy services |
| Warning / degraded | `#F6C453` | `#946200` | Threshold warnings, elevated resource utilization, degraded services |
| Error / critical | `#F87171` | `#B42318` | Failures, critical alerts, destructive operations |
| Information / active | `#37B9D2` | `#08758C` | Running processes, progress, informational messages |
| Offline / unknown | `#94A3B8` | `#64748B` | Disconnected hosts, unavailable data, unknown state |
| AI operations | `#C4B5FD` | `#6D28D9` | MCP sessions, AI-agent activity, AI-specific permissions |

Use status colors for text, icons, indicators, and carefully designed badges. For filled status buttons or backgrounds, choose a contrasting foreground rather than assuming white text is readable.

- Always include a label or icon alongside meaningful status colors.
- Use green only for positive operational states; do not use it as an alternative brand accent.
- Reserve amber and red for actual warnings, errors, or destructive actions.
- Reserve purple for AI-specific functionality. AI activity must still use the ordinary success, warning, or error colors when conveying health or execution status.
- Distinguish connecting, connected, disconnected, failed, and unknown states explicitly.
- Production environment indicators should use explicit labels such as `PRODUCTION`, not color alone.

## 7. Typography

| Role | Preferred font | Weight | Typical size |
| --- | --- | --- | --- |
| Corporate wordmark | Myriad Pro, subject to licensing | 700 | Asset-defined |
| Application page heading | Inter | 600–700 | 20–24 px |
| Section heading | Inter | 600 | 16–18 px |
| Panel title | Inter | 600 | 14 px |
| Standard UI text | Inter | 400–500 | 13–14 px |
| Buttons and navigation | Inter | 500–600 | 13–14 px |
| Labels, metadata, status | Inter | 400–500 | 12–13 px |
| Terminal, code, identifiers | JetBrains Mono | 400–500 | 13–14 px |

Recommended stacks:

```css
--font-ui: 'Inter', 'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif;
--font-mono: 'JetBrains Mono', 'Cascadia Code', 'SFMono-Regular', Consolas, monospace;
```

Use tabular numerals for monitoring metrics, percentages, counters, timestamps, and numeric tables. Preserve terminal font customization and OS/application zoom settings. Do not bundle proprietary fonts without the appropriate license; retain existing licensed fonts or system fallbacks until new fonts are approved.

## 8. Layout, spacing, and shape

PMF Ops is a dense desktop engineering application. Preserve the existing application layout and information density rather than introducing a marketing-style dashboard.

| Role | Proposed default |
| --- | --- |
| Spacing grid | 4 px base unit |
| Spacing scale | 4, 8, 12, 16, 20, 24, 32 px |
| Compact control height | 28–32 px |
| Standard control height | 32–36 px |
| Panel padding | 12–16 px |
| Dialog padding | 20–24 px |
| Small corner radius | 4 px |
| Standard corner radius | 6 px |
| Dialog/card corner radius | 8 px |
| Border width | 1 px |
| Focus ring | 2 px, clearly visible |
| Standard icon size | 16 px |
| Navigation icon size | 18–20 px |

- Prefer left-aligned text, predictable vertical rhythm, and aligned table columns.
- Use resizable panels where the application already supports them.
- Keep terminal and editor areas dominant during operational tasks.
- Use compact lists and tables for infrastructure information; reserve cards for summaries or grouped metrics.
- Avoid unnecessary whitespace in dense operational views, but never compromise legibility.
- Use restrained elevation for dialogs and popovers, not every card.

## 9. Iconography and data visualization

Continue using the application's existing Lucide icon family for interface controls. Use consistent stroke weights and sizes; do not introduce a second icon library for routine UI elements.

Use neutral colors for axes, labels, and gridlines. Use teal/cyan for a single monitoring series, and distinct, accessible colors or line styles for multiple series. Highlight thresholds using the warning or error palette. Include units, labels, and legends; never encode critical information solely in color.

Use the terminal's existing ANSI color system independently of the application palette. Do not recolor all syntax highlighting or shell output to corporate teal.

## 10. Interaction and accessibility

- Target WCAG 2.2 AA contrast: at least 4.5:1 for normal text, 3:1 for large text, and 3:1 for essential non-text control boundaries and indicators, as applicable.
- Verify actual rendered color combinations in both themes; token selection alone does not establish full accessibility compliance.
- Provide visible keyboard focus on interactive elements, including custom controls.
- Implement hover, focus, pressed, selected, disabled, loading, error, and empty states consistently.
- Respect reduced-motion settings and avoid distracting animation.
- Use confirmation for irreversible or high-impact actions and identify the affected target/environment.
- Keep shortcuts, keyboard navigation, screen-reader labels, and existing accessibility behavior intact.

## 11. Implementation in the existing repository

The rebranding target is `Nevaehni/OpsMaxx` (default branch `main`), not the original `OpsMaxx/OpsMaxx` project. Rename the GitHub repository itself to `Nevaehni/pmf-ops` in addition to changing the application name. The original project URL must remain intact where it identifies upstream attribution, intentional upstream sync, or upstream-only logic. The target repository contains its own release configuration and fork release tests; preserve that separation.

### 11.1 Repository rename and distribution migration

| Identifier | Current | Target |
| --- | --- | --- |
| GitHub repository | `Nevaehni/OpsMaxx` | `Nevaehni/pmf-ops` |
| Display name | `OpsMaxx` | `PMF Ops` |
| npm package | `opsmaxx` | `pmf-ops` |
| CLI command | `opsmaxx` | `pmf-ops` |
| Electron app ID | `com.opsmaxx.app` | `nl.pmfactory.ops` (subject to migration validation) |
| Release owner | `Nevaehni` | `Nevaehni` |
| Release repository | `OpsMaxx` | `pmf-ops` |
| Release URL | `https://github.com/Nevaehni/OpsMaxx/releases/latest` | `https://github.com/Nevaehni/pmf-ops/releases/latest` |

Coordinate the rename with release automation. Temporarily prevent automatic publication while the repository slug and application metadata are inconsistent. With an authorized GitHub administrator, rename the repository under Settings > General, or run the following command using an authenticated GitHub CLI:

```bash
gh repo rename pmf-ops --repo Nevaehni/OpsMaxx
```

For existing local clones whose `origin` points at the current repository:

```bash
git remote set-url origin https://github.com/Nevaehni/pmf-ops.git
git remote -v
```

Do not change an `upstream` remote that intentionally points at `OpsMaxx/OpsMaxx`. Preserve Git history and required license notices. Do not depend on old repository redirects for new builds.

Update `package.json` homepage, repository and issue-reporting metadata where appropriate. Confirm that `electron-builder.yml`, `dev-app-update.yml`, and `src/shared/releaseSource.ts` all point at `Nevaehni/pmf-ops`; update and run `tests/forkRelease.test.ts`. Review `.github/workflows/fork-release.yml`, `.github/workflows/release.yml`, `scripts/fork-version.mjs`, and any repository-slug guards or release links. Keep the upstream-only exclusion for `OpsMaxx/OpsMaxx` intact. Check issue reporting, badges, package distribution, and release artifacts. Preserve monotonically increasing release versions. Validate old-build update behavior and credential/config migration before publishing the first PMF Ops release. If old installations cannot safely auto-upgrade, document the supported manual migration and rollback process.

### 11.2 Repository implementation map

The following files and directories are relevant to the rebrand. Verify them against the current branch before implementation.

| Path | Responsibility |
| --- | --- |
| `src/renderer/src/styles/tokens.css` | Centralize semantic color, typography, spacing, and theme tokens |
| `src/renderer/src/styles/global.css` | Shared layout and component styles; consume semantic tokens |
| `src/renderer/index.html` | Application title |
| `src/renderer/src/App.tsx` | Review application shell and user-facing branding |
| `build/` | Installer and platform application icons |
| `resources/` | Runtime application assets |
| `docs/images/` | Documentation logos and updated screenshots |
| `package.json` | Product metadata and package/CLI identity |
| `electron-builder.yml` | Application identity, installer metadata, and distribution |
| `dev-app-update.yml` | Development update configuration |
| `.github/workflows/release.yml` | Original release workflow; preserve upstream-only safeguards |
| `.github/workflows/fork-release.yml` | Target repository release automation and slug checks |
| `src/shared/releaseSource.ts` | Release owner, repository, and manual download link |
| `scripts/fork-version.mjs` | Release versioning and publish-target validation |
| `tests/forkRelease.test.ts` | Ensure build, development updater, and runtime release targets agree |
| `README.md` | Product description, documentation, and attribution |
| `tests/branding.test.ts` | Branding regression checks |
| `LICENSE` and `THIRD-PARTY-NOTICES.md` | Preserve required upstream and third-party notices |

### 11.3 Implementation rules

1. Inspect the existing theme tokens and reuse their names where the semantics match.
2. Implement the palette centrally, then migrate hardcoded colors only where appropriate. Preserve syntax, terminal ANSI palettes, and user-defined themes.
3. Apply the wordmark and approved symbol consistently across the application, installers, documentation, and About screen.
4. Keep PMF Ops as a visual and product rebrand; do not change unrelated functionality, security controls, or workflows merely to match the new identity.
5. Treat changes to package names, application IDs, update channels, CLI commands, storage directories, keychain entries, and MCP configuration as a separate migration. Validate compatibility and credential access before release.
6. Publish PMF Ops only through the authorized `Nevaehni/pmf-ops` distribution channel unless ownership is separately transferred to an approved PM Factory organization. Retain the MIT license, upstream copyright notices, and required third-party notices.
7. Update branding tests without suppressing legitimate upstream attribution or necessary compatibility identifiers.

## 12. Acceptance criteria

- [ ] The actual GitHub repository has been renamed from `Nevaehni/OpsMaxx` to `Nevaehni/pmf-ops`, with history preserved.
- [ ] Repository metadata, local remotes, release configuration, manual download links, and CI/CD guards use the correct target slug.
- [ ] Original `OpsMaxx/OpsMaxx` attribution and intentional upstream references remain intact.
- [ ] Fork release regression tests pass, and updater and release behavior have been verified before publishing.
- [ ] User-facing product naming consistently uses `PMF Ops`.
- [x] Final logo concept is approved and exported in appropriate platform formats.
- [ ] App icon remains recognizable at 16 px and 32 px.
- [ ] Both light and dark themes use the documented semantic color roles.
- [ ] Application components consume shared tokens instead of arbitrary brand color literals.
- [ ] Text, focus indicators, control boundaries, and state combinations are contrast-tested.
- [ ] Operational states are distinguishable without relying solely on color.
- [ ] SSH, database, network, monitoring, container, vault, and AI-agent views retain consistent styling and existing functionality.
- [ ] Terminal themes and user preferences remain functional.
- [ ] Keyboard navigation, focus, and accessibility behavior are preserved.
- [ ] Updated app identity and distribution configuration are tested independently of visual changes.
- [ ] Required upstream license and attribution notices are retained.

## 13. Design decisions and approval status

- **Confirmed:** product name `PMF Ops`; rebranding target `Nevaehni/OpsMaxx`; repository rename required.
- **Proposed target slug:** `Nevaehni/pmf-ops`, consistent with the previously proposed package and CLI name. The GitHub lookup did not find an existing repository at this slug, but availability must be confirmed at rename time.
- **Approved:** the Ops Gear symbol (section 3.2), built on PM Factory's gear.
- **Proposed:** tagline, dark-mode default, extended palette, typography, layout tokens, and technical identifiers in this document.
- **Reference:** PM Factory's public website supplies the corporate teal; all other theme values are proposed product-specific extensions rather than official corporate brand guidelines.
- **Scope:** this document specifies the design and repository rename requirements. It does not represent a completed repository rename or rebrand, a security review, name/trademark clearance, or an approved production release.
