#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ -f "${ROOT_DIR}/apps/ios/project.yml" ]]; then
  IOS_DIR="${ROOT_DIR}/apps/ios"
else
  IOS_DIR="${ROOT_DIR}/ios"
fi

PROJECT_YML="${IOS_DIR}/project.yml"
XCODEPROJ="${IOS_DIR}/PostCommentsReader.xcodeproj"
DERIVED_DATA_DIR="${IOS_DIR}/DerivedData"
PRODUCTS_DIR="${DERIVED_DATA_DIR}/Build/Products/Debug-iphonesimulator"

fail() {
  echo "[FAIL] $1" >&2
  exit 1
}

pass() {
  echo "[PASS] $1"
}

[[ -f "${PROJECT_YML}" ]] || fail "Missing iOS project spec at ${PROJECT_YML}"

for cfg in Base.xcconfig CN.xcconfig Intl.xcconfig; do
  [[ -f "${IOS_DIR}/Config/${cfg}" ]] || fail "Missing required xcconfig: ${IOS_DIR}/Config/${cfg}"
done

grep -Eq '^[[:space:]]*PRODUCT_BUNDLE_IDENTIFIER[[:space:]]*=[[:space:]]*com\.pcr\.app\.cn[[:space:]]*$' "${IOS_DIR}/Config/CN.xcconfig" \
  || fail "CN.xcconfig must set PRODUCT_BUNDLE_IDENTIFIER = com.pcr.app.cn"
grep -Eq '^[[:space:]]*HOME_REGION[[:space:]]*=[[:space:]]*CN-Region[[:space:]]*$' "${IOS_DIR}/Config/CN.xcconfig" \
  || fail "CN.xcconfig must set HOME_REGION = CN-Region"
grep -Eq 'PCR_REGION_CN' "${IOS_DIR}/Config/CN.xcconfig" \
  || fail "CN.xcconfig must define PCR_REGION_CN in SWIFT_ACTIVE_COMPILATION_CONDITIONS"

grep -Eq '^[[:space:]]*PRODUCT_BUNDLE_IDENTIFIER[[:space:]]*=[[:space:]]*com\.pcr\.app[[:space:]]*$' "${IOS_DIR}/Config/Intl.xcconfig" \
  || fail "Intl.xcconfig must set PRODUCT_BUNDLE_IDENTIFIER = com.pcr.app"
grep -Eq '^[[:space:]]*HOME_REGION[[:space:]]*=[[:space:]]*Global-Region[[:space:]]*$' "${IOS_DIR}/Config/Intl.xcconfig" \
  || fail "Intl.xcconfig must set HOME_REGION = Global-Region"
grep -Eq 'PCR_REGION_INTL' "${IOS_DIR}/Config/Intl.xcconfig" \
  || fail "Intl.xcconfig must define PCR_REGION_INTL in SWIFT_ACTIVE_COMPILATION_CONDITIONS"

grep -Eq '^  PostCommentsReaderCN:' "${PROJECT_YML}" || fail "project.yml missing PostCommentsReaderCN target/scheme"
grep -Eq '^  PostCommentsReaderIntl:' "${PROJECT_YML}" || fail "project.yml missing PostCommentsReaderIntl target/scheme"
grep -Eq '^  PostCommentsShareExtensionCN:' "${PROJECT_YML}" || fail "project.yml missing PostCommentsShareExtensionCN target"
grep -Eq '^  PostCommentsShareExtensionIntl:' "${PROJECT_YML}" || fail "project.yml missing PostCommentsShareExtensionIntl target"
pass "xcconfig and dual-target project.yml declarations verified"

needs_build_for_app() {
  local app_bundle="$1"
  local info_plist="${app_bundle}/Info.plist"
  [[ -f "${info_plist}" ]] || return 0
  [[ "${PROJECT_YML}" -nt "${info_plist}" ]] && return 0
  [[ "${IOS_DIR}/Config/Base.xcconfig" -nt "${info_plist}" ]] && return 0
  [[ "${IOS_DIR}/Config/CN.xcconfig" -nt "${info_plist}" ]] && return 0
  [[ "${IOS_DIR}/Config/Intl.xcconfig" -nt "${info_plist}" ]] && return 0
  return 1
}

ensure_xcodeproj() {
  if [[ ! -d "${XCODEPROJ}" || "${PROJECT_YML}" -nt "${XCODEPROJ}/project.pbxproj" ]]; then
    (cd "${IOS_DIR}" && xcodegen generate --quiet)
  fi
}

CN_APP="${PRODUCTS_DIR}/PostCommentsReaderCN.app"
INTL_APP="${PRODUCTS_DIR}/PostCommentsReaderIntl.app"

if needs_build_for_app "${CN_APP}"; then
  echo "[INFO] Building PostCommentsReaderCN (Simulator Debug)..."
  ensure_xcodeproj
  (
    cd "${IOS_DIR}" && xcodebuild build \
      -project PostCommentsReader.xcodeproj \
      -scheme PostCommentsReaderCN \
      -destination "generic/platform=iOS Simulator" \
      -derivedDataPath DerivedData \
      -skipPackagePluginValidation \
      CODE_SIGNING_ALLOWED=NO \
      -quiet
  )
fi

if needs_build_for_app "${INTL_APP}"; then
  echo "[INFO] Building PostCommentsReaderIntl (Simulator Debug)..."
  ensure_xcodeproj
  (
    cd "${IOS_DIR}" && xcodebuild build \
      -project PostCommentsReader.xcodeproj \
      -scheme PostCommentsReaderIntl \
      -destination "generic/platform=iOS Simulator" \
      -derivedDataPath DerivedData \
      -skipPackagePluginValidation \
      CODE_SIGNING_ALLOWED=NO \
      -quiet
  )
fi

extract_plist_key() {
  local plist_path="$1"
  local key="$2"
  plutil -extract "${key}" raw -o - "${plist_path}" 2>/dev/null || true
}

assert_bundle_plist() {
  local bundle_path="$1"
  local expected_bundle_id="$2"
  local expected_min_os="$3"
  local expected_region="${4:-}"
  local plist_path="${bundle_path}/Info.plist"

  [[ -f "${plist_path}" ]] || fail "Missing Info.plist at ${plist_path}"

  local actual_bundle_id
  actual_bundle_id="$(extract_plist_key "${plist_path}" "CFBundleIdentifier")"
  [[ "${actual_bundle_id}" == "${expected_bundle_id}" ]] \
    || fail "${bundle_path##*/} CFBundleIdentifier='${actual_bundle_id}' (expected '${expected_bundle_id}')"

  local actual_min_os
  actual_min_os="$(extract_plist_key "${plist_path}" "MinimumOSVersion")"
  [[ "${actual_min_os}" == "${expected_min_os}" ]] \
    || fail "${bundle_path##*/} MinimumOSVersion='${actual_min_os}' (expected '${expected_min_os}')"

  if [[ -n "${expected_region}" ]]; then
    local actual_region
    actual_region="$(extract_plist_key "${plist_path}" "PCRHomeRegion")"
    [[ "${actual_region}" == "${expected_region}" ]] \
      || fail "${bundle_path##*/} PCRHomeRegion='${actual_region}' (expected '${expected_region}')"
  fi

  pass "${bundle_path##*/} plist verified (id=${actual_bundle_id}, minOS=${actual_min_os}${expected_region:+, region=${expected_region}})"
}

CN_APPEX="${CN_APP}/PlugIns/PostCommentsShareExtensionCN.appex"
INTL_APPEX="${INTL_APP}/PlugIns/PostCommentsShareExtensionIntl.appex"

assert_bundle_plist "${CN_APP}" "com.pcr.app.cn" "18.0" "CN-Region"
assert_bundle_plist "${CN_APPEX}" "com.pcr.app.cn.share" "18.0" "CN-Region"
assert_bundle_plist "${INTL_APP}" "com.pcr.app" "18.0" "Global-Region"
assert_bundle_plist "${INTL_APPEX}" "com.pcr.app.share" "18.0" "Global-Region"

if [[ -e "${CN_APP}/GoogleService-Info.plist" ]]; then
  fail "PostCommentsReaderCN.app MUST NOT bundle GoogleService-Info.plist"
fi
if compgen -G "${CN_APP}/Firebase_*.bundle" > /dev/null || compgen -G "${CN_APP}/Google*.bundle" > /dev/null; then
  fail "PostCommentsReaderCN.app MUST NOT bundle any Firebase_* or Google* resource bundles"
fi
if plutil -p "${CN_APP}/Info.plist" | grep -Eiq 'firebase|crashlytics'; then
  fail "PostCommentsReaderCN.app/Info.plist MUST NOT contain Firebase/Crashlytics keys"
fi
pass "PostCommentsReaderCN.app Info.plist & resources free of Firebase/Google bundles"

assert_zero_firebase_macho() {
  local bin_path="$1"
  local label="$2"
  [[ -f "${bin_path}" ]] || fail "Missing Mach-O binary for ${label}: ${bin_path}"

  local dylib_hits
  dylib_hits="$(otool -L "${bin_path}" | grep -Ei 'firebase|crashlytics' || true)"
  if [[ -n "${dylib_hits}" ]]; then
    fail "${label} links prohibited Firebase/Crashlytics dylibs:\n${dylib_hits}"
  fi

  local symbol_hits
  symbol_hits="$(nm "${bin_path}" 2>/dev/null | grep -Ei 'firebase|crashlytics' || true)"
  if [[ -n "${symbol_hits}" ]]; then
    fail "${label} contains prohibited Firebase/Crashlytics symbols:\n$(echo "${symbol_hits}" | head -n 15)"
  fi

  pass "${label} Mach-O verified clean (zero Firebase/Crashlytics dylibs or symbols)"
}

assert_zero_firebase_macho "${CN_APP}/PostCommentsReaderCN" "PostCommentsReaderCN.app executable"
if [[ -f "${CN_APP}/PostCommentsReaderCN.debug.dylib" ]]; then
  assert_zero_firebase_macho "${CN_APP}/PostCommentsReaderCN.debug.dylib" "PostCommentsReaderCN.debug.dylib"
fi
assert_zero_firebase_macho "${CN_APPEX}/PostCommentsShareExtensionCN" "PostCommentsShareExtensionCN.appex executable"
if [[ -f "${CN_APPEX}/PostCommentsShareExtensionCN.debug.dylib" ]]; then
  assert_zero_firebase_macho "${CN_APPEX}/PostCommentsShareExtensionCN.debug.dylib" "PostCommentsShareExtensionCN.debug.dylib"
fi

if [[ -d "${CN_APP}/Frameworks" ]]; then
  while IFS= read -r -d '' fw_dir; do
    fw_name="$(basename "${fw_dir}" .framework)"
    fw_bin="${fw_dir}/${fw_name}"
    if [[ -f "${fw_bin}" ]]; then
      assert_zero_firebase_macho "${fw_bin}" "CN embedded framework ${fw_name}.framework"
    fi
  done < <(find "${CN_APP}/Frameworks" -maxdepth 1 -name "*.framework" -print0)
fi

INTL_SCAN_TARGETS=("${INTL_APP}/PostCommentsReaderIntl")
if [[ -f "${INTL_APP}/PostCommentsReaderIntl.debug.dylib" ]]; then
  INTL_SCAN_TARGETS+=("${INTL_APP}/PostCommentsReaderIntl.debug.dylib")
fi
INTL_SYMBOL_HITS="$(nm "${INTL_SCAN_TARGETS[@]}" 2>/dev/null | grep -Ei 'firebase|crashlytics' || true)"
[[ -n "${INTL_SYMBOL_HITS}" ]] \
  || fail "Anti-false-green check failed: PostCommentsReaderIntl.app expected to link FirebaseCrashlytics symbols"
pass "PostCommentsReaderIntl.app positive control verified (FirebaseCrashlytics linked only in Intl)"

echo "[PASS] All iOS 18.0 dual-bundle & CN binary isolation checks succeeded."
