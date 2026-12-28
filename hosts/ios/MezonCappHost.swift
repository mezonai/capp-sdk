import UIKit
import Foundation

/// UIKit + Taffy-rect retained host adapter backed by `mezon_capp_ffi.h`.
/// Avoids SwiftUI `AnyView` erasure and `TextField` focus pitfalls on dynamic runtime-mutated trees.
public enum MezonNodeKind: UInt16 {
    case root = 0
    case column = 1
    case row = 2
    case stack = 3
    case spacer = 4
    case divider = 5
    case scrollList = 6
    case text = 7
    case richText = 8
    case image = 9
    case icon = 10
    case button = 11
    case input = 12
    case toggleSwitch = 13
    case modal = 14
    case popover = 15
}

public struct MezonNodeSnapshot: Decodable {
    public let node_id: UInt32
    public let kind: UInt16
    public let rect: MezonLayoutRect
    public let text: String
    public let children: [UInt32]
    public let label: String?
    public let placeholder: String?
    public let disabled: Bool
    public let checked: Bool
    public let open: Bool
    public let surface_token: UInt16?
    public let tone_token: UInt16?
    public let radius_dp: CGFloat?
    public let variant: String?
    public let src: String?
    public let icon_name: String?
}

public struct MezonLayoutRect: Decodable {
    public let x: CGFloat
    public let y: CGFloat
    public let width: CGFloat
    public let height: CGFloat
}

public final class MezonCappHostViewController: UIViewController, UITextFieldDelegate {
    private var hostHandle: OpaquePointer?
    private var viewsById: [UInt32: UIView] = [:]
    private var inputRevisions: [UInt32: UInt32] = [:]
    private let rootContainer = UIView()

    public override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        rootContainer.frame = view.bounds
        rootContainer.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(rootContainer)
    }

    deinit {
        if let h = hostHandle {
            mza_host_destroy(h)
        }
    }

    public func loadBundle(
        mzaData: Data,
        instanceId: String,
        userId: String,
        displayName: String,
        channelId: String,
        trustedKeysJson: String
    ) -> Bool {
        let handle = mza_host_create()
        self.hostHandle = handle

        let rc: Int32 = mzaData.withUnsafeBytes { rawBuf in
            guard let ptr = rawBuf.bindMemory(to: UInt8.self).baseAddress else { return -1 }
            return mza_host_load_bundle(
                handle,
                ptr,
                mzaData.count,
                instanceId,
                userId,
                displayName,
                channelId,
                Float(view.bounds.width),
                Float(view.bounds.height),
                1,
                trustedKeysJson
            )
        }
        guard rc == 0 else { return false }
        syncFromSnapshot()
        return true
    }

    public func syncFromSnapshot() {
        guard let h = hostHandle, let jsonPtr = mza_host_compute_layout_json(h) else { return }
        defer { mza_host_string_free(jsonPtr) }

        let jsonStr = String(cString: jsonPtr)
        guard let data = jsonStr.data(using: .utf8),
              let nodes = try? JSONDecoder().decode([MezonNodeSnapshot].self, from: data) else {
            return
        }

        var activeIds = Set<UInt32>()
        for node in nodes {
            activeIds.insert(node.node_id)
            if node.node_id == 0 { continue }

            let v = viewsById[node.node_id] ?? createNativeView(for: node)
            viewsById[node.node_id] = v
            v.frame = CGRect(x: node.rect.x, y: node.rect.y, width: node.rect.width, height: node.rect.height)
            updateNativeView(v, snapshot: node)
            if v.superview !== rootContainer {
                rootContainer.addSubview(v)
            }
        }

        for (id, v) in viewsById where !activeIds.contains(id) {
            v.removeFromSuperview()
            viewsById.removeValue(forKey: id)
            inputRevisions.removeValue(forKey: id)
        }
    }

    private func createNativeView(for node: MezonNodeSnapshot) -> UIView {
        switch MezonNodeKind(rawValue: node.kind) ?? .column {
        case .column, .row, .stack, .spacer, .root:
            return UIView()
        case .divider:
            let v = UIView()
            v.backgroundColor = .separator
            return v
        case .scrollList:
            let sv = UIScrollView()
            sv.alwaysBounceVertical = true
            return sv
        case .text, .richText, .icon:
            let lbl = UILabel()
            lbl.numberOfLines = 0
            return lbl
        case .image:
            let iv = UIImageView()
            iv.contentMode = .scaleAspectFit
            return iv
        case .button:
            let btn = UIButton(type: .system)
            btn.tag = Int(node.node_id)
            btn.layer.cornerRadius = 8
            btn.backgroundColor = .systemBlue
            btn.setTitleColor(.white, for: .normal)
            btn.addTarget(self, action: #selector(handleButtonTap(_:)), for: .touchUpInside)
            return btn
        case .input:
            let tf = UITextField()
            tf.tag = Int(node.node_id)
            tf.borderStyle = .roundedRect
            tf.delegate = self
            tf.addTarget(self, action: #selector(handleTextChanged(_:)), for: .editingChanged)
            inputRevisions[node.node_id] = 0
            return tf
        case .toggleSwitch:
            let sw = UISwitch()
            sw.tag = Int(node.node_id)
            sw.addTarget(self, action: #selector(handleSwitchChanged(_:)), for: .valueChanged)
            return sw
        case .modal, .popover:
            let card = UIView()
            card.backgroundColor = .secondarySystemBackground
            card.layer.cornerRadius = 12
            return card
        }
    }

    private func updateNativeView(_ v: UIView, snapshot: MezonNodeSnapshot) {
        if let lbl = v as? UILabel {
            lbl.text = snapshot.text
        } else if let btn = v as? UIButton {
            btn.setTitle(snapshot.label ?? snapshot.text, for: .normal)
            btn.isEnabled = !snapshot.disabled
        } else if let sw = v as? UISwitch {
            sw.isOn = snapshot.checked
            sw.isEnabled = !snapshot.disabled
        } else if let tf = v as? UITextField {
            tf.placeholder = snapshot.placeholder
            tf.isEnabled = !snapshot.disabled
            // Host-owned input: never overwrite while IME markedTextRange is active.
            if tf.markedTextRange == nil && tf.text != snapshot.text && !tf.isFirstResponder {
                tf.text = snapshot.text
            }
        }
    }

    @objc private func handleButtonTap(_ sender: UIControl) {
        guard let h = hostHandle else { return }
        _ = mza_host_dispatch_press(h, UInt32(sender.tag))
        syncFromSnapshot()
    }

    @objc private func handleSwitchChanged(_ sender: UISwitch) {
        guard let h = hostHandle else { return }
        _ = mza_host_dispatch_switch(h, UInt32(sender.tag), sender.isOn ? 1 : 0)
        syncFromSnapshot()
    }

    @objc private func handleTextChanged(_ sender: UITextField) {
        guard let h = hostHandle else { return }
        let nodeId = UInt32(sender.tag)
        let composing = sender.markedTextRange != nil
        if !composing {
            let nextRev = (inputRevisions[nodeId] ?? 0) + 1
            inputRevisions[nodeId] = nextRev
            _ = mza_host_commit_input(h, nodeId, sender.text ?? "", 0)
            syncFromSnapshot()
        } else {
            _ = mza_host_commit_input(h, nodeId, sender.text ?? "", 1)
        }
    }
}
