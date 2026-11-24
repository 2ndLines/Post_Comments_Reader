import SwiftUI

struct InAppBrowserView: View {
  @ObservedObject var model: InAppBrowserModel

  var body: some View {
    VStack(spacing: 0) {
      DSSheetHeader(title: title, onClose: { Task { await model.close() } })
      ZStack {
        if let engine = model.engine { HostedWebView(view: engine.hostedView) }
        overlay
      }
      if case .siteLogin = model.target {
        VStack(spacing: 8) {
          if let message = model.message {
            Text(message).dsText(.secondary).foregroundStyle(DSColor.destructive)
          }
          Button {
            Task { await model.completeSiteLogin() }
          } label: {
            Text(BrowserCopy.finishSiteLogin).frame(maxWidth: .infinity)
          }
          .buttonStyle(.ds(.primary))
        }
        .padding(20)
      }
    }
    .background(DSColor.background.ignoresSafeArea())
  }

  private var title: String {
    switch model.target {
    case .originalPost: return BrowserCopy.titleOriginal
    case .help: return BrowserCopy.titleHelp
    case .siteLogin: return BrowserCopy.titleSiteLogin
    case nil: return ""
    }
  }

  @ViewBuilder private var overlay: some View {
    switch model.phase {
    case .loading: ProgressView(BrowserCopy.loading)
    case .failed(let text):
      Text(text).dsText(.body).foregroundStyle(DSColor.destructive).padding()
    default: EmptyView()
    }
  }
}

private struct HostedWebView: UIViewRepresentable {
  let view: UIView
  func makeUIView(context: Context) -> UIView { view }
  func updateUIView(_ uiView: UIView, context: Context) {}
}
