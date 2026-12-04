# Contributing

## Commits

Run `npm.cmd ci` in your Git checkout to install the commit hooks. Use the Conventional Commits format.

```powershell
git commit -m "fix(ui): show connection errors"
```

The hooks add the current branch and `🌉` before the Conventional Commit text, then check the message. They preserve an existing prefix during amend, cherry-pick, and rebase.

Write the description in English and the type in lowercase. The scope is optional. Keep the entire first line within 100 characters, including the branch prefix.

Use `main` or `issue/<number>-<slug>` as the branch name. Use an issue number without leading zeros. Use lowercase letters and digits in the slug, with hyphens between words.

Mark breaking changes with `!` in the header, a `BREAKING CHANGE:` footer, or both.

GitHub Actions checks branch history on pushes and pull requests to `main`. Run the history check locally with `npm.cmd run lint:commits`.

## Pull requests

Open the pull request from an `issue/<number>-<slug>` branch. Use the commit format with the source branch prefix for the title.

```text
issue/12-connection-status 🌉 fix(ui): show connection errors
```

Include `Closes #<number>` in the description.

Add a `## What's new?` section with a short description of the change for users. This text appears in the release notes. For a change with no user impact, write `Нет пользовательских изменений` as the only line in the section.

The **Pull request policy** check reruns when you edit the description. Wait for it to pass before merging. Require the **Pull request policy** check for `main` in the repository settings.

When you squash merge, keep the pull request title as the commit title.

In the repository settings, enable **Allow squash merging** and set the default commit message to **Pull request title**. [GitHub's squash merge settings](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/configuring-commit-squashing-for-pull-requests)
