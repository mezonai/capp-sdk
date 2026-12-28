use std::collections::{HashMap, HashSet};
use thiserror::Error;

use crate::codec::{decode_commit, DecodedTlv, PatchOp, TlvValue, WireError};
use crate::constants::*;

#[derive(Debug, Error)]
pub enum HostValidationError {
    #[error("Wire decode error: {0}")]
    Wire(#[from] WireError),
    #[error("{0}")]
    Validation(String),
}

#[derive(Debug, Clone)]
pub struct HostNode {
    pub id: u32,
    pub kind: u16,
    pub parent_id: Option<u32>,
    pub children: Vec<u32>,
    pub props: HashMap<u16, DecodedTlv>,
    pub text: String,
    pub input_revision: u32,
    pub ime_composing: bool,
    pub handlers: HashMap<u16, u32>,
}

#[derive(Debug, Default, Clone)]
pub struct CommitDiff {
    pub created: Vec<u32>,
    pub updated_props: Vec<u32>,
    pub updated_text: Vec<u32>,
    pub reordered_parents: Vec<u32>,
    pub moved: Vec<(u32, u32, u32)>,
    pub destroyed: Vec<u32>,
}

fn validate_tlv(tlv: &DecodedTlv) -> Result<(), HostValidationError> {
    if !prop_id::is_known(tlv.prop_id) {
        return Ok(());
    }
    match &tlv.value {
        TlvValue::F32(v) => {
            if !v.is_finite() {
                return Err(HostValidationError::Validation(format!(
                    "Non-finite float in prop {}",
                    tlv.prop_id
                )));
            }
            if prop_id::is_non_negative_float(tlv.prop_id) && *v < 0.0 {
                return Err(HostValidationError::Validation(format!(
                    "Negative float in prop {}: {v}",
                    tlv.prop_id
                )));
            }
        }
        TlvValue::SizeSpec { mode, dp } => {
            if *mode == size_mode::DP {
                let d = dp.unwrap_or(f32::NAN);
                if !d.is_finite() || d < 0.0 {
                    return Err(HostValidationError::Validation(format!(
                        "Invalid SIZE_SPEC dp in prop {}: {d}",
                        tlv.prop_id
                    )));
                }
            }
        }
        TlvValue::I32(v) => {
            if matches!(
                tlv.prop_id,
                prop_id::ITEM_COUNT
                    | prop_id::OVERSCAN_COUNT
                    | prop_id::MAX_LENGTH
                    | prop_id::VIDEO_FIT
                    | prop_id::VIDEO_QUALITY
            ) && *v < 0
            {
                return Err(HostValidationError::Validation(format!(
                    "Negative integer in prop {}: {v}",
                    tlv.prop_id
                )));
            }
        }
        _ => {}
    }
    Ok(())
}

pub struct HostTree {
    pub limits: WireLimits,
    nodes: HashMap<u32, HostNode>,
    last_commit_seq: u32,
    consecutive_failures: u32,
    quarantined: bool,
}

impl HostTree {
    pub fn new(limits: WireLimits) -> Self {
        let mut nodes = HashMap::new();
        nodes.insert(
            0,
            HostNode {
                id: 0,
                kind: node_kind::ROOT,
                parent_id: None,
                children: Vec::new(),
                props: HashMap::new(),
                text: String::new(),
                input_revision: 0,
                ime_composing: false,
                handlers: HashMap::new(),
            },
        );
        Self {
            limits,
            nodes,
            last_commit_seq: 0,
            consecutive_failures: 0,
            quarantined: false,
        }
    }

    pub fn is_quarantined(&self) -> bool {
        self.quarantined
    }

    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    pub fn commit_seq(&self) -> u32 {
        self.last_commit_seq
    }

    pub fn get_node(&self, id: u32) -> Option<&HostNode> {
        self.nodes.get(&id)
    }

    pub fn set_input_state(&mut self, node_id: u32, text: String, revision: u32, ime_composing: bool) {
        if let Some(n) = self.nodes.get_mut(&node_id) {
            if n.kind == node_kind::INPUT {
                n.text = text;
                n.input_revision = revision;
                n.ime_composing = ime_composing;
            }
        }
    }

    fn depth_of(map: &HashMap<u32, HostNode>, node_id: u32, max_depth: usize) -> Result<usize, HostValidationError> {
        let mut depth = 0usize;
        let mut cur = Some(node_id);
        while let Some(id) = cur {
            if id == 0 {
                break;
            }
            depth += 1;
            if depth > max_depth {
                return Err(HostValidationError::Validation(format!(
                    "Tree depth exceeds {max_depth}"
                )));
            }
            cur = map.get(&id).and_then(|n| n.parent_id);
        }
        Ok(depth)
    }

    fn validate_subtree_depths(
        map: &HashMap<u32, HostNode>,
        node_id: u32,
        base_depth: usize,
        max_depth: usize,
    ) -> Result<(), HostValidationError> {
        if base_depth > max_depth {
            return Err(HostValidationError::Validation(format!(
                "Tree depth exceeds {max_depth}"
            )));
        }
        if let Some(n) = map.get(&node_id) {
            for &cid in &n.children {
                Self::validate_subtree_depths(map, cid, base_depth + 1, max_depth)?;
            }
        }
        Ok(())
    }

    pub fn apply_commit_bytes(&mut self, packet_bytes: &[u8]) -> Result<CommitDiff, HostValidationError> {
        if self.quarantined {
            return Err(HostValidationError::Validation(
                "HostTree quarantined after repeated invalid commits".into(),
            ));
        }

        let res = self.try_apply_commit(packet_bytes);
        match res {
            Ok(diff) => {
                self.consecutive_failures = 0;
                Ok(diff)
            }
            Err(e) => {
                self.consecutive_failures += 1;
                if self.consecutive_failures >= 3 {
                    self.quarantined = true;
                }
                Err(e)
            }
        }
    }

    fn try_apply_commit(&mut self, packet_bytes: &[u8]) -> Result<CommitDiff, HostValidationError> {
        let packet = decode_commit(packet_bytes, &self.limits)?;
        if packet.commit_seq != self.last_commit_seq + 1 {
            return Err(HostValidationError::Validation(format!(
                "Expected commit_seq {}, got {}",
                self.last_commit_seq + 1,
                packet.commit_seq
            )));
        }

        let mut staged = self.nodes.clone();
        let mut handler_count: usize = staged.values().map(|n| n.handlers.len()).sum();
        let mut video_tile_count: usize = staged
            .values()
            .filter(|n| n.kind == node_kind::VIDEO_TILE)
            .count();
        let mut diff = CommitDiff::default();

        for op in packet.ops {
            match op {
                PatchOp::CreateNode { node_id, kind, parent_id, index } => {
                    if node_id == 0 {
                        return Err(HostValidationError::Validation("Cannot create root node 0".into()));
                    }
                    if staged.contains_key(&node_id) {
                        return Err(HostValidationError::Validation(format!("Duplicate node_id {node_id}")));
                    }
                    if !(node_kind::COLUMN..=node_kind::VIDEO_TILE).contains(&kind) {
                        return Err(HostValidationError::Validation(format!("Unknown node kind {kind}")));
                    }
                    if staged.len() >= self.limits.max_nodes {
                        return Err(HostValidationError::Validation("max_nodes limit exceeded".into()));
                    }
                    if kind == node_kind::VIDEO_TILE {
                        if video_tile_count >= self.limits.max_video_tiles {
                            return Err(HostValidationError::Validation(
                                "max_video_tiles limit exceeded".into(),
                            ));
                        }
                        video_tile_count += 1;
                    }
                    let parent_depth = Self::depth_of(&staged, parent_id, self.limits.max_tree_depth)?;
                    if parent_depth + 1 > self.limits.max_tree_depth {
                        return Err(HostValidationError::Validation("max_tree_depth exceeded".into()));
                    }
                    let parent = staged
                        .get_mut(&parent_id)
                        .ok_or_else(|| HostValidationError::Validation(format!("Missing parent {parent_id}")))?;
                    let idx = index as usize;
                    if idx > parent.children.len() {
                        return Err(HostValidationError::Validation("CREATE_NODE index out of bounds".into()));
                    }
                    parent.children.insert(idx, node_id);
                    staged.insert(
                        node_id,
                        HostNode {
                            id: node_id,
                            kind,
                            parent_id: Some(parent_id),
                            children: Vec::new(),
                            props: HashMap::new(),
                            text: String::new(),
                            input_revision: 0,
                            ime_composing: false,
                            handlers: HashMap::new(),
                        },
                    );
                    diff.created.push(node_id);
                }
                PatchOp::PatchProps { node_id, props } => {
                    let node = staged
                        .get_mut(&node_id)
                        .ok_or_else(|| HostValidationError::Validation(format!("PATCH_PROPS missing {node_id}")))?;
                    for tlv in props {
                        validate_tlv(&tlv)?;
                        if !prop_id::is_known(tlv.prop_id) {
                            continue;
                        }
                        if matches!(tlv.value, TlvValue::Unset) {
                            node.props.remove(&tlv.prop_id);
                        } else {
                            node.props.insert(tlv.prop_id, tlv);
                        }
                    }
                    diff.updated_props.push(node_id);
                }
                PatchOp::SetText { node_id, text, expected_revision, .. } => {
                    let node = staged
                        .get_mut(&node_id)
                        .ok_or_else(|| HostValidationError::Validation(format!("SET_TEXT missing {node_id}")))?;
                    if node.kind == node_kind::INPUT
                        && (node.ime_composing || node.input_revision != expected_revision)
                    {
                        continue;
                    }
                    node.text = text;
                    diff.updated_text.push(node_id);
                }
                PatchOp::ReorderChildren { parent_id, child_ids } => {
                    let parent = staged
                        .get_mut(&parent_id)
                        .ok_or_else(|| HostValidationError::Validation(format!("REORDER missing {parent_id}")))?;
                    if child_ids.len() != parent.children.len() {
                        return Err(HostValidationError::Validation("REORDER_CHILDREN length mismatch".into()));
                    }
                    let existing: HashSet<u32> = parent.children.iter().copied().collect();
                    let mut seen = HashSet::with_capacity(child_ids.len());
                    for &cid in &child_ids {
                        if !existing.contains(&cid) || !seen.insert(cid) {
                            return Err(HostValidationError::Validation(
                                "REORDER_CHILDREN must be an exact permutation".into(),
                            ));
                        }
                    }
                    parent.children = child_ids;
                    diff.reordered_parents.push(parent_id);
                }
                PatchOp::MoveNode { node_id, new_parent_id, new_index } => {
                    if node_id == 0 {
                        return Err(HostValidationError::Validation("Cannot move root 0".into()));
                    }
                    let old_parent_id = staged
                        .get(&node_id)
                        .and_then(|n| n.parent_id)
                        .ok_or_else(|| HostValidationError::Validation("MOVE_NODE missing node".into()))?;
                    if !staged.contains_key(&new_parent_id) {
                        return Err(HostValidationError::Validation("MOVE_NODE missing new_parent".into()));
                    }
                    let mut walk = Some(new_parent_id);
                    while let Some(w) = walk {
                        if w == node_id {
                            return Err(HostValidationError::Validation("MOVE_NODE cycle detected".into()));
                        }
                        walk = staged.get(&w).and_then(|n| n.parent_id);
                    }
                    if let Some(op) = staged.get_mut(&old_parent_id) {
                        if let Some(pos) = op.children.iter().position(|&c| c == node_id) {
                            op.children.remove(pos);
                        }
                    }
                    let np = staged.get_mut(&new_parent_id).unwrap();
                    let idx = new_index as usize;
                    if idx > np.children.len() {
                        return Err(HostValidationError::Validation("MOVE_NODE index out of bounds".into()));
                    }
                    np.children.insert(idx, node_id);
                    staged.get_mut(&node_id).unwrap().parent_id = Some(new_parent_id);
                    let new_depth = Self::depth_of(&staged, node_id, self.limits.max_tree_depth)?;
                    Self::validate_subtree_depths(&staged, node_id, new_depth, self.limits.max_tree_depth)?;
                    diff.moved.push((node_id, old_parent_id, new_parent_id));
                }
                PatchOp::DestroySubtree { node_id } => {
                    if node_id == 0 {
                        return Err(HostValidationError::Validation("Cannot destroy root node 0".into()));
                    }
                    let parent_id = staged
                        .get(&node_id)
                        .ok_or_else(|| HostValidationError::Validation("DESTROY_SUBTREE missing node".into()))?
                        .parent_id;
                    if let Some(pid) = parent_id {
                        if let Some(p) = staged.get_mut(&pid) {
                            if let Some(pos) = p.children.iter().position(|&c| c == node_id) {
                                p.children.remove(pos);
                            }
                        }
                    }
                    let mut stack = vec![node_id];
                    while let Some(cur_id) = stack.pop() {
                        if let Some(cur) = staged.remove(&cur_id) {
                            handler_count = handler_count.saturating_sub(cur.handlers.len());
                            if cur.kind == node_kind::VIDEO_TILE {
                                video_tile_count = video_tile_count.saturating_sub(1);
                            }
                            for cid in cur.children {
                                stack.push(cid);
                            }
                            diff.destroyed.push(cur_id);
                        }
                    }
                }
                PatchOp::BindHandler { node_id, event_kind, handler_id } => {
                    let node = staged
                        .get_mut(&node_id)
                        .ok_or_else(|| HostValidationError::Validation("BIND_HANDLER missing node".into()))?;
                    if !node.handlers.contains_key(&event_kind) {
                        if handler_count >= self.limits.max_handlers {
                            return Err(HostValidationError::Validation("max_handlers limit exceeded".into()));
                        }
                        handler_count += 1;
                    }
                    node.handlers.insert(event_kind, handler_id);
                }
                PatchOp::UnbindHandler { node_id, event_kind } => {
                    let node = staged
                        .get_mut(&node_id)
                        .ok_or_else(|| HostValidationError::Validation("UNBIND_HANDLER missing node".into()))?;
                    if node.handlers.remove(&event_kind).is_some() {
                        handler_count = handler_count.saturating_sub(1);
                    }
                }
            }
        }

        self.nodes = staged;
        self.last_commit_seq = packet.commit_seq;
        Ok(diff)
    }
}
