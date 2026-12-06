# Platform runtime regression checks

Run the preupload receipt checks from the repository root:

```bash
node --test test/platform-runtime/kuaishou-resolution.test.mjs
```

The checks use temporary receipts and make no platform requests.
