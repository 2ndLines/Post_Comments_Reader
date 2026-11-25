# Frontend UI/UX & Information Architecture System Rules

> **System Purpose**: This rule file governs all AI-assisted UI design, information architecture layout, and code generation across **Web (React/Next.js)** and **iOS Native (SwiftUI)** projects. It forces a clean, editorially elegant, non-fatiguing aesthetic ("Calm Design") aligned with **Apple Human Interface Guidelines (HIG)** principles.

---

## 1. Information Architecture (IA) Audit Protocol: P0–P3 Matrix

AI MUST NOT generate UI code directly. When receiving a page request, AI MUST first run an **IA Audit** and categorize all components into the following four priority levels.

### 1.1 Priority Levels & Spatial Budget
| Level | Priority Definition | Max Allowed | Visual & Spatial Budget | Mobile (iOS) Location | Web Desktop Location |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P0** | **Primary Stage**: The single core value proposition/content. | **Exactly 1** | Covers $\ge 60\%$ screen focus. Highest visual weight. | Screen Center / Hero area | Center canvas (max-w: 68ch) |
| **P1** | **Core Action**: Frequent primary interactions. | **1 – 2** | Prominent accent colors (`oklch(0.58 0.095 155)`). | Bottom Thumb Zone / Floating Capsule | Inline main flow / Sticky capsule |
| **P2** | **Contextual Helper**: Filters, sorting, share, secondary edits. | **Needs Encapsulation** | **NO static exposure**. Must be hidden in sheets, menus, or popovers. | Pull-down Menu / Bottom Sheet (`.sheet`) | Popover / Slide-over Inspector |
| **P3** | **Metadata & Settings**: Timestamps, tags, rare options. | **De-prioritized** | Subtle text, lower opacity (`oklch(0.52 0.015 255)`). | Detail Push Screen / Disclosure Group | Accordion / Sub-footer / Tooltip |

### 1.2 State Engine (Dynamic Exposure)
UI must dynamically adapt based on user focus. AI must account for 3 operational states:
1. **Empty/Onboarding State**: Suppress all P2/P3 elements. Display ONLY a single P0 focus and P1 onboarding call-to-action.
2. **Consumption/Focus State**: As the user scrolls, hide navigation bars and floating toolbars or collapse them into minimal pills to grant $\ge 90\%$ viewport area to P0 content.
3. **Transient Action State**: Show bulk actions or edit tools ONLY when triggered by explicit actions (e.g., long-press, selection mode). Automatically dismiss when complete.

---

## 2. Web Fresh & Calm Visual System (Design Tokens)

To prevent visual fatigue, hard light reflections, and "AI template cliché", AI must adhere strictly to the **OKLCH Color Space** and **Editorial Typography** system.

### 2.1 OKLCH Color Palette Rules
```css
:root {
  /* Canvas & Surface (NO Pure White #FFFFFF allowed for broad canvas) */
  --bg-canvas: oklch(0.982 0.006 85);       /* Warm plaster background */
  --bg-surface: oklch(0.994 0.003 85);      /* Subtle elevated card */
  --border-subtle: oklch(0.920 0.008 85);   /* Natural low-contrast line */

  /* Text & Contrast */
  --text-primary: oklch(0.230 0.012 255);   /* Warm deep charcoal */
  --text-secondary: oklch(0.520 0.015 255); /* Muted slate gray */

  /* Single Accent Accent Color (Max 10% visual surface) */
  --accent-primary: oklch(0.580 0.095 155); /* Muted Sage Green */
  --accent-hover: oklch(0.540 0.095 155);
}
```

### 2.2 Typography & Rhythm
- **Display Headlines**: Use Serif or Humanist Sans-Serif font (`Newsreader`, `Instrument Serif`, or `New York`). Letter-spacing: `-0.02em`. Font-weight: `500-600`.
- **Body Content**: Use Clean Geometric / Humanist Sans-Serif (`Plus Jakarta Sans`, `Inter`, or `SF Pro`). Line-height: `1.65`. Max reading width: `65ch`.
- **Spacing Grid**: Multiples of `8px` (`16px`, `24px`, `32px`, `48px`). Whitespace ratio MUST be $\ge 35\%$.

### 2.3 Anti-Slop Negative List (STRICTLY BANNED)
- ❌ **NO** Pure white background (`#FFFFFF`) covering the entire screen.
- ❌ **NO** Purple/Blue/Neon gradients (`from-indigo-500 to-purple-600`).
- ❌ **NO** Heavy, dark drop shadows (`shadow-xl`, `shadow-2xl` with high alpha).
- ❌ **NO** Standard "Center Heading + Subheading + 3 Equal Icon Cards" layout.
- ❌ **NO** Hardcoded HEX/RGB values inside component files (must reference tokens).

---

## 3. iOS & Apple HIG Alignment Rules

When targeting iOS (SwiftUI) or Apple ecosystem Web Apps, follow Apple’s core principles: **Hierarchy, Harmony, and Consistency**.

### 3.1 Layering & Native Materials
- **Content Layer (Bottom)**: Must remain clean, quiet, and minimal. Uses custom OKLCH background tokens. **Do not apply glass blur effects to content cards**.
- **Functional Layer (Floating Top)**: Navigation bars, toolbars, action menus, and bottom sheets MUST use Apple native materials (`.ultraThinMaterial` / `Liquid Glass`). Let system chrome react gracefully to underlying content scroll.

### 3.2 Geometry & Concentric Curves
- **Continuous Curve**: All custom cards and outer containers MUST use continuous superellipse curves (`.continuous` / `RoundedRectangle(cornerSize, style: .continuous)`).
- **Concentric Radius Formula**:
  $$R_{\text{outer}} = R_{\text{inner}} + \text{Padding}_{\text{container}}$$
  *Example*: If inner control corner radius is `8pt` and container padding is `12pt`, outer container corner radius MUST be `20pt`.

### 3.3 Dynamic Type & Native Typography Integration
- **Title / Serif Pairing**: Use native `.font(.system(.title, design: .serif))` for editorial headers.
- **Body Pairing**: Use native `.font(.body)` for paragraph text.
- **SF Symbols Alignment**: Always use standard **SF Symbols** for icons to maintain automatic baseline and font-weight synchronization with surrounding text.

### 3.4 Ergonomics & Accessibility
- **Thumb Zone First**: Primary actions (P1) must reside within the bottom 1/3 of the device screen.
- **Touch Target**: Minimum touch target size must be **$44 \times 44 \text{ pt}$**.
- **Haptics**: Apply subtle haptic feedback (`UIImpactFeedbackGenerator(style: .light)`) only on primary success or toggle actions.

---

## 4. AI Code Generation Workflow

AI assistant MUST process requests in two strict sequential phases:

```
[Phase 1: IA & Layout Draft] ──> (Human Review & Confirmation) ──> [Phase 2: Code Implementation]
```

### Phase 1 Output Template (Draft Phase)
Before delivering code, AI MUST respond with:
1. **P0-P3 Categorization Table**: Explaining which UI elements belong to which level.
2. **Layout Topology & Container Strategy**: (e.g., "Web: Left sidebar + center canvas + right slide-over", "iOS: NavigationStack + Bottom Sheet for P2").
3. **ASCII Wireframe**: A text-based representation of the UI highlighting margins and whitespace.

### Phase 2 Code Generation (After Approval)
- Strictly inject token variables or native SwiftUI system themes.
- Enforce responsive layout scaling and light/dark theme adaptation.
- Include proper accessibility labels (`aria-label` / `.accessibilityLabel()`).