pub struct OpeningInfo {
    pub eco: &'static str,
    pub en_name: &'static str,
    pub vi_name: &'static str,
    pub moves: &'static [&'static str],
}

pub const CHESS_OPENINGS: &[OpeningInfo] = &[
    OpeningInfo { eco: "B00", en_name: "King's Pawn Opening", vi_name: "Khai cuộc Tốt Vua", moves: &["e4"] },
    OpeningInfo { eco: "C20", en_name: "Open Game", vi_name: "Ván cờ Thoáng", moves: &["e4", "e5"] },
    OpeningInfo { eco: "C23", en_name: "Bishop's Opening", vi_name: "Khai cuộc Tượng Vua", moves: &["e4", "e5", "Bc4"] },
    OpeningInfo { eco: "C20", en_name: "Wayward Queen Attack", vi_name: "Thế công Học Giả", moves: &["e4", "e5", "Qh5"] },
    OpeningInfo { eco: "C25", en_name: "Vienna Game", vi_name: "Ván cờ Viên", moves: &["e4", "e5", "Nc3"] },
    OpeningInfo { eco: "C30", en_name: "King's Gambit", vi_name: "Gambit Vua", moves: &["e4", "e5", "f4"] },
    OpeningInfo { eco: "C33", en_name: "King's Gambit Accepted", vi_name: "Gambit Vua Chấp Nhận", moves: &["e4", "e5", "f4", "exf4"] },
    OpeningInfo { eco: "C40", en_name: "King's Knight Opening", vi_name: "Khai cuộc Mã Vua", moves: &["e4", "e5", "Nf3"] },
    OpeningInfo { eco: "C41", en_name: "Philidor Defense", vi_name: "Phòng thủ Philidor", moves: &["e4", "e5", "Nf3", "d6"] },
    OpeningInfo { eco: "C42", en_name: "Petrov's Defense", vi_name: "Phòng thủ Nga (Petrov)", moves: &["e4", "e5", "Nf3", "Nf6"] },
    OpeningInfo { eco: "C44", en_name: "Scotch Game", vi_name: "Ván cờ Scotland", moves: &["e4", "e5", "Nf3", "Nc6", "d4"] },
    OpeningInfo { eco: "C45", en_name: "Scotch Game Classical", vi_name: "Ván cờ Scotland Chính thống", moves: &["e4", "e5", "Nf3", "Nc6", "d4", "exd4", "Nxd4"] },
    OpeningInfo { eco: "C46", en_name: "Three Knights Game", vi_name: "Ván cờ Tam Mã", moves: &["e4", "e5", "Nf3", "Nc6", "Nc3"] },
    OpeningInfo { eco: "C47", en_name: "Four Knights Game", vi_name: "Khai cuộc Tứ Mã", moves: &["e4", "e5", "Nf3", "Nc6", "Nc3", "Nf6"] },
    OpeningInfo { eco: "C50", en_name: "Italian Game", vi_name: "Khai cuộc Ý", moves: &["e4", "e5", "Nf3", "Nc6", "Bc4"] },
    OpeningInfo { eco: "C50", en_name: "Giuoco Piano", vi_name: "Ván cờ Tĩnh (Giuoco Piano)", moves: &["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"] },
    OpeningInfo { eco: "C51", en_name: "Evans Gambit", vi_name: "Gambit Evans", moves: &["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "b4"] },
    OpeningInfo { eco: "C55", en_name: "Two Knights Defense", vi_name: "Phòng thủ Hai Mã", moves: &["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6"] },
    OpeningInfo { eco: "C57", en_name: "Fried Liver Setup", vi_name: "Đòn tấn công Fried Liver", moves: &["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6", "Ng5"] },
    OpeningInfo { eco: "C60", en_name: "Ruy Lopez", vi_name: "Khai cuộc Tây Ban Nha", moves: &["e4", "e5", "Nf3", "Nc6", "Bb5"] },
    OpeningInfo { eco: "C65", en_name: "Ruy Lopez: Berlin Defense", vi_name: "Phòng thủ Berlin", moves: &["e4", "e5", "Nf3", "Nc6", "Bb5", "Nf6"] },
    OpeningInfo { eco: "C68", en_name: "Ruy Lopez: Exchange", vi_name: "Tây Ban Nha Đổi Quân", moves: &["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Bxc6"] },
    OpeningInfo { eco: "C78", en_name: "Ruy Lopez: Morphy Defense", vi_name: "Tây Ban Nha Chính thống (Morphy)", moves: &["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6"] },
    OpeningInfo { eco: "B20", en_name: "Sicilian Defense", vi_name: "Phòng thủ Sicilia", moves: &["e4", "c5"] },
    OpeningInfo { eco: "B22", en_name: "Sicilian: Alapin", vi_name: "Sicilia Phương án Alapin", moves: &["e4", "c5", "c3"] },
    OpeningInfo { eco: "B23", en_name: "Closed Sicilian", vi_name: "Sicilia Kín", moves: &["e4", "c5", "Nc3"] },
    OpeningInfo { eco: "B50", en_name: "Open Sicilian", vi_name: "Sicilia Mở", moves: &["e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4"] },
    OpeningInfo { eco: "B70", en_name: "Sicilian: Dragon", vi_name: "Sicilia Biến Rồng", moves: &["e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "g6"] },
    OpeningInfo { eco: "B90", en_name: "Sicilian: Najdorf", vi_name: "Sicilia Biến Najdorf", moves: &["e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "a6"] },
    OpeningInfo { eco: "C00", en_name: "French Defense", vi_name: "Phòng thủ Pháp", moves: &["e4", "e6"] },
    OpeningInfo { eco: "C02", en_name: "French: Advance", vi_name: "Phòng thủ Pháp Tiến Tốt", moves: &["e4", "e6", "d4", "d5", "e5"] },
    OpeningInfo { eco: "C01", en_name: "French: Exchange", vi_name: "Phòng thủ Pháp Đổi Tốt", moves: &["e4", "e6", "d4", "d5", "exd5"] },
    OpeningInfo { eco: "B10", en_name: "Caro-Kann Defense", vi_name: "Phòng thủ Caro-Kann", moves: &["e4", "c6"] },
    OpeningInfo { eco: "B12", en_name: "Caro-Kann: Advance", vi_name: "Caro-Kann Tiến Tốt", moves: &["e4", "c6", "d4", "d5", "e5"] },
    OpeningInfo { eco: "B01", en_name: "Scandinavian Defense", vi_name: "Phòng thủ Scandinavia", moves: &["e4", "d5"] },
    OpeningInfo { eco: "B07", en_name: "Pirc Defense", vi_name: "Phòng thủ Pirc", moves: &["e4", "d6", "d4", "Nf6"] },
    OpeningInfo { eco: "B06", en_name: "Modern Defense", vi_name: "Phòng thủ Hiện Đại", moves: &["e4", "g6"] },
    OpeningInfo { eco: "B02", en_name: "Alekhine's Defense", vi_name: "Phòng thủ Alekhine", moves: &["e4", "Nf6"] },
    OpeningInfo { eco: "A40", en_name: "Queen's Pawn Opening", vi_name: "Khai cuộc Tốt Hậu", moves: &["d4"] },
    OpeningInfo { eco: "D00", en_name: "Closed Game", vi_name: "Ván cờ Kín", moves: &["d4", "d5"] },
    OpeningInfo { eco: "D02", en_name: "London System", vi_name: "Hệ thống London", moves: &["d4", "d5", "Bf4"] },
    OpeningInfo { eco: "A45", en_name: "London System", vi_name: "Hệ thống London Ấn Độ", moves: &["d4", "Nf6", "Bf4"] },
    OpeningInfo { eco: "D06", en_name: "Queen's Gambit", vi_name: "Gambit Hậu", moves: &["d4", "d5", "c4"] },
    OpeningInfo { eco: "D20", en_name: "Queen's Gambit Accepted", vi_name: "Gambit Hậu Chấp Nhận", moves: &["d4", "d5", "c4", "dxc4"] },
    OpeningInfo { eco: "D30", en_name: "Queen's Gambit Declined", vi_name: "Gambit Hậu Từ Chối", moves: &["d4", "d5", "c4", "e6"] },
    OpeningInfo { eco: "D10", en_name: "Slav Defense", vi_name: "Phòng thủ Slav", moves: &["d4", "d5", "c4", "c6"] },
    OpeningInfo { eco: "A45", en_name: "Indian Game", vi_name: "Phòng thủ Ấn Độ", moves: &["d4", "Nf6"] },
    OpeningInfo { eco: "E60", en_name: "King's Indian Defense", vi_name: "Phòng thủ Ấn Độ Vua", moves: &["d4", "Nf6", "c4", "g6"] },
    OpeningInfo { eco: "D80", en_name: "Grünfeld Defense", vi_name: "Phòng thủ Grünfeld", moves: &["d4", "Nf6", "c4", "g6", "Nc3", "d5"] },
    OpeningInfo { eco: "E20", en_name: "Nimzo-Indian Defense", vi_name: "Phòng thủ Nimzo-Ấn Độ", moves: &["d4", "Nf6", "c4", "e6", "Nc3", "Bb4"] },
    OpeningInfo { eco: "E12", en_name: "Queen's Indian Defense", vi_name: "Phòng thủ Ấn Độ Hậu", moves: &["d4", "Nf6", "c4", "e6", "Nf3", "b6"] },
    OpeningInfo { eco: "E00", en_name: "Catalan Opening", vi_name: "Khai cuộc Catalan", moves: &["d4", "Nf6", "c4", "e6", "g3"] },
    OpeningInfo { eco: "A80", en_name: "Dutch Defense", vi_name: "Phòng thủ Hà Lan", moves: &["d4", "f5"] },
    OpeningInfo { eco: "A10", en_name: "English Opening", vi_name: "Khai cuộc Anh", moves: &["c4"] },
    OpeningInfo { eco: "A20", en_name: "English: Reversed Sicilian", vi_name: "Khai cuộc Anh Đảo Sicilia", moves: &["c4", "e5"] },
    OpeningInfo { eco: "A04", en_name: "Réti Opening", vi_name: "Khai cuộc Réti", moves: &["Nf3"] },
    OpeningInfo { eco: "A07", en_name: "King's Indian Attack", vi_name: "Thế công Ấn Độ Vua (KIA)", moves: &["Nf3", "d5", "g3"] },
    OpeningInfo { eco: "A01", en_name: "Nimzowitsch-Larsen Attack", vi_name: "Khai cuộc Larsen", moves: &["b3"] },
    OpeningInfo { eco: "A02", en_name: "Bird's Opening", vi_name: "Khai cuộc Bird", moves: &["f4"] },
];

pub fn detect_opening(sans: &[String]) -> Option<&'static OpeningInfo> {
    if sans.is_empty() { return None; }
    let mut best: Option<&'static OpeningInfo> = None;
    for op in CHESS_OPENINGS {
        if op.moves.len() > sans.len() { continue; }
        if let Some(b) = best {
            if op.moves.len() <= b.moves.len() { continue; }
        }
        let mut ok = true;
        for (i, &mv) in op.moves.iter().enumerate() {
            let clean = sans[i].trim_end_matches(|c| c == '+' || c == '#' || c == '!' || c == '?');
            if clean != mv {
                ok = false;
                break;
            }
        }
        if ok { best = Some(op); }
    }
    best
}
