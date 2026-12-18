# Live repair adapter

Use Node 22.18 or later, Tirion on PATH (or set `TIRION_BIN` to the local executable), and Ollama serving `qwen3:4b` on `127.0.0.1:11434`.

`runRepair({ workspace, relativePath, observation, outputDir })` takes an isolated checkout of the pinned fixture and the Playwright `focus-after-tab` attachment. Pass the decoded attachment object, or a short ASCII description to replay a repair manually. The target is `fixtures/apg-react/components/RadioGroup/RadioGroup.tsx` from the repository root or `components/RadioGroup/RadioGroup.tsx` from the fixture root.

Tirion runs in an empty temporary directory with tools denied. The adapter sends the keyboard failure and a fixture-specific prompt that describes the required fallback checks through the local Ollama bridge. Tirion proposes one Boolean guard. The adapter checks the exact source SHA-256 and the unique existing attribute, then inserts the validated guard verbatim and replaces the file atomically. The independent browser verifier determines whether to accept the patch.

A successful result has `status: 'patched'`, the relative path, the preimage and postimage SHA-256, `provider: 'ollama'`, and the path to the sanitized receipt. A held result has `status: 'held'` and a machine-readable reason. The receipt records the outcome and available model request counts. Keep `outputDir` separate from the candidate checkout to keep evidence out of its diff.

Run the focused tests with `node --test repair/run-repair.test.mjs`.
