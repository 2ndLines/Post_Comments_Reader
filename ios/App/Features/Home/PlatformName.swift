import SharedKit
import SwiftUI

/// Display names for known source domains; unknown ones show the normalized bare domain.
enum PlatformName {
  private static let knownNames: [String: String] = [
    "news.ycombinator.com": "Hacker News",
    "reddit.com": "Reddit",
    "x.com": "X",
    "twitter.com": "X",
    "v2ex.com": "V2EX",
    "lobste.rs": "Lobsters",
    "forum.rust-ge.org": "Rust 社区",
    "linux.do": "LINUX DO",
    "github.com": "GitHub",
    "zhihu.com": "知乎",
    "xiaohongshu.com": "小红书",
    "weibo.com": "微博",
    "juejin.cn": "掘金",
    "tieba.baidu.com": "百度贴吧",
  ]

  static func isInternalSampleDomain(_ domain: String) -> Bool {
    domain.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().hasSuffix(".internal")
  }

  static func display(for domain: String) -> String {
    let lower = domain.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if isInternalSampleDomain(lower) {
      return String(appLocalized: "精选样帖")
    }
    let normalized = stripSubdomainPrefix(lower)
    if let mapped = knownNames[normalized] {
      return mapped
    }
    return normalized.isEmpty ? domain : normalized
  }

  private static func stripSubdomainPrefix(_ host: String) -> String {
    for prefix in ["www.", "m.", "old.", "mobile."] where host.hasPrefix(prefix) {
      return String(host.dropFirst(prefix.count))
    }
    return host
  }
}
