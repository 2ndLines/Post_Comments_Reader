import SharedKit
import SwiftUI

struct SearchSheet: View {
  @ObservedObject var model: SearchViewModel
  @ObservedObject var home: HomeViewModel
  let onClose: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      DSSheetHeader(title: SearchCopy.searchTitle, onClose: onClose)
      HStack(spacing: 8) {
        Image(systemName: "magnifyingglass").font(.system(size: 16))
          .foregroundStyle(DSColor.mutedForeground)
        TextField(SearchCopy.searchPlaceholder, text: $model.query)
          .dsText(.input).submitLabel(.search).autocorrectionDisabled()
          .textInputAutocapitalization(.never)
      }
      .padding(.horizontal, 12).frame(height: 44)
      .background(DSColor.secondary, in: RoundedRectangle(cornerRadius: DSRadius.small))
      .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 8)
      ScrollView { content.padding(.horizontal, 16).padding(.bottom, 40) }
    }
    .background(DSColor.background.ignoresSafeArea())
    .presentationDetents([.large])
    .onChange(of: model.query) { _ in Task { await model.runSearch() } }
  }

  @ViewBuilder private var content: some View {
    switch model.phase {
    case .idle: DSEmptyState(title: SearchCopy.searchIdle)
    case .empty:
      DSEmptyState(systemImage: "magnifyingglass", title: SearchCopy.searchEmpty)
    case .results(let cards):
      VStack(alignment: .leading, spacing: 20) {
        section(SearchCopy.ownSection, cards.filter { $0.isFavorite && !$0.isSample })
        section(SearchCopy.recommendedSection, cards.filter { !$0.isFavorite || $0.isSample })
      }
      .padding(.top, 8)
    }
  }

  @ViewBuilder private func section(_ title: String, _ cards: [PostCardModel]) -> some View {
    if !cards.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        Text(title).dsText(.secondary).fontWeight(.medium).foregroundStyle(DSColor.mutedForeground)
          .padding(.horizontal, 4)
        ForEach(cards) { card in
          PostCardView(
            card: card, onSelect: { Task { await home.playNow(card) } },
            onMore: { Task { await home.openActions(for: card) } })
        }
      }
    }
  }
}

struct NoticesSheet: View {
  @ObservedObject var model: NoticesViewModel
  let onClose: () -> Void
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
    HStack(alignment: .top, spacing: 12) {
      Image(systemName: Self.symbol(item.kind)).font(.system(size: 16))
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
            SearchCopy.timeLabel(createdAtEpochMs: item.createdAtEpochMs, nowEpochMs: nowEpochMs())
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
    .padding(.horizontal, 16).padding(.vertical, 14).frame(maxWidth: .infinity, alignment: .leading)
  }

  private static func symbol(_ kind: AppNoticeKind) -> String {
    switch kind {
    case .postReady: return "headphones"
    case .siteLoginExpired: return "key"
    case .quotaLow, .quotaExhausted: return "creditcard"
    }
  }
}
