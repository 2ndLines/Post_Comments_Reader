# Mobile App Specialist Skill Dispatch

Load **at most one primary build skill and one verification skill** per stage. If a listed skill is not installed in the current `<skills>` list and standard principles suffice, execute the stage exit gate directly; only consult `skill-discovery.md` when facing an uncovered specialized framework or capability.

| Critical-Path Stage | Primary Specialist Skill (Pick One) | Mutual Exclusion & Dispatch Notes |
| :--- | :--- | :--- |
| **1–2. Scope, IA & Interaction Skeleton** | Attended ambiguity: `grill-me` (`grilling`) → `to-spec`<br>Open ideation: `brainstorming` | Never invoke `grill-me` or `brainstorming` in unattended background runs; derive state graphs directly from the spec. |
| **3. High-Ambiguity Prototyping** | Visual/layout divergence: `emil-prototype`<br>State-machine feel check: `matt-prototype` | Pick **one** by question type (visual comparison vs. logic walkthrough). Attended sessions only; keep isolated from production files. |
| **4. Brand Tokens & Design System** | `ui-ux-pro-max` (`--stack swiftui` or mobile stack) | If the repository already defines brand/design tokens, inherit and extend them instead of regenerating from scratch. |
| **5. Full-State UI & Microcopy** | Native Swift/SwiftUI: `write-swift` + `apple-design`<br>Mobile web / HTML prototype: `apple-design` + `mobile-native`<br>De-slopping & copy pass: `unslop` | `mobile-native` fixes mobile browser viewport, safe-area, and sticky-hover issues; skip it when writing native SwiftUI. Never apply `hallmark` to mobile app screens. |
| **6. Tactile Feedback & Motion** | iOS fluid physics & sheets: `apple-design` / `gestures`<br>React Native / Expo: `animate-expo` (with `vercel-react-native-skills`)<br>Trimming excess motion: `remove-animations` | Use `animate-expo` exclusively for Expo/React Native codebases. Use `gestures` when building 1:1 pointer-captured drag, swipe, or sheet scrubbing. |
| **7. Stress Test & Sign-off** | Worst-case data stress: `break-ui`<br>Motion & code audit: `review-animations`, `code-review`<br>Taste persistence: `learn-taste` | Test narrow mobile viewports (down to `375 pt` width), Dynamic Type / long localized strings, and `44 × 44 pt` minimum touch targets alongside rendered light/dark screenshots. |
