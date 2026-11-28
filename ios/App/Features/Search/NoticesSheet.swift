import SharedKit
import SwiftUI

struct NoticesSheet: View {
  @ObservedObject var model: NoticesViewModel
  let onClose: () -> Void
  var onSelectNotice: (AppNotice) -> Void = { _ in }
  /// Stub clock for the relative time labels.
  var nowEpochMs: () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1_000) }

  var body: some View {
    VStack(spacing: 0) {
      DSSheetHeader(title: SearchCopy.noticesTitle, onClose: close)
      ScrollView {
        VStack(alignment: .leading, spacing: 20) {
          if model.isEmpty {
            DSEmptyState(systemImage: "bell", title: SearchCopy.noticesEmpty)
          } else {
            group(SearchCopy.newSection, model.unread)
            group(SearchCopy.earlierSection, model.earlier)
          }
        }
        .padding(.horizontal, 16).padding(.top, 16).padding(.bottom, 40)
      }
    }
    .background(DSColor.background.ignoresSafeArea())
    .presentationDetents([.large])
    .task { await model.refresh() }
  }

  private func close() {
    Task {
      await model.markAllRead()
      onClose()
    }
  }

  @ViewBuilder private func group(_ title: String, _ items: [AppNotice]) -> some View {
    if !items.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        Text(title).dsText(.secondary).fontWeight(.medium).foregroundStyle(DSColor.mutedForeground)
          .padding(.horizontal, 4)
        VStack(spacing: 0) {
          ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
            if index > 0 { Divider().padding(.leading, 64) }
            row(item)
          }
        }
        .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
      }
    }
  }

  private func row(_ item: AppNotice) -> some View {
    Button {
      select(item)
    } label: {
      HStack(alignment: .top, spacing: 12) {
        Image(systemName: Self.symbol(item.kind)).font(.system(size: 18))
          .foregroundStyle(DSColor.foreground).frame(width: 36, height: 36)
          .background(DSColor.secondary, in: Circle())
          .overlay(alignment: .topTrailing) {
            if !item.isRead {
              Circle().fill(DSColor.primary).frame(width: 10, height: 10)
                .overlay(Circle().stroke(DSColor.card, lineWidth: 2)).offset(x: 2, y: -2)
            }
          }
        VStack(alignment: .leading, spacing: 4) {
          HStack(alignment: .top) {
            Text(SearchCopy.text(for: item.kind, domain: item.relatedDomain)).dsText(.listRow)
              .fontWeight(item.isRead ? .regular : .semibold).foregroundStyle(DSColor.foreground)
              .lineLimit(2)
            Spacer(minLength: 8)
            Text(
              SearchCopy.timeLabel(
                createdAtEpochMs: item.createdAtEpochMs, nowEpochMs: nowEpochMs())
            )
            .dsText(.caption).monospacedDigit().foregroundStyle(DSColor.mutedForeground)
          }
          HStack(spacing: 2) {
            Text(SearchCopy.action(for: item.kind))
            Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold))
          }
          .dsText(.secondary).fontWeight(.medium).foregroundStyle(DSColor.primary)
        }
      }
      .padding(.horizontal, 16).padding(.vertical, 14)
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  private func select(_ item: AppNotice) {
    Task {
      await model.markRead(item)
      onClose()
      onSelectNotice(item)
    }
  }

  private static func symbol(_ kind: AppNoticeKind) -> String {
    switch kind {
    case .postReady: return "headphones"
    case .siteLoginExpired: return "key"
    case .quotaLow, .quotaExhausted: return "creditcard"
    }
  }
}
