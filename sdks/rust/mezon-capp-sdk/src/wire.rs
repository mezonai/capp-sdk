//! Binary Wire v1 codec (`MZUI` commits, `MZMS` control messages, `MZ2D` Surface2D frames).

pub const COMMIT_MAGIC: u32 = 0x4D5A_5549; // "MZUI"
pub const CONTROL_MAGIC: u32 = 0x4D5A_4D53; // "MZMS"
pub const SURFACE2D_MAGIC: u32 = 0x4D5A_3244; // "MZ2D"
pub const PROTOCOL_VERSION: u16 = 1;
pub const FLAG_HAS_STRING_TABLE: u16 = 0x0001;

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Opcode {
    CreateNode = 0x01,
    PatchProps = 0x02,
    SetText = 0x03,
    ReorderChildren = 0x04,
    MoveNode = 0x05,
    DestroySubtree = 0x06,
    BindHandler = 0x07,
    UnbindHandler = 0x08,
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ControlMsgType {
    UiEvent = 0x10,
    HostUpdate = 0x11,
    AckCommit = 0x12,
    SurfaceFrameTick = 0x13,
    CapCall = 0x20,
    CapResult = 0x21,
    CapStreamChunk = 0x22,
    CapCancel = 0x23,
}

#[repr(u16)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NodeKind {
    Root = 0,
    Column = 1,
    Row = 2,
    Stack = 3,
    Spacer = 4,
    Divider = 5,
    ScrollList = 6,
    Text = 7,
    RichText = 8,
    Image = 9,
    Icon = 10,
    Button = 11,
    Input = 12,
    Switch = 13,
    Modal = 14,
    Popover = 15,
    Surface2d = 16,
    VideoTile = 17,
}

#[repr(u16)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PropId {
    Width = 1,
    Height = 2,
    Weight = 3,
    Gap = 4,
    Padding = 5,
    PaddingX = 6,
    PaddingY = 7,
    PaddingStart = 8,
    PaddingEnd = 9,
    PaddingTop = 10,
    PaddingBottom = 11,
    Align = 12,
    Justify = 13,
    Overflow = 14,
    MinWidth = 15,
    MaxWidth = 16,
    MinHeight = 17,
    MaxHeight = 18,
    Surface = 20,
    Tone = 21,
    Border = 22,
    Radius = 23,
    Variant = 24,
    Label = 30,
    Placeholder = 31,
    Disabled = 32,
    Checked = 33,
    MaxLength = 34,
    Src = 35,
    IconName = 36,
    Open = 37,
    ItemCount = 38,
    EstimatedItemSize = 39,
    OverscanCount = 40,
    IncludeComposing = 41,
    TrackId = 42,
    VideoFit = 43,
    Mirror = 44,
    VideoQuality = 45,
    Role = 50,
    AccessibilityLabel = 51,
    AccessibilityHint = 52,
    LiveRegion = 53,
    FocusOrder = 54,
    EnterMotion = 55,
    TransitionMotion = 56,
}

#[repr(u16)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenId {
    SurfaceCanvas = 1,
    SurfaceCard = 2,
    SurfaceElevated = 3,
    SurfaceSubtle = 4,
    TextPrimary = 10,
    TextSecondary = 11,
    TextMuted = 12,
    TextOnAccent = 13,
    TextDanger = 14,
    BorderSubtle = 20,
    BorderStrong = 21,
    BorderFocus = 22,
    AccentPrimary = 30,
    AccentSecondary = 31,
    AccentSoft = 32,
    StatusSuccess = 40,
    StatusWarning = 41,
    StatusDanger = 42,
    StatusInfo = 43,
    SpaceXs = 50,
    SpaceSm = 51,
    SpaceMd = 52,
    SpaceLg = 53,
    SpaceXl = 54,
    RadiusXs = 60,
    RadiusSm = 61,
    RadiusMd = 62,
    RadiusLg = 63,
    RadiusXl = 64,
    TypeTitle = 70,
    TypeSubtitle = 71,
    TypeBody = 72,
    TypeCaption = 73,
    TypeMono = 74,
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TypeTag {
    Unset = 0x00,
    Bool = 0x01,
    I32 = 0x02,
    F32 = 0x03,
    StringRef = 0x04,
    TokenId = 0x05,
    SizeSpec = 0x06,
    TlvStruct = 0x07,
    InlineUtf8 = 0x08,
    U32 = 0x09,
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SizeMode {
    Hug = 0,
    Fill = 1,
    Dp = 2,
}

#[repr(i32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VideoFit {
    Cover = 0,
    Contain = 1,
}

#[repr(i32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VideoQuality {
    Auto = 0,
    Low = 1,
    Medium = 2,
    High = 3,
}

#[repr(u16)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventKind {
    Press = 1,
    Change = 2,
    Submit = 3,
    VisibleRangeChange = 4,
    Focus = 5,
    Blur = 6,
    Key = 7,
    Dismiss = 8,
}

#[repr(u16)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventFieldId {
    Value = 1,
    Revision = 2,
    Checked = 3,
    StartIndex = 4,
    EndIndex = 5,
    AnchorKey = 6,
    Key = 7,
}

#[repr(u16)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CapId {
    Kv = 1,
    Auth = 2,
    Net = 3,
    Chat = 4,
    Media = 5,
    Payments = 6,
    Log = 7,
    Compute = 8,
    Permissions = 9,
    Wallet = 10,
}

#[repr(u16)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CapStatus {
    Ok = 0,
    PermissionDenied = 1,
    GestureRequired = 2,
    QuotaExceeded = 3,
    RateLimited = 4,
    SsrfBlocked = 5,
    InvalidArgs = 6,
    HostError = 7,
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ViewportClass {
    Compact = 0,
    Regular = 1,
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Surface2dOp {
    Clear = 1,
    Save = 2,
    Restore = 3,
    Transform = 4,
    ClipRect = 5,
    FillRect = 6,
    StrokePath = 7,
    DrawText = 8,
    BlitAsset = 9,
}

#[derive(Clone, Debug)]
pub enum PropVal {
    Unset,
    Bool(bool),
    I32(i32),
    U32(u32),
    F32(f32),
    Str(String),
    Token(TokenId),
    SizeHug,
    SizeFill,
    SizeDp(f32),
}

pub struct PropList {
    pub items: Vec<(PropId, PropVal)>,
}

impl PropList {
    pub fn new() -> Self {
        Self { items: Vec::new() }
    }

    pub fn push(mut self, id: PropId, val: PropVal) -> Self {
        self.items.push((id, val));
        self
    }

    pub fn bool(self, id: PropId, v: bool) -> Self {
        self.push(id, PropVal::Bool(v))
    }

    pub fn i32(self, id: PropId, v: i32) -> Self {
        self.push(id, PropVal::I32(v))
    }

    pub fn f32(self, id: PropId, v: f32) -> Self {
        self.push(id, PropVal::F32(v))
    }

    pub fn str(self, id: PropId, v: impl Into<String>) -> Self {
        self.push(id, PropVal::Str(v.into()))
    }

    pub fn token(self, id: PropId, v: TokenId) -> Self {
        self.push(id, PropVal::Token(v))
    }

    pub fn width_fill(self) -> Self {
        self.push(PropId::Width, PropVal::SizeFill)
    }

    pub fn height_fill(self) -> Self {
        self.push(PropId::Height, PropVal::SizeFill)
    }

    pub fn width_dp(self, dp: f32) -> Self {
        self.push(PropId::Width, PropVal::SizeDp(dp))
    }

    pub fn height_dp(self, dp: f32) -> Self {
        self.push(PropId::Height, PropVal::SizeDp(dp))
    }

    pub fn gap(self, token: TokenId) -> Self {
        self.token(PropId::Gap, token)
    }

    pub fn padding(self, token: TokenId) -> Self {
        self.token(PropId::Padding, token)
    }

    pub fn radius(self, token: TokenId) -> Self {
        self.token(PropId::Radius, token)
    }

    pub fn surface(self, token: TokenId) -> Self {
        self.token(PropId::Surface, token)
    }

    pub fn tone(self, token: TokenId) -> Self {
        self.token(PropId::Tone, token)
    }

    pub fn variant(self, v: impl Into<String>) -> Self {
        self.str(PropId::Variant, v)
    }

    pub fn label(self, v: impl Into<String>) -> Self {
        self.str(PropId::Label, v)
    }

    pub fn placeholder(self, v: impl Into<String>) -> Self {
        self.str(PropId::Placeholder, v)
    }

    pub fn disabled(self, v: bool) -> Self {
        self.bool(PropId::Disabled, v)
    }

    pub fn checked(self, v: bool) -> Self {
        self.bool(PropId::Checked, v)
    }

    pub fn open(self, v: bool) -> Self {
        self.bool(PropId::Open, v)
    }
}

impl Default for PropList {
    fn default() -> Self {
        Self::new()
    }
}

struct ByteWriter {
    buf: Vec<u8>,
}

impl ByteWriter {
    fn with_capacity(cap: usize) -> Self {
        Self {
            buf: Vec::with_capacity(cap),
        }
    }
    fn u8(&mut self, v: u8) {
        self.buf.push(v);
    }
    fn u16(&mut self, v: u16) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }
    fn u32(&mut self, v: u32) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }
    fn i32(&mut self, v: i32) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }
    fn f32(&mut self, v: f32) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }
    fn u64(&mut self, v: u64) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }
    fn bytes(&mut self, b: &[u8]) {
        self.buf.extend_from_slice(b);
    }
    fn patch_u16(&mut self, off: usize, v: u16) {
        self.buf[off..off + 2].copy_from_slice(&v.to_le_bytes());
    }
    fn patch_u32(&mut self, off: usize, v: u32) {
        self.buf[off..off + 4].copy_from_slice(&v.to_le_bytes());
    }
    fn len(&self) -> usize {
        self.buf.len()
    }
}

pub struct CommitBuilder {
    commit_seq: u32,
    ack_event_seq: u32,
    op_count: u32,
    w: ByteWriter,
    strings: Vec<String>,
}

impl CommitBuilder {
    pub fn new(commit_seq: u32, ack_event_seq: u32) -> Self {
        let mut w = ByteWriter::with_capacity(256);
        w.u32(COMMIT_MAGIC);
        w.u16(PROTOCOL_VERSION);
        w.u16(0); // flags placeholder at 6
        w.u32(commit_seq);
        w.u32(ack_event_seq);
        w.u32(0); // string_table_offset placeholder at 16
        w.u32(0); // op_count placeholder at 20
        Self {
            commit_seq,
            ack_event_seq,
            op_count: 0,
            w,
            strings: Vec::new(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.op_count == 0
    }

    fn intern(&mut self, s: &str) -> u32 {
        if let Some(pos) = self.strings.iter().position(|e| e == s) {
            return pos as u32;
        }
        let idx = self.strings.len() as u32;
        self.strings.push(s.to_owned());
        idx
    }

    fn begin_op(&mut self, op: Opcode) -> usize {
        self.w.u8(op as u8);
        let len_off = self.w.len();
        self.w.u16(0);
        len_off
    }

    fn end_op(&mut self, len_off: usize) {
        let payload_len = (self.w.len() - (len_off + 2)) as u16;
        self.w.patch_u16(len_off, payload_len);
        self.op_count += 1;
    }

    pub fn create_node(&mut self, node_id: u32, kind: NodeKind, parent_id: u32, index: u32) -> &mut Self {
        let off = self.begin_op(Opcode::CreateNode);
        self.w.u32(node_id);
        self.w.u16(kind as u16);
        self.w.u32(parent_id);
        self.w.u32(index);
        self.end_op(off);
        self
    }

    pub fn patch_props(&mut self, node_id: u32, props: PropList) -> &mut Self {
        if props.items.is_empty() {
            return self;
        }
        let off = self.begin_op(Opcode::PatchProps);
        self.w.u32(node_id);
        self.w.u16(props.items.len() as u16);
        for (pid, val) in props.items {
            self.w.u16(pid as u16);
            match val {
                PropVal::Unset => {
                    self.w.u8(TypeTag::Unset as u8);
                    self.w.u16(0);
                }
                PropVal::Bool(b) => {
                    self.w.u8(TypeTag::Bool as u8);
                    self.w.u16(1);
                    self.w.u8(if b { 1 } else { 0 });
                }
                PropVal::I32(i) => {
                    self.w.u8(TypeTag::I32 as u8);
                    self.w.u16(4);
                    self.w.i32(i);
                }
                PropVal::U32(u) => {
                    self.w.u8(TypeTag::U32 as u8);
                    self.w.u16(4);
                    self.w.u32(u);
                }
                PropVal::F32(f) => {
                    self.w.u8(TypeTag::F32 as u8);
                    self.w.u16(4);
                    self.w.f32(f);
                }
                PropVal::Str(s) => {
                    let sref = self.intern(&s);
                    self.w.u8(TypeTag::StringRef as u8);
                    self.w.u16(4);
                    self.w.u32(sref);
                }
                PropVal::Token(t) => {
                    self.w.u8(TypeTag::TokenId as u8);
                    self.w.u16(2);
                    self.w.u16(t as u16);
                }
                PropVal::SizeHug => {
                    self.w.u8(TypeTag::SizeSpec as u8);
                    self.w.u16(1);
                    self.w.u8(SizeMode::Hug as u8);
                }
                PropVal::SizeFill => {
                    self.w.u8(TypeTag::SizeSpec as u8);
                    self.w.u16(1);
                    self.w.u8(SizeMode::Fill as u8);
                }
                PropVal::SizeDp(dp) => {
                    self.w.u8(TypeTag::SizeSpec as u8);
                    self.w.u16(5);
                    self.w.u8(SizeMode::Dp as u8);
                    self.w.f32(dp);
                }
            }
        }
        self.end_op(off);
        self
    }

    pub fn set_text(&mut self, node_id: u32, text: &str, expected_revision: u32) -> &mut Self {
        let sref = self.intern(text);
        let off = self.begin_op(Opcode::SetText);
        self.w.u32(node_id);
        self.w.u32(sref);
        self.w.u32(expected_revision);
        self.end_op(off);
        self
    }

    pub fn reorder_children(&mut self, parent_id: u32, child_ids: &[u32]) -> &mut Self {
        let off = self.begin_op(Opcode::ReorderChildren);
        self.w.u32(parent_id);
        self.w.u32(child_ids.len() as u32);
        for &cid in child_ids {
            self.w.u32(cid);
        }
        self.end_op(off);
        self
    }

    pub fn move_node(&mut self, node_id: u32, new_parent_id: u32, new_index: u32) -> &mut Self {
        let off = self.begin_op(Opcode::MoveNode);
        self.w.u32(node_id);
        self.w.u32(new_parent_id);
        self.w.u32(new_index);
        self.end_op(off);
        self
    }

    pub fn destroy_subtree(&mut self, node_id: u32) -> &mut Self {
        let off = self.begin_op(Opcode::DestroySubtree);
        self.w.u32(node_id);
        self.end_op(off);
        self
    }

    pub fn bind_handler(&mut self, node_id: u32, event_kind: EventKind, handler_id: u32) -> &mut Self {
        let off = self.begin_op(Opcode::BindHandler);
        self.w.u32(node_id);
        self.w.u16(event_kind as u16);
        self.w.u32(handler_id);
        self.end_op(off);
        self
    }

    pub fn unbind_handler(&mut self, node_id: u32, event_kind: EventKind) -> &mut Self {
        let off = self.begin_op(Opcode::UnbindHandler);
        self.w.u32(node_id);
        self.w.u16(event_kind as u16);
        self.end_op(off);
        self
    }

    pub fn finish(mut self) -> Vec<u8> {
        let str_off = self.w.len() as u32;
        if !self.strings.is_empty() {
            self.w.patch_u16(6, FLAG_HAS_STRING_TABLE);
            self.w.patch_u32(16, str_off);
            self.w.u32(self.strings.len() as u32);
            for s in &self.strings {
                let b = s.as_bytes();
                self.w.u32(b.len() as u32);
                self.w.bytes(b);
            }
        } else {
            self.w.patch_u32(16, str_off);
        }
        self.w.patch_u32(12, self.ack_event_seq);
        self.w.patch_u32(8, self.commit_seq);
        self.w.patch_u32(20, self.op_count);
        self.w.buf
    }

    pub fn send(self) -> bool {
        if self.op_count == 0 {
            return true;
        }
        let bytes = self.finish();
        crate::abi::send_commit(&bytes)
    }
}

pub fn encode_cap_call(
    req_id: u32,
    cap_id: CapId,
    method_id: u16,
    user_gesture_token: u64,
    payload_json: &str,
) -> Vec<u8> {
    let pb = payload_json.as_bytes();
    let mut w = ByteWriter::with_capacity(25 + pb.len());
    w.u32(CONTROL_MAGIC);
    w.u8(ControlMsgType::CapCall as u8);
    w.u32(req_id);
    w.u16(cap_id as u16);
    w.u16(method_id);
    w.u64(user_gesture_token);
    w.u32(pb.len() as u32);
    w.bytes(pb);
    w.buf
}

pub fn encode_cap_cancel(req_id: u32) -> Vec<u8> {
    let mut w = ByteWriter::with_capacity(9);
    w.u32(CONTROL_MAGIC);
    w.u8(ControlMsgType::CapCancel as u8);
    w.u32(req_id);
    w.buf
}

#[derive(Clone, Debug)]
pub struct UiEvent {
    pub handler_id: u32,
    pub node_id: u32,
    pub event_kind: u16,
    pub event_seq: u32,
    pub gesture_token: u64,
    pub value: Option<String>,
    pub revision: Option<u32>,
    pub checked: Option<bool>,
    pub start_index: Option<i32>,
    pub end_index: Option<i32>,
    pub anchor_key: Option<String>,
    pub key: Option<String>,
}

#[derive(Clone, Debug)]
pub struct HostUpdate {
    pub viewport_class: u8,
    pub width_dp: f32,
    pub height_dp: f32,
    pub safe_top: f32,
    pub safe_right: f32,
    pub safe_bottom: f32,
    pub safe_left: f32,
    pub theme_token_set: u8,
    pub dir: u8,
    pub visibility_state: u8,
    pub locale: String,
}

impl HostUpdate {
    pub fn is_compact(&self) -> bool {
        self.viewport_class == ViewportClass::Compact as u8
    }
    pub fn is_rtl(&self) -> bool {
        self.dir == 1
    }
}

#[derive(Clone, Debug)]
pub enum HostMessage {
    UiEvent(UiEvent),
    HostUpdate(HostUpdate),
    AckCommit {
        commit_seq: u32,
        granted_credits: u8,
        apply_duration_us: u32,
    },
    SurfaceFrameTick {
        node_id: u32,
        frame_seq: u32,
        timestamp_ms: f64,
        width_dp: f32,
        height_dp: f32,
    },
    CapResult {
        req_id: u32,
        status: u16,
        payload: String,
    },
    CapStreamChunk {
        req_id: u32,
        seq: u32,
        is_final: bool,
        payload: String,
    },
    CapCancel {
        req_id: u32,
    },
}

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn slice(&mut self, n: usize) -> Option<&'a [u8]> {
        if self.pos + n > self.bytes.len() {
            return None;
        }
        let s = &self.bytes[self.pos..self.pos + n];
        self.pos += n;
        Some(s)
    }
    fn u8(&mut self) -> Option<u8> {
        Some(self.slice(1)?[0])
    }
    fn u16(&mut self) -> Option<u16> {
        let s = self.slice(2)?;
        Some(u16::from_le_bytes([s[0], s[1]]))
    }
    fn u32(&mut self) -> Option<u32> {
        let s = self.slice(4)?;
        Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    }
    fn i32(&mut self) -> Option<i32> {
        Some(self.u32()? as i32)
    }
    fn f32(&mut self) -> Option<f32> {
        Some(f32::from_bits(self.u32()?))
    }
    fn f64(&mut self) -> Option<f64> {
        Some(f64::from_bits(self.u64()?))
    }
    fn u64(&mut self) -> Option<u64> {
        let s = self.slice(8)?;
        Some(u64::from_le_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]))
    }
    fn utf8(&mut self, n: usize) -> Option<String> {
        let s = self.slice(n)?;
        std::str::from_utf8(s).ok().map(str::to_owned)
    }
}

pub fn decode_host_message(bytes: &[u8]) -> Option<HostMessage> {
    let mut r = Reader { bytes, pos: 0 };
    if r.u32()? != CONTROL_MAGIC {
        return None;
    }
    let msg_type = r.u8()?;
    match msg_type {
        x if x == ControlMsgType::UiEvent as u8 => {
            let handler_id = r.u32()?;
            let node_id = r.u32()?;
            let event_kind = r.u16()?;
            let event_seq = r.u32()?;
            let gesture_token = r.u64()?;
            let field_count = r.u16()?;
            let mut ev = UiEvent {
                handler_id,
                node_id,
                event_kind,
                event_seq,
                gesture_token,
                value: None,
                revision: None,
                checked: None,
                start_index: None,
                end_index: None,
                anchor_key: None,
                key: None,
            };
            for _ in 0..field_count {
                let fid = r.u16()?;
                let tag = r.u8()?;
                let blen = r.u16()? as usize;
                let raw = r.slice(blen)?;
                let mut fr = Reader { bytes: raw, pos: 0 };
                match (fid, tag) {
                    (f, t) if f == EventFieldId::Value as u16 && t == TypeTag::InlineUtf8 as u8 => {
                        ev.value = fr.utf8(blen);
                    }
                    (f, t) if f == EventFieldId::Revision as u16 && t == TypeTag::U32 as u8 => {
                        ev.revision = fr.u32();
                    }
                    (f, t) if f == EventFieldId::Checked as u16 && t == TypeTag::Bool as u8 => {
                        ev.checked = fr.u8().map(|b| b != 0);
                    }
                    (f, t) if f == EventFieldId::StartIndex as u16 && t == TypeTag::I32 as u8 => {
                        ev.start_index = fr.i32();
                    }
                    (f, t) if f == EventFieldId::EndIndex as u16 && t == TypeTag::I32 as u8 => {
                        ev.end_index = fr.i32();
                    }
                    (f, t) if f == EventFieldId::AnchorKey as u16 && t == TypeTag::InlineUtf8 as u8 => {
                        ev.anchor_key = fr.utf8(blen);
                    }
                    (f, t) if f == EventFieldId::Key as u16 && t == TypeTag::InlineUtf8 as u8 => {
                        ev.key = fr.utf8(blen);
                    }
                    _ => {}
                }
            }
            Some(HostMessage::UiEvent(ev))
        }
        x if x == ControlMsgType::HostUpdate as u8 => {
            let viewport_class = r.u8()?;
            let width_dp = r.f32()?;
            let height_dp = r.f32()?;
            let safe_top = r.f32()?;
            let safe_right = r.f32()?;
            let safe_bottom = r.f32()?;
            let safe_left = r.f32()?;
            let theme_token_set = r.u8()?;
            let dir = r.u8()?;
            let visibility_state = r.u8()?;
            let loc_len = r.u16()? as usize;
            let locale = r.utf8(loc_len)?;
            Some(HostMessage::HostUpdate(HostUpdate {
                viewport_class,
                width_dp,
                height_dp,
                safe_top,
                safe_right,
                safe_bottom,
                safe_left,
                theme_token_set,
                dir,
                visibility_state,
                locale,
            }))
        }
        x if x == ControlMsgType::AckCommit as u8 => {
            let commit_seq = r.u32()?;
            let granted_credits = r.u8()?;
            let apply_duration_us = r.u32()?;
            Some(HostMessage::AckCommit {
                commit_seq,
                granted_credits,
                apply_duration_us,
            })
        }
        x if x == ControlMsgType::SurfaceFrameTick as u8 => {
            let node_id = r.u32()?;
            let frame_seq = r.u32()?;
            let timestamp_ms = r.f64()?;
            let width_dp = r.f32()?;
            let height_dp = r.f32()?;
            Some(HostMessage::SurfaceFrameTick {
                node_id,
                frame_seq,
                timestamp_ms,
                width_dp,
                height_dp,
            })
        }
        x if x == ControlMsgType::CapResult as u8 => {
            let req_id = r.u32()?;
            let status = r.u16()?;
            let plen = r.u32()? as usize;
            let payload = r.utf8(plen)?;
            Some(HostMessage::CapResult {
                req_id,
                status,
                payload,
            })
        }
        x if x == ControlMsgType::CapStreamChunk as u8 => {
            let req_id = r.u32()?;
            let seq = r.u32()?;
            let is_final = r.u8()? != 0;
            let plen = r.u32()? as usize;
            let payload = r.utf8(plen)?;
            Some(HostMessage::CapStreamChunk {
                req_id,
                seq,
                is_final,
                payload,
            })
        }
        x if x == ControlMsgType::CapCancel as u8 => {
            let req_id = r.u32()?;
            Some(HostMessage::CapCancel { req_id })
        }
        _ => None,
    }
}

pub struct Surface2dBuilder {
    w: ByteWriter,
    cmd_count: u32,
    strings: Vec<String>,
}

impl Surface2dBuilder {
    pub fn new(node_id: u32, frame_seq: u32) -> Self {
        let mut w = ByteWriter::with_capacity(128);
        w.u32(SURFACE2D_MAGIC);
        w.u16(PROTOCOL_VERSION);
        w.u16(0); // flags at 6
        w.u32(node_id);
        w.u32(frame_seq);
        w.u32(0); // cmd_count at 16
        w.u32(0); // str_offset at 20
        Self {
            w,
            cmd_count: 0,
            strings: Vec::new(),
        }
    }

    fn intern(&mut self, s: &str) -> u32 {
        if let Some(i) = self.strings.iter().position(|e| e == s) {
            return i as u32;
        }
        let idx = self.strings.len() as u32;
        self.strings.push(s.to_owned());
        idx
    }

    pub fn clear(&mut self, color_rgba: u32) -> &mut Self {
        self.w.u8(Surface2dOp::Clear as u8);
        self.w.u32(color_rgba);
        self.cmd_count += 1;
        self
    }

    pub fn fill_rect(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radius: f32,
        color_rgba: u32,
    ) -> &mut Self {
        self.w.u8(Surface2dOp::FillRect as u8);
        self.w.f32(x);
        self.w.f32(y);
        self.w.f32(w);
        self.w.f32(h);
        self.w.f32(radius);
        self.w.u32(color_rgba);
        self.cmd_count += 1;
        self
    }

    pub fn draw_text(
        &mut self,
        x: f32,
        y: f32,
        size_dp: f32,
        color_rgba: u32,
        text: &str,
    ) -> &mut Self {
        let sref = self.intern(text);
        self.w.u8(Surface2dOp::DrawText as u8);
        self.w.f32(x);
        self.w.f32(y);
        self.w.f32(size_dp);
        self.w.u32(color_rgba);
        self.w.u32(sref);
        self.cmd_count += 1;
        self
    }

    pub fn finish(mut self) -> Vec<u8> {
        let str_off = self.w.len() as u32;
        if !self.strings.is_empty() {
            self.w.patch_u16(6, FLAG_HAS_STRING_TABLE);
            self.w.u32(self.strings.len() as u32);
            for s in &self.strings {
                let b = s.as_bytes();
                self.w.u32(b.len() as u32);
                self.w.bytes(b);
            }
        }
        self.w.patch_u32(16, self.cmd_count);
        self.w.patch_u32(20, str_off);
        self.w.buf
    }

    pub fn send(self) -> bool {
        let bytes = self.finish();
        crate::abi::send_surface_frame(&bytes)
    }
}
