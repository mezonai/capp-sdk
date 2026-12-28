use std::collections::HashMap;
use thiserror::Error;

use crate::constants::*;

#[derive(Debug, Error)]
pub enum WireError {
    #[error("{0}")]
    Decode(String),
}

#[derive(Debug, Clone, PartialEq)]
pub enum TlvValue {
    Unset,
    Bool(bool),
    I32(i32),
    U32(u32),
    F32(f32),
    StringRef { index: u32, text: String },
    TokenId(u16),
    SizeSpec { mode: u8, dp: Option<f32> },
    InlineUtf8(String),
    TlvStruct(Vec<DecodedTlv>),
    Unknown { type_tag: u8, raw_bytes: Vec<u8> },
}

#[derive(Debug, Clone, PartialEq)]
pub struct DecodedTlv {
    pub prop_id: u16,
    pub type_tag: u8,
    pub raw_bytes: Vec<u8>,
    pub value: TlvValue,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PatchOp {
    CreateNode {
        node_id: u32,
        kind: u16,
        parent_id: u32,
        index: u32,
    },
    PatchProps {
        node_id: u32,
        props: Vec<DecodedTlv>,
    },
    SetText {
        node_id: u32,
        run_table_ref: u32,
        text: String,
        expected_revision: u32,
    },
    ReorderChildren {
        parent_id: u32,
        child_ids: Vec<u32>,
    },
    MoveNode {
        node_id: u32,
        new_parent_id: u32,
        new_index: u32,
    },
    DestroySubtree {
        node_id: u32,
    },
    BindHandler {
        node_id: u32,
        event_kind: u16,
        handler_id: u32,
    },
    UnbindHandler {
        node_id: u32,
        event_kind: u16,
    },
}

#[derive(Debug, Clone)]
pub struct CommitPacket {
    pub protocol_version: u16,
    pub flags: u16,
    pub commit_seq: u32,
    pub ack_event_seq: u32,
    pub ops: Vec<PatchOp>,
    pub strings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ControlMessage {
    UiEvent {
        handler_id: u32,
        node_id: u32,
        event_kind: u16,
        event_seq: u32,
        user_gesture_token: u64,
        fields: Vec<DecodedTlv>,
    },
    HostUpdate {
        viewport_class: u8,
        width_dp: f32,
        height_dp: f32,
        safe_top: f32,
        safe_right: f32,
        safe_bottom: f32,
        safe_left: f32,
        theme_token_set: u8,
        dir: u8,
        visibility_state: u8,
        locale: String,
    },
    AckCommit {
        commit_seq: u32,
        granted_credits: u8,
        apply_duration_us: u32,
    },
    CapCall {
        req_id: u32,
        cap_id: u16,
        method_id: u16,
        user_gesture_token: u64,
        payload: String,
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
    SurfaceFrameTick {
        node_id: u32,
        frame_seq: u32,
        timestamp_ms: f64,
        width_dp: f32,
        height_dp: f32,
    },
}

struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.buf.len().saturating_sub(self.pos)
    }

    fn read_slice(&mut self, n: usize) -> Result<&'a [u8], WireError> {
        if self.pos.checked_add(n).map_or(true, |end| end > self.buf.len()) {
            return Err(WireError::Decode(format!(
                "Unexpected EOF reading {n} bytes at {}",
                self.pos
            )));
        }
        let s = &self.buf[self.pos..self.pos + n];
        self.pos += n;
        Ok(s)
    }

    fn read_u8(&mut self) -> Result<u8, WireError> {
        Ok(self.read_slice(1)?[0])
    }

    fn read_u16(&mut self) -> Result<u16, WireError> {
        let s = self.read_slice(2)?;
        Ok(u16::from_le_bytes([s[0], s[1]]))
    }

    fn read_u32(&mut self) -> Result<u32, WireError> {
        let s = self.read_slice(4)?;
        Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    }

    fn read_i32(&mut self) -> Result<i32, WireError> {
        let s = self.read_slice(4)?;
        Ok(i32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    }

    fn read_f32(&mut self) -> Result<f32, WireError> {
        let s = self.read_slice(4)?;
        Ok(f32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    }

    fn read_f64(&mut self) -> Result<f64, WireError> {
        let s = self.read_slice(8)?;
        Ok(f64::from_le_bytes([
            s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7],
        ]))
    }

    fn read_u64(&mut self) -> Result<u64, WireError> {
        let s = self.read_slice(8)?;
        Ok(u64::from_le_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]))
    }

    fn read_utf8(&mut self, n: usize) -> Result<String, WireError> {
        let s = self.read_slice(n)?;
        std::str::from_utf8(s)
            .map(|v| v.to_owned())
            .map_err(|_| WireError::Decode("Invalid UTF-8 string".into()))
    }
}

fn decode_tlv_list(
    r: &mut Reader<'_>,
    count: u16,
    strings: &[String],
) -> Result<Vec<DecodedTlv>, WireError> {
    let mut out = Vec::with_capacity(count as usize);
    for _ in 0..count {
        let prop_id = r.read_u16()?;
        let type_tag = r.read_u8()?;
        let byte_len = r.read_u16()? as usize;
        let raw_slice = r.read_slice(byte_len)?;
        let mut sub = Reader::new(raw_slice);

        let value = match type_tag {
            type_tag::UNSET => {
                if byte_len != 0 {
                    return Err(WireError::Decode("UNSET TLV must have byte_len 0".into()));
                }
                TlvValue::Unset
            }
            type_tag::BOOL => {
                if byte_len != 1 {
                    return Err(WireError::Decode("BOOL TLV must be 1 byte".into()));
                }
                TlvValue::Bool(sub.read_u8()? != 0)
            }
            type_tag::I32 => {
                if byte_len != 4 {
                    return Err(WireError::Decode("I32 TLV must be 4 bytes".into()));
                }
                TlvValue::I32(sub.read_i32()?)
            }
            type_tag::U32 => {
                if byte_len != 4 {
                    return Err(WireError::Decode("U32 TLV must be 4 bytes".into()));
                }
                TlvValue::U32(sub.read_u32()?)
            }
            type_tag::F32 => {
                if byte_len != 4 {
                    return Err(WireError::Decode("F32 TLV must be 4 bytes".into()));
                }
                TlvValue::F32(sub.read_f32()?)
            }
            type_tag::STRING_REF => {
                if byte_len != 4 {
                    return Err(WireError::Decode("STRING_REF TLV must be 4 bytes".into()));
                }
                let idx = sub.read_u32()?;
                let text = strings
                    .get(idx as usize)
                    .ok_or_else(|| WireError::Decode(format!("String ref {idx} out of bounds")))?
                    .clone();
                TlvValue::StringRef { index: idx, text }
            }
            type_tag::TOKEN_ID => {
                if byte_len != 2 {
                    return Err(WireError::Decode("TOKEN_ID TLV must be 2 bytes".into()));
                }
                TlvValue::TokenId(sub.read_u16()?)
            }
            type_tag::SIZE_SPEC => {
                if byte_len < 1 {
                    return Err(WireError::Decode("SIZE_SPEC truncated".into()));
                }
                let mode = sub.read_u8()?;
                match mode {
                    size_mode::HUG | size_mode::FILL => {
                        if byte_len != 1 {
                            return Err(WireError::Decode("SIZE_SPEC hug/fill must be 1B".into()));
                        }
                        TlvValue::SizeSpec { mode, dp: None }
                    }
                    size_mode::DP => {
                        if byte_len != 5 {
                            return Err(WireError::Decode("SIZE_SPEC dp must be 5B".into()));
                        }
                        TlvValue::SizeSpec {
                            mode,
                            dp: Some(sub.read_f32()?),
                        }
                    }
                    _ => {
                        return Err(WireError::Decode(format!("Invalid SIZE_SPEC mode {mode}")));
                    }
                }
            }
            type_tag::INLINE_UTF8 => TlvValue::InlineUtf8(sub.read_utf8(byte_len)?),
            type_tag::TLV_STRUCT => {
                let nested_count = sub.read_u16()?;
                let fields = decode_tlv_list(&mut sub, nested_count, strings)?;
                if sub.remaining() != 0 {
                    return Err(WireError::Decode("Trailing bytes in TLV_STRUCT".into()));
                }
                TlvValue::TlvStruct(fields)
            }
            _ => TlvValue::Unknown {
                type_tag,
                raw_bytes: raw_slice.to_vec(),
            },
        };

        out.push(DecodedTlv {
            prop_id,
            type_tag,
            raw_bytes: raw_slice.to_vec(),
            value,
        });
    }
    Ok(out)
}

pub fn decode_commit(bytes: &[u8], limits: &WireLimits) -> Result<CommitPacket, WireError> {
    if bytes.len() > limits.max_patch_bytes_per_commit {
        return Err(WireError::Decode(format!(
            "Commit size {} exceeds limit {}",
            bytes.len(),
            limits.max_patch_bytes_per_commit
        )));
    }
    if bytes.len() < COMMIT_HEADER_SIZE {
        return Err(WireError::Decode("Commit shorter than 24-byte header".into()));
    }

    let mut r = Reader::new(bytes);
    let magic = r.read_u32()?;
    if magic != COMMIT_MAGIC {
        return Err(WireError::Decode(format!("Invalid commit magic: 0x{magic:08x}")));
    }
    let protocol_version = r.read_u16()?;
    if protocol_version != PROTOCOL_VERSION {
        return Err(WireError::Decode(format!(
            "Unsupported protocol version: {protocol_version}"
        )));
    }
    let flags = r.read_u16()?;
    let commit_seq = r.read_u32()?;
    let ack_event_seq = r.read_u32()?;
    let string_table_offset = r.read_u32()? as usize;
    let op_count = r.read_u32()? as usize;

    if string_table_offset < COMMIT_HEADER_SIZE || string_table_offset > bytes.len() {
        return Err(WireError::Decode(format!(
            "Invalid string_table_offset: {string_table_offset}"
        )));
    }

    let mut strings = Vec::new();
    if (flags & FLAG_HAS_STRING_TABLE) != 0 {
        let str_table_bytes = bytes.len() - string_table_offset;
        if str_table_bytes > limits.max_string_table_bytes {
            return Err(WireError::Decode(format!(
                "String table size {str_table_bytes} exceeds limit"
            )));
        }
        let mut sr = Reader::new(&bytes[string_table_offset..]);
        let entry_count = sr.read_u32()? as usize;
        for _ in 0..entry_count {
            let slen = sr.read_u32()? as usize;
            if slen > limits.max_string_bytes {
                return Err(WireError::Decode(format!("String entry {slen} exceeds limit")));
            }
            strings.push(sr.read_utf8(slen)?);
        }
        if sr.remaining() != 0 {
            return Err(WireError::Decode("Trailing bytes in string table".into()));
        }
    } else if string_table_offset != bytes.len() {
        return Err(WireError::Decode(
            "Expected string_table_offset == bytes.len() when flag unset".into(),
        ));
    }

    let mut op_reader_outer = Reader::new(&bytes[COMMIT_HEADER_SIZE..string_table_offset]);
    let mut ops = Vec::with_capacity(op_count.min(4096));
    for _ in 0..op_count {
        if op_reader_outer.remaining() == 0 {
            return Err(WireError::Decode("op_count exceeds opcode section length".into()));
        }
        let op_code = op_reader_outer.read_u8()?;
        let op_byte_len = op_reader_outer.read_u16()? as usize;
        let op_slice = op_reader_outer.read_slice(op_byte_len)?;
        let mut op_r = Reader::new(op_slice);

        match op_code {
            opcode::CREATE_NODE => {
                if op_byte_len != 14 {
                    return Err(WireError::Decode("Invalid CREATE_NODE length".into()));
                }
                ops.push(PatchOp::CreateNode {
                    node_id: op_r.read_u32()?,
                    kind: op_r.read_u16()?,
                    parent_id: op_r.read_u32()?,
                    index: op_r.read_u32()?,
                });
            }
            opcode::PATCH_PROPS => {
                let node_id = op_r.read_u32()?;
                let prop_count = op_r.read_u16()?;
                let props = decode_tlv_list(&mut op_r, prop_count, &strings)?;
                if op_r.remaining() != 0 {
                    return Err(WireError::Decode("Trailing bytes in PATCH_PROPS".into()));
                }
                ops.push(PatchOp::PatchProps { node_id, props });
            }
            opcode::SET_TEXT => {
                if op_byte_len != 12 {
                    return Err(WireError::Decode("Invalid SET_TEXT length".into()));
                }
                let node_id = op_r.read_u32()?;
                let run_table_ref = op_r.read_u32()?;
                let expected_revision = op_r.read_u32()?;
                let text = strings
                    .get(run_table_ref as usize)
                    .ok_or_else(|| WireError::Decode(format!("SET_TEXT string ref {run_table_ref} OOB")))?
                    .clone();
                ops.push(PatchOp::SetText {
                    node_id,
                    run_table_ref,
                    text,
                    expected_revision,
                });
            }
            opcode::REORDER_CHILDREN => {
                let parent_id = op_r.read_u32()?;
                let count = op_r.read_u32()? as usize;
                if op_r.remaining() != count * 4 {
                    return Err(WireError::Decode("REORDER_CHILDREN length mismatch".into()));
                }
                let mut child_ids = Vec::with_capacity(count);
                for _ in 0..count {
                    child_ids.push(op_r.read_u32()?);
                }
                ops.push(PatchOp::ReorderChildren { parent_id, child_ids });
            }
            opcode::MOVE_NODE => {
                if op_byte_len != 12 {
                    return Err(WireError::Decode("Invalid MOVE_NODE length".into()));
                }
                ops.push(PatchOp::MoveNode {
                    node_id: op_r.read_u32()?,
                    new_parent_id: op_r.read_u32()?,
                    new_index: op_r.read_u32()?,
                });
            }
            opcode::DESTROY_SUBTREE => {
                if op_byte_len != 4 {
                    return Err(WireError::Decode("Invalid DESTROY_SUBTREE length".into()));
                }
                ops.push(PatchOp::DestroySubtree {
                    node_id: op_r.read_u32()?,
                });
            }
            opcode::BIND_HANDLER => {
                if op_byte_len != 10 {
                    return Err(WireError::Decode("Invalid BIND_HANDLER length".into()));
                }
                ops.push(PatchOp::BindHandler {
                    node_id: op_r.read_u32()?,
                    event_kind: op_r.read_u16()?,
                    handler_id: op_r.read_u32()?,
                });
            }
            opcode::UNBIND_HANDLER => {
                if op_byte_len != 6 {
                    return Err(WireError::Decode("Invalid UNBIND_HANDLER length".into()));
                }
                ops.push(PatchOp::UnbindHandler {
                    node_id: op_r.read_u32()?,
                    event_kind: op_r.read_u16()?,
                });
            }
            _ => return Err(WireError::Decode(format!("Unknown opcode: 0x{op_code:02x}"))),
        }
    }

    if op_reader_outer.remaining() != 0 {
        return Err(WireError::Decode("Trailing bytes in opcode section".into()));
    }

    Ok(CommitPacket {
        protocol_version,
        flags,
        commit_seq,
        ack_event_seq,
        ops,
        strings,
    })
}

fn encode_tlv_entry(out: &mut Vec<u8>, tlv: &DecodedTlv, intern: Option<&mut HashMap<String, u32>>, strings: Option<&mut Vec<String>>) {
    out.extend_from_slice(&tlv.prop_id.to_le_bytes());
    out.push(tlv.type_tag);
    let len_pos = out.len();
    out.extend_from_slice(&0u16.to_le_bytes());
    let start = out.len();

    match &tlv.value {
        TlvValue::Unset => {}
        TlvValue::Bool(b) => out.push(if *b { 1 } else { 0 }),
        TlvValue::I32(v) => out.extend_from_slice(&v.to_le_bytes()),
        TlvValue::U32(v) => out.extend_from_slice(&v.to_le_bytes()),
        TlvValue::F32(v) => out.extend_from_slice(&v.to_le_bytes()),
        TlvValue::StringRef { text, .. } => {
            if let (Some(map), Some(list)) = (intern, strings) {
                let idx = if let Some(&i) = map.get(text) {
                    i
                } else {
                    let i = list.len() as u32;
                    list.push(text.clone());
                    map.insert(text.clone(), i);
                    i
                };
                out.extend_from_slice(&idx.to_le_bytes());
            } else {
                out.extend_from_slice(&tlv.raw_bytes);
            }
        }
        TlvValue::TokenId(id) => out.extend_from_slice(&id.to_le_bytes()),
        TlvValue::SizeSpec { mode, dp } => {
            out.push(*mode);
            if *mode == size_mode::DP {
                out.extend_from_slice(&dp.unwrap_or(0.0).to_le_bytes());
            }
        }
        TlvValue::InlineUtf8(s) => out.extend_from_slice(s.as_bytes()),
        TlvValue::TlvStruct(fields) => {
            out.extend_from_slice(&(fields.len() as u16).to_le_bytes());
            for f in fields {
                encode_tlv_entry(out, f, None, None);
            }
        }
        TlvValue::Unknown { raw_bytes, .. } => out.extend_from_slice(raw_bytes),
    }

    let len = (out.len() - start) as u16;
    out[len_pos..len_pos + 2].copy_from_slice(&len.to_le_bytes());
}

pub fn encode_commit(commit_seq: u32, ack_event_seq: u32, ops: &[PatchOp]) -> Vec<u8> {
    let mut strings = Vec::<String>::new();
    let mut str_map = HashMap::<String, u32>::new();
    let mut out = Vec::with_capacity(256);

    out.extend_from_slice(&COMMIT_MAGIC.to_le_bytes());
    out.extend_from_slice(&PROTOCOL_VERSION.to_le_bytes());
    let flags_pos = out.len();
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&commit_seq.to_le_bytes());
    out.extend_from_slice(&ack_event_seq.to_le_bytes());
    let str_off_pos = out.len();
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&(ops.len() as u32).to_le_bytes());

    for op in ops {
        let code = match op {
            PatchOp::CreateNode { .. } => opcode::CREATE_NODE,
            PatchOp::PatchProps { .. } => opcode::PATCH_PROPS,
            PatchOp::SetText { .. } => opcode::SET_TEXT,
            PatchOp::ReorderChildren { .. } => opcode::REORDER_CHILDREN,
            PatchOp::MoveNode { .. } => opcode::MOVE_NODE,
            PatchOp::DestroySubtree { .. } => opcode::DESTROY_SUBTREE,
            PatchOp::BindHandler { .. } => opcode::BIND_HANDLER,
            PatchOp::UnbindHandler { .. } => opcode::UNBIND_HANDLER,
        };
        out.push(code);
        let len_pos = out.len();
        out.extend_from_slice(&0u16.to_le_bytes());
        let start = out.len();

        match op {
            PatchOp::CreateNode { node_id, kind, parent_id, index } => {
                out.extend_from_slice(&node_id.to_le_bytes());
                out.extend_from_slice(&kind.to_le_bytes());
                out.extend_from_slice(&parent_id.to_le_bytes());
                out.extend_from_slice(&index.to_le_bytes());
            }
            PatchOp::PatchProps { node_id, props } => {
                out.extend_from_slice(&node_id.to_le_bytes());
                out.extend_from_slice(&(props.len() as u16).to_le_bytes());
                for p in props {
                    encode_tlv_entry(&mut out, p, Some(&mut str_map), Some(&mut strings));
                }
            }
            PatchOp::SetText { node_id, text, expected_revision, .. } => {
                let idx = if let Some(&i) = str_map.get(text) {
                    i
                } else {
                    let i = strings.len() as u32;
                    strings.push(text.clone());
                    str_map.insert(text.clone(), i);
                    i
                };
                out.extend_from_slice(&node_id.to_le_bytes());
                out.extend_from_slice(&idx.to_le_bytes());
                out.extend_from_slice(&expected_revision.to_le_bytes());
            }
            PatchOp::ReorderChildren { parent_id, child_ids } => {
                out.extend_from_slice(&parent_id.to_le_bytes());
                out.extend_from_slice(&(child_ids.len() as u32).to_le_bytes());
                for cid in child_ids {
                    out.extend_from_slice(&cid.to_le_bytes());
                }
            }
            PatchOp::MoveNode { node_id, new_parent_id, new_index } => {
                out.extend_from_slice(&node_id.to_le_bytes());
                out.extend_from_slice(&new_parent_id.to_le_bytes());
                out.extend_from_slice(&new_index.to_le_bytes());
            }
            PatchOp::DestroySubtree { node_id } => {
                out.extend_from_slice(&node_id.to_le_bytes());
            }
            PatchOp::BindHandler { node_id, event_kind, handler_id } => {
                out.extend_from_slice(&node_id.to_le_bytes());
                out.extend_from_slice(&event_kind.to_le_bytes());
                out.extend_from_slice(&handler_id.to_le_bytes());
            }
            PatchOp::UnbindHandler { node_id, event_kind } => {
                out.extend_from_slice(&node_id.to_le_bytes());
                out.extend_from_slice(&event_kind.to_le_bytes());
            }
        }

        let op_len = (out.len() - start) as u16;
        out[len_pos..len_pos + 2].copy_from_slice(&op_len.to_le_bytes());
    }

    let str_off = out.len() as u32;
    out[str_off_pos..str_off_pos + 4].copy_from_slice(&str_off.to_le_bytes());
    if !strings.is_empty() {
        out[flags_pos..flags_pos + 2].copy_from_slice(&FLAG_HAS_STRING_TABLE.to_le_bytes());
        out.extend_from_slice(&(strings.len() as u32).to_le_bytes());
        for s in &strings {
            let b = s.as_bytes();
            out.extend_from_slice(&(b.len() as u32).to_le_bytes());
            out.extend_from_slice(b);
        }
    }

    out
}

pub fn encode_control_message(msg: &ControlMessage) -> Vec<u8> {
    let mut out = Vec::with_capacity(64);
    out.extend_from_slice(&CONTROL_MAGIC.to_le_bytes());

    match msg {
        ControlMessage::UiEvent {
            handler_id,
            node_id,
            event_kind,
            event_seq,
            user_gesture_token,
            fields,
        } => {
            out.push(control_msg::UI_EVENT);
            out.extend_from_slice(&handler_id.to_le_bytes());
            out.extend_from_slice(&node_id.to_le_bytes());
            out.extend_from_slice(&event_kind.to_le_bytes());
            out.extend_from_slice(&event_seq.to_le_bytes());
            out.extend_from_slice(&user_gesture_token.to_le_bytes());
            out.extend_from_slice(&(fields.len() as u16).to_le_bytes());
            for f in fields {
                encode_tlv_entry(&mut out, f, None, None);
            }
        }
        ControlMessage::HostUpdate {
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
        } => {
            out.push(control_msg::HOST_UPDATE);
            out.push(*viewport_class);
            out.extend_from_slice(&width_dp.to_le_bytes());
            out.extend_from_slice(&height_dp.to_le_bytes());
            out.extend_from_slice(&safe_top.to_le_bytes());
            out.extend_from_slice(&safe_right.to_le_bytes());
            out.extend_from_slice(&safe_bottom.to_le_bytes());
            out.extend_from_slice(&safe_left.to_le_bytes());
            out.push(*theme_token_set);
            out.push(*dir);
            out.push(*visibility_state);
            let lb = locale.as_bytes();
            out.extend_from_slice(&(lb.len() as u16).to_le_bytes());
            out.extend_from_slice(lb);
        }
        ControlMessage::AckCommit {
            commit_seq,
            granted_credits,
            apply_duration_us,
        } => {
            out.push(control_msg::ACK_COMMIT);
            out.extend_from_slice(&commit_seq.to_le_bytes());
            out.push(*granted_credits);
            out.extend_from_slice(&apply_duration_us.to_le_bytes());
        }
        ControlMessage::CapCall {
            req_id,
            cap_id,
            method_id,
            user_gesture_token,
            payload,
        } => {
            out.push(control_msg::CAP_CALL);
            out.extend_from_slice(&req_id.to_le_bytes());
            out.extend_from_slice(&cap_id.to_le_bytes());
            out.extend_from_slice(&method_id.to_le_bytes());
            out.extend_from_slice(&user_gesture_token.to_le_bytes());
            let pb = payload.as_bytes();
            out.extend_from_slice(&(pb.len() as u32).to_le_bytes());
            out.extend_from_slice(pb);
        }
        ControlMessage::CapResult { req_id, status, payload } => {
            out.push(control_msg::CAP_RESULT);
            out.extend_from_slice(&req_id.to_le_bytes());
            out.extend_from_slice(&status.to_le_bytes());
            let pb = payload.as_bytes();
            out.extend_from_slice(&(pb.len() as u32).to_le_bytes());
            out.extend_from_slice(pb);
        }
        ControlMessage::CapStreamChunk { req_id, seq, is_final, payload } => {
            out.push(control_msg::CAP_STREAM_CHUNK);
            out.extend_from_slice(&req_id.to_le_bytes());
            out.extend_from_slice(&seq.to_le_bytes());
            out.push(if *is_final { 1 } else { 0 });
            let pb = payload.as_bytes();
            out.extend_from_slice(&(pb.len() as u32).to_le_bytes());
            out.extend_from_slice(pb);
        }
        ControlMessage::CapCancel { req_id } => {
            out.push(control_msg::CAP_CANCEL);
            out.extend_from_slice(&req_id.to_le_bytes());
        }
        ControlMessage::SurfaceFrameTick {
            node_id,
            frame_seq,
            timestamp_ms,
            width_dp,
            height_dp,
        } => {
            out.push(control_msg::SURFACE_FRAME_TICK);
            out.extend_from_slice(&node_id.to_le_bytes());
            out.extend_from_slice(&frame_seq.to_le_bytes());
            out.extend_from_slice(&timestamp_ms.to_le_bytes());
            out.extend_from_slice(&width_dp.to_le_bytes());
            out.extend_from_slice(&height_dp.to_le_bytes());
        }
    }

    out
}

pub fn decode_control_message(bytes: &[u8]) -> Result<ControlMessage, WireError> {
    let mut r = Reader::new(bytes);
    let magic = r.read_u32()?;
    if magic != CONTROL_MAGIC {
        return Err(WireError::Decode(format!("Invalid control magic: 0x{magic:08x}")));
    }
    let msg_type = r.read_u8()?;

    let msg = match msg_type {
        control_msg::UI_EVENT => {
            let handler_id = r.read_u32()?;
            let node_id = r.read_u32()?;
            let event_kind = r.read_u16()?;
            let event_seq = r.read_u32()?;
            let user_gesture_token = r.read_u64()?;
            let count = r.read_u16()?;
            let fields = decode_tlv_list(&mut r, count, &[])?;
            ControlMessage::UiEvent {
                handler_id,
                node_id,
                event_kind,
                event_seq,
                user_gesture_token,
                fields,
            }
        }
        control_msg::HOST_UPDATE => {
            let viewport_class = r.read_u8()?;
            let width_dp = r.read_f32()?;
            let height_dp = r.read_f32()?;
            let safe_top = r.read_f32()?;
            let safe_right = r.read_f32()?;
            let safe_bottom = r.read_f32()?;
            let safe_left = r.read_f32()?;
            let theme_token_set = r.read_u8()?;
            let dir = r.read_u8()?;
            let visibility_state = r.read_u8()?;
            let locale_len = r.read_u16()? as usize;
            let locale = r.read_utf8(locale_len)?;
            ControlMessage::HostUpdate {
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
            }
        }
        control_msg::ACK_COMMIT => ControlMessage::AckCommit {
            commit_seq: r.read_u32()?,
            granted_credits: r.read_u8()?,
            apply_duration_us: r.read_u32()?,
        },
        control_msg::CAP_CALL => {
            let req_id = r.read_u32()?;
            let cap_id = r.read_u16()?;
            let method_id = r.read_u16()?;
            let user_gesture_token = r.read_u64()?;
            let len = r.read_u32()? as usize;
            let payload = r.read_utf8(len)?;
            ControlMessage::CapCall {
                req_id,
                cap_id,
                method_id,
                user_gesture_token,
                payload,
            }
        }
        control_msg::CAP_RESULT => {
            let req_id = r.read_u32()?;
            let status = r.read_u16()?;
            let len = r.read_u32()? as usize;
            let payload = r.read_utf8(len)?;
            ControlMessage::CapResult { req_id, status, payload }
        }
        control_msg::CAP_STREAM_CHUNK => {
            let req_id = r.read_u32()?;
            let seq = r.read_u32()?;
            let is_final = r.read_u8()? != 0;
            let len = r.read_u32()? as usize;
            let payload = r.read_utf8(len)?;
            ControlMessage::CapStreamChunk { req_id, seq, is_final, payload }
        }
        control_msg::CAP_CANCEL => ControlMessage::CapCancel { req_id: r.read_u32()? },
        control_msg::SURFACE_FRAME_TICK => ControlMessage::SurfaceFrameTick {
            node_id: r.read_u32()?,
            frame_seq: r.read_u32()?,
            timestamp_ms: r.read_f64()?,
            width_dp: r.read_f32()?,
            height_dp: r.read_f32()?,
        },
        _ => return Err(WireError::Decode(format!("Unknown control msg: 0x{msg_type:02x}"))),
    };

    if r.remaining() != 0 {
        return Err(WireError::Decode("Trailing bytes in control message".into()));
    }
    Ok(msg)
}
