# Apple HIG Compliant SaaS & Admin Architecture Rules

> **System Purpose**: This specification governs all AI-assisted and human UI/UX design and code generation for **Enterprise SaaS, Admin Backends, and Complex Dashboards**. It adapts Apple's **macOS & iPadOS Human Interface Guidelines (HIG)** to high-density data systems, replacing clunky legacy backends with an elegant, responsive, keyboard-friendly three-column architecture.

---

## 1. Spatial Architecture & Layout Topology

Apple desktop applications enforce a clear **Three-Column Spatial Hierarchy** (Sidebar $\rightarrow$ Content Canvas $\rightarrow$ Inspector Panel). Modal windows must be minimized in favor of inline editing and contextual slide-overs.

```
+------------------+-----------------------------------------+--------------------+
| Sidebar          | Unified Toolbar / Integrated Search     | Inspector (Context)|
| (Nav & Scope)    +-----------------------------------------+ (Detail & Edit)    |
|                  | Primary Content Canvas                  |                    |
| - Translucent    | - Data Tables / Metric Cards            | - Form Fields      |
| - Category Tree  | - High Density / Clean Padding          | - Activity Logs    |
| - Quick Filters  | - Tabular Alignment                     | - Dynamic Actions  |
+------------------+-----------------------------------------+--------------------+
```

### 1.1 Structural Column Rules
1. **Sidebar Column (Width: 220px – 280px)**:
   - Reserved exclusively for **Scope Switching** (Navigation, Views, Organizations, Projects).
   - Must use translucent material (`backdrop-filter: blur(20px)` or SwiftUI `.sidebarMaterial`).
   - Active navigation items use Apple’s light accent pill highlight with rounded corners ($8\text{px}$).
2. **Primary Content Canvas (Flexible Width)**:
   - Houses main data tables, charts, or primary list-detail feeds.
   - Maximize content visibility. Outer canvas background must be pure canvas tint (`--canvas-background`); inner cards sit on subtle surfaces (`--surface-elevated`).
3. **Inspector Panel (Width: 320px – 400px)**:
   - **Replaces 80% of legacy modal dialogs**.
   - Clicking a row in a table or item in a grid slides open the right Inspector.
   - Allows users to view details, update fields, and review logs **without losing spatial context** of the primary list.

### 1.2 Dialog & Surface Decision Tree
When designing a sub-action, AI MUST follow this choice logic:
- **Default Action $\rightarrow$ Inspector Panel**: Viewing item details, changing statuses, editing metadata, viewing change history.
- **Transient Action $\rightarrow$ Popover / Context Menu**: Inline row actions, column toggles, date pickers, single field drop-downs.
- **Interruptive Task $\rightarrow$ Sheet (Slide-down Sheet)**: Multi-step wizards, creating a completely new entity, complex import workflows.
- **Destructive/Critical Alert $\rightarrow$ Modal Alert Window**: Pure binary decisions ("Delete database", "Revoke access tokens"). Maximum width $400\text{px}$.

---

## 2. Visual System & Material Tokens (macOS HIG Palette)

Enterprise backends often cause visual fatigue due to high-contrast monochrome outlines and hard borders. HIG relies on **Depth, Vibrancy, and Dynamic Contrast**.

### 2.1 CSS & Design Tokens
```css
:root {
  /* System Materials & Canvas Tints */
  --canvas-bg: oklch(0.985 0.004 90);           /* macOS System Neutral Canvas */
  --surface-base: oklch(0.998 0.002 90);        /* Primary Card / Table Container */
  --surface-translucent: rgba(255, 255, 255, 0.72); /* Glass Backdrop Filter Surface */
  --border-subtle: oklch(0.925 0.006 90);       /* Subtle structural separator */
  --border-focus: oklch(0.58 0.18 250);          /* macOS Accent Focus Ring */

  /* Text & Typography Contrast */
  --text-primary: oklch(0.20 0.01 260);         /* SF Primary Text */
  --text-secondary: oklch(0.50 0.015 260);      /* Muted Label Text */
  --text-tertiary: oklch(0.68 0.015 260);       /* Placeholder / Disabled Text */

  /* Semantic System Status Colors (Restrained HIG Chroma) */
  --status-success: oklch(0.62 0.14 145);       /* Apple Emerald */
  --status-warning: oklch(0.70 0.15 70);        /* Apple Amber */
  --status-error: oklch(0.60 0.18 25);          /* Apple Coral Red */
  --status-info: oklch(0.60 0.15 240);           /* Apple System Blue */
  --accent-system: oklch(0.55 0.16 250);         /* Primary Brand Accent */
}

/* Glass & Vibrancy Utility */
.material-sidebar {
  background: var(--surface-translucent);
  backdrop-filter: blur(20px) saturate(180%);
  -webkit-backdrop-filter: blur(20px) saturate(180%);
}
```

### 2.2 Curve Radius & Geometry Formula
All cards, inputs, and inspector containers MUST use continuous superellipse curves (`border-radius` with continuous curvature styling).

$$R_{\text{container}} = R_{\text{inner\_control}} + \text{Padding}_{\text{container}}$$

- **Table & Card Containers**: Radius = $12\text{px} - 16\text{px}$.
- **Inner Controls (Buttons, Inputs)**: Radius = $6\text{px} - 8\text{px}$.
- **Pills & Status Badges**: Full Capsule Radius (`9999px`).

---

## 3. Data-Dense B-End Components

### 3.1 Data Tables (HIG Desktop Standards)
Data tables are the core engine of SaaS. They must be clean, spacious, and scannable.

- **Numerics & Code Alignment**: All financial figures, quantities, timestamps, and IDs **MUST** use tabular monospaced numbers:
  ```css
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum";
  text-align: right; /* Numbers MUST be right-aligned */
  ```
- **Header Styling**: Low-height ($32\text{px} - 36\text{px}$), muted uppercase text (`--text-secondary`), font size $11\text{px} - 12\text{px}$, font weight `600`, no vertical borders.
- **Row Hover & Selection**:
  - Hover state: Light surface highlight (`oklch(0.96 0.005 90)`), transition $120\text{ms}$.
  - Selected state: Soft system accent tint with a $2\text{px}$ left accent indicator or full subtle blue background.
- **Action Triggers**: Do NOT flood table rows with 4+ visible button icons. Show maximum 1 primary action; collapse remaining row actions into a trailing contextual menu button (`···` / SF Symbol `ellipsis.circle`).

### 3.2 Dynamic Search & Command Palette (`Cmd + K`)
- Every SaaS dashboard must integrate a unified **Global Search Bar** at the top center/right of the Unified Toolbar.
- Standard Command Palette support (`Cmd + K` or `Ctrl + K`):
  - Typing triggers an instant translucent modal popup containing recent pages, entity lookup, and instant keyboard actions.

### 3.3 Dashboard Metric Cards (KPI Cards)
- **Minimalist Structure**: Value comes first, followed by clear trend delta indicator.
- **Trend Indicators**:
  - Positive trend: Green up-arrow (`↑ 12.4%`) on subtle green capsule tint.
  - Negative trend: Red down-arrow (`↓ 3.1%`) on subtle red capsule tint.
- **No Heavy Grid Outline**: Separate metric cards using background color level shifts (`--canvas-bg` vs `--surface-base`) rather than harsh $1\text{px}$ dark borders.

---

## 4. Keyboard & Interaction Ergonomics

Admin users process high volumes of data. Interface MUST be fully navigable without a mouse.

### 4.1 Shortcut Conventions
| Action | macOS Shortcut | Web Command Target |
| :--- | :--- | :--- |
| **Global Search / Quick Open** | `⌘ K` | Triggers Command Palette Modal |
| **New Entity (Create)** | `⌘ N` | Opens Creation Sheet or Focuses First Input |
| **Save / Apply Changes** | `⌘ S` | Submits Inspector Form / Saves Draft |
| **Toggle Sidebar** | `⌘ S` or `⌘ \` | Collapses / Expands Sidebar Navigation |
| **Close Inspector / Sheet** | `Esc` | Dismisses active Inspector Panel or Popover |
| **Delete / Archive Selected** | `⌘ Backspace` | Triggers destructive confirmation alert |

### 4.2 Focus State Standards
- Interactive elements (Inputs, Custom Buttons, Selectables) must show a crisp, high-contrast focus ring when navigated via keyboard (`Tab` / Arrow keys):
  ```css
  :focus-visible {
    outline: 2px solid var(--border-focus);
    outline-offset: 2px;
  }
  ```

---

## 5. Banned SaaS Anti-Patterns (Anti-Slop Guardrails)

AI MUST strictly avoid the following ubiquitous legacy B-end bad practices:

- ❌ **NO "Modal Stacking"**: Never open a modal on top of another modal. Use the right Inspector panel or step-based sheets instead.
- ❌ **NO "Border Inflation"**: Do not place $1\text{px}$ solid gray borders around every single div, table cell, header, and card. Use spatial contrast and subtle background hue differences.
- ❌ **NO Rainbow Status Badges**: Avoid high-saturation red/yellow/green neon badge tags that distract the eye. Status badges must use muted pastels with darker text (`oklch` chroma $\le 0.08$).
- ❌ **NO Pagination Grid Overhead**: Avoid rigid "10 items per page" full reload tables where scrolling is natural. Use infinite virtualized scrolling or clean progressive page loads.
- ❌ **NO Hardcoded Standard Fonts**: Never fallback to default system `Arial` or `Times`. Use `SF Pro Text`, `SF Pro Display`, `SF Mono`, or `Inter` with tuned tracking (`letter-spacing: -0.01em`).

---

## 6. AI Execution Protocol for SaaS Layouts

When generating SaaS / Admin interfaces, AI MUST process requests in two strict sequential phases:

### Phase 1: Spatial & IA Audit Blueprint
Before writing UI code, AI MUST output a structural plan:
1. **Column Breakdown**: Specify what lives in Sidebar, Main Canvas, and Inspector.
2. **Data Table Schema**: Column types, text/number alignments, dynamic row actions.
3. **Keyboard Mapping**: List applicable shortcuts for this specific dashboard view.

### Phase 2: Implementation Code Generation
- Ensure all numbers in tables use `tabular-nums`.
- Wrap Inspector controls in smooth slide-over panels (CSS `transform: translateX` or SwiftUI `.inspector()`).
- Attach keyboard event listeners (`keydown`) for quick navigation.