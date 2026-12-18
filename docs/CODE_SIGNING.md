# Code signing

Unsigned apps trigger Windows SmartScreen ("Windows protected your PC"). Signing the installer
and app with a code-signing certificate removes or reduces that warning.

The release workflow is already wired up: once the two repository secrets below exist, every
release is signed automatically. Nothing else needs to change.

## Getting a certificate

Check current pricing and eligibility yourself. These details change and weren't verified when this was written.

| Option | Cost | Notes |
|---|---|---|
| **SignPath Foundation** | Free for open-source projects | Apply with the public repo. Signing then runs through their service, which needs a different workflow step than the one below |
| **Azure Trusted Signing** | Low monthly fee | Availability depends on your country and on identity verification |
| **OV certificate** from a CA (Sectigo, DigiCert, SSL.com, …) | Paid yearly | Since 2023 these ship on a hardware token or cloud HSM, not as a plain .pfx file |
| **EV certificate** | Paid yearly, more expensive | Removes the SmartScreen warning immediately. OV needs reputation to build up over time |

## Turning it on (certificate as .pfx)

1. Encode the certificate: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx")) | Set-Clipboard`
2. On GitHub, open **Settings → Secrets and variables → Actions → New repository secret** and add:
   - `CSC_LINK`: the base64 text
   - `CSC_KEY_PASSWORD`: the .pfx password
3. Bump the version and merge. The **Package (signed)** step runs instead of the unsigned one.

For token- or cloud-based certificates (most new OV/EV certificates), replace the
**Package (signed)** step with your provider's signing action. electron-builder's
`win.signtoolOptions` / `azureSignOptions` settings cover the common cases.
