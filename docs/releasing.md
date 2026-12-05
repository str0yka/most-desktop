# Publish a Most release

The workflow publishes to this repository's GitHub Releases page using the built-in GitHub Actions token.

## Preview and publish

1. On `main`, set the stable version in `package.json` and `package-lock.json`. The first release with an installer uses `0.2.0`.
2. In GitHub Actions, open **Release Most on GitHub** and choose **Run workflow**. Select `main` and mode `preview`.
3. Read the notes in the run summary. Download the `most-release-preview` artifact. Check the SHA-256 of `Most-<version>-win-x64-setup.exe` against `preview.json`.
4. On a clean Windows x64 machine, verify the downloaded setup. Test the default and custom folders, shortcut choices, and optional launch. Upgrade from 0.2.0 with a saved subscription. Verify quiet uninstall and interactive uninstall with and without personal data removal. When UAC uses a separate administrator, verify that cleanup stays in the account that started uninstall. Connect to a test server and verify that closing Most restores connectivity.
5. In **Release Most on GitHub**, select `main` and mode `publish`. Enter the successful Preview run ID. Publish uses the installer and notes from that Preview.
6. Open the GitHub release, check the tag, and download the installer. Compare its SHA-256 with the Preview.

## Code signing

Configure the Windows signing certificate using the repository secrets `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`. Preview signs the installer, application, and tunnel executable. The Windows job checks their Authenticode signatures and timestamps before recording the SHA-256. [electron-builder Windows code signing](https://www.electron.build/v26/docs/features/code-signing/code-signing-win/)

To build a test installer without a certificate, enable `unsigned` when you start Preview. Download the `most-unsigned-preview` artifact from the workflow run and verify its SHA-256 using `preview.json`.

Versions 0.2.0, 0.3.0, and 0.4.0 have explicit exceptions for public unsigned releases. For those tags, start Publish with `unsigned` enabled and enter the run ID for the checked unsigned Preview. Windows may show an unknown publisher warning. For signed releases, leave `unsigned` off in both runs and use `most-release-preview`.

The installed app includes Electron and Chromium license files in the program directory. The Wintun license and the notices and source links for the Go dependencies are in `resources/tunnel`. The app archive includes the flag, icon, and font notices.

For the first stable release, Preview reads the first-parent history of `main` from the root commit through the selected commit. Later releases start after the previous stable release tag. The notes use merged GitHub PR descriptions and fall back to `feat` and `fix` commit titles for older changes and direct commits.

If publication stops after creating the draft or uploading the installer, rerun Publish with the same Preview run ID. Publish checks the tag, installer, and release notes before making the draft public. If the source notes changed, run Preview again and check the new artifact before publishing.

[GitHub manual workflows](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) · [GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
