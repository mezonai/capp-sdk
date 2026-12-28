use std::collections::{HashMap, HashSet};
use mezon_capp_wire::{
    node_kind, prop_id, size_mode, token_id, video_fit, video_quality, HostNode, HostTree,
    TlvValue,
};
use serde::Serialize;
use taffy::prelude::*;
use taffy::{AvailableSpace, Overflow, Point, TaffyTree};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum LayoutError {
    #[error("Taffy layout error: {0}")]
    Taffy(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LayoutDir {
    Ltr,
    Rtl,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct LayoutRect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

fn resolve_space(node: &HostNode, pid: u16) -> Option<f32> {
    let tlv = node.props.get(&pid)?;
    match &tlv.value {
        TlvValue::TokenId(id) => token_id::space_dp(*id),
        TlvValue::F32(v) => Some(*v),
        _ => None,
    }
}

fn resolve_size_dim(node: &HostNode, pid: u16) -> Option<Dimension> {
    let tlv = node.props.get(&pid)?;
    match &tlv.value {
        TlvValue::SizeSpec { mode, dp } => match *mode {
            size_mode::HUG => Some(Dimension::Auto),
            size_mode::FILL => Some(Dimension::Percent(1.0)),
            size_mode::DP => Some(Dimension::Length(dp.unwrap_or(0.0))),
            _ => None,
        },
        _ => None,
    }
}

fn map_align(val: i32) -> AlignItems {
    match val {
        0 => AlignItems::FlexStart,
        1 => AlignItems::Center,
        2 => AlignItems::FlexEnd,
        _ => AlignItems::Stretch,
    }
}

fn map_justify(val: i32) -> JustifyContent {
    match val {
        0 => JustifyContent::FlexStart,
        1 => JustifyContent::Center,
        2 => JustifyContent::FlexEnd,
        3 => JustifyContent::SpaceBetween,
        _ => JustifyContent::FlexStart,
    }
}

fn build_style(node: &HostNode, dir: LayoutDir) -> Style {
    let mut style = Style::default();

    match node.kind {
        node_kind::ROOT | node_kind::COLUMN | node_kind::SCROLL_LIST => {
            style.display = Display::Flex;
            style.flex_direction = FlexDirection::Column;
        }
        node_kind::ROW => {
            style.display = Display::Flex;
            style.flex_direction = if dir == LayoutDir::Rtl {
                FlexDirection::RowReverse
            } else {
                FlexDirection::Row
            };
        }
        node_kind::STACK => {
            style.display = Display::Flex;
            style.flex_direction = FlexDirection::Column;
        }
        node_kind::SPACER => {
            style.flex_grow = 1.0;
        }
        node_kind::DIVIDER => {
            style.size.height = Dimension::Length(1.0);
            style.size.width = Dimension::Percent(1.0);
        }
        node_kind::TEXT | node_kind::RICH_TEXT => {
            let approx_w = ((node.text.chars().count() as f32) * 8.0).clamp(20.0, 360.0);
            style.size.width = Dimension::Length(approx_w);
            style.size.height = Dimension::Length(22.0);
        }
        node_kind::BUTTON => {
            let label = node
                .props
                .get(&prop_id::LABEL)
                .and_then(|t| match &t.value {
                    TlvValue::StringRef { text, .. } => Some(text.as_str()),
                    _ => None,
                })
                .unwrap_or("Button");
            let approx_w = ((label.chars().count() as f32) * 8.0 + 28.0).max(72.0);
            style.size.width = Dimension::Length(approx_w);
            style.size.height = Dimension::Length(38.0);
        }
        node_kind::INPUT => {
            style.size.width = Dimension::Percent(1.0);
            style.size.height = Dimension::Length(40.0);
        }
        node_kind::SWITCH => {
            style.size.width = Dimension::Length(44.0);
            style.size.height = Dimension::Length(26.0);
        }
        node_kind::IMAGE => {
            style.size.width = Dimension::Length(64.0);
            style.size.height = Dimension::Length(64.0);
        }
        node_kind::ICON => {
            style.size.width = Dimension::Length(20.0);
            style.size.height = Dimension::Length(20.0);
        }
        node_kind::SURFACE_2D => {
            style.size.width = Dimension::Percent(1.0);
            style.size.height = Dimension::Length(200.0);
        }
        node_kind::VIDEO_TILE => {
            style.size.width = Dimension::Percent(1.0);
            style.size.height = Dimension::Length(180.0);
        }
        node_kind::MODAL | node_kind::POPOVER => {
            let open = node
                .props
                .get(&prop_id::OPEN)
                .and_then(|t| match t.value {
                    TlvValue::Bool(b) => Some(b),
                    _ => None,
                })
                .unwrap_or(false);
            if !open {
                style.display = Display::None;
            }
        }
        _ => {}
    }

    if let Some(w) = resolve_size_dim(node, prop_id::WIDTH) {
        style.size.width = w;
    }
    if let Some(h) = resolve_size_dim(node, prop_id::HEIGHT) {
        style.size.height = h;
    }
    if let Some(mw) = resolve_size_dim(node, prop_id::MIN_WIDTH) {
        style.min_size.width = mw;
    }
    if let Some(mw) = resolve_size_dim(node, prop_id::MAX_WIDTH) {
        style.max_size.width = mw;
    }
    if let Some(mh) = resolve_size_dim(node, prop_id::MIN_HEIGHT) {
        style.min_size.height = mh;
    }
    if let Some(mh) = resolve_size_dim(node, prop_id::MAX_HEIGHT) {
        style.max_size.height = mh;
    }

    if let Some(TlvValue::F32(w)) = node.props.get(&prop_id::WEIGHT).map(|t| &t.value) {
        style.flex_grow = *w;
        style.flex_basis = Dimension::Length(0.0);
    }

    if let Some(gap) = resolve_space(node, prop_id::GAP) {
        style.gap = Size {
            width: LengthPercentage::Length(gap),
            height: LengthPercentage::Length(gap),
        };
    }

    let mut left = 0.0f32;
    let mut right = 0.0f32;
    let mut top = 0.0f32;
    let mut bottom = 0.0f32;

    if let Some(p) = resolve_space(node, prop_id::PADDING) {
        left = p;
        right = p;
        top = p;
        bottom = p;
    }
    if let Some(px) = resolve_space(node, prop_id::PADDING_X) {
        left = px;
        right = px;
    }
    if let Some(py) = resolve_space(node, prop_id::PADDING_Y) {
        top = py;
        bottom = py;
    }
    if let Some(ps) = resolve_space(node, prop_id::PADDING_START) {
        if dir == LayoutDir::Rtl {
            right = ps;
        } else {
            left = ps;
        }
    }
    if let Some(pe) = resolve_space(node, prop_id::PADDING_END) {
        if dir == LayoutDir::Rtl {
            left = pe;
        } else {
            right = pe;
        }
    }
    if let Some(pt) = resolve_space(node, prop_id::PADDING_TOP) {
        top = pt;
    }
    if let Some(pb) = resolve_space(node, prop_id::PADDING_BOTTOM) {
        bottom = pb;
    }

    style.padding = Rect {
        left: LengthPercentage::Length(left),
        right: LengthPercentage::Length(right),
        top: LengthPercentage::Length(top),
        bottom: LengthPercentage::Length(bottom),
    };

    if let Some(TlvValue::I32(a)) = node.props.get(&prop_id::ALIGN).map(|t| &t.value) {
        style.align_items = Some(map_align(*a));
    }
    if let Some(TlvValue::I32(j)) = node.props.get(&prop_id::JUSTIFY).map(|t| &t.value) {
        style.justify_content = Some(map_justify(*j));
    }
    if let Some(TlvValue::I32(ov)) = node.props.get(&prop_id::OVERFLOW).map(|t| &t.value) {
        if *ov == 1 {
            style.overflow = Point {
                x: Overflow::Hidden,
                y: Overflow::Hidden,
            };
        }
    }

    style
}

pub struct TaffyLayoutEngine;

impl TaffyLayoutEngine {
    pub fn compute(
        tree: &HostTree,
        viewport_width: f32,
        viewport_height: f32,
        dir: LayoutDir,
    ) -> Result<HashMap<u32, LayoutRect>, LayoutError> {
        let mut taffy = TaffyTree::<()>::new();
        let mut host_to_taffy = HashMap::<u32, NodeId>::new();

        fn build_rec(
            host: &HostTree,
            taffy: &mut TaffyTree<()>,
            map: &mut HashMap<u32, NodeId>,
            node_id: u32,
            dir: LayoutDir,
            viewport_width: f32,
        ) -> Result<NodeId, LayoutError> {
            let node = host
                .get_node(node_id)
                .ok_or_else(|| LayoutError::Taffy(format!("Missing host node {node_id}")))?;
            let mut child_ids = Vec::with_capacity(node.children.len());
            for &cid in &node.children {
                child_ids.push(build_rec(host, taffy, map, cid, dir, viewport_width)?);
            }
            let mut style = build_style(node, dir);
            if node_id == 0 {
                style.size.width = Dimension::Length(viewport_width);
            }
            let tid = taffy
                .new_with_children(style, &child_ids)
                .map_err(|e| LayoutError::Taffy(format!("{e:?}")))?;
            map.insert(node_id, tid);
            Ok(tid)
        }

        let root_tid = build_rec(tree, &mut taffy, &mut host_to_taffy, 0, dir, viewport_width)?;
        taffy
            .compute_layout(
                root_tid,
                Size {
                    width: AvailableSpace::Definite(viewport_width),
                    height: AvailableSpace::Definite(viewport_height),
                },
            )
            .map_err(|e| LayoutError::Taffy(format!("{e:?}")))?;

        let mut rects = HashMap::with_capacity(host_to_taffy.len());

        fn collect_abs(
            host: &HostTree,
            taffy: &TaffyTree<()>,
            map: &HashMap<u32, NodeId>,
            node_id: u32,
            parent_x: f32,
            parent_y: f32,
            out: &mut HashMap<u32, LayoutRect>,
        ) -> Result<(), LayoutError> {
            let tid = map[&node_id];
            let l = taffy
                .layout(tid)
                .map_err(|e| LayoutError::Taffy(format!("{e:?}")))?;
            let abs_x = parent_x + l.location.x;
            let abs_y = parent_y + l.location.y;
            out.insert(
                node_id,
                LayoutRect {
                    x: abs_x,
                    y: abs_y,
                    width: l.size.width,
                    height: l.size.height,
                },
            );
            if let Some(node) = host.get_node(node_id) {
                for &cid in &node.children {
                    collect_abs(host, taffy, map, cid, abs_x, abs_y, out)?;
                }
            }
            Ok(())
        }

        collect_abs(tree, &taffy, &host_to_taffy, 0, 0.0, 0.0, &mut rects)?;
        Ok(rects)
    }
}

pub mod gpui_adapter {
    use super::*;
    use mezon_capp_wire::{event_kind, CommitDiff, HostValidationError, WireLimits};

    #[derive(Debug, Clone, Serialize)]
    pub struct GpuiElementDescriptor {
        pub node_id: u32,
        pub kind: u16,
        pub rect: LayoutRect,
        pub text: String,
        pub children: Vec<u32>,
        pub label: Option<String>,
        pub placeholder: Option<String>,
        pub disabled: bool,
        pub checked: bool,
        pub open: bool,
        pub surface_token: Option<u16>,
        pub tone_token: Option<u16>,
        pub border_token: Option<u16>,
        pub radius_dp: Option<f32>,
        pub variant: Option<String>,
        pub src: Option<String>,
        pub icon_name: Option<String>,
        pub track_id: Option<String>,
        pub video_fit: Option<String>,
        pub video_mirror: bool,
        pub video_quality: Option<String>,
        pub item_count: Option<i32>,
        pub estimated_item_size: Option<f32>,
        pub accessibility_label: Option<String>,
        pub has_press_handler: bool,
        pub has_change_handler: bool,
        pub has_submit_handler: bool,
        pub has_dismiss_handler: bool,
    }

    pub struct FocusScopeGuard {
        pub key_context: &'static str,
        reserved_shortcuts: HashSet<(&'static str, &'static str)>,
    }

    impl Default for FocusScopeGuard {
        fn default() -> Self {
            let mut reserved = HashSet::new();
            reserved.insert(("cmd", "k"));
            reserved.insert(("ctrl", "k"));
            reserved.insert(("cmd", "q"));
            reserved.insert(("ctrl", "q"));
            reserved.insert(("cmd", "w"));
            reserved.insert(("ctrl", "w"));
            reserved.insert(("ctrl", "tab"));
            reserved.insert(("alt", "f4"));
            Self {
                key_context: "MezonCappPanel",
                reserved_shortcuts: reserved,
            }
        }
    }

    impl FocusScopeGuard {
        pub fn can_capp_capture_key(&self, modifier: &str, key: &str) -> bool {
            let m = modifier.to_ascii_lowercase();
            let k = key.to_ascii_lowercase();
            !self.reserved_shortcuts.contains(&(m.as_str(), k.as_str()))
        }
    }

    /// Retained GPUI view-model holding the validated HostTree, computed Taffy layout,
    /// dirty commit generation (for `cx.notify()`), and scoped FocusHandle/KeyContext guard.
    pub struct GpuiCappViewModel {
        pub tree: HostTree,
        pub rects: HashMap<u32, LayoutRect>,
        pub dirty_generation: u64,
        pub focus_guard: FocusScopeGuard,
        pub dir: LayoutDir,
        pub viewport_width: f32,
        pub viewport_height: f32,
    }

    impl GpuiCappViewModel {
        pub fn new(limits: WireLimits, viewport_width: f32, viewport_height: f32) -> Self {
            Self {
                tree: HostTree::new(limits),
                rects: HashMap::new(),
                dirty_generation: 0,
                focus_guard: FocusScopeGuard::default(),
                dir: LayoutDir::Ltr,
                viewport_width,
                viewport_height,
            }
        }

        pub fn apply_commit_and_layout(
            &mut self,
            packet: &[u8],
        ) -> Result<CommitDiff, HostValidationError> {
            let diff = self.tree.apply_commit_bytes(packet)?;
            if let Ok(rects) = TaffyLayoutEngine::compute(
                &self.tree,
                self.viewport_width,
                self.viewport_height,
                self.dir,
            ) {
                self.rects = rects;
            }
            self.dirty_generation += 1;
            Ok(diff)
        }

        pub fn descriptors(&self) -> Vec<GpuiElementDescriptor> {
            let mut ids: Vec<u32> = self.rects.keys().copied().collect();
            ids.sort_unstable();
            ids.into_iter()
                .filter_map(|id| {
                    let node = self.tree.get_node(id)?;
                    let rect = *self.rects.get(&id)?;
                    let get_str = |pid: u16| -> Option<String> {
                        match &node.props.get(&pid)?.value {
                            TlvValue::StringRef { text, .. } => Some(text.clone()),
                            _ => None,
                        }
                    };
                    let get_tok = |pid: u16| -> Option<u16> {
                        match node.props.get(&pid)?.value {
                            TlvValue::TokenId(t) => Some(t),
                            _ => None,
                        }
                    };
                    let get_bool = |pid: u16| -> bool {
                        matches!(
                            node.props.get(&pid).map(|t| &t.value),
                            Some(TlvValue::Bool(true))
                        )
                    };
                    let radius_dp = node.props.get(&prop_id::RADIUS).and_then(|t| match t.value {
                        TlvValue::F32(v) => Some(v),
                        TlvValue::TokenId(id) => match id {
                            token_id::RADIUS_XS | token_id::SPACE_XS => Some(2.0),
                            token_id::RADIUS_SM | token_id::SPACE_SM => Some(4.0),
                            token_id::RADIUS_MD | token_id::SPACE_MD => Some(8.0),
                            token_id::RADIUS_LG | token_id::SPACE_LG => Some(12.0),
                            token_id::RADIUS_XL | token_id::SPACE_XL => Some(16.0),
                            _ => None,
                        },
                        _ => None,
                    });
                    let variant = node.props.get(&prop_id::VARIANT).and_then(|t| match &t.value {
                        TlvValue::StringRef { text, .. } => Some(text.clone()),
                        TlvValue::TokenId(id) => Some(match *id {
                            token_id::TYPE_TITLE => "title".to_owned(),
                            token_id::TYPE_SUBTITLE => "subtitle".to_owned(),
                            token_id::TYPE_CAPTION => "caption".to_owned(),
                            token_id::TYPE_MONO => "mono".to_owned(),
                            _ => "body".to_owned(),
                        }),
                        _ => None,
                    });
                    let item_count = node.props.get(&prop_id::ITEM_COUNT).and_then(|t| match t.value {
                        TlvValue::I32(v) => Some(v),
                        _ => None,
                    });
                    let estimated_item_size = node.props.get(&prop_id::ESTIMATED_ITEM_SIZE).and_then(|t| match t.value {
                        TlvValue::F32(v) => Some(v),
                        _ => None,
                    });
                    let video_fit_str = node.props.get(&prop_id::VIDEO_FIT).and_then(|t| match t.value {
                        TlvValue::I32(video_fit::CONTAIN) => Some("contain".to_owned()),
                        TlvValue::I32(video_fit::COVER) => Some("cover".to_owned()),
                        _ => None,
                    });
                    let video_quality_str =
                        node.props.get(&prop_id::VIDEO_QUALITY).and_then(|t| match t.value {
                            TlvValue::I32(video_quality::LOW) => Some("low".to_owned()),
                            TlvValue::I32(video_quality::MEDIUM) => Some("medium".to_owned()),
                            TlvValue::I32(video_quality::HIGH) => Some("high".to_owned()),
                            TlvValue::I32(video_quality::AUTO) => Some("auto".to_owned()),
                            _ => None,
                        });

                    Some(GpuiElementDescriptor {
                        node_id: id,
                        kind: node.kind,
                        rect,
                        text: node.text.clone(),
                        children: node.children.clone(),
                        label: get_str(prop_id::LABEL),
                        placeholder: get_str(prop_id::PLACEHOLDER),
                        disabled: get_bool(prop_id::DISABLED),
                        checked: get_bool(prop_id::CHECKED),
                        open: get_bool(prop_id::OPEN),
                        surface_token: get_tok(prop_id::SURFACE),
                        tone_token: get_tok(prop_id::TONE),
                        border_token: get_tok(prop_id::BORDER),
                        radius_dp,
                        variant,
                        src: get_str(prop_id::SRC),
                        icon_name: get_str(prop_id::ICON_NAME),
                        track_id: get_str(prop_id::TRACK_ID),
                        video_fit: video_fit_str,
                        video_mirror: get_bool(prop_id::MIRROR),
                        video_quality: video_quality_str,
                        item_count,
                        estimated_item_size,
                        accessibility_label: get_str(prop_id::ACCESSIBILITY_LABEL),
                        has_press_handler: node.handlers.contains_key(&event_kind::PRESS),
                        has_change_handler: node.handlers.contains_key(&event_kind::CHANGE),
                        has_submit_handler: node.handlers.contains_key(&event_kind::SUBMIT),
                        has_dismiss_handler: node.handlers.contains_key(&event_kind::DISMISS),
                    })
                })
                .collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mezon_capp_wire::{
        encode_commit, token_id, type_tag, DecodedTlv, PatchOp, STANDARD_LIMITS,
    };

    #[test]
    fn taffy_ltr_rtl_padding_and_weight_parity() {
        let packet = encode_commit(
            1,
            0,
            &[
                PatchOp::CreateNode {
                    node_id: 1,
                    kind: node_kind::ROW,
                    parent_id: 0,
                    index: 0,
                },
                PatchOp::PatchProps {
                    node_id: 1,
                    props: vec![
                        DecodedTlv {
                            prop_id: prop_id::WIDTH,
                            type_tag: type_tag::SIZE_SPEC,
                            raw_bytes: vec![],
                            value: TlvValue::SizeSpec {
                                mode: size_mode::FILL,
                                dp: None,
                            },
                        },
                        DecodedTlv {
                            prop_id: prop_id::PADDING_START,
                            type_tag: type_tag::TOKEN_ID,
                            raw_bytes: vec![],
                            value: TlvValue::TokenId(token_id::SPACE_LG),
                        },
                        DecodedTlv {
                            prop_id: prop_id::GAP,
                            type_tag: type_tag::F32,
                            raw_bytes: vec![],
                            value: TlvValue::F32(10.0),
                        },
                    ],
                },
                PatchOp::CreateNode {
                    node_id: 2,
                    kind: node_kind::BUTTON,
                    parent_id: 1,
                    index: 0,
                },
                PatchOp::PatchProps {
                    node_id: 2,
                    props: vec![DecodedTlv {
                        prop_id: prop_id::WEIGHT,
                        type_tag: type_tag::F32,
                        raw_bytes: vec![],
                        value: TlvValue::F32(1.0),
                    }],
                },
                PatchOp::CreateNode {
                    node_id: 3,
                    kind: node_kind::BUTTON,
                    parent_id: 1,
                    index: 1,
                },
                PatchOp::PatchProps {
                    node_id: 3,
                    props: vec![DecodedTlv {
                        prop_id: prop_id::WEIGHT,
                        type_tag: type_tag::F32,
                        raw_bytes: vec![],
                        value: TlvValue::F32(2.0),
                    }],
                },
            ],
        );

        let mut vm = gpui_adapter::GpuiCappViewModel::new(STANDARD_LIMITS, 400.0, 600.0);
        vm.apply_commit_and_layout(&packet).unwrap();
        assert_eq!(vm.dirty_generation, 1);

        let r2 = vm.rects[&2];
        let r3 = vm.rects[&3];
        // Left padding 16 + gap 10 => available = 374; 1:2 split => ~124.67 and ~249.33
        assert!((r2.x - 16.0).abs() < 0.5);
        assert!(r3.width > r2.width * 1.9);

        // Switch to RTL: paddingStart moves to right, node 2 starts on right side!
        vm.dir = LayoutDir::Rtl;
        let rtl_rects = TaffyLayoutEngine::compute(&vm.tree, 400.0, 600.0, LayoutDir::Rtl).unwrap();
        assert!(rtl_rects[&2].x > rtl_rects[&3].x);

        // Global shortcut guard prevents hijacking Cmd+K
        assert!(!vm.focus_guard.can_capp_capture_key("cmd", "k"));
        assert!(vm.focus_guard.can_capp_capture_key("cmd", "b"));
    }
}
