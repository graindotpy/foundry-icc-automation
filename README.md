# repo-template

Starter for new repos. Comes with Claude PR reviews (`.github/workflows/claude.yml`):
Claude reviews each new pull request, and answers `@claude` in PR or issue comments.

After creating a repo from this template, add the token once:

```
gh secret set CLAUDE_CODE_OAUTH_TOKEN -R graindotpy/<new-repo>
```
