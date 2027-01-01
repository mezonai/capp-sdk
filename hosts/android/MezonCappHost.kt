package ai.mezon.capp.host

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import com.sun.jna.Library
import com.sun.jna.Native
import com.sun.jna.NativeLong
import com.sun.jna.Pointer
import com.sun.jna.ptr.NativeLongByReference

typealias MzaHostHandle = Pointer

/**
 * Direct C-FFI binding matching `include/mezon_capp_ffi.h` (`native/` -> `libmezon_capp_ffi`).
 */
internal interface MezonCappCffi : Library {
    fun mza_host_create(): Pointer?
    fun mza_host_destroy(handle: Pointer?)
    fun mza_host_load_bundle(
        handle: Pointer?,
        mza_ptr: ByteArray?,
        mza_len: NativeLong,
        instance_id: String,
        user_id: String,
        display_name: String,
        channel_id: String,
        viewport_width: Float,
        viewport_height: Float,
        require_signatures: Byte,
        trusted_keys_json: String?
    ): Int
    fun mza_host_dispatch_press(handle: Pointer?, node_id: Int): Int
    fun mza_host_dispatch_switch(handle: Pointer?, node_id: Int, checked: Byte): Int
    fun mza_host_dispatch_submit(handle: Pointer?, node_id: Int): Int
    fun mza_host_dispatch_visible_range(
        handle: Pointer?,
        node_id: Int,
        start_index: Int,
        end_index: Int
    ): Int
    fun mza_host_dispatch_dismiss(handle: Pointer?, node_id: Int): Int
    fun mza_host_commit_input(
        handle: Pointer?,
        node_id: Int,
        text_utf8: String,
        ime_composing: Byte
    ): Int
    fun mza_host_update_env(
        handle: Pointer?,
        viewport_width: Float,
        viewport_height: Float,
        is_rtl: Byte,
        theme_token_set: Byte,
        locale_utf8: String
    ): Int
    fun mza_host_compute_layout_json(handle: Pointer?): Pointer?
    fun mza_host_tree_snapshot_json(handle: Pointer?): Pointer?
    fun mza_host_take_posted_cards_json(handle: Pointer?): Pointer?
    fun mza_host_set_remote_video_tracks_json(handle: Pointer?, snapshot_json: String): Int
    fun mza_host_video_tile_bindings_json(handle: Pointer?): Pointer?
    fun mza_host_submit_surface2d(
        handle: Pointer?,
        packet_ptr: ByteArray?,
        packet_len: NativeLong
    ): Int
    fun mza_host_take_surface2d_json(handle: Pointer?): Pointer?
    fun mza_host_take_pending_net_requests_json(handle: Pointer?): Pointer?
    fun mza_host_resolve_net_response(
        handle: Pointer?,
        req_id: Int,
        cap_status: Short,
        response_json: String
    ): Int
    fun mza_host_tick_timers(handle: Pointer?, elapsed_ms: Long): Int
    fun mza_host_next_timer_delay_ms(handle: Pointer?): Long
    fun mza_host_state_version(handle: Pointer?): Long
    fun mza_host_invoke_wasm(
        handle: Pointer?,
        fn_name: String,
        input_ptr: ByteArray?,
        input_len: NativeLong,
        out_len: NativeLongByReference
    ): Pointer?
    fun mza_host_read_asset(
        handle: Pointer?,
        asset_path: String,
        out_len: NativeLongByReference
    ): Pointer?
    fun mza_host_bytes_free(ptr: Pointer?, len: NativeLong)
    fun mza_host_wasm_engine_mode(): String?
    fun mza_host_last_error(handle: Pointer?): Pointer?
    fun mza_host_string_free(ptr: Pointer?)
}

/**
 * Direct C-FFI bridge (via JNA) targeting `native/` (`libmezon_capp_ffi.so`).
 */
object MezonCappNativeBridge {
    private val cffi: MezonCappCffi by lazy {
        Native.load("mezon_capp_ffi", MezonCappCffi::class.java)
    }

    private fun readAndFreeString(ptr: Pointer?, fallback: String = ""): String {
        if (ptr == null) return fallback
        try {
            return ptr.getString(0, "UTF-8")
        } finally {
            cffi.mza_host_string_free(ptr)
        }
    }

    private fun readAndFreeBytes(ptr: Pointer?, outLen: NativeLongByReference): ByteArray? {
        if (ptr == null) return null
        val len = outLen.value.toLong()
        try {
            if (len <= 0L) return ByteArray(0)
            return ptr.getByteArray(0, len.toInt())
        } finally {
            cffi.mza_host_bytes_free(ptr, outLen.value)
        }
    }

    fun hostCreate(): MzaHostHandle =
        cffi.mza_host_create() ?: error("mza_host_create returned null")

    fun hostDestroy(handle: MzaHostHandle) {
        cffi.mza_host_destroy(handle)
    }

    fun wasmEngineMode(): String = cffi.mza_host_wasm_engine_mode() ?: "unknown"

    fun hostLoadBundle(
        handle: MzaHostHandle,
        mzaBytes: ByteArray,
        instanceId: String,
        userId: String,
        displayName: String,
        channelId: String,
        viewportWidth: Float,
        viewportHeight: Float,
        requireSignatures: Boolean,
        trustedKeysJson: String?
    ): Int {
        val ptrArg = if (mzaBytes.isEmpty()) null else mzaBytes
        return cffi.mza_host_load_bundle(
            handle,
            ptrArg,
            NativeLong(mzaBytes.size.toLong()),
            instanceId,
            userId,
            displayName,
            channelId,
            viewportWidth,
            viewportHeight,
            if (requireSignatures) 1.toByte() else 0.toByte(),
            trustedKeysJson
        )
    }

    fun hostDispatchPress(handle: MzaHostHandle, nodeId: Int): Int =
        cffi.mza_host_dispatch_press(handle, nodeId)

    fun hostDispatchSwitch(handle: MzaHostHandle, nodeId: Int, checked: Boolean): Int =
        cffi.mza_host_dispatch_switch(handle, nodeId, if (checked) 1.toByte() else 0.toByte())

    fun hostDispatchSubmit(handle: MzaHostHandle, nodeId: Int): Int =
        cffi.mza_host_dispatch_submit(handle, nodeId)

    fun hostDispatchVisibleRange(
        handle: MzaHostHandle,
        nodeId: Int,
        startIndex: Int,
        endIndex: Int
    ): Int = cffi.mza_host_dispatch_visible_range(handle, nodeId, startIndex, endIndex)

    fun hostDispatchDismiss(handle: MzaHostHandle, nodeId: Int): Int =
        cffi.mza_host_dispatch_dismiss(handle, nodeId)

    fun hostCommitInput(
        handle: MzaHostHandle,
        nodeId: Int,
        text: String,
        imeComposing: Boolean
    ): Int = cffi.mza_host_commit_input(handle, nodeId, text, if (imeComposing) 1.toByte() else 0.toByte())

    fun hostUpdateEnv(
        handle: MzaHostHandle,
        viewportWidth: Float,
        viewportHeight: Float,
        isRtl: Boolean,
        themeTokenSet: Int,
        locale: String
    ): Int = cffi.mza_host_update_env(
        handle,
        viewportWidth,
        viewportHeight,
        if (isRtl) 1.toByte() else 0.toByte(),
        themeTokenSet.toByte(),
        locale
    )

    fun hostComputeLayoutJson(handle: MzaHostHandle): String =
        readAndFreeString(cffi.mza_host_compute_layout_json(handle), "[]")

    fun hostTreeSnapshotJson(handle: MzaHostHandle): String =
        readAndFreeString(cffi.mza_host_tree_snapshot_json(handle), "{}")

    fun hostTakePostedCardsJson(handle: MzaHostHandle): String =
        readAndFreeString(cffi.mza_host_take_posted_cards_json(handle), "[]")

    fun hostSetRemoteVideoTracksJson(handle: MzaHostHandle, snapshotJson: String): Int =
        cffi.mza_host_set_remote_video_tracks_json(handle, snapshotJson)

    fun hostVideoTileBindingsJson(handle: MzaHostHandle): String =
        readAndFreeString(cffi.mza_host_video_tile_bindings_json(handle), "[]")

    fun hostSubmitSurface2d(handle: MzaHostHandle, packet: ByteArray): Int {
        val ptrArg = if (packet.isEmpty()) null else packet
        return cffi.mza_host_submit_surface2d(handle, ptrArg, NativeLong(packet.size.toLong()))
    }

    fun hostTakeSurface2dJson(handle: MzaHostHandle): String =
        readAndFreeString(cffi.mza_host_take_surface2d_json(handle), "[]")

    fun hostTakePendingNetRequestsJson(handle: MzaHostHandle): String =
        readAndFreeString(cffi.mza_host_take_pending_net_requests_json(handle), "[]")

    fun hostResolveNetResponse(
        handle: MzaHostHandle,
        reqId: Int,
        capStatus: Int,
        responseJson: String
    ): Int = cffi.mza_host_resolve_net_response(handle, reqId, capStatus.toShort(), responseJson)

    fun hostTickTimers(handle: MzaHostHandle, elapsedMs: Long): Int =
        cffi.mza_host_tick_timers(handle, elapsedMs)

    fun hostNextTimerDelayMs(handle: MzaHostHandle): Long =
        cffi.mza_host_next_timer_delay_ms(handle)

    fun hostStateVersion(handle: MzaHostHandle): Long =
        cffi.mza_host_state_version(handle)

    fun hostInvokeWasm(handle: MzaHostHandle, fnName: String, input: ByteArray): ByteArray? {
        val outLen = NativeLongByReference()
        val inPtr = if (input.isEmpty()) null else input
        val ptr = cffi.mza_host_invoke_wasm(
            handle,
            fnName,
            inPtr,
            NativeLong(input.size.toLong()),
            outLen
        )
        return readAndFreeBytes(ptr, outLen)
    }

    fun hostReadAsset(handle: MzaHostHandle, assetPath: String): ByteArray? {
        val outLen = NativeLongByReference()
        val ptr = cffi.mza_host_read_asset(handle, assetPath, outLen)
        return readAndFreeBytes(ptr, outLen)
    }

    fun hostLastError(handle: MzaHostHandle): String? {
        val ptr = cffi.mza_host_last_error(handle) ?: return null
        return ptr.getString(0, "UTF-8")
    }
}

object NodeKind {
    const val ROOT = 0
    const val COLUMN = 1
    const val ROW = 2
    const val STACK = 3
    const val SPACER = 4
    const val DIVIDER = 5
    const val SCROLL_LIST = 6
    const val TEXT = 7
    const val RICH_TEXT = 8
    const val IMAGE = 9
    const val ICON = 10
    const val BUTTON = 11
    const val INPUT = 12
    const val SWITCH = 13
    const val MODAL = 14
    const val POPOVER = 15
    const val SURFACE_2D = 16
    const val VIDEO_TILE = 17
}

@Stable
class HostNodeState(
    val id: Int,
    val kind: Int
) {
    var text by mutableStateOf("")
    var label by mutableStateOf("")
    var iconName by mutableStateOf("")
    var placeholder by mutableStateOf("")
    var checked by mutableStateOf(false)
    var disabled by mutableStateOf(false)
    var open by mutableStateOf(false)
    var itemCount by mutableIntStateOf(0)
    var gapDp by mutableFloatStateOf(0f)
    var paddingDp by mutableFloatStateOf(0f)
    var paddingStartDp by mutableFloatStateOf(0f)
    var paddingEndDp by mutableFloatStateOf(0f)
    var weight by mutableFloatStateOf(0f)
    var fillWidth by mutableStateOf(false)
    var surfaceToken by mutableIntStateOf(0)
    var toneToken by mutableIntStateOf(0)
    var radiusDp by mutableFloatStateOf(0f)
    var accessibilityLabel by mutableStateOf<String?>(null)
    var trackId by mutableStateOf<String?>(null)
    var videoFit by mutableStateOf("cover")
    var videoMirror by mutableStateOf(false)
    var videoQuality by mutableStateOf("auto")
    var videoAuthorized by mutableStateOf(false)
    val children = mutableStateListOf<Int>()

    // Host-owned Compose 1.7+ TextFieldState keeps IME composition intact across async worker commits.
    val textFieldState = TextFieldState()
    var inputRevision by mutableIntStateOf(0)
    var imeComposing by mutableStateOf(false)
    var lastObservedUserText: String = ""
    var isApplyingHostText: Boolean = false

    fun applyHostOwnedText(nextText: String, expectedRevision: Int) {
        if (imeComposing || inputRevision != expectedRevision) return
        if (textFieldState.text.toString() != nextText) {
            isApplyingHostText = true
            try {
                lastObservedUserText = nextText
                textFieldState.setTextAndPlaceCursorAtEnd(nextText)
            } finally {
                isApplyingHostText = false
            }
        }
    }
}

@Composable
fun MezonCappHostView(
    hostHandle: MzaHostHandle,
    nodes: Map<Int, HostNodeState>,
    darkTheme: Boolean,
    onVisibleRangeChange: (nodeId: Int, startIndex: Int, endIndex: Int) -> Unit,
    onRenderVideoTile: (@Composable (node: HostNodeState, modifier: Modifier) -> Unit)? = null
) {
    val root = nodes[0] ?: return
    RenderNode(
        node = root,
        nodes = nodes,
        darkTheme = darkTheme,
        hostHandle = hostHandle,
        onVisibleRangeChange = onVisibleRangeChange,
        onRenderVideoTile = onRenderVideoTile
    )
}

@Composable
private fun resolveSurfaceColor(token: Int, dark: Boolean): Color = when (token) {
    1 -> if (dark) Color(0xFF0F172A) else Color(0xFFFFFFFF) // surface.canvas
    2 -> if (dark) Color(0xFF1E293B) else Color(0xFFF7F8FA) // surface.card
    3 -> if (dark) Color(0xFF334155) else Color(0xFFFFFFFF) // surface.elevated
    4 -> if (dark) Color(0xFF162032) else Color(0xFFEEF0F4) // surface.subtle
    else -> Color.Transparent
}

@Composable
private fun RenderNode(
    node: HostNodeState,
    nodes: Map<Int, HostNodeState>,
    darkTheme: Boolean,
    hostHandle: MzaHostHandle,
    onVisibleRangeChange: (nodeId: Int, startIndex: Int, endIndex: Int) -> Unit,
    onRenderVideoTile: (@Composable (node: HostNodeState, modifier: Modifier) -> Unit)? = null,
    modifier: Modifier = Modifier
) {
    var mod = modifier
    if (node.fillWidth) mod = mod.fillMaxWidth()
    if (node.radiusDp > 0f) mod = mod.clip(RoundedCornerShape(node.radiusDp.dp))
    if (node.surfaceToken != 0) mod = mod.background(resolveSurfaceColor(node.surfaceToken, darkTheme))
    if (node.paddingDp > 0f) mod = mod.padding(node.paddingDp.dp)
    if (node.paddingStartDp > 0f || node.paddingEndDp > 0f) {
        mod = mod.padding(start = node.paddingStartDp.dp, end = node.paddingEndDp.dp)
    }
    node.accessibilityLabel?.let { lbl ->
        mod = mod.semantics { contentDescription = lbl }
    }

    when (node.kind) {
        NodeKind.ROOT, NodeKind.COLUMN -> {
            Column(
                modifier = mod,
                verticalArrangement = Arrangement.spacedBy(node.gapDp.dp)
            ) {
                for (cid in node.children) {
                    val child = nodes[cid] ?: continue
                    val childMod = if (child.weight > 0f) Modifier.weight(child.weight) else Modifier
                    RenderNode(child, nodes, darkTheme, hostHandle, onVisibleRangeChange, onRenderVideoTile, childMod)
                }
            }
        }
        NodeKind.ROW -> {
            Row(
                modifier = mod,
                horizontalArrangement = Arrangement.spacedBy(node.gapDp.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                for (cid in node.children) {
                    val child = nodes[cid] ?: continue
                    val childMod = if (child.weight > 0f) Modifier.weight(child.weight) else Modifier
                    RenderNode(child, nodes, darkTheme, hostHandle, onVisibleRangeChange, onRenderVideoTile, childMod)
                }
            }
        }
        NodeKind.STACK -> {
            Box(modifier = mod) {
                for (cid in node.children) {
                    nodes[cid]?.let { RenderNode(it, nodes, darkTheme, hostHandle, onVisibleRangeChange, onRenderVideoTile) }
                }
            }
        }
        NodeKind.SPACER -> Spacer(modifier = mod.defaultMinSize(minWidth = 8.dp, minHeight = 8.dp))
        NodeKind.DIVIDER -> HorizontalDivider(modifier = mod)
        NodeKind.SCROLL_LIST -> {
            LazyColumn(modifier = mod) {
                items(node.children.size, key = { idx -> node.children[idx] }) { idx ->
                    LaunchedEffect(idx) {
                        onVisibleRangeChange(node.id, idx, (idx + 10).coerceAtMost(node.itemCount))
                    }
                    nodes[node.children[idx]]?.let {
                        RenderNode(it, nodes, darkTheme, hostHandle, onVisibleRangeChange, onRenderVideoTile)
                    }
                }
            }
        }
        NodeKind.TEXT, NodeKind.RICH_TEXT -> {
            Text(text = node.text, modifier = mod)
        }
        NodeKind.IMAGE -> {
            // Host-decoded asset:// or media-proxy image surface placeholder
            Box(modifier = mod.size(64.dp).background(Color.LightGray.copy(alpha = 0.25f)))
        }
        NodeKind.ICON -> {
            val iconDisplay = node.iconName.ifEmpty { node.label }
            Text(text = "[$iconDisplay]", modifier = mod)
        }
        NodeKind.BUTTON -> {
            Button(
                onClick = { MezonCappNativeBridge.hostDispatchPress(hostHandle, node.id) },
                enabled = !node.disabled,
                modifier = mod
            ) {
                Text(node.label)
            }
        }
        NodeKind.INPUT -> {
            LaunchedEffect(node.textFieldState.text, node.textFieldState.composition) {
                val txt = node.textFieldState.text.toString()
                val composing = node.textFieldState.composition != null
                node.imeComposing = composing
                if (node.isApplyingHostText) return@LaunchedEffect
                if (txt == node.lastObservedUserText && !composing) return@LaunchedEffect
                node.lastObservedUserText = txt
                if (!composing) {
                    node.inputRevision += 1
                    MezonCappNativeBridge.hostCommitInput(hostHandle, node.id, txt, false)
                } else {
                    MezonCappNativeBridge.hostCommitInput(hostHandle, node.id, txt, true)
                }
            }
            BasicTextField(
                state = node.textFieldState,
                enabled = !node.disabled,
                modifier = mod
                    .border(1.dp, Color.Gray, RoundedCornerShape(8.dp))
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                decorator = { inner ->
                    if (node.textFieldState.text.isEmpty() && node.placeholder.isNotEmpty()) {
                        Text(node.placeholder, color = Color.Gray)
                    }
                    inner()
                }
            )
        }
        NodeKind.SWITCH -> {
            Switch(
                checked = node.checked,
                onCheckedChange = { checked ->
                    MezonCappNativeBridge.hostDispatchSwitch(hostHandle, node.id, checked)
                },
                enabled = !node.disabled,
                modifier = mod
            )
        }
        NodeKind.MODAL, NodeKind.POPOVER -> {
            if (node.open) {
                Dialog(onDismissRequest = { MezonCappNativeBridge.hostDispatchDismiss(hostHandle, node.id) }) {
                    Surface(shape = RoundedCornerShape(12.dp)) {
                        Column(modifier = Modifier.padding(16.dp)) {
                            for (cid in node.children) {
                                nodes[cid]?.let { RenderNode(it, nodes, darkTheme, hostHandle, onVisibleRangeChange, onRenderVideoTile) }
                            }
                        }
                    }
                }
            }
        }
        NodeKind.SURFACE_2D -> {
            Box(modifier = mod.fillMaxWidth().height(200.dp).background(Color.Black.copy(alpha = 0.08f)))
        }
        NodeKind.VIDEO_TILE -> {
            if (onRenderVideoTile != null) {
                onRenderVideoTile(node, mod)
            } else {
                Box(
                    modifier = mod
                        .fillMaxWidth()
                        .height(180.dp)
                        .background(Color.Black.copy(alpha = 0.85f)),
                    contentAlignment = Alignment.Center
                ) {
                    val label = if (node.videoAuthorized && node.trackId != null) {
                        "Remote Video: ${node.trackId}"
                    } else {
                        "Video Unavailable"
                    }
                    Text(text = label, color = Color.White)
                }
            }
        }
    }
}
