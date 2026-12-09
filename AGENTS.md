---
description: Create a local Git checkpoint commit after every code change or prompt in Advising Assistant
---

# Git Version Checkpoint Rule

To guarantee the user can always roll back to any previous state:

1. After finishing edits for any prompt or update in `d:\VSCODE\Advising Assistant` (and after passing `node test_parser.js` and `node -c` checks), create a **local Git commit** covering all changed files before giving your final reply.
2. Write clear, descriptive commit messages summarizing what changed in that prompt (e.g., `fix: ...` or `feat: ...`).
3. Keep all checkpoints **local** by default — do **not** run `git push` or modify remote tags unless the user explicitly asks to publish or push changes.
4. Keep untracked/ignored build artifacts (`dist/`, `*.zip`) out of commits per `.gitignore`.
