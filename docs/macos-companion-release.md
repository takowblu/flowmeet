# Signed macOS companion workflow

The `Release macOS companion (signed and notarized)` workflow is manual only. Run it from the `develop` branch and enter `release` in the confirmation field. It packages Intel (`x64`) and Apple Silicon (`arm64`) builds on their matching macOS runners. Each job calls `scripts/package-macos-companion.sh`, then independently checks the Developer ID signature, stapled ticket, and Gatekeeper assessment before uploading the app and ZIP as a 14-day workflow artifact. It does not create a GitHub Release or run for a push or pull request.

Before dispatching, add these six secrets to the GitHub Actions environment named `macos-release`:

| Secret | Value |
| --- | --- |
| `APPLE_DEVELOPER_ID_P12_BASE64` | Base64 encoding of the exported Developer ID Application certificate and private key in a password-protected `.p12` file. |
| `APPLE_DEVELOPER_ID_P12_PASSWORD` | Password used to export that `.p12`. |
| `APPLE_DEVELOPER_IDENTITY` | Full signing identity string, for example `Developer ID Application: Organization Name (TEAMID)`. It must match an identity in the imported certificate. |
| `APPLE_NOTARY_API_KEY_ID` | App Store Connect API key ID. |
| `APPLE_NOTARY_API_ISSUER_ID` | App Store Connect API issuer UUID. |
| `APPLE_NOTARY_API_KEY_P8_BASE64` | Base64 encoding of the matching `.p8` API private key. |

The Developer ID certificate must be valid for outside-the-App-Store distribution, and the App Store Connect API key must have permission to submit software for notarization. Do not commit certificate or key files. The workflow checks for missing values before decoding or importing any signing material and reports only missing secret names. It uses a temporary keychain and removes the keychain and decoded files at job exit.

To prepare base64 values locally without printing the encoded data into shell history, use a secure secret-management process and paste the resulting value directly into GitHub environment secrets. Do not put the `.p12` or `.p8` contents in repository files, issues, pull requests, or logs.

Apple signing, notarization, stapling, and Gatekeeper checks require valid Apple credentials and a macOS runner. Without the six environment secrets, the workflow intentionally stops at preflight; no signed release artifact is produced.
