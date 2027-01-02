use crate::ai::AiDifficulty;

pub const ELO_TEST_TOTAL_QUESTIONS: usize = 15;
pub const ELO_TEST_DECISION_INDICES: [usize; 4] = [3, 7, 11, 14];
pub const ELO_TEST_START_PUZZLE_RATING: f64 = 780.0;
pub const ELO_TEST_START_PUZZLE_RD: f64 = 460.0;

pub struct EloTestItem {
    pub id: &'static str,
    pub rating: i32,
    pub rd: i32,
    pub is_decision: bool,
    pub fen: &'static str,
    pub white_to_move: bool,
    pub setup_move: &'static str,
    pub solution: &'static [&'static str],
    pub motif: &'static str,
}

pub const ELO_TEST_BANK: &[EloTestItem] = &[
    EloTestItem { id: "lc_0OuiZ", rating: 548, rd: 84, is_decision: false, fen: "rq3rk1/pb1nb1pp/1pp1Nn2/8/3P4/2P3Q1/PP1N2PP/R1B2RK1 w - - 1 14", white_to_move: true, setup_move: "d8b8", solution: &["g3g7"], motif: "kingsideAttack, mate" },
    EloTestItem { id: "lc_1VSxW", rating: 570, rd: 84, is_decision: false, fen: "3r2k1/1b3ppp/pQ6/3p1P2/3P2n1/2N3q1/PP2r1B1/R5K1 w - - 0 27", white_to_move: true, setup_move: "e8e2", solution: &["b6d8", "e2e8", "d8e8"], motif: "hangingPiece, kingsideAttack" },
    EloTestItem { id: "lc_0Q172", rating: 578, rd: 81, is_decision: false, fen: "5r1k/p2RQ1pp/8/8/5q2/1P2N3/P5PP/7K b - - 6 30", white_to_move: false, setup_move: "d1d7", solution: &["f4f1", "e3f1", "f8f1"], motif: "backRankMate, endgame" },
    EloTestItem { id: "lc_0otm9", rating: 586, rd: 80, is_decision: false, fen: "r2qk2r/ppp1p2p/4P1p1/3nQ3/3p4/3P4/PP1K2PP/n5NR w kq - 0 16", white_to_move: true, setup_move: "f6d5", solution: &["e5h8"], motif: "hangingPiece, mate" },
    EloTestItem { id: "lc_070Zi", rating: 630, rd: 83, is_decision: false, fen: "8/6p1/3k1p1p/4qQ1P/4PKP1/8/8/8 w - - 1 64", white_to_move: true, setup_move: "e7e5", solution: &["f5e5", "f6e5", "f4f5"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_03ZLx", rating: 667, rd: 85, is_decision: false, fen: "8/2N1k1p1/3p3p/8/1r4P1/5K1P/8/8 w - - 1 41", white_to_move: true, setup_move: "f7e7", solution: &["c7d5", "e7e6", "d5b4"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_06TaJ", rating: 674, rd: 79, is_decision: false, fen: "8/R6p/8/2pB4/3b4/2k5/PR1r2PP/7K b - - 0 34", white_to_move: false, setup_move: "b8b2", solution: &["d2d1"], motif: "backRankMate, endgame" },
    EloTestItem { id: "lc_09RCH", rating: 698, rd: 81, is_decision: false, fen: "8/pb5p/1p3p1N/2b2N2/7P/P4kP1/5P2/4R1K1 b - - 1 31", white_to_move: false, setup_move: "a1e1", solution: &["c5f2", "g1h2", "f2e1"], motif: "advantage, endgame" },
    EloTestItem { id: "lc_04BWh", rating: 705, rd: 85, is_decision: true, fen: "8/1pkn3Q/2pb4/p3q3/8/8/PPB2RPP/7K b - - 0 30", white_to_move: false, setup_move: "f3f2", solution: &["e5e1", "f2f1", "e1f1"], motif: "endgame, fork" },
    EloTestItem { id: "lc_05xH6", rating: 708, rd: 80, is_decision: false, fen: "8/6kp/1r1p1r2/8/R3p3/P1Pb2P1/3R1PB1/6K1 b - - 1 33", white_to_move: false, setup_move: "a5a4", solution: &["b6b1", "g1h2", "f6h6"], motif: "advantage, endgame" },
    EloTestItem { id: "lc_00ghH", rating: 708, rd: 83, is_decision: true, fen: "5r1k/6p1/1Q2pq1p/P2P1r2/8/2P1R3/6PP/4R1K1 b - - 0 39", white_to_move: false, setup_move: "d4d5", solution: &["f5f1", "e1f1", "f6f1"], motif: "endgame, mate" },
    EloTestItem { id: "lc_0BwuV", rating: 716, rd: 79, is_decision: false, fen: "3r1rk1/pp3ppp/2p2q1n/4p1N1/2b4P/5P2/P1QN2P1/3R2K1 w - - 0 24", white_to_move: true, setup_move: "e6c4", solution: &["c2h7"], motif: "kingsideAttack, mate" },
    EloTestItem { id: "lc_02QUU", rating: 734, rd: 77, is_decision: true, fen: "4k3/4bppp/pp6/4P3/P2PP3/4K1P1/7P/2B5 b - - 4 28", white_to_move: false, setup_move: "f2e3", solution: &["e7g5", "e3e2", "g5c1"], motif: "advantage, bishopEndgame" },
    EloTestItem { id: "lc_05VUp", rating: 744, rd: 79, is_decision: false, fen: "5R2/p1p3r1/7k/3P2qr/8/1P1Q4/P4KP1/8 w - - 7 43", white_to_move: true, setup_move: "h7h6", solution: &["f8h8", "g7h7", "h8h7"], motif: "endgame, mate" },
    EloTestItem { id: "lc_03iwX", rating: 748, rd: 81, is_decision: true, fen: "8/8/8/KP6/5p1P/5k2/4bP2/8 w - - 1 50", white_to_move: true, setup_move: "e4f3", solution: &["b5b6", "e2d3", "b6b7"], motif: "advancedPawn, bishopEndgame" },
    EloTestItem { id: "lc_0p3b3", rating: 865, rd: 75, is_decision: false, fen: "5rk1/p4ppp/5qb1/2p5/2npP1P1/5PN1/PPQ3KP/R4R2 b - - 7 23", white_to_move: false, setup_move: "d2c2", solution: &["c4e3", "g2g1", "e3c2"], motif: "crushing, fork" },
    EloTestItem { id: "lc_0BXOg", rating: 953, rd: 75, is_decision: false, fen: "3r2k1/Bpp2ppp/8/3Nb3/2P5/P4qPP/1P2rP2/1K1Q3R w - - 5 24", white_to_move: true, setup_move: "d6e5", solution: &["d5e7", "g8f8", "d1d8"], motif: "discoveredAttack, kingsideAttack" },
    EloTestItem { id: "lc_0ZrWS", rating: 964, rd: 75, is_decision: false, fen: "8/1R6/5Kpk/3p4/6PP/b4P2/8/1q2r3 w - - 0 42", white_to_move: true, setup_move: "b2b1q", solution: &["g4g5", "h6h5", "b7h7"], motif: "endgame, mate" },
    EloTestItem { id: "lc_0Opmu", rating: 969, rd: 75, is_decision: false, fen: "r6k/5Q1p/p1N2pp1/1pn5/8/2P1q3/PP4PP/7K w - - 0 28", white_to_move: true, setup_move: "g7f6", solution: &["f7f6", "h8g8", "c6e7", "e3e7", "f6e7"], motif: "advantage, endgame" },
    EloTestItem { id: "lc_084gV", rating: 1011, rd: 75, is_decision: false, fen: "6k1/p5p1/1n6/8/2PQ2qp/3P1NN1/P5K1/8 b - - 0 41", white_to_move: false, setup_move: "c5d4", solution: &["g4g3", "g2h1", "g3f3"], motif: "crushing, deflection" },
    EloTestItem { id: "lc_04sGR", rating: 1049, rd: 75, is_decision: false, fen: "r1b4r/1p1p1p2/p1n1kbpp/4pN2/2P1P3/5N2/PP3PPP/2KR1B1R w - - 0 15", white_to_move: true, setup_move: "g7g6", solution: &["d1d6"], motif: "hookMate, mate" },
    EloTestItem { id: "lc_05Pzc", rating: 1065, rd: 75, is_decision: true, fen: "rnb2rk1/pp4pp/2p5/3p1p2/3Pn2q/2NBPP2/PP4PN/R1BQR1K1 b - - 0 13", white_to_move: false, setup_move: "f1h2", solution: &["h4f2", "g1h1", "e4g3"], motif: "kingsideAttack, mate" },
    EloTestItem { id: "lc_01pl8", rating: 1069, rd: 75, is_decision: false, fen: "3r4/pR4p1/2p2N1k/4p2p/2B1Pn1N/1P6/P1P2PPP/3R2K1 b - - 0 31", white_to_move: false, setup_move: "d7f6", solution: &["d8d1", "c4f1", "f4e2", "g1h1", "d1f1"], motif: "backRankMate, deflection" },
    EloTestItem { id: "lc_02HLs", rating: 1078, rd: 75, is_decision: true, fen: "8/6k1/8/3Bq3/2p5/2P2Rp1/1P4P1/5R1K b - - 0 43", white_to_move: false, setup_move: "f7d5", solution: &["e5h5", "h1g1", "h5h2"], motif: "endgame, fork" },
    EloTestItem { id: "lc_0AOVc", rating: 1096, rd: 75, is_decision: false, fen: "2RQ4/5pkp/6p1/8/4P3/7n/4rr1P/3R3K b - - 10 35", white_to_move: false, setup_move: "g1h1", solution: &["f2h2"], motif: "endgame, mate" },
    EloTestItem { id: "lc_03c5v", rating: 1099, rd: 75, is_decision: true, fen: "r4nk1/p4q2/2p1p1pQ/2ppP3/5r2/6R1/PPP4P/6RK w - - 2 27", white_to_move: true, setup_move: "a4f4", solution: &["g3g6", "f8g6", "g1g6", "f7g6", "h6g6"], motif: "crushing, exposedKing" },
    EloTestItem { id: "lc_00Aas", rating: 1128, rd: 75, is_decision: false, fen: "3r1rk1/1p2q1pp/5p2/8/1P1n4/6Q1/PPBB1PPP/R4RK1 b - - 0 20", white_to_move: false, setup_move: "d1c2", solution: &["d4e2", "g1h1", "e2g3", "f2g3", "d8d2"], motif: "crushing, fork" },
    EloTestItem { id: "lc_02Zr8", rating: 1165, rd: 75, is_decision: false, fen: "2k5/p1p2ppp/2R5/8/8/6Pb/PPQ1qb1P/R6K b - - 1 22", white_to_move: false, setup_move: "g1h1", solution: &["e2f3"], motif: "endgame, mate" },
    EloTestItem { id: "lc_01mxD", rating: 1173, rd: 75, is_decision: false, fen: "rn3rk1/p1b2ppp/1p1qp3/1P1p2n1/3P4/PN1QPN2/5PPP/R3BRK1 b - - 0 17", white_to_move: false, setup_move: "b4b5", solution: &["g5f3", "g2f3", "d6h2"], motif: "kingsideAttack, mate" },
    EloTestItem { id: "lc_00ICz", rating: 1181, rd: 75, is_decision: false, fen: "2k3r1/1p1q3p/1p2p3/1NbpQr2/P1p2P2/6P1/6KP/R4R2 w - - 1 32", white_to_move: true, setup_move: "f8f5", solution: &["b5a7", "c8d8", "e5b8", "d8e7", "b8g8"], motif: "crushing, middlegame" },
    EloTestItem { id: "lc_00Bul", rating: 1191, rd: 75, is_decision: true, fen: "rnbqk2r/pp3ppp/5n2/4N3/2p5/2P5/P1PPQPPP/R1B1K2R w KQkq - 0 9", white_to_move: true, setup_move: "d5c4", solution: &["e5c6", "c8e6", "c6d8"], motif: "advantage, discoveredAttack" },
    EloTestItem { id: "lc_014p4", rating: 1230, rd: 75, is_decision: false, fen: "3rn2r/pp1q1pkp/2B1b1p1/1Np1p3/8/4N1P1/PP1QPP1P/R2R2K1 b - - 0 18", white_to_move: false, setup_move: "g2c6", solution: &["d7d2", "d1d2", "d8d2"], motif: "crushing, middlegame" },
    EloTestItem { id: "lc_00ZSd", rating: 1250, rd: 74, is_decision: true, fen: "2R5/5pk1/pb4p1/1p1q4/3P1P1p/P3r2P/1PQ3P1/3R3K b - - 7 45", white_to_move: false, setup_move: "g1h1", solution: &["e3h3", "h1g1", "b6d4", "d1d4", "d5d4"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_015mX", rating: 1258, rd: 75, is_decision: false, fen: "r3k2r/1ppqb2p/p1b1N3/3pPp2/3P2Q1/2P5/PP4PP/RNB3K1 w kq - 0 15", white_to_move: true, setup_move: "g6f5", solution: &["g4h5"], motif: "mate, mateIn1" },
    EloTestItem { id: "lc_00tB9", rating: 1277, rd: 75, is_decision: true, fen: "1k1r3r/1Bq1b1p1/p2p4/2n1p1P1/4P3/4BP2/1PPQN3/2KR3R b - - 0 24", white_to_move: false, setup_move: "d5b7", solution: &["c5b3", "c1b1", "b3d2"], motif: "advantage, middlegame" },
    EloTestItem { id: "lc_02O8w", rating: 1292, rd: 74, is_decision: false, fen: "2R2rk1/5pp1/p5np/b2p4/3P4/Pq1BPN2/1P3QPP/3R2K1 b - - 0 26", white_to_move: false, setup_move: "c2c8", solution: &["b3d1", "f2f1", "d1f1", "g1f1", "f8c8"], motif: "advantage, fork" },
    EloTestItem { id: "lc_003S3", rating: 1319, rd: 75, is_decision: true, fen: "1r3k1r/pNqnppb1/6pn/2p3Np/7P/2P2Q2/PP3PP1/R1B1K2R w KQ - 3 16", white_to_move: true, setup_move: "a8b8", solution: &["g5e6", "f8g8", "e6c7"], motif: "advantage, middlegame" },
    EloTestItem { id: "lc_01VQD", rating: 1330, rd: 75, is_decision: false, fen: "r1b2rk1/ppp2p1p/6p1/1N1P2q1/1PPbBp2/6P1/1P2Q1P1/R1B2R1K b - - 0 18", white_to_move: false, setup_move: "h2g3", solution: &["g5h6", "e2h5", "h6h5"], motif: "mate, mateIn2" },
    EloTestItem { id: "lc_0040n", rating: 1331, rd: 74, is_decision: true, fen: "r7/p2k1pp1/p1p1pn2/3p4/3P4/P3PQp1/1PP2P1R/2K5 b - - 0 20", white_to_move: false, setup_move: "h1h2", solution: &["g3h2", "f3h3", "f6g4"], motif: "advancedPawn, advantage" },
    EloTestItem { id: "lc_01PBg", rating: 1348, rd: 75, is_decision: false, fen: "5r2/2p2pbk/4p1p1/7p/1q3P1n/pP3Q2/P5P1/1BBR3K w - - 0 29", white_to_move: true, setup_move: "f5h4", solution: &["f3h5", "h7g8", "h5h4"], motif: "advantage, middlegame" },
    EloTestItem { id: "lc_01X6J", rating: 1372, rd: 75, is_decision: false, fen: "r1b1qknQ/6p1/6P1/p2p1NR1/5P2/1P2p3/P1P4P/4R2K b - - 0 32", white_to_move: false, setup_move: "d4f5", solution: &["e8e4", "h1g1", "c8f5"], motif: "advantage, intermezzo" },
    EloTestItem { id: "lc_01Gqt", rating: 1393, rd: 74, is_decision: false, fen: "4Q3/6bk/6pp/pp6/8/P2qBP1P/1P6/K1R5 b - - 0 37", white_to_move: false, setup_move: "a2a3", solution: &["d3a3", "a1b1", "a3b2"], motif: "endgame, mate" },
    EloTestItem { id: "lc_017zX", rating: 1418, rd: 74, is_decision: false, fen: "6qk/1p4p1/B1n2rQp/3p4/8/2P2P2/P6P/6RK w - - 1 30", white_to_move: true, setup_move: "f8f6", solution: &["g6f6", "g7f6", "g1g8", "h8g8", "a6b7"], motif: "crushing, discoveredAttack" },
    EloTestItem { id: "lc_00ofO", rating: 1446, rd: 75, is_decision: false, fen: "8/6pp/2p1kp2/P1Bpn3/1P6/7P/r4PP1/4R1K1 w - - 3 32", white_to_move: true, setup_move: "f7e6", solution: &["f2f4", "e6f5", "f4e5"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_01Btz", rating: 1458, rd: 74, is_decision: false, fen: "2r1k2r/1p2bppp/1q1p4/p2Pp1P1/P4n1P/1N3P2/1PPQ4/2KR1B1R b k - 0 17", white_to_move: false, setup_move: "a2a4", solution: &["b6b3", "f1b5", "e8f8"], motif: "advantage, defensiveMove" },
    EloTestItem { id: "lc_0000D", rating: 1460, rd: 75, is_decision: true, fen: "5rk1/1p3ppp/pq1Q1b2/8/8/1P3N2/P4PPP/3R2K1 b - - 3 27", white_to_move: false, setup_move: "d3d6", solution: &["f8d8", "d6d8", "f6d8"], motif: "advantage, endgame" },
    EloTestItem { id: "lc_00IUT", rating: 1510, rd: 73, is_decision: false, fen: "1r2r1k1/ppp1q1pp/4b3/4P3/1Q1R1P2/8/P5PP/R1B3K1 b - - 0 19", white_to_move: false, setup_move: "d1d4", solution: &["c7c5", "b4a3", "c5d4", "a3e7", "e8e7"], motif: "crushing, fork" },
    EloTestItem { id: "lc_012wC", rating: 1543, rd: 75, is_decision: false, fen: "r2q1rk1/pbpn1p1n/1p1bp2Q/8/8/1B1P1NN1/PPP2PPP/R3K2R w KQ - 1 13", white_to_move: true, setup_move: "f6h7", solution: &["g3h5", "d8f6", "h5f6"], motif: "advantage, kingsideAttack" },
    EloTestItem { id: "lc_00AFG", rating: 1560, rd: 75, is_decision: true, fen: "r4rk1/5ppp/p3bp2/2q2N1Q/Ppp5/8/1PP2PPP/R2R2K1 w - - 0 22", white_to_move: true, setup_move: "c7c5", solution: &["f5h6", "g7h6", "h5c5"], motif: "advantage, discoveredAttack" },
    EloTestItem { id: "lc_01YV3", rating: 1572, rd: 75, is_decision: false, fen: "1r4k1/p3R2p/3p2pQ/3q4/3b4/3p4/PP3rPP/1RB4K w - - 0 23", white_to_move: true, setup_move: "f8f2", solution: &["h6h7", "g8f8", "c1h6", "d4g7", "h7g7"], motif: "mate, mateIn3" },
    EloTestItem { id: "lc_01T20", rating: 1597, rd: 74, is_decision: false, fen: "8/5pk1/P4b2/6p1/6Pp/3R3K/R1P1r2P/8 b - - 0 45", white_to_move: false, setup_move: "a5a6", solution: &["f6e5", "d3g3", "h4g3"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_01Fbm", rating: 1621, rd: 75, is_decision: false, fen: "4r1k1/4rp1p/p2p2pP/1pqP2P1/3b1B2/PP6/2PQ1R2/1K3R2 w - - 1 30", white_to_move: true, setup_move: "c4c5", solution: &["f4d6", "c5c3", "d2c3"], motif: "crushing, middlegame" },
    EloTestItem { id: "lc_00aG8", rating: 1637, rd: 74, is_decision: false, fen: "1r3k2/p4ppp/2r5/5N2/P2P4/8/2P2PPP/3Q2K1 b - - 4 23", white_to_move: false, setup_move: "d6f5", solution: &["c6b6", "g1f1", "b6b1", "d1b1", "b8b1"], motif: "advantage, endgame" },
    EloTestItem { id: "lc_00DII", rating: 1637, rd: 75, is_decision: true, fen: "2rr2k1/p5p1/1p5p/2pq1p1P/8/P4QR1/5PP1/4R1K1 w - - 0 32", white_to_move: true, setup_move: "c4d5", solution: &["e1e8", "g8f7", "f3d5", "d8d5", "e8c8"], motif: "advantage, endgame" },
    EloTestItem { id: "lc_01ctt", rating: 1662, rd: 73, is_decision: false, fen: "8/ppp1kpp1/3b2np/3p3b/3P1B2/2P4P/PPBN1PP1/5K2 w - - 1 24", white_to_move: true, setup_move: "e5g6", solution: &["f4d6", "e7d6", "g2g4", "g6f4", "g4h5"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_002Uy", rating: 1666, rd: 75, is_decision: true, fen: "8/8/1p6/k7/P7/1KR4r/8/8 b - - 27 64", white_to_move: false, setup_move: "c4c3", solution: &["h3c3", "b3c3", "a5a4", "c3b2", "a4b4"], motif: "crushing, defensiveMove" },
    EloTestItem { id: "lc_00ZDZ", rating: 1702, rd: 75, is_decision: false, fen: "8/pp4k1/2p3p1/3nRr2/3P1PK1/2P5/PP6/5R2 b - - 0 36", white_to_move: false, setup_move: "g3g4", solution: &["f5e5", "d4e5", "d5e3", "g4f3", "e3f1"], motif: "advantage, endgame" },
    EloTestItem { id: "lc_00IUW", rating: 1708, rd: 74, is_decision: true, fen: "8/2p1r1kp/5pp1/3P3r/4P3/2N1QbPq/PPP2R1P/5RK1 b - - 4 23", white_to_move: false, setup_move: "a7e3", solution: &["h3g3", "h2g3", "h5h1"], motif: "clearance, kingsideAttack" },
    EloTestItem { id: "lc_01FmQ", rating: 1718, rd: 75, is_decision: false, fen: "3r2k1/2B1P1pp/1Q3p2/2b5/P3n3/5N2/2q2PPP/5RK1 b - - 0 32", white_to_move: false, setup_move: "e6e7", solution: &["c2f2", "f1f2", "d8d1", "f3e1", "d1e1"], motif: "mate, mateIn3" },
    EloTestItem { id: "lc_015JI", rating: 1731, rd: 74, is_decision: false, fen: "4r3/pp3kp1/5q2/3P3R/2Q5/2b3PP/P4P1K/3R4 b - - 2 34", white_to_move: false, setup_move: "e2c4", solution: &["f6f2", "h2h1", "f2f3"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_00gym", rating: 1761, rd: 74, is_decision: false, fen: "r2qkb1r/pp2pppp/3p1n2/4n3/4b1PN/2PB3P/PP3P2/RNBQK2R w KQkq - 0 12", white_to_move: true, setup_move: "g6e4", solution: &["d3e4", "f6e4", "d1a4", "e5c6", "a4e4"], motif: "advantage, fork" },
    EloTestItem { id: "lc_006om", rating: 1783, rd: 74, is_decision: true, fen: "1r3k2/5p1p/2p1pp2/P2n4/r3N3/P4PK1/2R2P1P/2R5 w - - 10 30", white_to_move: true, setup_move: "c4a4", solution: &["e4c5", "a4a5", "c5d7", "f8g7", "d7b8"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_016rF", rating: 1803, rd: 75, is_decision: false, fen: "r5k1/pppb2p1/1bnp1q2/6N1/8/2NQ2B1/PP4PP/7K w - - 0 20", white_to_move: true, setup_move: "f8f6", solution: &["d3h7", "g8f8", "h7h8", "f8e7", "c3d5"], motif: "kingsideAttack, mate" },
    EloTestItem { id: "lc_00dqP", rating: 1839, rd: 75, is_decision: false, fen: "r1b2rk1/5p1p/p3pq2/1p1p4/7n/1P5P/P1P1QPB1/1K1R2R1 w - - 0 22", white_to_move: true, setup_move: "f4f6", solution: &["g2d5", "h4g6", "d5a8"], motif: "advantage, discoveredAttack" },
    EloTestItem { id: "lc_007en", rating: 1862, rd: 75, is_decision: false, fen: "rn3rk1/4pp1p/3p2pB/2q4P/3QP1b1/Pp6/1P2B3/1K1R2NR b - - 0 20", white_to_move: false, setup_move: "e3d4", solution: &["c5c2", "b1a1", "a8a3", "b2a3", "c2a2"], motif: "mate, mateIn3" },
    EloTestItem { id: "lc_00IYg", rating: 1880, rd: 75, is_decision: true, fen: "r1b2r2/pp2n1p1/1qn1ppk1/3pP1N1/3P3P/P7/1P1Q1PP1/RN2K2R w KQ - 0 14", white_to_move: true, setup_move: "f7f6", solution: &["h4h5", "g6h6", "g5e6", "h6h7", "e6f8"], motif: "advantage, discoveredAttack" },
    EloTestItem { id: "lc_00ttk", rating: 1901, rd: 75, is_decision: true, fen: "6k1/ppqn1rp1/2p3Qp/3p1N2/3P1bP1/2P2N1P/PP3P2/R5K1 b - - 5 21", white_to_move: false, setup_move: "d2f3", solution: &["d7f8", "g6h5", "g7g6"], motif: "advantage, middlegame" },
    EloTestItem { id: "lc_00FF5", rating: 1926, rd: 75, is_decision: false, fen: "r3k3/ppp2p2/1b1p3p/4p2r/2B1P1bq/P1PP1P2/1P4PQ/RN3R1K w q - 3 19", white_to_move: true, setup_move: "e7h4", solution: &["c4f7", "e8e7", "f7h5"], motif: "attackingF2F7, crushing" },
    EloTestItem { id: "lc_00cxg", rating: 1948, rd: 75, is_decision: true, fen: "r2qk2r/1p2bp2/p2pp1p1/8/4b2P/4B3/PPPQB3/2K3RR w kq - 0 18", white_to_move: true, setup_move: "g7g6", solution: &["d2d4", "e4h1", "d4h8", "e8d7", "h8d8"], motif: "advantage, fork" },
    EloTestItem { id: "lc_00VNr", rating: 1954, rd: 75, is_decision: true, fen: "5rk1/npp3p1/p3Rr1p/2b5/3N4/4B2P/PPP2PP1/R5K1 b - - 0 22", white_to_move: false, setup_move: "e4e6", solution: &["c5d4", "e6f6", "d4f6", "e3a7", "b7b6"], motif: "crushing, defensiveMove" },
    EloTestItem { id: "lc_01Vce", rating: 1963, rd: 73, is_decision: false, fen: "2r4r/6b1/8/1b1pPQ2/2p2P1k/4P3/PP1B3q/2K5 w - - 8 34", white_to_move: true, setup_move: "h5h4", solution: &["d2e1", "h2g3", "f5g5", "h4h3", "g5g3"], motif: "mate, mateIn3" },
    EloTestItem { id: "lc_02ERf", rating: 1970, rd: 75, is_decision: false, fen: "r1r3k1/pp3pp1/2n1bb1p/8/1P1BB3/P4N1P/5PP1/2RR2K1 b - - 4 22", white_to_move: false, setup_move: "e3d4", solution: &["c6d4", "c1c8", "a8c8", "f3d4", "c8d8"], motif: "advantage, middlegame" },
    EloTestItem { id: "lc_02rnG", rating: 1984, rd: 74, is_decision: false, fen: "r2qr1k1/p4p1p/2Q1b1pB/1BP1b3/4p3/8/P4PPP/2R2RK1 b - - 5 18", white_to_move: false, setup_move: "e2b5", solution: &["d8h4", "g2g3", "h4h6"], motif: "crushing, middlegame" },
    EloTestItem { id: "lc_02fT9", rating: 2005, rd: 75, is_decision: false, fen: "r2q1rk1/p1p3pp/1pnp4/bN2pn2/P1P5/5NB1/5PPP/1R1Q1RK1 w - - 0 17", white_to_move: true, setup_move: "e7f5", solution: &["d1d5", "g8h8", "d5c6", "a7a6", "b5a3"], motif: "advantage, defensiveMove" },
    EloTestItem { id: "lc_01pSj", rating: 2012, rd: 75, is_decision: false, fen: "8/5k2/8/2N1p1p1/1P2Pn1p/2P2P1P/5RPK/1r6 b - - 5 37", white_to_move: false, setup_move: "g1h2", solution: &["f4h5", "g2g3", "h4g3", "h2g2", "g3f2"], motif: "advancedPawn, crushing" },
    EloTestItem { id: "lc_031pl", rating: 2078, rd: 75, is_decision: false, fen: "2rq1r1k/1p4pp/p7/2b1R3/3BQ3/7P/PP3PP1/6K1 w - - 0 25", white_to_move: true, setup_move: "e7c5", solution: &["e5h5", "h8g8", "e4h7"], motif: "crushing, middlegame" },
    EloTestItem { id: "lc_01Xw1", rating: 2083, rd: 75, is_decision: false, fen: "r2q3r/3b1pk1/p2p1n2/npp1pPN1/4P1PQ/PBPP3P/2P5/R4RK1 w - - 3 20", white_to_move: true, setup_move: "f8h8", solution: &["g5e6", "d7e6", "h4g5", "g7f8", "f5e6"], motif: "clearance, crushing" },
    EloTestItem { id: "lc_000qP", rating: 2087, rd: 74, is_decision: true, fen: "8/7R/8/5p2/4bk1P/8/2r5/5KR1 b - - 8 51", white_to_move: false, setup_move: "f2f1", solution: &["f4f3", "f1e1", "c2c1", "e1d2", "c1g1"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_00XbN", rating: 2117, rd: 75, is_decision: true, fen: "6k1/R4p1p/6P1/3p4/8/2b5/1r3rPP/5RK1 w - - 0 27", white_to_move: true, setup_move: "e2f2", solution: &["g6f7", "g8f8", "a7a8"], motif: "advancedPawn, advantage" },
    EloTestItem { id: "lc_01R41", rating: 2122, rd: 74, is_decision: false, fen: "4r2k/6bp/p1bp2p1/1p2q3/1P2Pr2/2N2QP1/1BP2n1P/2K1R2R w - - 0 27", white_to_move: true, setup_move: "f8f4", solution: &["g3f4", "e5d4", "c3d1"], motif: "crushing, middlegame" },
    EloTestItem { id: "lc_01oWi", rating: 2140, rd: 73, is_decision: false, fen: "8/p7/8/1PP1p3/4K3/2b3k1/8/8 w - - 0 49", white_to_move: true, setup_move: "g4g3", solution: &["b5b6", "a7b6", "c5c6"], motif: "bishopEndgame, crushing" },
    EloTestItem { id: "lc_00ZvN", rating: 2166, rd: 75, is_decision: true, fen: "8/8/8/4k1pp/5p2/4KPPP/8/8 w - - 0 36", white_to_move: true, setup_move: "f5f4", solution: &["g3f4", "g5f4", "e3d3", "e5f6", "h3h4"], motif: "crushing, defensiveMove" },
    EloTestItem { id: "lc_01kVV", rating: 2173, rd: 74, is_decision: false, fen: "2r5/1Qpq1k1p/1p1p2p1/4pn2/8/4N2P/P1Pr1PP1/R4RK1 w - - 12 28", white_to_move: true, setup_move: "d4d2", solution: &["e3c4", "d2c2", "c4b6", "c8b8", "b7b8"], motif: "advantage, middlegame" },
    EloTestItem { id: "lc_0EbxV", rating: 2202, rd: 75, is_decision: false, fen: "1r3rk1/4qpp1/b3p2b/p2pP2P/3B2Q1/2P3R1/P4RB1/6K1 w - - 5 35", white_to_move: true, setup_move: "c8b8", solution: &["f2f6", "a6e2", "g4e2"], motif: "advantage, middlegame" },
    EloTestItem { id: "lc_0KM0e", rating: 2216, rd: 75, is_decision: false, fen: "r4rk1/pppq1ppp/3p4/2bPp1B1/4P3/P4P1P/1PP2P2/R1Q1K2R w KQ - 1 15", white_to_move: true, setup_move: "e6d7", solution: &["g5f6", "d7d8", "f6d8"], motif: "crushing, middlegame" },
    EloTestItem { id: "lc_0MtiM", rating: 2225, rd: 75, is_decision: false, fen: "2k3r1/pppn1p1p/5p1r/5P2/P3R3/2Q3N1/1PP2qPP/4R2K b - - 2 27", white_to_move: false, setup_move: "a1e1", solution: &["d7e5", "e1f1", "f2g3", "c3g3", "g8g3"], motif: "advantage, middlegame" },
    EloTestItem { id: "lc_0ApKq", rating: 2253, rd: 75, is_decision: false, fen: "8/5p2/1pk2p2/p2p1P1p/2PP1KpP/PP4P1/8/8 b - - 3 41", white_to_move: false, setup_move: "e3f4", solution: &["a5a4", "b3a4", "d5c4", "f4e4", "c6d6"], motif: "crushing, defensiveMove" },
    EloTestItem { id: "lc_01DT3", rating: 2272, rd: 75, is_decision: true, fen: "8/6bp/6p1/Nkp5/1p6/1PB3P1/P4P1P/6K1 b - - 0 28", white_to_move: false, setup_move: "a1c3", solution: &["b4c3", "a5c4", "b5b4", "c4e3", "b4a3"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_0DcfB", rating: 2320, rd: 75, is_decision: true, fen: "5rk1/1b5p/pq4p1/1p6/4NP2/1P1P2R1/5r1P/3R2QK w - - 2 34", white_to_move: true, setup_move: "b8f8", solution: &["g3f3", "f2f3", "g1b6"], motif: "advantage, middlegame" },
    EloTestItem { id: "lc_0yzdv", rating: 2327, rd: 75, is_decision: false, fen: "r7/pp3p1k/5p2/5P1p/3pp3/PB1P1q2/1PP1Q3/R2K4 b - - 7 38", white_to_move: false, setup_move: "e1e2", solution: &["a8g8", "e2f3", "e4f3", "d1d2", "g8g2"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_0cBAy", rating: 2338, rd: 75, is_decision: false, fen: "8/1p5p/4k1p1/p5P1/Pr1R3P/4PPK1/8/8 b - - 0 35", white_to_move: false, setup_move: "f2f3", solution: &["b4d4", "e3d4", "b7b5"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_04g9x", rating: 2352, rd: 75, is_decision: true, fen: "3r3k/pp4pp/8/1Q1pN3/P2P1PPq/2r4P/4R1K1/8 w - - 5 46", white_to_move: true, setup_move: "c7c3", solution: &["e5f3", "h4f6", "e2e8", "f6f8", "e8f8"], motif: "advantage, clearance" },
    EloTestItem { id: "lc_0bnNR", rating: 2378, rd: 75, is_decision: false, fen: "2k5/p5q1/4p3/1ppr1p2/3n4/4Q3/P2R1PPP/4R1K1 b - - 1 26", white_to_move: false, setup_move: "e4e3", solution: &["d5e5", "e3e5", "d4f3", "g1h1", "f3e5"], motif: "advantage, attraction" },
    EloTestItem { id: "lc_1sjPz", rating: 2401, rd: 75, is_decision: false, fen: "5rk1/r1p2pp1/6np/p2Ppq2/2B5/1P3N1P/P4PK1/R2QR3 b - - 0 24", white_to_move: false, setup_move: "h2g2", solution: &["g6f4", "g2g1", "f5g6"], motif: "crushing, middlegame" },
    EloTestItem { id: "lc_0G361", rating: 2401, rd: 75, is_decision: true, fen: "1R1r1bk1/5p1p/4p1p1/2p5/2Q2B2/2P2P1P/P4PK1/4q3 b - - 10 29", white_to_move: false, setup_move: "b3b8", solution: &["d8d1", "b8f8", "g8f8", "c4c5", "f8g8"], motif: "crushing, defensiveMove" },
    EloTestItem { id: "lc_3FxtV", rating: 2407, rd: 75, is_decision: false, fen: "4rr1k/p4ppP/2p5/2P4b/5B2/6R1/q1P2QP1/5BK1 w - - 2 29", white_to_move: true, setup_move: "g4h5", solution: &["f4h6", "a2b2", "h6g7", "b2g7", "g3g7"], motif: "advantage, fork" },
    EloTestItem { id: "lc_3a6DR", rating: 2427, rd: 75, is_decision: false, fen: "8/8/1p2p3/p1ppP3/P2P1k2/1PPK4/8/8 b - - 0 43", white_to_move: false, setup_move: "a2a4", solution: &["c5d4", "d3d4", "f4f5", "b3b4", "f5f4"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_3cudu", rating: 2451, rd: 73, is_decision: false, fen: "2k5/2P5/p2K4/Bp6/1P2p1p1/P4b2/5P2/8 b - - 1 53", white_to_move: false, setup_move: "e5d6", solution: &["e4e3", "f2e3", "f3e4", "a5b6", "g4g3"], motif: "advantage, bishopEndgame" },
    EloTestItem { id: "lc_02eak", rating: 2507, rd: 85, is_decision: true, fen: "3Q4/1N4pk/p2P3p/1b3p2/3q4/P3R2P/2P2KP1/8 b - - 1 37", white_to_move: false, setup_move: "e1e3", solution: &["d4d2", "f2f3", "b5c6", "f3f4", "d2d4"], motif: "crushing, endgame" },
    EloTestItem { id: "lc_05ZV5", rating: 2510, rd: 84, is_decision: false, fen: "8/8/3k4/1P2ppp1/2K4p/5PP1/7P/8 w - - 0 37", white_to_move: true, setup_move: "h5h4", solution: &["g3g4", "e5e4", "g4f5", "e4f3", "c4d3"], motif: "crushing, defensiveMove" },
    EloTestItem { id: "lc_05UHJ", rating: 2515, rd: 80, is_decision: false, fen: "4r2k/3q2p1/5bbp/2p1N1n1/2P5/1Q1P2NP/P3R1P1/4R1K1 b - - 0 29", white_to_move: false, setup_move: "f3e5", solution: &["f6e5", "e2e5", "e8e5", "b3b8", "e5e8"], motif: "advantage, middlegame" },
    EloTestItem { id: "lc_097kn", rating: 2538, rd: 78, is_decision: false, fen: "4r1k1/pp2n1p1/q5Np/2p5/3PQ3/2P3Pb/PP1B1K1P/4R3 b - - 2 23", white_to_move: false, setup_move: "e5g6", solution: &["a6g6", "e4g6", "e8f8", "f2e2", "e7g6"], motif: "advantage, intermezzo" },
    EloTestItem { id: "lc_01Bxs", rating: 2542, rd: 82, is_decision: true, fen: "r2q1rk1/3b1pbp/pppQ4/5P2/3B2n1/1BN5/PPP3PP/R4RK1 b - - 1 17", white_to_move: false, setup_move: "c5d4", solution: &["d8b8", "b3f7", "f8f7", "d6b8", "a8b8"], motif: "advantage, middlegame" },
    EloTestItem { id: "lc_01uWs", rating: 2604, rd: 79, is_decision: false, fen: "2kr3r/bpp2pp1/2pqbn2/P6p/1N2P3/2PP3P/4BPP1/R1BQK2R b KQ - 0 14", white_to_move: false, setup_move: "c2b4", solution: &["f6e4", "d3e4", "d6c5", "e1g1", "d8d1"], motif: "crushing, discoveredAttack" },
    EloTestItem { id: "lc_03yEO", rating: 2616, rd: 82, is_decision: false, fen: "r6k/5Qp1/7p/p4N2/6n1/8/Pq3PPP/3R2K1 b - - 2 34", white_to_move: false, setup_move: "e6f7", solution: &["b2f2", "g1h1", "a8g8", "f5h6", "g7h6"], motif: "advantage, endgame" },
    EloTestItem { id: "lc_0Lfkj", rating: 2626, rd: 85, is_decision: false, fen: "7r/1b2kppp/p3p3/1p2b3/8/P3B1QP/1q4P1/1B1R2K1 w - - 2 29", white_to_move: true, setup_move: "d8e7", solution: &["g3g5", "e5f6", "g5c5", "e7e8", "b1e4"], motif: "crushing, middlegame" },
    EloTestItem { id: "lc_01uCs", rating: 2642, rd: 82, is_decision: true, fen: "1r5r/2p2ppp/Q5b1/5k2/4p3/2P5/P1PR1PqP/2K3NR w - - 0 18", white_to_move: true, setup_move: "g5g2", solution: &["d2d5", "f5g4", "a6e2", "g4h4", "e2e1"], motif: "advantage, middlegame" },
    EloTestItem { id: "lc_0BuCo", rating: 2663, rd: 80, is_decision: false, fen: "8/6k1/1p1p1pp1/3P4/2PqP1QP/2n3P1/2B3K1/8 b - - 9 41", white_to_move: false, setup_move: "e2g4", solution: &["d4d2", "g2h3", "c3e2"], motif: "crushing, endgame" },
];

fn interp(x: f64, anchors: &[(f64, f64)]) -> f64 {
    if x <= anchors[0].0 { return anchors[0].1; }
    let last = anchors[anchors.len() - 1];
    if x >= last.0 { return last.1; }
    for w in anchors.windows(2) {
        let (x0, y0) = w[0];
        let (x1, y1) = w[1];
        if x >= x0 && x <= x1 {
            return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
        }
    }
    last.1
}

const PUZZLE_TO_REAL: &[(f64, f64)] = &[
    (500.0, 350.0), (780.0, 500.0), (1000.0, 630.0), (1250.0, 780.0), (1500.0, 950.0),
    (1750.0, 1120.0), (2000.0, 1330.0), (2250.0, 1580.0), (2500.0, 1860.0), (2700.0, 2090.0), (2900.0, 2250.0),
];
const CC_TO_LICHESS: &[(f64, f64)] = &[
    (350.0, 680.0), (500.0, 860.0), (800.0, 1180.0), (1000.0, 1380.0), (1200.0, 1560.0),
    (1500.0, 1800.0), (1800.0, 2030.0), (2100.0, 2260.0), (2250.0, 2380.0),
];
const CC_TO_FIDE: &[(f64, f64)] = &[
    (800.0, 1020.0), (1000.0, 1180.0), (1200.0, 1350.0), (1500.0, 1580.0),
    (1800.0, 1820.0), (2100.0, 2080.0), (2250.0, 2210.0),
];

pub fn puzzle_to_real_elo(pr: f64) -> i32 {
    (interp(pr, PUZZLE_TO_REAL) + 0.5) as i32
}

pub fn puzzle_rd_to_margin(rd: f64) -> i32 {
    (rd * 0.78 + 0.5).clamp(55.0, 240.0) as i32
}

pub fn estimate_external_ratings(real_elo: i32) -> (i32, i32, Option<i32>) {
    let cc = real_elo.clamp(350, 2250) as f64;
    let lichess = (interp(cc, CC_TO_LICHESS) + 0.5) as i32;
    let fide = if real_elo >= 800 { Some((interp(cc, CC_TO_FIDE) + 0.5) as i32) } else { None };
    (cc as i32, lichess, fide)
}

pub fn elo_test_badge(elo: i32) -> (&'static str, &'static str, AiDifficulty) {
    if elo < 650 { ("\u{1F331}", "Chess Beginner", AiDifficulty::Easy) }
    else if elo < 950 { ("\u{1F423}", "Novice Player", AiDifficulty::Medium) }
    else if elo < 1250 { ("\u{1F98A}", "Intermediate Club", AiDifficulty::Medium) }
    else if elo < 1550 { ("\u{1F981}", "Advanced Club", AiDifficulty::Hard) }
    else if elo < 1850 { ("\u{1F989}", "Tournament Expert", AiDifficulty::Hard) }
    else { ("\u{1F409}", "Master / GM Tier", AiDifficulty::Master) }
}

pub fn update_glicko2(puzzle_r: f64, puzzle_rd: f64, item_r: f64, item_rd: f64, score: f64) -> (f64, f64, i32, i32) {
    let scale = 173.7178;
    let sigma = 0.06;
    let s = score.clamp(0.0, 1.0);
    let mu = (puzzle_r.clamp(500.0, 2900.0) - 1500.0) / scale;
    let phi = puzzle_rd.clamp(65.0, 480.0) / scale;
    let mu_j = (item_r.clamp(500.0, 2900.0) - 1500.0) / scale;
    let phi_j = item_rd.clamp(45.0, 200.0) / scale;
    let g = 1.0 / (1.0 + (3.0 * phi_j * phi_j) / (core::f64::consts::PI * core::f64::consts::PI)).sqrt();
    let e = 1.0 / (1.0 + (-g * (mu - mu_j)).exp());
    let v = 1.0 / (g * g * e * (1.0 - e)).max(1e-6);
    let phi_star = (phi * phi + sigma * sigma).sqrt();
    let phi_new = 1.0 / (1.0 / (phi_star * phi_star) + 1.0 / v).sqrt();
    let mu_new = mu + phi_new * phi_new * g * (s - e);
    let new_r = (1500.0 + scale * mu_new).clamp(500.0, 2900.0);
    let new_rd = (scale * phi_new).clamp(65.0, 480.0);
    (new_r, new_rd, puzzle_to_real_elo(new_r), puzzle_rd_to_margin(new_rd))
}

pub fn grade_decision_cp_loss(cp_loss: i32) -> (f64, &'static str) {
    let c = cp_loss.max(0);
    if c <= 45 { (0.85, "EXCELLENT") }
    else if c <= 115 { (0.60, "GOOD") }
    else if c <= 240 { (0.25, "INACCURACY") }
    else { (0.0, "BLUNDER") }
}

pub fn pick_adaptive_index(current_pr: f64, used: &[usize], last_score: Option<f64>, win_streak: u32, q_index: usize) -> usize {
    let want_decision = ELO_TEST_DECISION_INDICES.contains(&q_index);
    let streak_boost = (win_streak.min(4) as f64) * 45.0;
    let probe = match last_score {
        None => 0.0,
        Some(s) if s >= 0.85 => 180.0 + streak_boost,
        Some(s) if s <= 0.30 => -140.0,
        _ => 0.0,
    };
    let target = (current_pr + probe).clamp(550.0, 2660.0);
    let mut best_idx = 0usize;
    let mut best_dist = f64::MAX;
    for (i, item) in ELO_TEST_BANK.iter().enumerate() {
        if item.is_decision != want_decision || used.contains(&i) { continue; }
        let d = (item.rating as f64 - target).abs();
        if d < best_dist {
            best_dist = d;
            best_idx = i;
        }
    }
    if best_dist < f64::MAX { return best_idx; }
    for (i, item) in ELO_TEST_BANK.iter().enumerate() {
        if used.contains(&i) { continue; }
        let d = (item.rating as f64 - target).abs();
        if d < best_dist {
            best_dist = d;
            best_idx = i;
        }
    }
    best_idx
}
