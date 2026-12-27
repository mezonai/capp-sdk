pub mod constants;
pub mod codec;
pub mod host_tree;
pub mod credits;

pub use codec::*;
pub use constants::*;
pub use credits::*;
pub use host_tree::*;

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
}
