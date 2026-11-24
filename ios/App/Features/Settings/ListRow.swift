import SwiftUI

/// One settings row: optional icon, label, value and chevron; 52pt minimum height.
struct ListRow: View {
  let label: String
  var value: String?
  var systemImage: String?
  var isDestructive = false
  var showsChevron = true
  /// Draws the chevron even without an action, for rows wrapped in a NavigationLink.
  var isNavigation = false
  var chevronSymbol = "chevron.right"
  var chevronRotation = 0.0
  var action: (() -> Void)?

  var body: some View {
    if let action {
      Button(action: action) { rowBody }.buttonStyle(RowPressStyle())
    } else {
      rowBody
    }
  }

  private var rowBody: some View {
    HStack(spacing: 12) {
      if let systemImage {
        Image(systemName: systemImage).font(.system(size: 17)).frame(width: 22)
          .foregroundStyle(DSColor.foreground)
      }
      Text(label).dsText(.listRow)
        .foregroundStyle(isDestructive ? DSColor.destructive : DSColor.foreground)
        .frame(maxWidth: .infinity, alignment: .leading)
      if let value, !value.isEmpty {
        Text(value).dsText(.body).foregroundStyle(DSColor.mutedForeground).lineLimit(1)
      }
      if (action != nil || isNavigation) && showsChevron {
        Image(systemName: chevronSymbol).font(.system(size: 13, weight: .semibold))
          .foregroundStyle(DSColor.mutedForeground.opacity(0.75))
          .rotationEffect(.degrees(chevronRotation))
      }
    }
    .padding(.horizontal, 16).frame(minHeight: 52).contentShape(Rectangle())
  }
}
