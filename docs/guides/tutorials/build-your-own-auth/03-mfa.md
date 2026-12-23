# Build Your Own Auth, Part 3: Multi-Factor Authentication

A password is something you know, and it can be guessed, reused or phished. A second factor asks for proof of something you have. This part explains three kinds, using the code in [`packages/mfa`](../../../../packages/mfa/index.ts): TOTP codes, WebAuthn passkeys and backup codes.

## TOTP: a shared secret and a clock

### Start with HMAC

HMAC mixes a secret key and a message into a fixed-size output. Anyone with the key can compute it, and without the key it cannot be predicted. That is all the cryptography TOTP needs.

### HOTP: codes from a counter

HOTP (RFC 4226) has the server and your phone share a secret and a counter:

1. Compute `HMAC-SHA1(secret, counter)`, with the counter as 8 bytes. This gives 20 bytes.
2. Take the low 4 bits of the last byte as an offset, from 0 to 15.
3. Read 4 bytes at that offset and clear the top bit, which avoids signed-number differences between languages.
4. Keep the last 6 decimal digits, padding with zeros.

Picking the offset from the output itself is called dynamic truncation. The weakness of HOTP is the counter: if you generate codes you never submit, the phone runs ahead of the server.

### TOTP: HOTP with time as the counter

TOTP (RFC 6238) replaces the stored counter with the number of 30-second periods since 1 January 1970:

```text
step = floor(unixSeconds / 30)
code = HOTP(secret, step)
```

Both sides already know the time, so nothing needs to stay in sync. That is the whole difference. [`Rfc6238TotpAlgorithm.generate`](../../../../packages/mfa/domain/services/rfc-totp-algorithm.ts) is these steps in a few lines, and [its tests](../../../../packages/mfa/domain/services/totp-algorithm.spec.ts) check it against the vectors published in the RFC. SHA-1 is used because authenticator apps widely expect it, and its collision attacks do not apply to HMAC.

### What the server has to add

The math is the easy part. The rest is in the use cases:

- **Clock drift.** `verify` also accepts one step before and after the current one. A wider window is friendlier and gives an attacker more valid codes.
- **Replay.** A code stays valid for the whole window. `verify` returns the step that matched, and `recordTotpUse` on [`MfaMethod`](../../../../packages/mfa/domain/entities/mfa-method.ts) refuses that step or an earlier one.
- **Guessing.** Six digits is a million possibilities. [`VerifyTotpChallenge`](../../../../packages/mfa/application/use-cases/verify-totp-challenge.ts) counts failures, rate limits and locks ([tests](../../../../packages/mfa/application/use-cases/verify-totp-challenge.spec.ts)).
- **Enrollment.** [`EnrollTotp`](../../../../packages/mfa/application/use-cases/enroll-totp.ts) creates a pending method and returns an `otpauth://` URI for a QR code. It becomes active only after [`ConfirmTotpEnrollment`](../../../../packages/mfa/application/use-cases/confirm-totp-enrollment.ts) sees a valid code, so a failed scan cannot lock anyone out.
- **Storage.** The server must read the secret to compute codes, so it cannot hash it. The [mapper](../../../../packages/mfa/infrastructure/persistence/mfa-method-mapper.ts) encrypts it with [AES-256-GCM](../../../../packages/mfa/infrastructure/crypto/encryption.ts) using `MFA_ENCRYPTION_KEY` ([tests](../../../../packages/mfa/infrastructure/crypto/encryption.spec.ts)).

## WebAuthn: a key pair bound to a site

With WebAuthn, or passkeys, the authenticator (a security key, phone or laptop) creates a key pair for one site. The server stores only the public key. A leaked database holds nothing that can sign in, unlike a leaked TOTP secret.

### Registration and sign-in

At registration the server sends a random challenge. The authenticator creates the key pair and returns the public key. [`WebAuthnAttestationVerifier`](../../../../packages/mfa/infrastructure/webauthn/attestation-verifier.ts) checks the challenge, the origin, the site identifier hash and the user presence flag before the key is stored ([tests](../../../../packages/mfa/infrastructure/webauthn/attestation-verifier.spec.ts)).

At sign-in the server sends a new challenge, and the authenticator signs it together with data about where the request came from. [`WebAuthnAssertionVerifier`](../../../../packages/mfa/infrastructure/webauthn/assertion-verifier.ts) checks the ceremony type, challenge, origin, RP ID hash, presence flag and signature ([tests](../../../../packages/mfa/infrastructure/webauthn/assertion-verifier.spec.ts)). [`VerifyWebAuthnAssertion`](../../../../packages/mfa/application/use-cases/verify-webauthn-assertion.ts) makes each challenge single use and rejects a signature counter that did not increase, a sign the authenticator may have been copied.

### Why it resists phishing and TOTP does not

Suppose you are tricked into visiting `verixa-login.example` instead of the real site.

With **TOTP**, you type the code into the fake page, and the attacker types it into the real one within 30 seconds. The code says nothing about which site it was meant for, so the server cannot tell the two apart. Replay protection does not help if the attacker uses the code first.

With **WebAuthn**, three things happen that do not depend on you noticing:

1. Each credential is scoped to a relying party ID (RP ID), a domain. The browser will not offer the real site's credential to the fake domain.
2. The browser, not the page, writes the actual origin into the data being signed.
3. The server compares that origin and the RP ID hash with what it expects, so a signature made elsewhere is rejected.

An attacker who relays the real challenge gets, at best, a response naming the wrong origin, and cannot edit it without breaking the signature. The protection is a property of the protocol, not of the user's attention.

It does not protect a session token stolen after sign-in, and an account that still accepts TOTP as a fallback can be phished through the fallback.

## Backup codes: for the day the device is lost

Backup codes are one-time passwords generated in advance. [`BackupCodeSet`](../../../../packages/mfa/domain/services/backup-code-set.ts) creates ten codes of ten characters, drawn from 32 symbols that leave out look-alikes such as `0` and `O`. That is 50 bits of randomness per code.

The server only needs to recognize a code, so it stores an Argon2 hash, as it would for a password, and shows the plaintext once. [`ConsumeBackupCode`](../../../../packages/mfa/application/use-cases/consume-backup-code.ts) removes a hash when it is used and reports how many remain ([tests](../../../../packages/mfa/application/use-cases/consume-backup-code.spec.ts)). Like TOTP codes, they can be phished; treat them as recovery, not as a daily factor.

## Which to choose

| Factor       | Server stores    | Phishable | Main risk                  |
| ------------ | ---------------- | --------- | -------------------------- |
| TOTP         | Encrypted secret | Yes       | Real-time relay            |
| WebAuthn     | Public key       | No        | Lost device, weak fallback |
| Backup codes | Argon2 hashes    | Yes       | Kept somewhere unsafe      |

## Before you copy this code

Know the current limits:

- Only the `none` attestation format has its statement checked. Other formats are accepted without verifying the statement, so do not rely on attestation to prove which device model registered.
- The user verification flag (PIN or biometric) is read but not required. A passkey used as the only factor should require it.
- The API's composition root wires WebAuthn only. The TOTP and backup code use cases are exported by the package and are not connected to the API yet.

Further reading: the [MFA design notes](../../../security/mfa-design.md).
