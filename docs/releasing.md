# Publish a Most release

The workflow publishes to this repository's GitHub Releases page using the built-in GitHub Actions token.

## Preview and publish

1. On `main`, set the stable version in `package.json` and `package-lock.json`. The first release uses `0.1.0`.
2. In GitHub Actions, open **Release Most on GitHub** and choose **Run workflow**. Select `main` and mode `preview`.
3. Read the notes in the run summary. Download the `most-release-preview` artifact and check its `Most-<version>-win-x64.zip` against the SHA-256 in `preview.json`.
4. Extract the ZIP on a Windows x64 machine and run `Most.exe` from the extracted folder. Check the first launch, the Windows administrator prompt, and a connection to a test server.
5. In **Release Most on GitHub**, select `main` and mode `publish`. Enter the successful Preview run ID from the GitHub Actions run page. Publish uses the package and notes from that Preview.
6. Open the GitHub release. Check the tag and download the Windows ZIP. Compare the downloaded ZIP's SHA-256 with the Preview.

For the first stable release, Preview reads the first-parent history of `main` from the root commit through the selected commit. Later releases start after the previous stable release tag. The notes use merged GitHub PR descriptions and fall back to `feat` and `fix` commit titles for older changes and direct commits.

If publication stops after creating the draft or uploading the ZIP, rerun Publish with the same Preview run ID. Publish checks the tag, ZIP, and release notes before making the draft public. If the source notes changed, run Preview again and check the new artifact before publishing.

[GitHub manual workflows](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) · [GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
