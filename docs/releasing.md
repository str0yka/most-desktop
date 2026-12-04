# Publish a Most release

## Set up the release target

1. Prepare a GitLab project with the Package Registry enabled. For an empty project, initialize its default branch from the GitHub repository so it can accept release tags. Confirm that your intended readers can download packages from the project.
2. In the GitHub repository's Actions variables, set `GITLAB_PROJECT_ID` to the numeric GitLab project ID. For self-managed GitLab, set `GITLAB_ORIGIN` to its HTTPS origin.
3. If the GitLab release list requires authentication, add the Actions secret `GITLAB_READ_TOKEN` with `read_api` access to the project. Preview reads the release list to find the previous version.
4. Create the GitHub environment `gitlab-release` and restrict deployments to the `main` branch. In that environment, set `GITLAB_RELEASE_TOKEN` to a GitLab access token with `api` and `write_repository` access to the target project. The token must be allowed to create the release tag. Only Publish uses this token.

## Preview and publish

1. On `main`, set the stable version in `package.json` and `package-lock.json`. The first release uses `0.1.0`.
2. In GitHub Actions, open **Publish Most to GitLab** and choose **Run workflow**. Select `main` and mode `preview`.
3. Read the notes in the run summary. Download the `most-release-preview` artifact and check its `Most-<version>-win-x64.zip` against the SHA-256 in `preview.json`.
4. Extract the ZIP on a Windows x64 machine and run `Most.exe` from the extracted folder. Check the first launch, the Windows administrator prompt, and a connection to a test server.
5. In **Publish Most to GitLab**, select `main` and mode `publish`. Enter the successful Preview run ID from the GitHub Actions run page. Publish uses the package and notes from that Preview.
6. Open the GitLab release. Check the tag and download the Windows ZIP. Compare the downloaded ZIP's SHA-256 with the Preview.

When GitLab has no older published Most release, Preview reads the full first-parent history of `main` through the selected commit. Later releases start after the previous published tag. The notes use merged GitHub PR descriptions and fall back to `feat` and `fix` commit titles for older changes and direct commits.

If publication stops after creating the tag or uploading the ZIP, rerun Publish with the same Preview run ID. Publish verifies the existing tag, package, and release first. If the source notes changed, run Preview again and check the new artifact before publishing.

[GitHub manual workflows](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) · [GitLab access token scopes](https://docs.gitlab.com/security/tokens/access_token_scopes/) · [GitLab Generic Package Registry](https://docs.gitlab.com/user/packages/generic_packages/)
