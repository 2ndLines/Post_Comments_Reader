import SwiftUI

struct InAppBrowserView: View {
  @ObservedObject var model: InAppBrowserModel

  var body: some View {
    VStack(spacing: 0) {
      header
      ZStack {
        if let engine = model.engine {
          HostedWebView(view: engine.hostedView).ignoresSafeArea(edges: .bottom)
        }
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

  /// Round close button, host pill with a lock, and a spacer that keeps the pill centred.
  private var header: some View {
    HStack(spacing: 8) {
      DSIconButton(systemName: "xmark", label: BrowserCopy.close) { Task { await model.close() } }
      HStack(spacing: 6) {
        Image(systemName: "lock.fill").font(.system(size: 11)).foregroundStyle(
          DSColor.mutedForeground)
        Text(model.target?.url.host ?? title).dsText(.secondary).fontWeight(.medium)
          .foregroundStyle(DSColor.foreground).lineLimit(1)
      }
      .frame(maxWidth: .infinity, minHeight: 40)
      .background(DSColor.secondary, in: Capsule())
      Color.clear.frame(width: 44, height: 44)
    }
    .padding(.horizontal, 12).padding(.vertical, 8)
    .background(DSColor.background)
    .overlay(alignment: .bottom) { Divider() }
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
