import { describe, expect, it } from "vitest";
import { resolveWebVendorChunk } from "../src/lib/vite-chunks.ts";

describe("resolveWebVendorChunk", () => {
  it("routes React runtime and Rollup CommonJS helpers to vendor-react", () => {
    expect(
      resolveWebVendorChunk(
        "/repo/node_modules/.pnpm/react@19.3.1/node_modules/react/cjs/react.production.js",
      ),
    ).toBe("vendor-react");
    expect(
      resolveWebVendorChunk(
        "/repo/node_modules/.pnpm/react-dom@19.3.1_react@19.3.1/node_modules/react-dom/client.js",
      ),
    ).toBe("vendor-react");
    expect(resolveWebVendorChunk("\0commonjsHelpers.js")).toBe("vendor-react");
  });

  it("uses the innermost node_modules segment so pnpm peer suffixes do not misclassify antd as react", () => {
    expect(
      resolveWebVendorChunk(
        "/repo/node_modules/.pnpm/antd@6.7.2_react-dom@19.3.1_react@19.3.1/node_modules/antd/es/table/index.js",
      ),
    ).toBe("vendor-antd");
    expect(
      resolveWebVendorChunk(
        "C:\\repo\\node_modules\\.pnpm\\@rc-component+table@1.2.0_react@19.3.1\\node_modules\\@rc-component\\table\\es\\index.js",
      ),
    ).toBe("vendor-antd-primitives");
    expect(
      resolveWebVendorChunk(
        "/repo/node_modules/.pnpm/@ant-design+cssinjs@2.1.2_react@19.3.1/node_modules/@ant-design/cssinjs/es/index.js",
      ),
    ).toBe("vendor-antd-primitives");
  });

  it("routes remaining third-party leaf packages to vendor-deps and leaves workspace source files undefined", () => {
    expect(
      resolveWebVendorChunk(
        "/repo/node_modules/.pnpm/lucide-react@1.80.0/node_modules/lucide-react/dist/esm/icons/sun.js",
      ),
    ).toBe("vendor-deps");
    expect(resolveWebVendorChunk("/repo/apps/admin-web/src/App.tsx")).toBeUndefined();
    expect(resolveWebVendorChunk("/repo/packages/ui/src/index.ts")).toBeUndefined();
  });
});
