# STR V1.5 Baseline Workflow Rules

## Git & Commit Baseline
- Never make code or config changes directly on `main` unless explicitly asked; create a focused feature/fix branch (`fix/...` or `feat/...`).
- Run relevant tests (`npm test`) and production build (`npm run build`) before committing.
- Create a clear Git commit for every completed task or branch once checks pass, and push to `origin` when requested.
- Do not ask for confirmation before making a local commit on a task branch. Once `npm test` and `npm run build` pass, commit automatically and ALWAYS include the short commit hash and `git status` summary in your final reply.
- Still wait for my confirmation before merging into `main`, pushing to GitHub, or restarting `com.str.v15-server`.
- Check `git status` before staging; never stage or commit `.env*`, `data/`, `*.log`, `node_modules/`, `.next*`, or secrets/guest PII.
- Do not restart or alter unrelated services (`com.str.manual-ai-service`, `STR V1.3.4`, `Price Engine V1.2`, or port 3000) unless explicitly instructed.

## UI & Layout Rules
- Do not modify any existing UI layout, card placement, or visible fields without explicit approval from the owner.
- Any partially hidden or truncated title/data must display its full text on mouse hover (`title` tooltip).

## Data Verification & Source Rules (NEVER BREAK)
- Verify property, listing, policy, and licence facts ONLY against the owner's own live published listings (canonical Airbnb / Booking.com URLs), live Beds24 data, or the owner's current published House Guide PDFs.
- NEVER rely on or cite outdated Property KB sheets, unverified third-party aggregator/mirror sites (e.g., `myhotels.sa`, `minpaku-daicho.com`, `airpaz.com`, `cozycozy.com`), or unverified scraped listing IDs.
- Whenever citing a source in any review card or answer, name the exact identifiable source (URL/file + exact section/row/line) so the owner can verify it directly—never use vague labels like "Source A / Source B".
- If a live published page cannot be directly inspected, state **Unknown / Unverified** instead of substituting third-party or legacy data.
