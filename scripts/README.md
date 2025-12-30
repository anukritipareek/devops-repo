## Salesforce CI/CD scripts (DevOps repo)

This folder contains the shared, enterprise-safe logic used by both workflows:

- `sf-delta-and-tests.sh`: generates an sfdx-git-delta delta, logs changed metadata, then resolves Apex tests
- `sf-resolve-tests.mjs`: detects Apex changes from the delta and resolves tests from `apex-test-mapping.yml/json`

### Apex test mapping format (Application repo)

The workflows expect **one** of these files at the **root** of the Application repo:

- `apex-test-mapping.yml` / `apex-test-mapping.yaml`
- `apex-test-mapping.json`

Supported formats:

**Option A: Flat mapping**

```yaml
MyApexClass:
  - MyApexClassTest
MyTrigger:
  - MyTriggerTest
```

**Option B: Nested mapping**

```yaml
classes:
  MyApexClass:
    - MyApexClassTest
triggers:
  MyTrigger:
    - MyTriggerTest
```

Rules enforced:

- If **changed Apex exists** and mapping for any changed component is missing -> **pipeline fails**
- If **no changed Apex exists** -> test level is **NoTestRun** (ALL environments, including prod)


