pub mod constants;
pub mod codec;
pub mod host_tree;
pub mod credits;
pub mod surface2d;

pub use codec::*;
pub use constants::*;
pub use credits::*;
pub use host_tree::*;
pub use surface2d::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_unknown_tlv_and_atomic_rollback() {
        let packet = encode_commit(
            1,
            0,
            &[
                PatchOp::CreateNode {
                    node_id: 1,
                    kind: node_kind::COLUMN,
                    parent_id: 0,
                    index: 0,
                },
                PatchOp::PatchProps {
                    node_id: 1,
                    props: vec![
                        DecodedTlv {
                            prop_id: 9999,
                            type_tag: type_tag::I32,
                            raw_bytes: vec![],
                            value: TlvValue::I32(777),
                        },
                        DecodedTlv {
                            prop_id: prop_id::GAP,
                            type_tag: type_tag::TOKEN_ID,
                            raw_bytes: vec![],
                            value: TlvValue::TokenId(token_id::SPACE_MD),
                        },
                    ],
                },
                PatchOp::CreateNode {
                    node_id: 2,
                    kind: node_kind::INPUT,
                    parent_id: 1,
                    index: 0,
                },
            ],
        );

        let mut tree = HostTree::new(STANDARD_LIMITS);
        let diff = tree.apply_commit_bytes(&packet).unwrap();
        assert_eq!(diff.created, vec![1, 2]);
        assert!(!tree.get_node(1).unwrap().props.contains_key(&9999));

        // Cycle rollback
        let bad = encode_commit(
            2,
            0,
            &[
                PatchOp::CreateNode {
                    node_id: 3,
                    kind: node_kind::TEXT,
                    parent_id: 0,
                    index: 1,
                },
                PatchOp::MoveNode {
                    node_id: 1,
                    new_parent_id: 2,
                    new_index: 0,
                },
            ],
        );
        assert!(tree.apply_commit_bytes(&bad).is_err());
        assert!(tree.get_node(3).is_none());
        assert_eq!(tree.commit_seq(), 1);
    }

    #[test]
    fn host_owned_input_ime_guard() {
        let mut tree = HostTree::new(STANDARD_LIMITS);
        tree.apply_commit_bytes(&encode_commit(
            1,
            0,
            &[PatchOp::CreateNode {
                node_id: 5,
                kind: node_kind::INPUT,
                parent_id: 0,
                index: 0,
            }],
        ))
        .unwrap();

        tree.set_input_state(5, "tiếng".into(), 2, true);
        tree.apply_commit_bytes(&encode_commit(
            2,
            0,
            &[PatchOp::SetText {
                node_id: 5,
                run_table_ref: 0,
                text: "stale".into(),
                expected_revision: 1,
            }],
        ))
        .unwrap();
        assert_eq!(tree.get_node(5).unwrap().text, "tiếng");

        tree.set_input_state(5, "tiếng".into(), 2, false);
        tree.apply_commit_bytes(&encode_commit(
            3,
            0,
            &[PatchOp::SetText {
                node_id: 5,
                run_table_ref: 0,
                text: "done".into(),
                expected_revision: 2,
            }],
        ))
        .unwrap();
        assert_eq!(tree.get_node(5).unwrap().text, "done");
    }

    #[test]
    fn surface2d_round_trip_validation_and_frame_tick() {
        let frame = Surface2dFrame {
            node_id: 9,
            frame_seq: 3,
            commands: vec![
                Surface2dCommand::Clear { color_rgba: 0x0f172aff },
                Surface2dCommand::Save,
                Surface2dCommand::Transform {
                    a: 1.0,
                    b: 0.0,
                    c: 0.0,
                    d: 1.0,
                    tx: 8.0,
                    ty: 8.0,
                },
                Surface2dCommand::ClipRect {
                    x: 0.0,
                    y: 0.0,
                    w: 200.0,
                    h: 100.0,
                },
                Surface2dCommand::FillRect {
                    x: 4.0,
                    y: 4.0,
                    w: 80.0,
                    h: 32.0,
                    radius: 6.0,
                    color_rgba: 0x5865f2ff,
                },
                Surface2dCommand::StrokePath {
                    stroke_width: 2.0,
                    cap_join: 1,
                    color_rgba: 0xffffffff,
                    verbs: vec![path_verb::MOVE_TO, path_verb::LINE_TO, path_verb::CLOSE],
                    points: vec![0.0, 0.0, 40.0, 20.0],
                },
                Surface2dCommand::DrawText {
                    x: 10.0,
                    y: 22.0,
                    size_dp: 14.0,
                    color_rgba: 0xffffffff,
                    text: "Score: 99".into(),
                },
                Surface2dCommand::BlitAsset {
                    asset_id: 1,
                    sx: 0.0,
                    sy: 0.0,
                    sw: 16.0,
                    sh: 16.0,
                    dx: 4.0,
                    dy: 4.0,
                    dw: 16.0,
                    dh: 16.0,
                    alpha: 1.0,
                },
                Surface2dCommand::Restore,
            ],
        };
        let encoded = encode_surface2d_frame(&frame).unwrap();
        let decoded = decode_surface2d_frame(&encoded).unwrap();
        assert_eq!(decoded, frame);

        // Stack underflow / NaN rejected
        let bad = Surface2dFrame {
            node_id: 9,
            frame_seq: 4,
            commands: vec![Surface2dCommand::Restore],
        };
        assert!(encode_surface2d_frame(&bad).is_err());

        let tick_bytes = encode_control_message(&ControlMessage::SurfaceFrameTick {
            node_id: 9,
            frame_seq: 5,
            timestamp_ms: 33.25,
            width_dp: 320.0,
            height_dp: 200.0,
        });
        assert!(matches!(
            decode_control_message(&tick_bytes).unwrap(),
            ControlMessage::SurfaceFrameTick {
                node_id: 9,
                frame_seq: 5,
                ..
            }
        ));
    }

    #[test]
    fn video_tile_round_trip_and_max_video_tiles_enforcement() {
        let mut limits = STANDARD_LIMITS;
        limits.max_video_tiles = 2;
        let mut tree = HostTree::new(limits);

        let p1 = encode_commit(
            1,
            0,
            &[
                PatchOp::CreateNode {
                    node_id: 1,
                    kind: node_kind::COLUMN,
                    parent_id: 0,
                    index: 0,
                },
                PatchOp::CreateNode {
                    node_id: 2,
                    kind: node_kind::VIDEO_TILE,
                    parent_id: 1,
                    index: 0,
                },
                PatchOp::PatchProps {
                    node_id: 2,
                    props: vec![
                        DecodedTlv {
                            prop_id: prop_id::TRACK_ID,
                            type_tag: type_tag::STRING_REF,
                            raw_bytes: vec![],
                            value: TlvValue::StringRef {
                                index: 0,
                                text: "cam-1".into(),
                            },
                        },
                        DecodedTlv {
                            prop_id: prop_id::VIDEO_FIT,
                            type_tag: type_tag::I32,
                            raw_bytes: vec![],
                            value: TlvValue::I32(video_fit::CONTAIN),
                        },
                        DecodedTlv {
                            prop_id: prop_id::MIRROR,
                            type_tag: type_tag::BOOL,
                            raw_bytes: vec![],
                            value: TlvValue::Bool(true),
                        },
                        DecodedTlv {
                            prop_id: prop_id::VIDEO_QUALITY,
                            type_tag: type_tag::I32,
                            raw_bytes: vec![],
                            value: TlvValue::I32(video_quality::HIGH),
                        },
                    ],
                },
                PatchOp::CreateNode {
                    node_id: 3,
                    kind: node_kind::VIDEO_TILE,
                    parent_id: 1,
                    index: 1,
                },
            ],
        );
        tree.apply_commit_bytes(&p1).unwrap();
        assert_eq!(tree.get_node(2).unwrap().kind, node_kind::VIDEO_TILE);

        // 3rd video_tile must fail atomically without keeping node 4 text
        let p_overflow = encode_commit(
            2,
            0,
            &[
                PatchOp::CreateNode {
                    node_id: 4,
                    kind: node_kind::TEXT,
                    parent_id: 1,
                    index: 2,
                },
                PatchOp::CreateNode {
                    node_id: 5,
                    kind: node_kind::VIDEO_TILE,
                    parent_id: 1,
                    index: 3,
                },
            ],
        );
        assert!(tree.apply_commit_bytes(&p_overflow).is_err());
        assert!(tree.get_node(4).is_none());

        // Destroy node 3 reclaims a slot
        tree.apply_commit_bytes(&encode_commit(
            2,
            0,
            &[PatchOp::DestroySubtree { node_id: 3 }],
        ))
        .unwrap();
        tree.apply_commit_bytes(&encode_commit(
            3,
            0,
            &[PatchOp::CreateNode {
                node_id: 6,
                kind: node_kind::VIDEO_TILE,
                parent_id: 1,
                index: 1,
            }],
        ))
        .unwrap();
        assert_eq!(tree.get_node(6).unwrap().kind, node_kind::VIDEO_TILE);
    }
}
