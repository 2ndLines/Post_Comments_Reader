import { StyleProvider } from "@ant-design/cssinjs";
import { App as AntdApp, type AppProps, ConfigProvider, type ThemeConfig, theme } from "antd";
import zhCN from "antd/locale/zh_CN";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";
import { useMemo } from "react";

dayjs.locale("zh-cn");

export type PcrThemeMode = "light" | "dark";

export interface PcrUiProviderProps {
  readonly children: React.ReactNode;
  readonly themeMode?: PcrThemeMode;
  readonly tokenOverrides?: ThemeConfig["token"];
  readonly componentOverrides?: ThemeConfig["components"];
  readonly appProps?: Omit<AppProps, "children">;
}

const FONT_FAMILY_BODY =
  '"Geist Variable", -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", system-ui, sans-serif';
const FONT_FAMILY_CODE =
  '"SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

const LIGHT_SEMANTIC_TOKENS: NonNullable<ThemeConfig["token"]> = {
  colorPrimary: "#0F6B4E",
  colorInfo: "#1D4ED8",
  colorSuccess: "#0F6B4E",
  colorWarning: "#9A4D00",
  colorError: "#B91C1C",
  colorBgBase: "#FAF8F5",
  colorBgContainer: "#FFFFFF",
  colorBgElevated: "#FFFFFF",
  colorBgLayout: "#FAF8F5",
  colorBorder: "#DFDBD2",
  colorBorderSecondary: "#C8C3B8",
  colorText: "#18202C",
  colorTextSecondary: "#334155",
  colorTextTertiary: "#526071",
  borderRadius: 8,
  borderRadiusLG: 14,
  fontFamily: FONT_FAMILY_BODY,
  fontFamilyCode: FONT_FAMILY_CODE,
};

const DARK_SEMANTIC_TOKENS: NonNullable<ThemeConfig["token"]> = {
  colorPrimary: "#34D399",
  colorInfo: "#60A5FA",
  colorSuccess: "#34D399",
  colorWarning: "#FBBF24",
  colorError: "#F87171",
  colorBgBase: "#11161E",
  colorBgContainer: "#161C26",
  colorBgElevated: "#19202B",
  colorBgLayout: "#11161E",
  colorBorder: "#263140",
  colorBorderSecondary: "#364458",
  colorText: "#F3F5F8",
  colorTextSecondary: "#CBD5E1",
  colorTextTertiary: "#94A3B8",
  borderRadius: 8,
  borderRadiusLG: 14,
  fontFamily: FONT_FAMILY_BODY,
  fontFamilyCode: FONT_FAMILY_CODE,
};

export function buildPcrAntdTheme(
  themeMode: PcrThemeMode = "light",
  tokenOverrides?: ThemeConfig["token"],
  componentOverrides?: ThemeConfig["components"],
): ThemeConfig {
  const baseTokens = themeMode === "dark" ? DARK_SEMANTIC_TOKENS : LIGHT_SEMANTIC_TOKENS;
  const algorithm = themeMode === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm;
  const token = tokenOverrides ? { ...baseTokens, ...tokenOverrides } : baseTokens;
  return {
    algorithm,
    token,
    ...(componentOverrides !== undefined ? { components: componentOverrides } : {}),
  };
}

export function PcrUiProvider({
  children,
  themeMode = "light",
  tokenOverrides,
  componentOverrides,
  appProps,
}: PcrUiProviderProps) {
  const antdTheme = useMemo(
    () => buildPcrAntdTheme(themeMode, tokenOverrides, componentOverrides),
    [themeMode, tokenOverrides, componentOverrides],
  );

  return (
    <StyleProvider layer>
      <ConfigProvider locale={zhCN} theme={antdTheme}>
        <AntdApp {...appProps}>{children}</AntdApp>
      </ConfigProvider>
    </StyleProvider>
  );
}
