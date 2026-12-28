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

/**
 * JNI bridge targeting `crates/mezon-capp-ffi` (`libmezon_capp_ffi.so`).
 */
object MezonCappNativeBridge {
    init {
        System.loadLibrary("mezon_capp_ffi")
    }

    external fun hostCreate(): Long
    external fun hostDestroy(handle: Long)
    external fun hostLoadBundle(
        handle: Long,
        mzaBytes: ByteArray,
        instanceId: String,
        userId: String,
        displayName: String,
        channelId: String,
        viewportWidth: Float,
        viewportHeight: Float,
        requireSignatures: Boolean,
        trustedKeysJson: String
    ): Int
    external fun hostDispatchPress(handle: Long, nodeId: Int): Int
    external fun hostDispatchSwitch(handle: Long, nodeId: Int, checked: Boolean): Int
    external fun hostDispatchSubmit(handle: Long, nodeId: Int): Int
    external fun hostDispatchVisibleRange(handle: Long, nodeId: Int, startIndex: Int, endIndex: Int): Int
    external fun hostDispatchDismiss(handle: Long, nodeId: Int): Int
    external fun hostCommitInput(handle: Long, nodeId: Int, text: String, imeComposing: Boolean): Int
    external fun hostUpdateEnv(
        handle: Long,
        viewportWidth: Float,
        viewportHeight: Float,
        isRtl: Boolean,
        themeTokenSet: Int,
        locale: String
    ): Int
    external fun hostTreeSnapshotJson(handle: Long): String
    external fun hostTakePostedCardsJson(handle: Long): String
    external fun hostReadAsset(handle: Long, assetPath: String): ByteArray?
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
}

@Stable
class HostNodeState(
    val id: Int,
    val kind: Int
) {
    var text by mutableStateOf("")
    var label by mutableStateOf("")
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
    val children = mutableStateListOf<Int>()

    // Host-owned Compose 1.7+ TextFieldState keeps IME composition intact across async worker commits.
    val textFieldState = TextFieldState()
    var inputRevision by mutableIntStateOf(0)
    var imeComposing by mutableStateOf(false)

    fun applyHostOwnedText(nextText: String, expectedRevision: Int) {
        if (imeComposing || inputRevision != expectedRevision) return
        if (textFieldState.text.toString() != nextText) {
            textFieldState.setTextAndPlaceCursorAtEnd(nextText)
        }
    }
}

@Composable
fun MezonCappHostView(
    hostHandle: Long,
    nodes: Map<Int, HostNodeState>,
    darkTheme: Boolean,
    onVisibleRangeChange: (nodeId: Int, startIndex: Int, endIndex: Int) -> Unit
) {
    val root = nodes[0] ?: return
    RenderNode(
        node = root,
        nodes = nodes,
        darkTheme = darkTheme,
        hostHandle = hostHandle,
        onVisibleRangeChange = onVisibleRangeChange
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
    hostHandle: Long,
    onVisibleRangeChange: (nodeId: Int, startIndex: Int, endIndex: Int) -> Unit,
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
                    RenderNode(child, nodes, darkTheme, hostHandle, onVisibleRangeChange, childMod)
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
                    RenderNode(child, nodes, darkTheme, hostHandle, onVisibleRangeChange, childMod)
                }
            }
        }
        NodeKind.STACK -> {
            Box(modifier = mod) {
                for (cid in node.children) {
                    nodes[cid]?.let { RenderNode(it, nodes, darkTheme, hostHandle, onVisibleRangeChange) }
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
                        RenderNode(it, nodes, darkTheme, hostHandle, onVisibleRangeChange)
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
            Text(text = "[${node.label}]", modifier = mod)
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
            LaunchedEffect(node.textFieldState.text) {
                val txt = node.textFieldState.text.toString()
                if (!node.imeComposing) {
                    node.inputRevision += 1
                    MezonCappNativeBridge.hostCommitInput(hostHandle, node.id, txt, false)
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
                Dialog(onDismissRequest = {}) {
                    Surface(shape = RoundedCornerShape(12.dp)) {
                        Column(modifier = Modifier.padding(16.dp)) {
                            for (cid in node.children) {
                                nodes[cid]?.let { RenderNode(it, nodes, darkTheme, hostHandle, onVisibleRangeChange) }
                            }
                        }
                    }
                }
            }
        }
    }
}
