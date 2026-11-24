import Foundation
import UIKit

/// What the in-app browser was opened for; a closed set so no arbitrary page can claim site-login mode.
enum BrowserTarget: Equatable {
  case originalPost(URL)
  case help(URL)
  case siteLogin(domain: String, url: URL)

  var url: URL {
    switch self {
    case .originalPost(let url), .help(let url), .siteLogin(_, let url): return url
    }
  }
}
