<h1 align="center"><img src="web/vibe.svg" width="39" alt=""> Vibe</h1>

<p align="center"><strong>Trace a test result back to the commit, design and requirement it covered.</strong></p>

<p align="center"><a href="README.md">简体中文</a> · English</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#explore-the-demo">Demo</a> ·
  <a href="docs/README.md">Documentation (中文)</a> ·
  <a href="#development">Development</a>
</p>

Vibe is a self-hosted web application with an optional plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). It connects requirements, designs, Git commits and test reports within each system. The Gantt view compares planned and actual dates across all requirements. Administrators configure repository URLs and branches. Members choose one local directory per repository in the desktop plugin. Matching checkouts are reused. Only empty directories are cloned using local Git credentials.

![Gantt view showing planned and actual dates for four requirements](docs/acceptance/screens/gantt.png)

## Downloads

[v0.5.0-rc.2-offline.16](https://github.com/Bill2718/Vibe/releases/tag/v0.5.0-rc.2-offline.16) · **[Desktop plugin 28.9](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-plugin.28.9/Vibe-Plugin-0.5.0-rc.2.enterprise.28.9-universal.zip)** · [Plugin SHA-256](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-plugin.28.9/Vibe-Plugin-0.5.0-rc.2.enterprise.28.9-universal.zip.sha256) · **[Offline server for Linux AMD64](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.16/Vibe-dist-v0.5.0-rc.2-offline.16-dist-amd64.zip)** · [SHA256SUMS](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.16/SHA256SUMS)

For Linux AMD64 Kubernetes, download the server ZIP and SHA256SUMS above, or extract the [source ZIP](https://github.com/Bill2718/Vibe/archive/refs/tags/v0.5.0-rc.2-offline.16.zip) and run `bash scripts/package-offline.sh` on a connected builder. Take both files from `output/releases/<tag>/`. See [build requirements](docs/build-dist.md).

PostgreSQL defaults to `sslmode=disable` for trusted networks that permit unencrypted connections. Use `sslmode=verify-full` when TLS is required. Existing settings and external Secrets remain unchanged.

For either path, [verify and extract the package](docs/one-click.md), edit `vibe.env`, run `bash deploy.sh --check`, then `bash deploy.sh`. Plugin 28.9 restores business sessions and saved drafts on the same computer. This plugin update requires no server changes. Server login and managed run expiration still apply. See the [Compose and plugin guide](docs/deployment.md).

**Default skills in offline.16**　Fresh installations use the updated requirements, solution design, detailed design, development and testing skills. The desktop plugin includes the updated built-in rules. [Download all five skills](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.16/Vibe-Skills.zip) · [Individual stage ZIPs](https://github.com/Bill2718/Vibe/releases/tag/v0.5.0-rc.2-offline.16)

**Upgrading from offline.15**　No new database migration. Back up the database, attachments and configuration, upgrade the service and plugin, then reopen sessions. Existing platform selections, system overrides and pilot switches are preserved. To update managed defaults, download the current versions under Skills Management → Platform Defaults, then upload each stage ZIP separately. Restore the previous packages and selections to roll back.

Before upgrading from offline.14, save work, stop writes and back up PostgreSQL, attachments, private configuration and binaries. Retain `vibe.env` and compare it with the new template. The server applies [migration 032](docs/migrations.md) on startup. Update the plugin to `0.5.0-rc.2.enterprise.28.9`, reopen sessions and reconfirm knowledge bindings. Verify sign-in, prior records and attachments. To roll back, stop writes and restore the matching database, files, configuration and binaries.

**Multiple Skills per stage** are opt-in in this release. Use the matching plugin and service. Enable `VIBE_COMPOSITIONS=1` or Helm `skillPilots.compositions=true` alongside the managed stage pilot. See the [configuration guide](docs/guide/skills.md).

Use [Skills administration](docs/guide/skills.md) to view, download or upload one stage at a time. Managed stages are opt-in. In Compose, set `VIBE_REQUIREMENT_PILOT=1` for requirements and `VIBE_STAGE_PILOT=1` for later stages. The Helm values are `skillPilots.requirement` and `skillPilots.stages`. Check each system’s selected version and AI permissions before enabling a pilot.

Enable the WeKnora plugin alongside Vibe in the same DSH profile. Enter only the exact [knowledge base name](docs/guide/enterprise-knowledge.md) in Vibe. [Migration 032](docs/migrations.md) removes stored credentials and stops active managed runs tied to the old connections. Back up before upgrading both components.

## Windows packaging for the server and DSH plugin

**[Download the Windows Toolkit ZIP (67 MB)](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.14/Vibe-Windows-Toolkit-v0.5.0-rc.2-offline.14.zip)** · [Toolkit SHA-256](https://github.com/Bill2718/Vibe/releases/download/v0.5.0-rc.2-offline.14/Vibe-Windows-Toolkit-v0.5.0-rc.2-offline.14.zip.sha256) · [Matching offline.14 source ZIP](https://github.com/Bill2718/Vibe/archive/refs/tags/v0.5.0-rc.2-offline.14.zip)

Use Windows 10/11 x64, Node.js 24.12 through 24.x with npm 11, the built-in `tar.exe`, an accessible npm registry and at least 1 GB of free space. The developer PC needs no Docker, Jenkins, Helm or WSL.

1. **Install once.** If you already have offline.14 sources, download just the toolkit and checksum. Verify the ZIP with PowerShell `Get-FileHash` and extract it outside the source directory. Double-click `setup.cmd`, drag the source folder containing `package.json` into the prompt and press Enter. The toolkit includes the Linux AMD64 base.
2. **Build.** Save your changes, double-click `build.cmd` in the source root and press Enter for both packages. Choose 2, 3 or 4 for the server, plugin or Skills individually, or 5 for a preflight check.
3. **Deliver.** Send both ZIPs, `SHA256SUMS` and `release.json` together from the `output/releases/<build-id>/` folder that opens. Verify runtime behavior on Linux AMD64 before rollout.

Keep the npm lockfile in sync. New native dependencies, deployment templates and runtime changes require further validation. See the [Windows guide](docs/windows-dist.md) and [toolkit assembly](docs/build-dist.md#windows-toolkit). The legacy offline.11 toolkit only works with offline.12 sources.

## Quick start

The desktop package excludes the UA analysis runtime. The [archived build](https://github.com/Bill2718/Vibe/releases/tag/v0.5.0-rc.2-offline.9) includes it. Upgrade the server and plugin together.

For the standalone browser UI run `npm ci` and `npm run start:web`, then open [Vibe](http://127.0.0.1:4671/vibe/). Sign in with the initial credentials in `.local/access.txt`. This mode does not require DSH or pnpm. See [deployment](docs/deployment.md) for Docker Compose and plugin configuration.

For the DSH demo use Node.js `>=24.12 <25` with npm. Install Git on each desktop that downloads code. Make sure `curl`, `dsh`, `pnpm`, `initdb`, `pg_ctl`, `psql` and `createdb` are on your path. See the [tested setup](docs/getting-started.md). From a short checkout path, run as a regular user.

```sh
npm ci
npm run demo
```

Open the [demo](http://127.0.0.1:4691/vibe/) or [launch through DSH](http://127.0.0.1:4690/?vibe=1). Sign in with the initial credentials in `.local/demo/access.txt`. Run `npm run demo:stop` to stop the demo without deleting data.

Use `npm start` and `npm stop` for a [separate blank instance](http://127.0.0.1:4670/vibe/). Its initial credentials are in `.local/access.txt`. Keep `.local/` private. Both instances are intended for local use.

## Explore the demo

1. Select **设备运维系统 · 示例** and open **需求管理**. In **成果**, find EAM-0001. Select **通过** to compare the successful retest with the original failure.
2. Follow the linked development record to the Git commit and the exact technical design revision. The development design and commit tabs share one schedule. Updating a requirement preserves the versions referenced by earlier work.
3. Switch to **排期** to maintain dates or **甘特图** for a read-only overview. Blue bars show the plan, green shows actual work and orange marks time beyond the deadline. Select a stage to compare its original and current plan.
4. Switch to **质量管理系统 · 示例** to verify that the initial super administrator (`admin`) retains access to every stage. Other accounts receive roles per system.

[Compare revisions](docs/acceptance/screens/compare.png) · [Design editor](docs/acceptance/screens/design.png) · [Test report](docs/acceptance/screens/report.png) · [Schedule details](docs/acceptance/screens/gantt-detail.png)

## Development

```sh
npm run check
npm test
```

The test suite needs Google Chrome and available ports 4680 and 4681. It creates a temporary PostgreSQL instance, exercises the plugin through DSH and verifies persistence across restarts. Rebuild the BlockNote bundle with `npm run build:editor` after changing `editor/`.

[Architecture](docs/architecture.md) · [Management API](docs/management.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)
