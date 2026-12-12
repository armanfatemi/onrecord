# CI workflow, not yet active

`github-workflow.yml` is the CI workflow (typecheck, lint, build, test). It sits
here because the session that pushed this repository was not permitted to
create files under `.github/workflows/`.

To turn CI on, move it into place and push:

```bash
mkdir -p .github/workflows
git mv ci/github-workflow.yml .github/workflows/ci.yml
git rm ci/README.md
git commit -m "Enable CI"
git push
```

It has never run.
