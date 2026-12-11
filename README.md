<!-- Attention template README maintainers: The content in the portion of this README following the Template Info section roughly parallels that of the paranext-multi-extension-template. When editing one, please consider whether similar changes should also be made in the other.-->

# Interlinearizer

Interlinearizer extension for Platform.Bible

## Installing a released build

To use the Interlinearizer without building it yourself, go to the
[releases page](https://github.com/sillsdev/interlinearizer-extension/releases) and follow
[INSTALL.md](INSTALL.md). Each release carries the extension itself
(`interlinearizer_<version>_<platform>.zip`, one for each of Windows, macOS and Linux) and the Paratext 10 installers it is meant to be used with.
INSTALL.md walks through installing that application, dropping the extension zip into its extensions
folder, and opening the Interlinearizer.

**Windows, macOS, and Linux** — the Linux build is a 64-bit Intel/AMD (`amd64`) snap. Attaching the
application build to each release is temporary; once Paratext 10 has
publicly available releases of its own, the install docs will point there for it instead.

The rest of this README is for developing the extension from source.

<!-- Opening comment tag for Template Info Section. Ignore this for now. More info in [Hide Template Info](#hide-template-info).

## Template Info

This is a Webpack project template pre-configured to build a Platform.Bible extension. It includes only the bare essentials required for an extension to work.

Note that the `*.web-view.*` files and the `assets` folder mentioned in [Summary](#summary) are **not** included in this template. For examples of what these might look like, refer to any extension that is based on either this template or the [paranext-multi-extension-template](https://github.com/paranext/paranext-multi-extension-template) — for instance, the [Text Collection extension](https://github.com/paranext/paratext-bible-extensions/tree/main/src/paratext-bible-text-collection).

**Important:** Before proceeding to use this template, consider whether you intend to build a single extension to be packaged and installed independently, or a set of related extensions that should be used together. If the latter, it would be better to use the [template pre-configured to build an arbitrary number of Platform.Bible extensions in one repo](https://github.com/paranext/paranext-multi-extension-template) instead of this template.

### Customize extension details

Follow these instructions to customize the template to be your own Platform.Bible extension. This section is a more generalized version of the [`Your first extension` guide](https://github.com/paranext/paranext-extension-template/wiki/Your-First-Extension), which contains step-by-step instructions to build a "Hello World" extension.

#### Install and hook up to the template

Note: please skip this section and continue with [Replace placeholders](#replace-placeholders) if you are following these instructions as part of [creating an extension within `paranext-multi-extension-template`](https://github.com/paranext/paranext-multi-extension-template#to-create-a-new-extension-in-this-repo).

To make the process of customizing from the template as smooth as possible, we recommend you do the following before anything else:

- [Install and set up this repo](#to-install)
- [Update this extension from the template](#to-update-this-extension-from-the-template) to hook everything up for smooth updates in the future.

#### Replace placeholders

For your extension name, we recommend that you use [lowerCamelCase](https://developer.mozilla.org/en-US/docs/Glossary/Camel_case) in some contexts and [kebab-case](https://developer.mozilla.org/en-US/docs/Glossary/Kebab_case) in other contexts. We generally recommend lowerCamelCase when using the name in code (like making a new command on the PAPI, for example), and we recommend kebab-case when using the name in relation to the file system, the repository, `npm`, and the extension's `.d.ts` types module. The following instructions are written accordingly.

- In this `README.md`:

  - Replace the first line `# paranext-extension-template` with `# your-extension-name` (kebab-case)
  - Below the first line, replace the extension description with your own description
  - In the [Summary](#summary) section, replace `src/types/paranext-extension-template.d.ts` with `src/types/your-extension-name.d.ts` (kebab-case)

- In `manifest.json`:

  - Replace `paranextExtensionTemplate` with `yourExtensionName` (lowerCamelCase)
  - Replace `src/types/paranext-extension-template.d.ts` with `src/types/your-extension-name.d.ts` (kebab-case)
  - Update ownership information and other relevant fields as desired

- In `package.json`:

  - Replace `paranext-extension-template` with `your-extension-name` (2 occurrences - kebab-case)
  - Update ownership information and other relevant fields as desired

- In `assets/displayData.json`:

  - If your extension has an icon, update the `icon` value to point towards the icon file (for example: `assets/icon.svg`)
  - Update the `moreInfoUrl` field to web URL to a page where users can find out more information about you / your organization / your extension.
  - Update the `supportUrl` field to web URL to a support page where users can request help and report issues with your extension.
  - Update the `en` entry of `localizedDisplayInfo` so that:

    - `displayName` contains a human-readable name for your extension (i.e. `Your Extension Name`).
    - `shortSummary` contains a short, few sentence summary of what your extension does.
    - `description` points to a Markdown (`.md`) file containing the full description of your extension (similar to what you would put in a `README`).

  - If your extension supports multiple languages, add another entry to `localizedDisplayInfo` by copying and pasting the `en` entry, changing `en` to the [BCP 47 language tag](https://en.wikipedia.org/wiki/IETF_language_tag) of the language you want to support, and translating the `displayName`, `shortSummary`, and `description` fields appropriately. We recommend naming your description files `description-<language tag>.md`.

- In `LICENSE`:

  - Adjust as desired (feel free to choose a different license)
  - If you choose to stay with the current license, update the copyright statement

- Rename `src/types/paranext-extension-template.d.ts` to `src/types/your-extension-name.d.ts` (kebab-case)

  - In this renamed file, replace `paranext-extension-template` with `your-extension-name`

- In `src/main.ts`, replace the extension's display name in the logged activation and deactivation messages with `Your Extension Name`

- In `.github/assets/release-body.md`, replace the release notes with ones describing your extension, and make other adjustments as desired.

#### Customize the extension manifest and package information

The `manifest.json` and `package.json` files contain information specific to your extension. Add your extension's details in these two files as needed. See more information on the `manifest.json` and `package.json` files in [Extension Anatomy](https://github.com/paranext/paranext-extension-template/wiki/Extension-Anatomy#extension-manifest).

#### Hide Template Info

Once finished customizing this template to be your own, you can uncomment the [HTML comment tag](https://www.w3schools.com/html/html_comments.asp) above the [Template Info](#template-info) section to hide this template-related info in this readme. You can do this by clicking on the line and doing CTRL + / in VS Code. You can also do this manually by removing the first opening '&lt;!--' and the only closing '--&gt;' on the line. Leaving this info commented in your readme will hide it in your readme while avoiding merge conflicts if you decide to [update this extension from the template](#to-update-this-extension-from-the-template) in the future. If you never want to update this extension from the template, you can remove the [Template Info](#template-info) section and sub-sections of this readme.

Note: if you [update this extension from the template](#to-update-this-extension-from-the-template), there may be important changes in this section like additional customizations you must make to this extension. Please keep an eye out for readme changes when updating from the template.

<!-- Closing comment tag for Template Info Section -->

## Summary

The general file structure for an extension is as follows:

- `INSTALL.md` contains end-user instructions for installing a released build into Platform.Bible and opening the Interlinearizer. It is linked from the body of every release, so keep its GitHub URL stable
- `package.json` (and `package-lock.json`) contain information about this extension's npm package and lockfile. They are required for Platform.Bible to use the extension properly. The lockfile is project-specific and is not synced from the template. The built extension is copied into the build folder
- `manifest.json` is the manifest file that defines the extension and important properties for Platform.Bible. It is copied into the build folder
- `src/` contains the source code for the extension
  - `src/main.ts` is the main entry file for the extension. It registers the WebView provider and the extension's commands
  - `src/types/interlinearizer.d.ts` is this extension's types file that defines how other extensions can use this extension through the `papi`. It is copied into the build folder
  - `*.web-view.tsx` files will be treated as React WebViews
  - `*.web-view.scss` files provide styles for WebViews
  - `src/components/` and `src/hooks/` contain the WebView's React components and hooks
  - `src/services/` contains the extension host's services, among them sessions, undo history, project storage, and Paratext 9 import
  - `src/cache/` holds the WebView's page cache over the host's sessions, and the hooks that read through it
  - `src/parsers/papi/` turns Platform.Bible's USJ into tokenized books, and `src/parsers/pt9/` parses Paratext 9 lexeme ids and documents its interlinear XML
  - `src/converters/pt9/` converts Paratext 9 interlinear data into this extension's analysis model
  - `src/utils/` contains logic shared across the extension, such as re-anchoring and segmentation
  - `src/__tests__/` contains the Jest unit tests, laid out like `src/`
- `c-sharp/` contains the C# host the extension starts, and the Harmony model it stores analysis with; see [AGENTS.md](AGENTS.md#c-host)
- `__mocks__/` contains Jest mocks for the PAPI, file modules, and test fixtures used by tests in `src/__tests__/`. The `@papi/backend` and `@papi/frontend` mocks are used mutually exclusively (backend for main.ts tests, frontend for WebView tests); each mock file ends with `export {}` so TypeScript treats it as a module.
- `assets/` contains asset files the extension and its WebViews can retrieve using the `papi-extension:` protocol, as well as textual descriptions in various languages. It is copied into the build folder
  - `assets/displayData.json` contains (optionally) a path to the extension's icon file as well as text for the extension's display name, short summary, and path to the full description file
  - `assets/descriptions/` contains textual descriptions of the extension in various languages
    - `assets/descriptions/description-<locale>.md` contains a brief description of the extension in the language specified by `<locale>`
- `contributions/` contains JSON files the platform uses to extend data structures for things like menus and settings. The JSON files are referenced from the manifest
- `test-data/` contains sample Paratext 9 interlinear data for development and tests: `Pt9InterlinearProjectData.json` is the served payload the converter's tests read, and `test-data/pt9-projects/` holds whole Paratext 9 projects for testing an import by hand (see its [README](test-data/pt9-projects/README.md))
- `e2e-tests/` contains the Playwright end-to-end tests and the in-app performance scenarios; see [End-to-end tests](#end-to-end-tests)
- `perf/` contains the performance harness's dataset generator, benchmarks and committed results; see its [README](perf/README.md)
- `docs/` contains design documents
- `webpack/` contains the Webpack configurations that build the WebView and main bundles
- `scripts/` and `lib/` contain scripts the npm scripts run, among them the dependency-scope check and the template baseline it compares against
- `AGENTS.md` (loaded through `CLAUDE.md`) guides AI agents editing this repo, and `REVIEW.md` lists conventions reviewers commonly mistake for defects
- `user-questions.md` collects UX questions for review with people outside the development team
- `.github/` contains files to facilitate integration with GitHub
  - `.github/workflows` contains [GitHub Actions](https://github.com/features/actions) workflows for automating various processes in this repo (e.g. **Test** and **Lint** on push/PR to main, release-prep, hotfix-\*; **Publish** and **Bump Versions** manual dispatch; **Verify Release** on publishing or editing a release; **CodeQL** for security)
  - `.github/assets/release-body.md` is the template for the body of [releases published using GitHub Actions](#publishing). The Publish workflow substitutes its version placeholders into a copy outside the repo, and that copy plus a generated changelog becomes the release body
- `dist/` is a generated folder containing the built extension files
- `release/` is a generated folder containing zips of the built extension files
- `.notices/` is a generated folder containing the module lists and build stamp that paranext-core's third-party notices generator reads

> See the [Extension Anatomy wiki page](https://github.com/paranext/paranext-extension-template/wiki/Extension-Anatomy) for more information about the various files that comprise an extension and their relationships to each other.

## To install

### Install dependencies:

1. Follow the instructions to install [`paranext-core`](https://github.com/paranext/paranext-core#developer-install). We recommend you clone `paranext-core` in the same parent directory in which you cloned this repository so you do not have to [reconfigure paths](#configure-paths-to-paranext-core-repo) to `paranext-core`.
2. In this repo, run `npm install` to install local and published dependencies

Install core first: its install stages the editor packages this repo's `file:` dependencies resolve through. npm links a missing `file:` target silently, so installing here against a core that was never installed fails later as a webpack resolution error rather than at install time. To recover:

```bash
npm run core:install   # npm --prefix ../paranext-core install
npm install
```

Node is pinned through this repo's `volta.node`; [Volta](https://volta.sh) is the simplest way to match it.

### Configure paths to `paranext-core` repo

If you cloned `paranext-core` anywhere other than in the same parent directory in which you cloned this repository, update the paths to `paranext-core` in this repository's `package.json` to point to the correct `paranext-core` directory.

## To run

### Running Platform.Bible with this extension

To run Platform.Bible with this extension, first publish the C# host for this machine (which needs the .NET 11 SDK), then start:

```bash
npm run build:c-sharp -- <runtime id>   # e.g. linux-x64, win-x64, osx-arm64
npm start
```

Sessions other than a Paratext 9 import's open on the C# host by default, so they fail to open until it is published. Publish it again after changing anything under `c-sharp/`.

Note: The built extension will be in the `dist` folder. In order for Platform.Bible to run this extension, you must provide the directory to this built extension to Platform.Bible via a command-line argument. This command-line argument is already provided in this `package.json`'s `start` script. If you want to start Platform.Bible and use this extension any other way, you must provide this command-line argument or put the `dist` folder into Platform.Bible's `extensions` folder.

### Building this extension independently

To watch extension files (in `src`) for changes:

`npm run watch`

To build the extension once:

`npm run build`

## To package for distribution

To package this extension into a zip file for distribution:

`npm run package`

That zip carries the C# host for every platform. Releases instead carry one zip per platform, each with only its own host, which `npm run build:production && npm run zip:platforms` writes.

## Testing

### Unit tests

Unit tests use [Jest](https://jestjs.io/) and live in `src/__tests__/`. To run:

```bash
npm test                 # run all tests
npm run test:coverage    # run with coverage report (output to coverage/)
```

### End-to-end tests

E2E tests use [Playwright](https://playwright.dev/) and live in `e2e-tests/`. They launch Platform.Bible with this extension loaded and verify behavior through the real UI. Global setup builds the extension first; `paranext-core` must have deps installed (e.g., with `npm run core:install`).

```bash
npm run test:e2e         # smoke tests, then CDP feature tests
npm run test:e2e:smoke   # smoke tests only
npm run test:e2e:cdp     # CDP feature tests only
```

Each tier launches its own Platform.Bible instance and tears it down afterward. To iterate against a warm instance, run `npm run start:cdp` first; the CDP tier reuses it and leaves it running.

New feature tests should use `cdp.fixture` and navigate entirely through visible UI. See `e2e-tests/tests/_example/` for a reference template, and [e2e-tests/README.md](e2e-tests/README.md) for the full protocol.

### Performance

The performance harness times the data layer in Node and the extension in the app. See [perf/README.md](perf/README.md).

## Publishing

These steps will walk you through releasing a version on GitHub and bumping the version to a new version so future changes apply to the new in-progress version. Publishing the release is what gives testers a public download link: the zip attached to a published GitHub release can be downloaded without a GitHub account, whereas an Actions build artifact cannot. [INSTALL.md](INSTALL.md) is the page to point testers at once a release is published.

1. Make sure the versions in this repo are on the version number you want to release. If they are not, manually dispatch the [Bump Versions workflow](#bumping-version-without-publishing-a-release) or run the `bump-versions` npm script to set the versions to what you want to release on the branch you want to release from.

2. Manually dispatch the Publish workflow in GitHub Actions targeting the branch you want to release from. This workflow creates a new pre-release for the version you intend to release and creates a new `bump-versions-<next_version>` branch to bump the version after the release so future changes apply to a new in-progress version instead of to the already released version. This workflow has the following inputs:

- `version`: Enter the version you intend to publish (e.g. 0.2.0). This is simply for verification to make sure you release the code that you intend to release. It is compared to the version in the code, and the workflow will fail if they do not match.
- `studioVersion` and `studioRunId`: The Paratext 10 build to attach to this release — its version (e.g. 0.4.0-alpha.1) and the ID of the `paranext/paratext-10-studio` Package workflow run that built it (e.g. 35758007497, from the run's URL). The workflow downloads that run's Windows, macOS, and Linux installers from S3, attaches them to the release, and substitutes the version into the release body.
  - The run must have been dispatched with **Upload the release assets to the configured S3 bucket** checked.
  - Pick the newest such run, so its paranext-core revision is closest to the one this workflow builds against (recorded in its job summary).
  - That repo is private and needs granted access.
  - To read a run's version and S3 locations: `gh run view <run ID> -R paranext/paratext-10-studio --log | grep -o 'https://paratext-10-studio-releases[^]]*'`
- `lexiconRunId`: Optional. Left blank, the workflow attaches the Lexicon extension zip from [FieldWorks Lite's latest release](https://github.com/sillsdev/languageforge-lexbox/releases/latest), and fails if that release has none. To attach a newer build, enter the ID of a `sillsdev/languageforge-lexbox` FieldWorks Lite run (e.g. 38258841011, from the run's URL) whose `fw-lite-extension` artifact to use. The release body records the Lexbox commit either way.
  - The run must not be a pull request's: those build an unmerged merge commit, so the workflow rejects them.
  - Its Package the Platform.Bible extension job must have succeeded, and its artifacts must not have expired.
  - Lexbox is public, so no granted access is needed.
  - To list recent successful runs that aren't pull requests' runs: `gh run list -R sillsdev/languageforge-lexbox -w fw-lite.yaml --status success -L 50 --json databaseId,event,headBranch -q '.[] | select(.event | startswith("pull_request") | not) | "\(.databaseId) \(.event) \(.headBranch)"'`
- `newVersionAfterPublishing`: Enter the version you want to bump to after releasing (e.g. 0.3.0-alpha.0). Future changes will apply to this new version instead of to the version that was already released. Leave blank if you don't want to bump.
- `bumpRef`: Enter the Git ref you want to create the bump versions branch from, e.g. `main`. Leave blank if you want to use the branch selected for the workflow run. For example, if you release from a stable branch named `release-prep`, you may want to bump the version on `main` so future development work happens on the new version, then you can rebase `release-prep` onto `main` when you are ready to start preparing the next stable release.

    <details>
        <summary>[Optional] Create a new pre-release and bump versions branch manually </summary>

  #### Manually create a new pre-release and bump versions branch

  Alternatively, you can create a new pre-release manually:

  ```bash
  npm run build:production && npm run zip:platforms
  # Create a new pre-release in GitHub on tag `v<version>`
  # Copy `.github/assets/release-body.md` into the release body and fill in its placeholders by
  #   hand — the extension zip names, the INSTALL.md link tag, `<Studio version>`, and the Lexicon
  #   zip name and `<Lexicon build>`; nothing substitutes them on this path. Publish writes
  #   `<Lexicon build>` as the FieldWorks Lite release or run the zip came from plus its Lexbox
  #   commit, e.g. "FieldWorks Lite release [<tag>](<release URL>), Lexbox commit `<sha>`"
  # Download the Paratext 10 installers from S3 and attach them under the names the body gives
  # Download a Lexicon zip from a FieldWorks Lite release and attach it
  # Press the "Generate release notes" button in the release creation page to generate a changelog
  # Attach contents of `release` folder to the release
  ```

  Then bump versions by running the following:

  ```bash
  npm run bump-versions <next_version>
  ```

  Or bump versions manually:

  ```bash
  git checkout -b bump-versions-<next_version>
  npm version <next_version> --git-tag-version false
  # Change version in the extension's `manifest.json`
  git commit -a -m "Bumped versions to <next_version>"; git push -u origin HEAD
  ```

    </details>

3. Install an extension zip against at least one of the attached Paratext 10 installers and confirm the Interlinearizer tab renders, then adjust the draft release's body and other metadata as desired and publish the release. Until it is published it stays a draft, which is visible only to people with write access to this repo — publishing is what makes the files downloadable by testers. Publishing also runs the Verify Release workflow, which fails if the body still has an unfilled `<Studio version>`, `interlinearizer_<version>_<platform>.zip`, or Lexicon placeholder, if its INSTALL.md link does not point at this release's tag, or if any of the files the body names is not among the attached assets; all of these are fixable on the published release, and editing it runs the check again. Attaching an asset is not itself an edit, so after attaching a missing file to a published release, save any change to the release description to re-run the check.

4. Open a PR and merge the newly created `bump-versions-<next_version>` branch.

### Bumping version without publishing a release

Sometimes, it may be useful to change the version without [publishing a release](#publishing).

To bump versions without publishing a release, manually dispatch the Bump Versions workflow in GitHub Actions targeting the branch on which you want to change versions. Alternatively, you can run the `bump-versions` npm script. This workflow will create a branch named `bump-versions-<version>` from the target branch (or, if running the script, your current head) with the needed changes. Open a PR and merge that new branch into the branch on which you want to change versions.

This workflow has the following inputs:

- `newVersion`: enter the version you want to bump to (e.g. 0.3.0-alpha.0). Future changes will apply to this new version instead of to the version.

For example, to bump branch `my-branch` to version `0.2.0`, run the following:

```bash
git checkout my-branch
npm run bump-versions -- 0.2.0
```

Then create a PR and merge the `bump-versions-0.2.0` branch into `my-branch`. `my-branch` is now ready for release.

### Publishing problems

Following are some problems you may encounter while publishing and steps to solve them.

#### `@swc/core` Failed to load native binding

If you see the following error in the GitHub Actions workflow logs while packaging:

```
Module build failed (from ./node_modules/swc-loader/src/index.js):
Error: Failed to load native binding
```

Please see ["Failed to load native binding" in the Troubleshooting guide for how to solve this problem](https://github.com/paranext/paranext/wiki/Troubleshooting-Guide#failed-to-load-native-binding).

## To update this extension from the template

This extension project is forked from [`paranext-extension-template`](https://github.com/paranext/paranext-extension-template), which is updated periodically and will sometimes receive updates that help with breaking changes on [`paranext-core`](https://github.com/paranext/paranext-core). We recommend you periodically update your extension by merging the latest template updates into your extension.

To set up this extension to be updated from the template, run the following command once after cloning this repo:

```bash
git remote add template https://github.com/paranext/paranext-extension-template
```

To update this extension from the template, make sure your repo has no working changes. Then run the following commands:

```bash
git fetch template
git merge template/main --allow-unrelated-histories
```

Merging is also what moves the baseline `npm run lint:dependencies` compares dependency versions against, so in the same commit refresh that baseline from the template you just merged:

```bash
npm run template:baseline
```

Run that before fetching the template again, so the baseline records the state you actually merged. It writes both the copy and the `MERGED_TEMPLATE_COMMIT` id recorded beside it in [`scripts/check-dependency-scope.cjs`](scripts/check-dependency-scope.cjs), so the two cannot drift apart. Nothing resolves that id — it is there so the check's output names a template state you can go and look at.

For more information, read [the instructions on the wiki](https://github.com/paranext/paranext-extension-template/wiki/Merging-Template-Changes-into-Your-Extension).

After updating this extension from the template, clear all temp/cache files and regenerate the extension's `package-lock.json` with this command:

```bash
npm run core:reinstall
```

**Note:** The merge/squash commits created when updating this repo from the template are important; Git uses them to compare the files for future updates. If you edit this repo's Git history, please preserve these commits (do not squash them, for example) to avoid duplicated merge conflicts in the future.

Dependabot covers only the packages this extension adds on top of the template, so that its updates never move a template-owned dependency ahead of the template. `npm run lint:dependencies` enforces that split: it compares `package.json` against the template's and reports any package whose version range has drifted, plus any mismatch between the extension's own packages and the allow list in [`.github/dependabot.yml`](.github/dependabot.yml), whose grouping patterns and allow list it holds to each other: a departing package cannot leave its grouping line behind, and a dev dependency this extension adds cannot slip out of the group that spares it a pull request of its own. Entries on the allow and ignore lists are literal package names: the check reports an entry it cannot read that way — a wildcard, or one selecting packages by dependency type — rather than guessing at what it covers. A version range this extension holds apart from the template's on purpose belongs in the recorded list at the top of [`scripts/check-dependency-scope.cjs`](scripts/check-dependency-scope.cjs). The template side of the comparison is [`scripts/merged-template-package.json`](scripts/merged-template-package.json), a verbatim copy of the template's manifest as of the commit this repo last merged, so a range difference means this extension moved the range: bumps the template makes between merges are ours to pick up at the next merge rather than a lint failure to fix now. Only a template merge moves that baseline; Dependabot's own updates never do, because its allow list covers only packages the template does not own.

## Special features in this project

This project has special features and specific configuration to make building an extension for Platform.Bible easier. Rather than duplicating the full explanation here, please refer to the [`Special Features in this project` section of the multi-extension template README](https://github.com/paranext/paranext-multi-extension-template?tab=readme-ov-file#special-features-in-this-project) for details on these features.
