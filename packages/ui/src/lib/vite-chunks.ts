export interface VendorChunkRule {
  readonly chunk: string;
  readonly prefixes: readonly string[];
}

export const WEB_VENDOR_CHUNK_RULES: readonly VendorChunkRule[] = [
  {
    chunk: "vendor-react",
    prefixes: ["react/", "react-dom/", "scheduler/"],
  },
  {
    chunk: "vendor-antd",
    prefixes: ["antd/"],
  },
  {
    chunk: "vendor-antd-primitives",
    prefixes: [
      "@rc-component/",
      "rc-",
      "@ant-design/cssinjs",
      "@ant-design/colors/",
      "@ant-design/fast-color/",
      "@ant-design/icons/",
      "@ant-design/icons-svg/",
    ],
  },
];

export function resolveWebVendorChunk(id: string): string | undefined {
  if (id.includes("commonjsHelpers")) {
    return "vendor-react";
  }
  const normalized = id.replace(/\\/g, "/");
  const marker = "/node_modules/";
  const lastIdx = normalized.lastIndexOf(marker);
  if (lastIdx === -1) {
    return undefined;
  }
  const pkgPath = normalized.slice(lastIdx + marker.length);
  for (const rule of WEB_VENDOR_CHUNK_RULES) {
    if (rule.prefixes.some((prefix) => pkgPath.startsWith(prefix))) {
      return rule.chunk;
    }
  }
  return "vendor-deps";
}
