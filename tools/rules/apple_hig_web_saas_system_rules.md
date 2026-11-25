# Web SaaS & Admin System Rules (Apple HIG Web Adaptation)

> **System Purpose**: This specification governs all AI-assisted and human UI/UX design and frontend code generation for **Web-based Enterprise SaaS, Admin Dashboards, and Web Applications**. It adapts Apple's **Human Interface Guidelines (HIG)** aesthetic into modern Web stack standards (React, Next.js, Tailwind CSS), eliminating clunky B-end templates in favor of a clean, keyboard-friendly, responsive Web application.

---

## 1. Web Spatial Layout & Three-Column Topology

Web B-end applications must avoid modal overuse and fragmented page jumps. We employ a flexible **Web Three-Column Architecture** (Sidebar $\rightarrow$ Main Canvas $\rightarrow$ Slide-over Inspector), naturally adapting from wide desktop screens down to tablet viewports.

```
+------------------+-----------------------------------------+--------------------+
| Web Sidebar      | Top Web Bar (Breadcrumb & Cmd+K Search) | Web Inspector      |
| (Navigation)     +-----------------------------------------+ (Slide-over Drawer)|
|                  | Primary Web Content Canvas              |                    |
| - Sticky / Fixed | - Data Tables / Metric Grids            | - Contextual Edit  |
| - CSS Backdrop   | - Fluid Grid / Max Content Limit        | - Form Details     |
| - Category Tree  | - Tabular Numerics Alignment            | - Activity Stream  |
+------------------+-----------------------------------------+--------------------+
```

### 1.1 Responsive Web Column Rules
1. **Web Sidebar Column (`width: 240px` fixed or collapsible)**:
   - Reserved strictly for **Scope Switching** (Modules, Organizations, Workspaces, Direct Routes).
   - Applies web glassmorphism (`backdrop-filter: blur(16px)` with fallback for unsupported browsers).
   - Navigation highlight uses rounded pill shapes with subtle hover states (`transition: all 150ms ease`).
2. **Primary Web Content Canvas (`flex: 1`, `max-width: 1600px`)**:
   - Houses the core workspace: data tables, KPI metrics, or kanban boards.
   - Background maintains subtle canvas contrast (`var(--bg-canvas)` vs `var(--bg-card)`).
3. **Slide-over Web Inspector (`width: 380px – 440px`)**:
   - **Replaces 80% of Web Modals**. Implemented via sliding Web Drawers (`transform: translateX(0)`).
   - Clicking any row or item slides open the right Inspector without unmounting or obscuring the main dataset, preserving spatial context.

### 1.2 Web Responsive Breakpoints
- **Desktop Wide ($\ge 1280\text{px}$)**: Full 3-column layout (Sidebar + Main + Inspector visible side-by-side).
- **Tablet / Laptop ($768\text{px} - 1279\text{px}$)**: Sidebar collapses to icon rail ($64\text{px}$); Inspector overlays as an absolute drawer with light backdrop blur.
- **Mobile Web ($< 768\text{px}$)**: Sidebar converts to bottom sheet or off-canvas drawer; Inspector takes full-screen view.

---

## 2. Web CSS Visual System (OKLCH Tokens & HIG Glass)

Traditional Web admin backends suffer from high-contrast borders and blinding white backgrounds. We use **OKLCH Color Space** and **CSS Backdrop Filters** for a calm, premium Web surface.

### 2.1 CSS Web Variables
```css
:root {
  /* Web Canvas & Surface Layers */
  --bg-canvas: oklch(0.985 0.004 90);           /* Muted plaster background */
  --bg-surface: oklch(0.998 0.002 90);          /* Primary Card / Table Container */
  --bg-glass: rgba(255, 255, 255, 0.75);         /* Web Glass Backdrop Surface */
  --border-subtle: oklch(0.925 0.006 90);       /* Subtle 1px Divider */
  --border-focus: oklch(0.58 0.18 250);          /* Web Focus Ring Indicator */

  /* Text & Typography Contrast */
  --text-primary: oklch(0.20 0.01 260);         /* Deep Charcoal */
  --text-secondary: oklch(0.52 0.015 260);      /* Muted Slate Gray */
  --text-tertiary: oklch(0.70 0.012 260);       /* Disabled / Subtext */

  /* Semantic System Status Colors (Restrained Chroma) */
  --status-success: oklch(0.62 0.14 145);       /* Muted Emerald */
  --status-warning: oklch(0.70 0.15 70);        /* Muted Amber */
  --status-error: oklch(0.60 0.18 25);          /* Coral Red */
  --status-info: oklch(0.60 0.15 240);           /* Apple Web Blue */
  --accent-primary: oklch(0.55 0.16 250);       /* Primary Brand Accent */
}

/* Glassmorphism Utility */
.web-glass-header {
  background: var(--bg-glass);
  backdrop-filter: blur(16px) saturate(180%);
  -webkit-backdrop-filter: blur(16px) saturate(180%);
}
```

### 2.2 Web Concentric Curvature Formula
Web card container and inner input elements MUST maintain concentric curves:

$$R_{\text{container}} = R_{\text{control}} + \text{Padding}_{\text{container}}$$

- **Web Containers / Cards**: `border-radius: 12px` to `16px`.
- **Form Controls / Buttons**: `border-radius: 6px` to `8px`.
- **Status Pills / Tags**: `border-radius: 9999px` (Full Pill).

---

## 3. Web B-End Components & High-Density UX

### 3.1 Data Tables (Web HIG Standard)
- **Tabular Monospaced Numbers**: All financial values, dates, percentages, and metrics **MUST** use fixed-width numbers:
  ```css
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum";
  text-align: right;
  ```
- **Web Row Selection**: Hover state uses `oklch(0.96 0.005 90)`. Selected row highlights with a subtle $2\text{px}$ left accent bar (`border-left: 2px solid var(--accent-primary)`).
- **Clean Action Triggers**: Never display 4+ action buttons inside a table cell. Display at most 1 primary action; collapse secondary actions into a Web Dropdown Menu (`···`).

### 3.2 Web Command Palette (`Cmd+K` / `Ctrl+K`)
- Every Web SaaS application MUST provide a global keyboard launcher.
- Intersecting `Cmd + K` (Mac) or `Ctrl + K` (Windows/Linux) triggers a centered, translucent web dialog for instant search, page routing, and action execution.

### 3.3 Web Metric (KPI) Cards
- Trend indicators (`↑ 8.4%` / `↓ 2.1%`) MUST use pastel tint pill containers rather than raw bright red/green text.
- Visual separation between cards MUST rely on subtle surface color shifts rather than heavy black borders.

---

## 4. Cross-Platform Web Ergonomics & Accessibility

Web users navigate via mouse, trackpad, and keyboard across OS platforms.

### 4.1 Shortcut Conventions
| Web Function | macOS | Windows / Linux | Web Action |
| :--- | :--- | :--- | :--- |
| **Global Search** | `⌘ K` | `Ctrl + K` | Opens Command Palette Web Dialog |
| **Create Item** | `⌘ N` / `C` | `Ctrl + N` / `C` | Focuses Form or Opens Creation Drawer |
| **Save / Submit** | `⌘ S` | `Ctrl + S` | Triggers Async Form Submit (prevents browser default) |
| **Dismiss / Close** | `Esc` | `Esc` | Closes active Inspector Drawer or Popover |

### 4.2 Web Focus Ring Accessibility
All interactive elements (`<button>`, `<input>`, `<a>`) must feature custom CSS `:focus-visible` ring styling to guarantee WCAG accessibility without ugly default browser outlines:
```css
:focus-visible {
  outline: 2px solid var(--border-focus);
  outline-offset: 2px;
}
```

---

## 5. Web B-End Anti-Patterns (Banned Rules)

AI MUST strictly reject the following bad Web practices:

- ❌ **NO Full-Screen Modal Stack**: Do not lock the Web browser with nested popups. Use right-hand Inspector Drawers instead.
- ❌ **NO Harsh Grid Borders**: Do not draw $1\text{px}$ dark gray lines around every `<div>` or `<td>`. Rely on background明度差 (`oklch`) and whitespace.
- ❌ **NO Browser Refresh Form Submits**: All form interactions must be seamless single-page updates with optimistic UI feedback.
- ❌ **NO Unstyled Browser Scrollbars**: Custom thin webkit scrollbars are required to preserve visual minimalism:
  ```css
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-thumb { background: oklch(0.85 0.005 90); border-radius: 9999px; }
  ```

---

## 6. AI Execution Protocol for Web Code Generation

When generating React/Tailwind/Web code, AI MUST follow these two steps:

1. **Step 1: Structural IA Plan**: Output a brief summary table specifying what goes into the **Sidebar**, **Main Web Canvas**, and **Slide-over Inspector**.
2. **Step 2: Web Implementation**: Provide modular, single-file React/Tailwind code using semantic HTML tags (`<nav>`, `<main>`, `<aside>`), custom CSS properties, and WCAG-compliant keyboard handlers.