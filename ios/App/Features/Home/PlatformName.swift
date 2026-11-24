import SharedKit
import SwiftUI

/// Display names for known source domains; unknown ones show the bare domain.
enum PlatformName {
  static func display(for domain: String) -> String {
    switch domain {
    case "news.ycombinator.com": return "Hacker News"
    case "v2ex.com": return "V2EX"
    case "lobste.rs": return "Lobsters"
    case "forum.rust-ge.org": return "Rust 社区"
    case "linux.do": return "LINUX DO"
    default: return domain
    }
  }
}
