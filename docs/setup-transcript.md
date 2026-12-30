# Preview a new Hermes profile

Preview two active presets without writing the profile.

```bash
npx -y delx-wellness-hermes setup --dry-run --connectors nourish,oura
```

- Check that the requested servers are `nourish` and `oura`. Each uses a local, versioned npm package.
- The preview in this revision shows the proposed configuration. It does not inspect or certify the contents of an existing profile.
- Check local configuration separately before any update. Never paste the configuration or credentials into a public issue.
- Use [the migration notes](../README.md#existing-profiles) if an older setup enabled the standalone Fitbit or Strava packages.

The [earlier transcript](https://github.com/davidmosiah/delx-wellness-hermes/blob/409d28dd822dd37ee58c52fc0977eb2d4b24f3c8/docs/setup-transcript.md) documents historical output for [issue #1](https://github.com/davidmosiah/delx-wellness-hermes/issues/1). Its preset list is obsolete.
