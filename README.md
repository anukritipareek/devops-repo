# Salesforce CI/CD (DevOps repo) - GitHub Actions + Salesforce CLI (sf)

This repository contains the **only** GitHub Actions workflow files and shared scripts for a cross-repository Salesforce CI/CD setup:

- **DevOps repo** (this repo): `.github/workflows/*`, `scripts/*`
- **Application repo**: `force-app/`, `apex-test-mapping.yml/json`

## What this CI/CD does

### Pull Request Validation (cross-repo)

- Triggered from the **Application repo** pull request event
- Checks out the Application repo at the PR head SHA
- Generates a delta using `sfdx-git-delta`:
  - `--from origin/<base_branch>`
  - `--to HEAD`
- Detects changed Apex Classes (`.cls`, excluding `*Test.cls`) and Triggers (`.trigger`)
- Resolves tests from `apex-test-mapping.yml/json`
- Test policy:
  - Apex present -> `RunSpecifiedTests`
  - No Apex -> `NoTestRun` (including prod)
- Runs **check-only** validation using `sf project deploy start --dry-run`

### Post-Merge Deployment (cross-repo)

- Triggered from the **Application repo** on merges to: `sit`, `preuat`, `uat`, `master`
- Checks out Application repo at the merge commit SHA
- Generates a delta using `sfdx-git-delta`:
  - `--from HEAD^`
  - `--to HEAD`
- Same Apex + test policy as PR validation
- Deploys delta using `sf project deploy start`

## Environment mapping (DO NOT rename secrets)

Branch → Org → Secret:

- `sit` → `KHISIT` → `SFDX_AUTH_URL_KHISIT`
- `preuat` → `KHIPREUAT` → `SFDX_AUTH_URL_KHIPREUAT`
- `uat` → `KHIUAT` → `SFDX_AUTH_URL_KHIUAT`
- `master` → `KHIPROD` → `SFDX_AUTH_URL_KHIPROD`

## Required secrets (DevOps repo)

- `APP_REPO_TOKEN`: token with **read access** to the Application repository (used for cross-repo checkout)
- `SFDX_AUTH_URL_KHISIT`
- `SFDX_AUTH_URL_KHIPREUAT`
- `SFDX_AUTH_URL_KHIUAT`
- `SFDX_AUTH_URL_KHIPROD`

## How to trigger from the Application repo

GitHub Actions cannot directly “listen” to PRs in a different repository. The standard pattern is:

- A **small caller workflow** in the Application repo triggers these DevOps workflows using `workflow_call`, or
- The Application repo triggers this repo using `repository_dispatch`.

This DevOps repo implements **both** triggers (`workflow_call` is recommended).

### Minimal caller example (Application repo)

Create a workflow in the Application repo (example only):

```yaml
name: CI - PR Validation
on:
  pull_request:
    types: [opened, synchronize, reopened]
    branches: [sit, preuat, uat, master]

jobs:
  call-devops:
    uses: <DEVOPS_OWNER>/<DEVOPS_REPO>/.github/workflows/pr-validation.yml@master
    with:
      app_repository: <APP_OWNER>/<APP_REPO>
      head_sha: ${{ github.event.pull_request.head.sha }}
      base_branch: ${{ github.event.pull_request.base.ref }}
    secrets:
      APP_REPO_TOKEN: ${{ secrets.APP_REPO_TOKEN }}
      SFDX_AUTH_URL_KHISIT: ${{ secrets.SFDX_AUTH_URL_KHISIT }}
      SFDX_AUTH_URL_KHIPREUAT: ${{ secrets.SFDX_AUTH_URL_KHIPREUAT }}
      SFDX_AUTH_URL_KHIUAT: ${{ secrets.SFDX_AUTH_URL_KHIUAT }}
      SFDX_AUTH_URL_KHIPROD: ${{ secrets.SFDX_AUTH_URL_KHIPROD }}
```

For post-merge deployment, the Application repo can call:

- `.github/workflows/deploy.yml`
- passing `merge_sha: ${{ github.sha }}` and `target_branch: ${{ github.ref_name }}`

## Files added in this repo

- `.github/workflows/pr-validation.yml`
- `.github/workflows/deploy.yml`
- `scripts/sf-delta-and-tests.sh`
- `scripts/sf-resolve-tests.mjs`
- `scripts/README.md`

# devops-repo
Devops repo to store GitHub Actions workflow files
