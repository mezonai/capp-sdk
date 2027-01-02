#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Lang {
    #[default]
    En,
    Vi,
}

impl Lang {
    pub fn toggle(self) -> Self {
        match self { Lang::En => Lang::Vi, Lang::Vi => Lang::En }
    }
    pub fn code(self) -> &'static str {
        match self { Lang::En => "en", Lang::Vi => "vi" }
    }
}

pub const KID_EMOJIS: [&str; 6] = ["\u{1F44F}", "\u{1F389}", "\u{1F525}", "\u{1F9E0}", "\u{2764}\u{FE0F}", "\u{1F3C6}"];

pub fn kid_rank(elo: i32, lang: Lang) -> (&'static str, &'static str) {
    if elo < 700 {
        ("\u{1F331}", if lang == Lang::Vi { "M\u{1EA7}m Non C\u{1EDD} Vua" } else { "Chess Seedling" })
    } else if elo < 900 {
        ("\u{1F423}", if lang == Lang::Vi { "K\u{1EF3} Th\u{1EE7} Nh\u{00ED}" } else { "Junior Player" })
    } else if elo < 1100 {
        ("\u{1F98A}", if lang == Lang::Vi { "C\u{00E1}o Th\u{00F4}ng Th\u{00E1}i" } else { "Clever Fox" })
    } else if elo < 1300 {
        ("\u{1F981}", if lang == Lang::Vi { "S\u{01B0} T\u{1EED} D\u{0169}ng C\u{1EA3}m" } else { "Brave Lion" })
    } else {
        ("\u{1F409}", if lang == Lang::Vi { "Si\u{00EA}u Ki\u{1EC7}n T\u{01B0}\u{1EDB}ng" } else { "Super Master" })
    }
}

pub fn cheer_text(idx: usize, lang: Lang) -> &'static str {
    match (idx % 4, lang) {
        (0, Lang::Vi) => "N\u{01B0}\u{1EDB}c \u{0111}i hay qu\u{00E1}! \u{1F31F}",
        (1, Lang::Vi) => "C\u{1ED1} l\u{00EA}n b\u{1EA1}n \u{01A1}i! \u{1F4AA}",
        (2, Lang::Vi) => "Chi\u{1EBF}u t\u{01B0}\u{1EDB}ng n\u{00E8}! \u{1F451}",
        (3, Lang::Vi) => "Ch\u{01A1}i vui qu\u{00E1}! \u{1F389}",
        (0, Lang::En) => "Brilliant move! \u{1F31F}",
        (1, Lang::En) => "Keep it up! \u{1F4AA}",
        (2, Lang::En) => "Check! \u{1F451}",
        _ => "Great game! \u{1F389}",
    }
}

pub struct BadgeInfo {
    pub emoji: &'static str,
    pub title: &'static str,
    pub unlocked: bool,
    pub progress: String,
}

pub fn compute_badges(
    games_played: u32,
    wins: u32,
    win_streak: u32,
    elo: i32,
    solved_puzzles: usize,
    elo_test_attempts: u32,
    lang: Lang,
) -> Vec<BadgeInfo> {
    let vi = lang == Lang::Vi;
    vec![
        BadgeInfo {
            emoji: "\u{1F423}",
            title: if vi { "B\u{01B0}\u{1EDB}c Ch\u{00E2}n \u{0110}\u{1EA7}u Ti\u{00EA}n" } else { "First Steps" },
            unlocked: games_played >= 1,
            progress: format!("{}/1", games_played.min(1)),
        },
        BadgeInfo {
            emoji: "\u{2694}\u{FE0F}",
            title: if vi { "Chi\u{1EBF}n Th\u{1EAF}ng \u{0110}\u{1EA7}u Ti\u{00EA}n" } else { "First Victory" },
            unlocked: wins >= 1,
            progress: format!("{}/1", wins.min(1)),
        },
        BadgeInfo {
            emoji: "\u{1F525}",
            title: if vi { "Chu\u{1ED7}i L\u{1EED}a B\u{1EA5}t B\u{1EA1}i" } else { "Hot Streak (3)" },
            unlocked: win_streak >= 3,
            progress: format!("{}/3", win_streak.min(3)),
        },
        BadgeInfo {
            emoji: "\u{1F9E9}",
            title: if vi { "Nh\u{00E0} Gi\u{1EA3}i \u{0110}\u{1ED1} Nh\u{00ED}" } else { "Puzzle Solver (5)" },
            unlocked: solved_puzzles >= 5,
            progress: format!("{}/5", solved_puzzles.min(5)),
        },
        BadgeInfo {
            emoji: "\u{1F31F}",
            title: if vi { "Th\u{1EA7}n \u{0110}\u{1ED3}ng Chi\u{1EBF}n Thu\u{1EAD}t" } else { "Tactics Master (20)" },
            unlocked: solved_puzzles >= 20,
            progress: format!("{}/20", solved_puzzles.min(20)),
        },
        BadgeInfo {
            emoji: "\u{1F3C6}",
            title: if vi { "B\u{1EAD}c Th\u{1EA7}y 40 C\u{00E2}u \u{0110}\u{1ED1}" } else { "All 40 Puzzles" },
            unlocked: solved_puzzles >= 40,
            progress: format!("{}/40", solved_puzzles.min(40)),
        },
        BadgeInfo {
            emoji: "\u{1F3AF}",
            title: if vi { "\u{0110}\u{00E1}nh Gi\u{00E1} ELO" } else { "ELO Calibrated" },
            unlocked: elo_test_attempts >= 1,
            progress: format!("{}/1", elo_test_attempts.min(1)),
        },
        BadgeInfo {
            emoji: "\u{1F409}",
            title: if vi { "C\u{1EA5}p Si\u{00EA}u Ki\u{1EC7}n T\u{01B0}\u{1EDB}ng" } else { "Super Master (1200+)" },
            unlocked: elo >= 1200,
            progress: format!("{elo}/1200"),
        },
    ]
}

pub fn support_topic_answer(topic_idx: usize, lang: Lang) -> (&'static str, &'static str) {
    let vi = lang == Lang::Vi;
    match topic_idx {
        0 => (
            if vi { "T\u{1EF1} ki\u{1EC3}m tra" } else { "Account Diagnostics" },
            if vi {
                "B\u{1EA1}n c\u{00F3} th\u{1EC3} ch\u{01A1}i AI, 40 C\u{00E2}u \u{0111}\u{1ED1} & Test ELO ngay c\u{1EA3} khi Offline (l\u{01B0}u KV m\u{00E3} h\u{00F3}a)."
            } else {
                "AI Bots, 40 Puzzles & ELO Test run natively in Wasm even offline, persisted in encrypted KV."
            },
        ),
        1 => (
            if vi { "Lu\u{1EAD}t C\u{1EDD} Vua" } else { "FIDE Rules" },
            if vi {
                "H\u{1ED7} tr\u{1EE3} nh\u{1EAD}p th\u{00E0}nh (c\u{1EA3} ch\u{1EA1}m Vua->Xe), b\u{1EAF}t T\u{1ED1}t qua \u{0111}\u{01B0}\u{1EDD}ng, phong c\u{1EA5}p 4 qu\u{00E2}n (Q/R/B/N), l\u{1EB7}p l\u{1EA1}i 3 l\u{1EA7}n & FIDE 6.9."
            } else {
                "Supports castling (incl. King-on-Rook), en passant, 4-piece promotion modal, threefold repetition & FIDE 6.9 timeout draw."
            },
        ),
        2 => (
            if vi { "Bot AI & \u{0110}\u{1ED1}i Th\u{1EE7}" } else { "AI Bots & Matchmaking" },
            if vi {
                "4 c\u{1EA5}p \u{0111}\u{1ED9}: G\u{00E0} B\u{00F4}ng (250), C\u{00E1}o Nh\u{1ECF} (600), C\u{00FA} M\u{00E8}o (1500), R\u{1ED3}ng Th\u{1EA7}n (2100). B\u{1EA5}m G\u{1EE3}i \u{00FD} ho\u{1EB7}c \u{0110}i l\u{1EA1}i b\u{1EA5}t k\u{1EF3} l\u{00FA}c n\u{00E0}o."
            } else {
                "4 personas: Chick (250), Fox (600), Owl (1500), Cosmic Dragon (2100). Use Hint, Undo, or Post-Game Review anytime."
            },
        ),
        _ => (
            if vi { "Cam / Mic / Voice" } else { "Voice & Camera" },
            if vi {
                "B\u{1EA5}m Join Voice trong ph\u{00F2}ng \u{0111}\u{1EA5}u \u{0111}\u{1EC3} m\u{1EDF} ph\u{00F2}ng tho\u{1EA1}i ri\u{00EA}ng t\u{01B0} SFU k\u{00E8}m chia s\u{1EBB} m\u{00E0}n h\u{00EC}nh & camera."
            } else {
                "Click Join Voice inside Arena to open a private SFU voice/video room with opponent VideoTiles."
            },
        ),
    }
}
