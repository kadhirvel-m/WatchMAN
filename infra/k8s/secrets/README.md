# Secrets (SOPS + age → SealedSecrets)

Source of truth per environment: `<env>.sops.yaml`, a SOPS-encrypted (age) YAML map
`secretName -> {namespace, data: {key: value}}`. Only the `data` values are encrypted
(`.sops.yaml` creation rule `encrypted_regex: ^data$`). The age private keys live with the
founder + one escrow holder (offline), never in CI.

```
sops infra/k8s/secrets/prod.sops.yaml                   # edit (decrypts in $EDITOR)
infra/k8s/scripts/seal-secrets.sh prod                  # -> overlays/prod/sealed/*.yaml (commit these)
```

`template.yaml` lists every secret and key the platform expects (values are placeholders).
Rotation: docs/runbooks/secret-rotation.md.
