import UIKit
import Foundation

/// UIKit + C-FFI layout-rect retained host adapter backed by `mezon_capp_ffi.h`.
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
    case surface2d = 16
    case videoTile = 17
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
    public let track_id: String?
    public let video_fit: String?
    public let video_mirror: Bool?
    public let video_quality: String?
}

public struct MezonVideoTileBinding: Decodable {
    public let nodeId: UInt32
    public let trackId: String?
    public let authorized: Bool
    public let fit: String
    public let mirror: Bool
    public let quality: String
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
    private var videoTileNodeIds: Set<UInt32> = []
    private var inputRevisions: [UInt32: UInt32] = [:]
    private let rootContainer = UIView()

    /// Host callback invoked whenever a `<videoTile>` mounts, updates, or detaches.
    /// `trackId` is non-nil only when `sfu_remote_video` is enabled and the host authorizes the track.
    public var onBindRemoteVideoTile: ((_ container: UIView, _ trackId: String?, _ fit: String, _ mirror: Bool, _ quality: String) -> Void)?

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
        trustedKeysJson: String?,
        requireSignatures: Bool = true
    ) -> Bool {
        if let existing = hostHandle {
            mza_host_destroy(existing)
            hostHandle = nil
        }
        let handle = mza_host_create()
        self.hostHandle = handle
        if let unwrapped = handle {
            _ = mza_host_set_platform(unwrapped, 1) // iOS
        }

        let rc: Int32 = mzaData.withUnsafeBytes { rawBuf in
            let ptr = rawBuf.bindMemory(to: UInt8.self).baseAddress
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
                requireSignatures ? 1 : 0,
                trustedKeysJson
            )
        }
        guard rc == 0 else { return false }
        syncFromSnapshot()
        return true
    }

    public static var wasmEngineMode: String {
        guard let ptr = mza_host_wasm_engine_mode() else { return "unknown" }
        return String(cString: ptr)
    }

    public func lastError() -> String? {
        guard let h = hostHandle, let errPtr = mza_host_last_error(h) else { return nil }
        return String(cString: errPtr)
    }

    public func updateEnv(isRtl: Bool, themeTokenSet: UInt8, locale: String) -> Bool {
        guard let h = hostHandle else { return false }
        let rc = mza_host_update_env(
            h,
            Float(view.bounds.width),
            Float(view.bounds.height),
            isRtl ? 1 : 0,
            themeTokenSet,
            locale
        )
        guard rc == 0 else { return false }
        syncFromSnapshot()
        return true
    }

    public func dispatchVisibleRange(nodeId: UInt32, startIndex: Int32, endIndex: Int32) -> Bool {
        guard let h = hostHandle else { return false }
        let rc = mza_host_dispatch_visible_range(h, nodeId, startIndex, endIndex)
        guard rc == 0 else { return false }
        syncFromSnapshot()
        return true
    }

    public func dispatchDismiss(nodeId: UInt32) -> Bool {
        guard let h = hostHandle else { return false }
        let rc = mza_host_dispatch_dismiss(h, nodeId)
        guard rc == 0 else { return false }
        syncFromSnapshot()
        return true
    }

    public func takePostedCardsJson() -> String {
        guard let h = hostHandle, let ptr = mza_host_take_posted_cards_json(h) else { return "[]" }
        defer { mza_host_string_free(ptr) }
        return String(cString: ptr)
    }

    public func submitSurface2d(_ packet: Data) -> Bool {
        guard let h = hostHandle else { return false }
        let rc: Int32 = packet.withUnsafeBytes { rawBuf in
            let ptr = rawBuf.bindMemory(to: UInt8.self).baseAddress
            return mza_host_submit_surface2d(h, ptr, packet.count)
        }
        return rc == 0
    }

    public func takeSurface2dJson() -> String {
        guard let h = hostHandle, let ptr = mza_host_take_surface2d_json(h) else { return "[]" }
        defer { mza_host_string_free(ptr) }
        return String(cString: ptr)
    }

    public func takePendingNetRequestsJson() -> String {
        guard let h = hostHandle, let ptr = mza_host_take_pending_net_requests_json(h) else { return "[]" }
        defer { mza_host_string_free(ptr) }
        return String(cString: ptr)
    }

    public func resolveNetResponse(reqId: UInt32, capStatus: UInt16, responseJson: String) -> Bool {
        guard let h = hostHandle else { return false }
        let rc = mza_host_resolve_net_response(h, reqId, capStatus, responseJson)
        guard rc == 0 else { return false }
        syncFromSnapshot()
        return true
    }

    public func tickTimers(elapsedMs: UInt64) -> Int32 {
        guard let h = hostHandle else { return -1 }
        let fired = mza_host_tick_timers(h, elapsedMs)
        if fired > 0 { syncFromSnapshot() }
        return fired
    }

    public func nextTimerDelayMs() -> Int64 {
        guard let h = hostHandle else { return -1 }
        return mza_host_next_timer_delay_ms(h)
    }

    public func stateVersion() -> UInt64 {
        guard let h = hostHandle else { return 0 }
        return mza_host_state_version(h)
    }

    public func invokeWasm(fnName: String, input: Data) -> Data? {
        guard let h = hostHandle else { return nil }
        var outLen: Int = 0
        let resPtr: UnsafeMutablePointer<UInt8>? = input.withUnsafeBytes { rawBuf in
            let ptr = input.isEmpty ? nil : rawBuf.bindMemory(to: UInt8.self).baseAddress
            return mza_host_invoke_wasm(h, fnName, ptr, input.count, &outLen)
        }
        guard let bytesPtr = resPtr else { return nil }
        defer {
            mza_host_bytes_free(bytesPtr, outLen)
        }
        return outLen > 0 ? Data(bytes: bytesPtr, count: outLen) : Data()
    }

    public func readAsset(path: String) -> Data? {
        guard let h = hostHandle else { return nil }
        var outLen: Int = 0
        guard let bytesPtr = mza_host_read_asset(h, path, &outLen) else { return nil }
        defer {
            mza_host_bytes_free(bytesPtr, outLen)
        }
        return outLen > 0 ? Data(bytes: bytesPtr, count: outLen) : Data()
    }

    public func updateRemoteVideoTracks(snapshotJson: String) -> Bool {
        guard let h = hostHandle else { return false }
        let rc = mza_host_set_remote_video_tracks_json(h, snapshotJson)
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

        var videoBindingsById: [UInt32: MezonVideoTileBinding] = [:]
        if let bindPtr = mza_host_video_tile_bindings_json(h) {
            let bindStr = String(cString: bindPtr)
            mza_host_string_free(bindPtr)
            if let bindData = bindStr.data(using: .utf8),
               let bindings = try? JSONDecoder().decode([MezonVideoTileBinding].self, from: bindData) {
                for b in bindings {
                    videoBindingsById[b.nodeId] = b
                }
            }
        }

        var nodesById: [UInt32: MezonNodeSnapshot] = [:]
        var parentById: [UInt32: UInt32] = [:]
        for node in nodes {
            nodesById[node.node_id] = node
            for cid in node.children {
                parentById[cid] = node.node_id
            }
        }

        var activeIds = Set<UInt32>()
        for node in nodes {
            activeIds.insert(node.node_id)
            if node.node_id == 0 { continue }

            let v = viewsById[node.node_id] ?? createNativeView(for: node)
            viewsById[node.node_id] = v
            if MezonNodeKind(rawValue: node.kind) == .videoTile {
                videoTileNodeIds.insert(node.node_id)
            }

            let directParentId = parentById[node.node_id]
            let parentNode = directParentId.flatMap { nodesById[$0] }
            if let pNode = parentNode,
               MezonNodeKind(rawValue: pNode.kind) == .scrollList,
               let scrollView = viewsById[pNode.node_id] as? UIScrollView {
                v.frame = CGRect(
                    x: node.rect.x - pNode.rect.x,
                    y: node.rect.y - pNode.rect.y,
                    width: node.rect.width,
                    height: node.rect.height
                )
                if v.superview !== scrollView {
                    scrollView.addSubview(v)
                }
            } else {
                v.frame = CGRect(x: node.rect.x, y: node.rect.y, width: node.rect.width, height: node.rect.height)
                if v.superview !== rootContainer {
                    rootContainer.addSubview(v)
                }
            }
            updateNativeView(v, snapshot: node, videoBinding: videoBindingsById[node.node_id])
            if let sv = v as? UIScrollView {
                var maxH = node.rect.height
                for cid in node.children {
                    if let cSnap = nodesById[cid] {
                        maxH = max(maxH, (cSnap.rect.y - node.rect.y) + cSnap.rect.height)
                    }
                }
                sv.contentSize = CGSize(width: node.rect.width, height: maxH)
            }
        }

        for (id, v) in viewsById where !activeIds.contains(id) {
            if videoTileNodeIds.remove(id) != nil {
                onBindRemoteVideoTile?(v, nil, "cover", false, "auto")
            }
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
        case .surface2d:
            let surface = UIView()
            surface.backgroundColor = .secondarySystemBackground
            return surface
        case .videoTile:
            let videoContainer = UIView()
            videoContainer.backgroundColor = .black
            videoContainer.clipsToBounds = true
            return videoContainer
        }
    }

    private func updateNativeView(
        _ v: UIView,
        snapshot: MezonNodeSnapshot,
        videoBinding: MezonVideoTileBinding?
    ) {
        if MezonNodeKind(rawValue: snapshot.kind) == .videoTile {
            let effectiveTrackId = (videoBinding?.authorized == true) ? videoBinding?.trackId : nil
            let fit = videoBinding?.fit ?? snapshot.video_fit ?? "cover"
            let mirror = videoBinding?.mirror ?? snapshot.video_mirror ?? false
            let quality = videoBinding?.quality ?? snapshot.video_quality ?? "auto"
            v.transform = mirror ? CGAffineTransform(scaleX: -1, y: 1) : .identity
            onBindRemoteVideoTile?(v, effectiveTrackId, fit, mirror, quality)
            return
        }
        if let iv = v as? UIImageView {
            if let src = snapshot.src, src.hasPrefix("asset://") {
                let assetPath = String(src.dropFirst("asset://".count))
                if let imgData = readAsset(path: assetPath), let img = UIImage(data: imgData) {
                    iv.image = img
                } else {
                    iv.image = nil
                }
            } else {
                iv.image = nil
            }
        } else if let lbl = v as? UILabel {
            if MezonNodeKind(rawValue: snapshot.kind) == .icon, let icon = snapshot.icon_name, !icon.isEmpty {
                lbl.text = "[\(icon)]"
            } else {
                lbl.text = snapshot.text
            }
        } else if let btn = v as? UIButton {
            btn.setTitle(snapshot.label ?? snapshot.text, for: .normal)
            btn.isEnabled = !snapshot.disabled
        } else if let sw = v as? UISwitch {
            sw.isOn = snapshot.checked
            sw.isEnabled = !snapshot.disabled
        } else if let tf = v as? UITextField {
            tf.placeholder = snapshot.placeholder
            tf.isEnabled = !snapshot.disabled
            // Host-owned input: preserve IME composition; allow imperative host clears even while focused.
            if tf.markedTextRange == nil && tf.text != snapshot.text && (!tf.isFirstResponder || snapshot.text.isEmpty) {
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

    public func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        guard let h = hostHandle else { return true }
        if mza_host_dispatch_submit(h, UInt32(textField.tag)) == 0 {
            syncFromSnapshot()
        }
        return true
    }
}
