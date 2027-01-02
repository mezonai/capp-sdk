// Ported Clan Chess shared constants, 55+ ECO openings, 40 curated puzzles, and 108 CC0 Lichess ELO-test positions.

export type TimeControlKey =
  | "1+1"
  | "3+0"
  | "3+2"
  | "5+0"
  | "5+3"
  | "10+0"
  | "15+10"
  | "unlimited";

export type ColorPreference = "white" | "black" | "random";
export type AiDifficultyKey = "easy" | "medium" | "hard" | "master";
export type PuzzleDifficultyTier = "starter" | "tactics" | "master";
export type EloMatchQuality = "perfect" | "close" | "challenge";
export type EloTestMoveGrade =
  | "BEST"
  | "EXCELLENT"
  | "GOOD"
  | "INACCURACY"
  | "BLUNDER"
  | "TIMEOUT"
  | "SKIPPED";

export interface TimeControlPreset {
  key: TimeControlKey;
  label: string;
  shortLabel: string;
  category: "bullet" | "blitz" | "rapid" | "unlimited";
  initialTimeMs: number;
  incrementMs: number;
  defaultRated: boolean;
  icon: string;
}

export const TIME_CONTROLS: Record<TimeControlKey, TimeControlPreset> = {
  "1+1": { key: "1+1", label: "Bullet 1+1", shortLabel: "1+1", category: "bullet", initialTimeMs: 60_000, incrementMs: 1_000, defaultRated: true, icon: "⚡" },
  "3+0": { key: "3+0", label: "Bullet 3+0", shortLabel: "3+0", category: "bullet", initialTimeMs: 180_000, incrementMs: 0, defaultRated: true, icon: "⚡" },
  "3+2": { key: "3+2", label: "Blitz 3+2", shortLabel: "3+2", category: "blitz", initialTimeMs: 180_000, incrementMs: 2_000, defaultRated: true, icon: "🔥" },
  "5+0": { key: "5+0", label: "Blitz 5+0", shortLabel: "5+0", category: "blitz", initialTimeMs: 300_000, incrementMs: 0, defaultRated: true, icon: "🔥" },
  "5+3": { key: "5+3", label: "Blitz 5+3", shortLabel: "5+3", category: "blitz", initialTimeMs: 300_000, incrementMs: 3_000, defaultRated: true, icon: "🔥" },
  "10+0": { key: "10+0", label: "Rapid 10+0", shortLabel: "10+0", category: "rapid", initialTimeMs: 600_000, incrementMs: 0, defaultRated: true, icon: "⏱️" },
  "15+10": { key: "15+10", label: "Rapid 15+10", shortLabel: "15+10", category: "rapid", initialTimeMs: 900_000, incrementMs: 10_000, defaultRated: true, icon: "⏱️" },
  unlimited: { key: "unlimited", label: "Unlimited", shortLabel: "∞", category: "unlimited", initialTimeMs: 0, incrementMs: 0, defaultRated: false, icon: "♾️" },
};

export const TIME_CONTROL_LIST: readonly TimeControlPreset[] = [
  TIME_CONTROLS["1+1"],
  TIME_CONTROLS["3+0"],
  TIME_CONTROLS["3+2"],
  TIME_CONTROLS["5+0"],
  TIME_CONTROLS["5+3"],
  TIME_CONTROLS["10+0"],
  TIME_CONTROLS["15+10"],
  TIME_CONTROLS.unlimited,
];

export function resolveTimeControl(raw?: string | null): TimeControlPreset {
  if (raw && raw in TIME_CONTROLS) return TIME_CONTROLS[raw as TimeControlKey];
  return TIME_CONTROLS["10+0"];
}

export const DEFAULT_ELO = 800;
export const PROVISIONAL_GAMES_THRESHOLD = 30;
export const K_FACTOR_PROVISIONAL = 32;
export const K_FACTOR_ESTABLISHED = 24;
export const MIN_ELO_FLOOR = 100;

export function getKFactor(gamesPlayed: number): number {
  return gamesPlayed < PROVISIONAL_GAMES_THRESHOLD ? K_FACTOR_PROVISIONAL : K_FACTOR_ESTABLISHED;
}

export function calculateElo(
  whiteElo: number,
  blackElo: number,
  whiteGamesPlayed: number,
  blackGamesPlayed: number,
  result: "1-0" | "0-1" | "1/2-1/2"
): {
  whiteBefore: number;
  blackBefore: number;
  whiteDelta: number;
  blackDelta: number;
  whiteAfter: number;
  blackAfter: number;
} {
  const expectedWhite = 1 / (1 + Math.pow(10, (blackElo - whiteElo) / 400));
  const expectedBlack = 1 - expectedWhite;
  const actualWhite = result === "1-0" ? 1 : result === "0-1" ? 0 : 0.5;
  const actualBlack = 1 - actualWhite;
  const kWhite = getKFactor(whiteGamesPlayed);
  const kBlack = getKFactor(blackGamesPlayed);
  const whiteAfter = Math.max(MIN_ELO_FLOOR, Math.round(whiteElo + kWhite * (actualWhite - expectedWhite)));
  const blackAfter = Math.max(MIN_ELO_FLOOR, Math.round(blackElo + kBlack * (actualBlack - expectedBlack)));
  return {
    whiteBefore: whiteElo,
    blackBefore: blackElo,
    whiteDelta: whiteAfter - whiteElo,
    blackDelta: blackAfter - blackElo,
    whiteAfter,
    blackAfter,
  };
}

export function getKidRank(elo: number, lang: "en" | "vi" = "en"): { emoji: string; title: string } {
  if (elo < 700) return { emoji: "🌱", title: lang === "vi" ? "Mầm Non Cờ Vua" : "Chess Seedling" };
  if (elo < 900) return { emoji: "🐣", title: lang === "vi" ? "Kỳ Thủ Nhí" : "Junior Player" };
  if (elo < 1100) return { emoji: "🦊", title: lang === "vi" ? "Cáo Thông Thái" : "Clever Fox" };
  if (elo < 1300) return { emoji: "🦁", title: lang === "vi" ? "Sư Tử Dũng Cảm" : "Brave Lion" };
  return { emoji: "🐉", title: lang === "vi" ? "Siêu Kiện Tướng" : "Super Master" };
}

export interface AiBotPersona {
  difficulty: AiDifficultyKey;
  userId: string;
  username: string;
  displayName: string;
  displayNameEn: string;
  elo: number;
  badge: string;
}

export const AI_BOT_PERSONAS: Record<AiDifficultyKey, AiBotPersona> = {
  easy: { difficulty: "easy", userId: "9000000000000000800", username: "robot.gabong", displayName: "🐣 Robot Gà Bông", displayNameEn: "🐣 Fluffy Chick Bot", elo: 250, badge: "🐣" },
  medium: { difficulty: "medium", userId: "9000000000000001200", username: "robot.caonho", displayName: "🦊 Robot Cáo Nhỏ", displayNameEn: "🦊 Little Fox Bot", elo: 600, badge: "🦊" },
  hard: { difficulty: "hard", userId: "9000000000000001650", username: "robot.cumeo", displayName: "🦉 Giáo Sư Cú Mèo", displayNameEn: "🦉 Professor Owl Bot", elo: 1500, badge: "🦉" },
  master: { difficulty: "master", userId: "9000000000000002100", username: "robot.rongthan", displayName: "🐉 Rồng Thần Vũ Trụ", displayNameEn: "🐉 Cosmic Dragon Bot", elo: 2100, badge: "🐉" },
};

export const AI_BOT_LIST: readonly AiBotPersona[] = [
  AI_BOT_PERSONAS.easy,
  AI_BOT_PERSONAS.medium,
  AI_BOT_PERSONAS.hard,
  AI_BOT_PERSONAS.master,
];

export const KID_EMOJIS = ["👏", "🎉", "🤩", "🔥", "🧠", "❤️", "🏆", "😄"] as const;
export const KID_CHEERS = [
  "Nước đi hay quá! 🌟",
  "Cố lên bạn ơi! 💪",
  "Chiếu tướng nè! 👑",
  "Chơi vui quá! 🎉",
] as const;

export interface ChessOpeningInfo {
  eco: string;
  viName: string;
  enName: string;
  moves: readonly string[];
}

export const CHESS_OPENINGS: readonly ChessOpeningInfo[] = [
  {
    "eco": "B00",
    "viName": "Khai cuộc Tốt Vua",
    "enName": "King's Pawn Opening",
    "moves": [
      "e4"
    ]
  },
  {
    "eco": "C20",
    "viName": "Ván cờ Thoáng",
    "enName": "Open Game",
    "moves": [
      "e4",
      "e5"
    ]
  },
  {
    "eco": "C23",
    "viName": "Khai cuộc Tượng Vua",
    "enName": "Bishop's Opening",
    "moves": [
      "e4",
      "e5",
      "Bc4"
    ]
  },
  {
    "eco": "C20",
    "viName": "Thế công Học Giả",
    "enName": "Wayward Queen Attack",
    "moves": [
      "e4",
      "e5",
      "Qh5"
    ]
  },
  {
    "eco": "C25",
    "viName": "Ván cờ Viên",
    "enName": "Vienna Game",
    "moves": [
      "e4",
      "e5",
      "Nc3"
    ]
  },
  {
    "eco": "C30",
    "viName": "Gambit Vua",
    "enName": "King's Gambit",
    "moves": [
      "e4",
      "e5",
      "f4"
    ]
  },
  {
    "eco": "C33",
    "viName": "Gambit Vua Chấp Nhận",
    "enName": "King's Gambit Accepted",
    "moves": [
      "e4",
      "e5",
      "f4",
      "exf4"
    ]
  },
  {
    "eco": "C40",
    "viName": "Khai cuộc Mã Vua",
    "enName": "King's Knight Opening",
    "moves": [
      "e4",
      "e5",
      "Nf3"
    ]
  },
  {
    "eco": "C41",
    "viName": "Phòng thủ Philidor",
    "enName": "Philidor Defense",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "d6"
    ]
  },
  {
    "eco": "C42",
    "viName": "Phòng thủ Nga (Petrov)",
    "enName": "Petrov's Defense",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nf6"
    ]
  },
  {
    "eco": "C44",
    "viName": "Ván cờ Scotland",
    "enName": "Scotch Game",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "d4"
    ]
  },
  {
    "eco": "C45",
    "viName": "Ván cờ Scotland Chính thống",
    "enName": "Scotch Game Classical",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "d4",
      "exd4",
      "Nxd4"
    ]
  },
  {
    "eco": "C46",
    "viName": "Ván cờ Tam Mã",
    "enName": "Three Knights Game",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "Nc3"
    ]
  },
  {
    "eco": "C47",
    "viName": "Khai cuộc Tứ Mã",
    "enName": "Four Knights Game",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "Nc3",
      "Nf6"
    ]
  },
  {
    "eco": "C50",
    "viName": "Khai cuộc Ý",
    "enName": "Italian Game",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "Bc4"
    ]
  },
  {
    "eco": "C50",
    "viName": "Ván cờ Tĩnh (Giuoco Piano)",
    "enName": "Giuoco Piano",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "Bc4",
      "Bc5"
    ]
  },
  {
    "eco": "C51",
    "viName": "Gambit Evans",
    "enName": "Evans Gambit",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "Bc4",
      "Bc5",
      "b4"
    ]
  },
  {
    "eco": "C55",
    "viName": "Phòng thủ Hai Mã",
    "enName": "Two Knights Defense",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "Bc4",
      "Nf6"
    ]
  },
  {
    "eco": "C57",
    "viName": "Đòn tấn công Fried Liver",
    "enName": "Fried Liver Setup",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "Bc4",
      "Nf6",
      "Ng5"
    ]
  },
  {
    "eco": "C60",
    "viName": "Khai cuộc Tây Ban Nha",
    "enName": "Ruy Lopez",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "Bb5"
    ]
  },
  {
    "eco": "C65",
    "viName": "Phòng thủ Berlin",
    "enName": "Ruy Lopez: Berlin Defense",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "Bb5",
      "Nf6"
    ]
  },
  {
    "eco": "C68",
    "viName": "Tây Ban Nha Đổi Quân",
    "enName": "Ruy Lopez: Exchange",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "Bb5",
      "a6",
      "Bxc6"
    ]
  },
  {
    "eco": "C78",
    "viName": "Tây Ban Nha Chính thống (Morphy)",
    "enName": "Ruy Lopez: Morphy Defense",
    "moves": [
      "e4",
      "e5",
      "Nf3",
      "Nc6",
      "Bb5",
      "a6",
      "Ba4",
      "Nf6"
    ]
  },
  {
    "eco": "B20",
    "viName": "Phòng thủ Sicilia",
    "enName": "Sicilian Defense",
    "moves": [
      "e4",
      "c5"
    ]
  },
  {
    "eco": "B22",
    "viName": "Sicilia Phương án Alapin",
    "enName": "Sicilian: Alapin",
    "moves": [
      "e4",
      "c5",
      "c3"
    ]
  },
  {
    "eco": "B23",
    "viName": "Sicilia Kín",
    "enName": "Closed Sicilian",
    "moves": [
      "e4",
      "c5",
      "Nc3"
    ]
  },
  {
    "eco": "B50",
    "viName": "Sicilia Mở",
    "enName": "Open Sicilian",
    "moves": [
      "e4",
      "c5",
      "Nf3",
      "d6",
      "d4",
      "cxd4",
      "Nxd4"
    ]
  },
  {
    "eco": "B70",
    "viName": "Sicilia Biến Rồng",
    "enName": "Sicilian: Dragon",
    "moves": [
      "e4",
      "c5",
      "Nf3",
      "d6",
      "d4",
      "cxd4",
      "Nxd4",
      "Nf6",
      "Nc3",
      "g6"
    ]
  },
  {
    "eco": "B90",
    "viName": "Sicilia Biến Najdorf",
    "enName": "Sicilian: Najdorf",
    "moves": [
      "e4",
      "c5",
      "Nf3",
      "d6",
      "d4",
      "cxd4",
      "Nxd4",
      "Nf6",
      "Nc3",
      "a6"
    ]
  },
  {
    "eco": "C00",
    "viName": "Phòng thủ Pháp",
    "enName": "French Defense",
    "moves": [
      "e4",
      "e6"
    ]
  },
  {
    "eco": "C02",
    "viName": "Phòng thủ Pháp Tiến Tốt",
    "enName": "French: Advance",
    "moves": [
      "e4",
      "e6",
      "d4",
      "d5",
      "e5"
    ]
  },
  {
    "eco": "C01",
    "viName": "Phòng thủ Pháp Đổi Tốt",
    "enName": "French: Exchange",
    "moves": [
      "e4",
      "e6",
      "d4",
      "d5",
      "exd5"
    ]
  },
  {
    "eco": "B10",
    "viName": "Phòng thủ Caro-Kann",
    "enName": "Caro-Kann Defense",
    "moves": [
      "e4",
      "c6"
    ]
  },
  {
    "eco": "B12",
    "viName": "Caro-Kann Tiến Tốt",
    "enName": "Caro-Kann: Advance",
    "moves": [
      "e4",
      "c6",
      "d4",
      "d5",
      "e5"
    ]
  },
  {
    "eco": "B01",
    "viName": "Phòng thủ Scandinavia",
    "enName": "Scandinavian Defense",
    "moves": [
      "e4",
      "d5"
    ]
  },
  {
    "eco": "B07",
    "viName": "Phòng thủ Pirc",
    "enName": "Pirc Defense",
    "moves": [
      "e4",
      "d6",
      "d4",
      "Nf6"
    ]
  },
  {
    "eco": "B06",
    "viName": "Phòng thủ Hiện Đại",
    "enName": "Modern Defense",
    "moves": [
      "e4",
      "g6"
    ]
  },
  {
    "eco": "B02",
    "viName": "Phòng thủ Alekhine",
    "enName": "Alekhine's Defense",
    "moves": [
      "e4",
      "Nf6"
    ]
  },
  {
    "eco": "A40",
    "viName": "Khai cuộc Tốt Hậu",
    "enName": "Queen's Pawn Opening",
    "moves": [
      "d4"
    ]
  },
  {
    "eco": "D00",
    "viName": "Ván cờ Kín",
    "enName": "Closed Game",
    "moves": [
      "d4",
      "d5"
    ]
  },
  {
    "eco": "D02",
    "viName": "Hệ thống London",
    "enName": "London System",
    "moves": [
      "d4",
      "d5",
      "Bf4"
    ]
  },
  {
    "eco": "A45",
    "viName": "Hệ thống London Ấn Độ",
    "enName": "London System",
    "moves": [
      "d4",
      "Nf6",
      "Bf4"
    ]
  },
  {
    "eco": "D06",
    "viName": "Gambit Hậu",
    "enName": "Queen's Gambit",
    "moves": [
      "d4",
      "d5",
      "c4"
    ]
  },
  {
    "eco": "D20",
    "viName": "Gambit Hậu Chấp Nhận",
    "enName": "Queen's Gambit Accepted",
    "moves": [
      "d4",
      "d5",
      "c4",
      "dxc4"
    ]
  },
  {
    "eco": "D30",
    "viName": "Gambit Hậu Từ Chối",
    "enName": "Queen's Gambit Declined",
    "moves": [
      "d4",
      "d5",
      "c4",
      "e6"
    ]
  },
  {
    "eco": "D10",
    "viName": "Phòng thủ Slav",
    "enName": "Slav Defense",
    "moves": [
      "d4",
      "d5",
      "c4",
      "c6"
    ]
  },
  {
    "eco": "A45",
    "viName": "Phòng thủ Ấn Độ",
    "enName": "Indian Game",
    "moves": [
      "d4",
      "Nf6"
    ]
  },
  {
    "eco": "E60",
    "viName": "Phòng thủ Ấn Độ Vua",
    "enName": "King's Indian Defense",
    "moves": [
      "d4",
      "Nf6",
      "c4",
      "g6"
    ]
  },
  {
    "eco": "D80",
    "viName": "Phòng thủ Grünfeld",
    "enName": "Grünfeld Defense",
    "moves": [
      "d4",
      "Nf6",
      "c4",
      "g6",
      "Nc3",
      "d5"
    ]
  },
  {
    "eco": "E20",
    "viName": "Phòng thủ Nimzo-Ấn Độ",
    "enName": "Nimzo-Indian Defense",
    "moves": [
      "d4",
      "Nf6",
      "c4",
      "e6",
      "Nc3",
      "Bb4"
    ]
  },
  {
    "eco": "E12",
    "viName": "Phòng thủ Ấn Độ Hậu",
    "enName": "Queen's Indian Defense",
    "moves": [
      "d4",
      "Nf6",
      "c4",
      "e6",
      "Nf3",
      "b6"
    ]
  },
  {
    "eco": "E00",
    "viName": "Khai cuộc Catalan",
    "enName": "Catalan Opening",
    "moves": [
      "d4",
      "Nf6",
      "c4",
      "e6",
      "g3"
    ]
  },
  {
    "eco": "A80",
    "viName": "Phòng thủ Hà Lan",
    "enName": "Dutch Defense",
    "moves": [
      "d4",
      "f5"
    ]
  },
  {
    "eco": "A10",
    "viName": "Khai cuộc Anh",
    "enName": "English Opening",
    "moves": [
      "c4"
    ]
  },
  {
    "eco": "A20",
    "viName": "Khai cuộc Anh Đảo Sicilia",
    "enName": "English: Reversed Sicilian",
    "moves": [
      "c4",
      "e5"
    ]
  },
  {
    "eco": "A04",
    "viName": "Khai cuộc Réti",
    "enName": "Réti Opening",
    "moves": [
      "Nf3"
    ]
  },
  {
    "eco": "A07",
    "viName": "Thế công Ấn Độ Vua (KIA)",
    "enName": "King's Indian Attack",
    "moves": [
      "Nf3",
      "d5",
      "g3"
    ]
  },
  {
    "eco": "A01",
    "viName": "Khai cuộc Larsen",
    "enName": "Nimzowitsch-Larsen Attack",
    "moves": [
      "b3"
    ]
  },
  {
    "eco": "A02",
    "viName": "Khai cuộc Bird",
    "enName": "Bird's Opening",
    "moves": [
      "f4"
    ]
  }
];

export function detectChessOpening(movesSan: readonly string[]): ChessOpeningInfo | null {
  if (!movesSan.length) return null;
  let best: ChessOpeningInfo | null = null;
  for (const op of CHESS_OPENINGS) {
    if (op.moves.length > movesSan.length) continue;
    if (best && op.moves.length <= best.moves.length) continue;
    let ok = true;
    for (let i = 0; i < op.moves.length; i++) {
      if (movesSan[i]!.replace(/[+#!?]+$/g, "") !== op.moves[i]) {
        ok = false;
        break;
      }
    }
    if (ok) best = op;
  }
  return best;
}

export interface KidPuzzleDto {
  id: string;
  order: number;
  title: string;
  tier: PuzzleDifficultyTier;
  tierLabel: string;
  themeTag: string;
  starsReward: number;
  fen: string;
  sideToMove: "w" | "b";
  solutionUci: string[];
  prompt: string;
  lesson: string;
}

export const KID_PUZZLES: readonly KidPuzzleDto[] = [
  {
    "id": "puz_1_scholar",
    "order": 1,
    "title": "Đòn Phối Hợp Hậu & Tượng",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "👑 Chiếu hết 1 nước",
    "starsReward": 10,
    "fen": "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
    "sideToMove": "w",
    "solutionUci": [
      "h5f7"
    ],
    "prompt": "Quân Trắng đi 1 nước chiếu hết Vua Đen ngay lập tức!",
    "lesson": "Hậu Trắng ăn vào ô f7 có Tượng c4 bảo vệ — Vua Đen không thể ăn lại và hết đường chạy!"
  },
  {
    "id": "puz_2_backrank",
    "order": 2,
    "title": "Xe Phóng Hàng Ngang Cuối",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "🏰 Chiếu hết hàng đáy",
    "starsReward": 10,
    "fen": "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "e1e8"
    ],
    "prompt": "Vua Đen chưa mở cửa sổ thoát hiểm — Trắng chiếu hết 1 nước!",
    "lesson": "Vua Đen bị chính 3 quân Tốt nhà chặn lối thoát, Xe Trắng lao xuống hàng 8 chiếu hết!"
  },
  {
    "id": "puz_3_ladder",
    "order": 3,
    "title": "Đòn Chiếu Hết Cầu Thang",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "🪜 Hai Xe đuổi Vua",
    "starsReward": 10,
    "fen": "4k3/1R6/8/8/8/8/8/R5K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "a1a8"
    ],
    "prompt": "Hai Xe Trắng phối hợp chiếu hết Vua Đen trong 1 nước!",
    "lesson": "Một Xe khóa chặt hàng 7, Xe còn lại leo lên hàng 8 chiếu hết cầu thang cực gọn!"
  },
  {
    "id": "puz_4_queen_kiss",
    "order": 4,
    "title": "Vua Yểm Trợ Cho Hậu",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "👑 Sức mạnh Hậu",
    "starsReward": 10,
    "fen": "6k1/5p1p/5KpQ/8/8/8/6PP/8 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "h6g7"
    ],
    "prompt": "Vua Trắng đang đứng sẵn ở f6 — bạn hãy đưa Hậu vào chiếu hết nhé!",
    "lesson": "Vua Trắng đứng ở f6 bảo vệ ô g7 giúp Hậu áp sát chiếu hết mà Vua Đen không ăn lại được!"
  },
  {
    "id": "puz_5_smothered",
    "order": 5,
    "title": "Chú Ngựa Nhỏ Kỳ Diệu",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "🐴 Mã chiếu nghẹt thở",
    "starsReward": 15,
    "fen": "6rk/6pp/8/6N1/8/8/5PPP/6K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "g5f7"
    ],
    "prompt": "Vua Đen đang bị kẹt cứng trong góc — Mã Trắng nhảy đi đâu để thắng?",
    "lesson": "Đòn Mã Nghẹt Thở: Vua Đen bị chính Xe và Tốt nhà vây kín, Mã nhảy vào f7 chiếu hết luôn!"
  },
  {
    "id": "puz_13_fools_black",
    "order": 6,
    "title": "Đòn Phản Công Chớp Nhoáng",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "⚡ Đường chéo h4–e1",
    "starsReward": 10,
    "fen": "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2",
    "sideToMove": "b",
    "solutionUci": [
      "d8h4"
    ],
    "prompt": "Trắng vừa sơ hở đẩy Tốt f3 và g4 — Quân Đen chiếu hết trong 1 nước!",
    "lesson": "Đường chéo e1–h4 bị hở toang! Hậu Đen phóng ra Qh4# chiếu hết ngay từ khai cuộc — vì vậy khi mới vào ván bạn nhớ giữ chặt Tốt f2 nhé!"
  },
  {
    "id": "puz_14_epaulette",
    "order": 7,
    "title": "Đôi Cầu Vai Hoàng Gia",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "🎖️ Chiếu hết Cầu Vai",
    "starsReward": 10,
    "fen": "3rkr2/8/7Q/8/8/8/6PP/6K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "h6e6"
    ],
    "prompt": "Vua Đen đang bị hai Xe nhà đứng kẹp hai bên vai — Hậu Trắng đi đâu chiếu hết?",
    "lesson": "Chiếu hết Cầu Vai (Epaulette Mate): Hậu tiến lên Qe6# một mình khóa sạch các ô d7, e7, f7 trong khi 2 Xe Đen tự chặn đường ngang của Vua!"
  },
  {
    "id": "puz_15_boden",
    "order": 8,
    "title": "Đôi Tượng Đan Chéo Boden",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "⚔️ Song Tượng Boden",
    "starsReward": 15,
    "fen": "2kr4/p2p1ppp/8/8/5B2/8/PPP2PPP/2KR1B2 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "f1a6"
    ],
    "prompt": "Tượng f4 đã khóa đường chéo đen — hãy đưa Tượng còn lại lên chiếu hết!",
    "lesson": "Chiếu hết Boden: Hai quân Tượng đan chéo nhau như lưỡi kéo khóa kín mọi lối thoát của Vua Đen sau khi nhập thành dài!"
  },
  {
    "id": "puz_16_swallow_tail",
    "order": 9,
    "title": "Đuôi Chim Én Vàng",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "🕊️ Hậu áp sát Vua",
    "starsReward": 10,
    "fen": "8/3p1p2/4k3/7Q/3P4/4K3/6PP/8 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "h5e5"
    ],
    "prompt": "Vua Đen đang đứng giữa bàn cờ — Hậu Trắng bay tới ô nào để chiếu hết ngay?",
    "lesson": "Chiếu hết Đuôi Chim Én: Hậu bay vào Qe5# được Tốt d4 bảo vệ, còn 2 Tốt d7 và f7 của Đen tự chặn đường lùi của Vua!"
  },
  {
    "id": "puz_17_pawn_mate",
    "order": 10,
    "title": "Chú Tốt Tí Hon Lập Công",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "♟️ Tốt chiếu hết Vua",
    "starsReward": 10,
    "fen": "6bk/7p/5KP1/8/8/8/8/8 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "g6g7"
    ],
    "prompt": "Đừng xem thường quân Tốt nhỏ bé! Đi 1 nước chiếu hết Vua Đen ngay nhé!",
    "lesson": "Tốt tiến lên g7# có Vua Trắng f6 đứng sau lưng bảo vệ, còn Tượng g8 và Tốt h7 của Đen không thể ăn ngang sang g7!"
  },
  {
    "id": "puz_18_castle_mate",
    "order": 11,
    "title": "Nhập Thành Chiếu Hết!",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "🏰 Tuyệt kỹ Nhập thành",
    "starsReward": 15,
    "fen": "8/8/8/8/4ppp1/2N1pkp1/8/4K2R w K - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "e1g1"
    ],
    "prompt": "Một nước đi đặc biệt duy nhất vừa đưa Vua vào an toàn vừa chiếu hết luôn!",
    "lesson": "Nhập Thành Chiếu Hết (O-O#)! Nếu chỉ kéo Xe sang f1 thì Vua Đen thoát vào g2, nhưng khi Nhập thành thì Vua Trắng sang g1 khóa luôn ô g2!"
  },
  {
    "id": "puz_19_knight_promo_mate",
    "order": 12,
    "title": "Tốt Hóa Chiến Mã!",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "🐴 Phong Mã chiếu hết",
    "starsReward": 15,
    "fen": "5qb1/6Pk/7p/5P2/8/8/1B4PP/6K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "g7f8n"
    ],
    "prompt": "Tốt g7 ăn Hậu f8 và biến thành quân gì để chiếu hết Vua Đen ngay lập tức?",
    "lesson": "Phong cấp thành Mã (gxf8=N#)! Nếu phong Hậu thì không chiếu được Vua h7, còn phong Mã vừa chiếu Vua vừa mở đường Tượng b2 khóa góc h8!"
  },
  {
    "id": "puz_20_en_passant_mate",
    "order": 13,
    "title": "Bắt Tốt Qua Đường Chiếu Hết!",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "✨ Bắt Tốt qua đường",
    "starsReward": 15,
    "fen": "5b1b/6kp/4p1pN/4Pp2/8/8/6PP/2B2RK1 w - f6 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "e5f6"
    ],
    "prompt": "Đen vừa đẩy Tốt f7 lên f5 hai ô — bạn hãy dùng luật đặc biệt để chiếu hết!",
    "lesson": "Bắt Tốt Qua Đường Chiếu Hết (exf6#)! Tốt e5 ăn chéo lên f6 được Xe f1 bảo vệ, trong khi Mã h6 (có Tượng c1 giữ) khóa chặt f7 và g8!"
  },
  {
    "id": "puz_21_black_backrank",
    "order": 14,
    "title": "Xe Đen Đột Kích Đáy Bàn",
    "tier": "starter",
    "tierLabel": "🌱 Khởi Động (1 nước)",
    "themeTag": "🏰 Đánh hàng đáy",
    "starsReward": 10,
    "fen": "3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1",
    "sideToMove": "b",
    "solutionUci": [
      "d8d1"
    ],
    "prompt": "Tới lượt Quân Đen! Vua Trắng quên mở cửa thoát hiểm, Xe Đen dứt điểm ngay!",
    "lesson": "Xe Đen lao thẳng xuống Rd1# chiếu hết hàng ngang số 1! Trong thực chiến bạn nhớ đẩy nhẹ một Tốt h3 hoặc g3 làm cửa sổ cho Vua nhé!"
  },
  {
    "id": "puz_6_royal_fork",
    "order": 15,
    "title": "Cú Nhảy Đôi Bắt Hậu",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (2 nước)",
    "themeTag": "🍴 Mã chĩa đôi Vua & Hậu",
    "starsReward": 15,
    "fen": "4k3/ppp2ppp/q7/3N4/8/8/PPP2PPP/4K3 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "d5c7",
      "e8d7",
      "c7a6"
    ],
    "prompt": "Dùng quân Mã vừa chiếu Vua vừa bắt gọn Hậu Đen!",
    "lesson": "Đòn Mã Chĩa Đôi (Fork): nhảy vào c7 chiếu Vua trước, khi Vua chạy thì ung dung ăn Hậu a6!"
  },
  {
    "id": "puz_7_bishop_skewer",
    "order": 16,
    "title": "Mũi Tên Xuyên Táo",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (2 nước)",
    "themeTag": "🏹 Tượng xiên Vua & Hậu",
    "starsReward": 15,
    "fen": "q7/8/2k5/8/8/8/7P/5BK1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "f1g2",
      "c6d6",
      "g2a8"
    ],
    "prompt": "Vua Đen và Hậu Đen đang nằm trên cùng đường chéo lớn — Tượng đi đâu?",
    "lesson": "Đòn Xiên Quân (Skewer): Tượng g2 chiếu Vua, ép Vua Đen né sang bên rồi bắt Hậu đứng phía sau!"
  },
  {
    "id": "puz_8_pin_win",
    "order": 17,
    "title": "Khóa Cứng Hậu Đen",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (2 nước)",
    "themeTag": "📌 Đòn Ghim tuyệt đối",
    "starsReward": 15,
    "fen": "4k3/5ppp/8/8/4q3/8/5PPP/R4K2 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "a1e1",
      "e4e1",
      "f1e1"
    ],
    "prompt": "Hậu Đen đang đứng thẳng hàng trước Vua Đen — hãy dùng Xe ghim chặt Hậu!",
    "lesson": "Đòn Ghim (Pin): Xe sang e1 có Vua f1 bảo vệ, Hậu Đen không được phép rời cột e nên bị bắt gọn!"
  },
  {
    "id": "puz_9_arabian_mate",
    "order": 18,
    "title": "Song Kiếm Hợp Bích Mã & Xe",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (1 nước)",
    "themeTag": "⚔️ Chiếu hết Ả Rập",
    "starsReward": 15,
    "fen": "7k/R7/5N2/8/8/8/6PP/6K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "a7h7"
    ],
    "prompt": "Quân Mã f6 đang canh giữ góc bàn cờ — đưa Xe vào dứt điểm ngay!",
    "lesson": "Chiếu Hết Ả Rập: Mã f6 vừa bảo vệ Xe ở h7 vừa khóa luôn ô chạy g8 của Vua Đen!"
  },
  {
    "id": "puz_22_pawn_fork",
    "order": 19,
    "title": "Chú Tốt Chĩa Đôi Vua & Hậu",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (2 nước)",
    "themeTag": "🍴 Tốt chĩa đôi",
    "starsReward": 15,
    "fen": "8/5ppp/2q1k3/8/3P4/4K3/5PPP/8 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "d4d5",
      "e6d7",
      "d5c6"
    ],
    "prompt": "Vua Đen e6 và Hậu Đen c6 đang đứng ngang hàng — Tốt d4 tấn công thế nào?",
    "lesson": "Đòn Tốt Chĩa Đôi: 1. d5+ được Vua e3 bảo vệ vừa chiếu Vua vừa dọa Hậu, Vua Đen phải lùi và Tốt ăn gọn Hậu c6!"
  },
  {
    "id": "puz_23_discovered_queen",
    "order": 20,
    "title": "Mở Đường Pháo Bắt Hậu",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (2 nước)",
    "themeTag": "💥 Chiếu mở bắt Hậu",
    "starsReward": 20,
    "fen": "4k3/ppp2ppp/8/3q4/8/8/PPP1BPPP/4R1K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "e2f3",
      "e8d8",
      "f3d5"
    ],
    "prompt": "Xe Trắng e1 đang ngắm thẳng Vua Đen — Tượng e2 nhảy đi đâu để bắt Hậu d5?",
    "lesson": "Đòn Chiếu Mở (Discovered Check): 1. Bf3+ mở đường cho Xe e1 chiếu Vua Đen, đồng thời Tượng khóa mục tiêu ăn gọn Hậu d5 ở nước sau!"
  },
  {
    "id": "puz_24_rook_skewer_black",
    "order": 21,
    "title": "Xe Đen Xiên Ngang Bắt Hậu",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (2 nước)",
    "themeTag": "🏹 Xe xiên hàng 2",
    "starsReward": 15,
    "fen": "r5k1/5ppp/4b3/8/8/8/2K3QP/8 b - - 0 1",
    "sideToMove": "b",
    "solutionUci": [
      "a8a2",
      "c2c3",
      "a2g2"
    ],
    "prompt": "Quân Đen đi! Vua Trắng c2 và Hậu Trắng g2 đang nằm chung hàng ngang số 2!",
    "lesson": "Xe Đen lao xuống 1... Ra2+ (có Tượng e6 bảo vệ!) chiếu xiên qua Vua Trắng để thu phục Hậu Trắng ở g2!"
  },
  {
    "id": "puz_25_remove_defender",
    "order": 22,
    "title": "Tiêu Diệt Vệ Sĩ Của Hậu",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (2 nước)",
    "themeTag": "🎯 Diệt quân bảo vệ",
    "starsReward": 20,
    "fen": "4k3/ppp2ppp/2n5/1B6/3q4/8/PPP2PPP/3Q2K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "b5c6",
      "b7c6",
      "d1d4"
    ],
    "prompt": "Hậu Đen d4 đang được Mã c6 bảo vệ — làm sao khiến Hậu Đen mất vệ sĩ?",
    "lesson": "Đòn Tiêu Diệt Quân Bảo Vệ: 1. Bxc6+ ăn Mã kèm chiếu Vua! Đen buộc phải ăn lại bxc6 rồi Hậu Trắng ung dung ăn không Hậu d4!"
  },
  {
    "id": "puz_26_opera_mate",
    "order": 23,
    "title": "Đêm Nhạc Kịch Morphy",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (2 nước)",
    "themeTag": "🎭 Chiếu hết Opera",
    "starsReward": 20,
    "fen": "4kb1r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "b3b8",
      "d7b8",
      "d1d8"
    ],
    "prompt": "Ván cờ nổi tiếng nhất lịch sử của danh thủ Paul Morphy — dứt điểm trong 2 nước!",
    "lesson": "Chiếu hết Opera huyền thoại: Thí Hậu 1. Qb8+ kéo Mã d7 rời vị trí che chắn, mở toang cột d cho Xe phóng lên 2. Rd8# (có Tượng g5 giữ)!"
  },
  {
    "id": "puz_27_queen_deflection",
    "order": 24,
    "title": "Đánh Lạc Hướng Hậu Đen",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (2 nước)",
    "themeTag": "🪤 Đánh lạc hướng",
    "starsReward": 20,
    "fen": "5qk1/pp3p1p/2p3pQ/8/8/8/PBP2PPP/4R1K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "e1e8",
      "f8e8",
      "h6g7"
    ],
    "prompt": "Hậu Đen f8 đang canh giữ ô g7 — làm sao kéo Hậu Đen rời khỏi chốt canh?",
    "lesson": "Xe Trắng lao lên 1. Re8! ghim và ép Hậu Đen phải ăn sang e8, lập tức bỏ trống ô g7 cho Hậu Trắng kết hợp Tượng b2 chiếu hết 2. Qg7#!"
  },
  {
    "id": "puz_28_rook_battery_mate",
    "order": 25,
    "title": "Đại Bác Song Xe Hàng Đáy",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (2 nước)",
    "themeTag": "🚀 Chồng hai Xe cột d",
    "starsReward": 15,
    "fen": "2r3k1/5ppp/8/8/8/8/3R1PPP/3R2K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "d2d8",
      "c8d8",
      "d1d8"
    ],
    "prompt": "Trắng đã chồng 2 khẩu đại bác Xe trên cột d — công phá hàng đáy Đen ngay!",
    "lesson": "Sức mạnh Chồng Đôi Xe (Battery): 1. Rd8+ ép Xe Đen duy nhất phải đổi, rồi Xe thứ hai lao xuống 2. Rxd8# chiếu hết!"
  },
  {
    "id": "puz_29_black_royal_fork",
    "order": 26,
    "title": "Kỵ Sĩ Đen Chĩa Đôi",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (2 nước)",
    "themeTag": "🐴 Mã Đen bắt Hậu",
    "starsReward": 15,
    "fen": "6k1/5ppp/8/2b5/4n3/8/5PPP/3Q2K1 b - - 0 1",
    "sideToMove": "b",
    "solutionUci": [
      "e4f2",
      "g1f1",
      "f2d1"
    ],
    "prompt": "Tới lượt Quân Đen! Tượng c5 đang yểm trợ ô f2 — Mã Đen tung cú nhảy nào?",
    "lesson": "Mã Đen nhảy vào 1... Nf2+ (được Tượng c5 bảo vệ nên Vua Trắng không ăn được!), ép Vua chạy sang f1 rồi Mã bắt gọn Hậu Trắng d1!"
  },
  {
    "id": "puz_30_hook_mate",
    "order": 27,
    "title": "Lưỡi Câu Chiến Thắng",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (2 nước)",
    "themeTag": "🪝 Chiếu hết Lưỡi Câu",
    "starsReward": 20,
    "fen": "3k4/2p2p2/3p1N2/4P3/8/8/6PP/R5K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "a1a8",
      "d8e7",
      "a8e8"
    ],
    "prompt": "Mã f6 được Tốt e5 giữ vững như chiếc lưỡi câu — đưa Xe vào chiếu hết trong 2 nước!",
    "lesson": "Chiếu hết Lưỡi Câu (Hook Mate): 1. Ra8+ ép Vua Đen sang e7, rồi 2. Re8# chiếu hết vì Mã f6 được Tốt e5 bảo vệ và khóa sạch lối thoát!"
  },
  {
    "id": "puz_31_pinned_defender_mate",
    "order": 28,
    "title": "Vệ Sĩ Bị Ghim Bất Động!",
    "tier": "tactics",
    "tierLabel": "🦊 Tinh Anh (1 nước)",
    "themeTag": "📌 Vệ sĩ giả (Ghim)",
    "starsReward": 20,
    "fen": "6rk/6p1/7p/6Q1/8/8/1B4PP/6K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "g5h6"
    ],
    "prompt": "Nhìn qua tưởng Tốt g7 đang bảo vệ Tốt h6 — nhưng hãy nhìn kỹ Tượng Trắng ở b2!",
    "lesson": "Vệ Sĩ Ảo: Hậu ăn thẳng 1. Qxh6#! Tốt Đen g7 bị Tượng Trắng b2 ghim cứng vào Vua h8 nên tuyệt đối không được phép ăn ra h6!"
  },
  {
    "id": "puz_10_queen_sac_backrank",
    "order": 29,
    "title": "Món Quà Bất Ngờ Hàng Đáy",
    "tier": "master",
    "tierLabel": "🐉 Siêu Trí Tuệ (2 nước)",
    "themeTag": "🎁 Thí Hậu đánh lạc hướng",
    "starsReward": 25,
    "fen": "3r2k1/5ppp/8/8/8/8/4QPPP/4R1K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "e2e8",
      "d8e8",
      "e1e8"
    ],
    "prompt": "Thí một quân thật táo bạo để chiếu hết hàng ngang cuối trong 2 nước!",
    "lesson": "Tuyệt chiêu Đánh Lạc Hướng: 1. Qe8+ ép Xe Đen ăn lên, rồi Xe Trắng lao xuống Rxe8# chiếu hết!"
  },
  {
    "id": "puz_11_anastasia",
    "order": 30,
    "title": "Tuyệt Chiêu Anastasia",
    "tier": "master",
    "tierLabel": "🐉 Siêu Trí Tuệ (2 nước)",
    "themeTag": "🌟 Thí Hậu mở cột h",
    "starsReward": 25,
    "fen": "5r1k/4Nppp/8/7Q/8/R7/5PPP/6K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "h5h7",
      "h8h7",
      "a3h3"
    ],
    "prompt": "Mã e7 đã khóa chặt 2 ô g8 và g6 — hãy mở đường cột h chiếu hết trong 2 nước!",
    "lesson": "Đòn Anastasia kinh điển: Thí Hậu 1. Qxh7+ kéo Vua Đen ra cột h, rồi kéo Xe sang Rh3# thắng tuyệt đẹp!"
  },
  {
    "id": "puz_12_philidor_smothered",
    "order": 31,
    "title": "Huyền Thoại Thí Hậu Nghẹt Thở",
    "tier": "master",
    "tierLabel": "🐉 Siêu Trí Tuệ (2 nước)",
    "themeTag": "👑 Tuyệt kỹ Philidor",
    "starsReward": 25,
    "fen": "5r1k/6pp/7N/8/2Q5/8/5PPP/6K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "c4g8",
      "f8g8",
      "h6f7"
    ],
    "prompt": "Làm sao ép Xe Đen tự nhốt Vua mình để Mã nhảy vào chiếu hết?",
    "lesson": "Tuyệt kỹ Philidor: Thí Hậu 1. Qg8+ buộc Xe Đen ăn về g8 tự bít lối thoát, rồi Mã nhảy Nf7# chiếu hết!"
  },
  {
    "id": "puz_32_legals_mate",
    "order": 32,
    "title": "Cạm Bẫy Hiệp Sĩ Légal",
    "tier": "master",
    "tierLabel": "🐉 Siêu Trí Tuệ (2 nước)",
    "themeTag": "⚜️ Chiếu hết Légal",
    "starsReward": 25,
    "fen": "r2qkbnr/ppp2ppp/2np4/4N3/2B1P1b1/2N5/PPPP1PPP/R1BbK2R w KQkq - 0 5",
    "sideToMove": "w",
    "solutionUci": [
      "c4f7",
      "e8e7",
      "c3d5"
    ],
    "prompt": "Đen vừa tham lam ăn Hậu Trắng ở d1! Dùng 3 quân nhẹ chiếu hết Vua Đen trong 2 nước!",
    "lesson": "Đòn Légal lừng danh: 1. Bxf7+ kéo Vua Đen lên e7, rồi Mã c3 phóng lên 2. Nd5# — ba quân nhẹ phối hợp khóa sạch Vua Đen giữa bàn cờ!"
  },
  {
    "id": "puz_33_boden_queen_sac",
    "order": 33,
    "title": "Thí Hậu Mở Đường Boden",
    "tier": "master",
    "tierLabel": "🐉 Siêu Trí Tuệ (2 nước)",
    "themeTag": "💎 Thí Hậu + Song Tượng",
    "starsReward": 25,
    "fen": "2kr4/pp1n1ppp/2n5/8/5B2/2Q5/PPP2PPP/2KR1B2 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "c3c6",
      "b7c6",
      "f1a6"
    ],
    "prompt": "Tốt b7 đang che đường chiếu của Tượng — thí quân nào để mở toang cánh Hậu Đen?",
    "lesson": "Đòn Thí Hậu Mở Đường: 1. Qxc6+! buộc Tốt b7 ăn sang c6, làm hở ngay đường chéo a6–c8 cho Tượng lao lên 2. Ba6# chiếu hết Boden!"
  },
  {
    "id": "puz_34_reti_masterpiece",
    "order": 34,
    "title": "Sấm Sét Chiếu Đôi Réti (3 Nước)",
    "tier": "master",
    "tierLabel": "🐉 Siêu Trí Tuệ (3 nước)",
    "themeTag": "⚡ Thí Hậu + Chiếu Đôi",
    "starsReward": 30,
    "fen": "rnb1kb1r/ppp2ppp/8/4q3/4n3/3Q4/PPPB1PPP/2KR1BNR w kq - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "d3d8",
      "e8d8",
      "d2g5",
      "d8e8",
      "d1d8"
    ],
    "prompt": "Tuyệt phẩm Vienna 1910 của Đại Kiện Tướng Réti! Tìm chuỗi 3 nước chiếu hết Vua Đen!",
    "lesson": "Kiệt tác Réti: Thí Hậu 1. Qd8+!! kéo Vua Đen vào cột d để tung đòn Chiếu Đôi 2. Bg5+ (cả Tượng lẫn Xe d1 cùng chiếu!), ép Ke8 rồi 3. Rd8#!"
  },
  {
    "id": "puz_35_black_smothered",
    "order": 35,
    "title": "Rồng Đen Thí Hậu Nghẹt Thở",
    "tier": "master",
    "tierLabel": "🐉 Siêu Trí Tuệ (2 nước)",
    "themeTag": "🐉 Đen thí Hậu Philidor",
    "starsReward": 25,
    "fen": "6k1/5ppp/8/2q5/8/7n/6PP/5R1K b - - 0 1",
    "sideToMove": "b",
    "solutionUci": [
      "c5g1",
      "f1g1",
      "h3f2"
    ],
    "prompt": "Quân Đen đi! Đổi vai thực hiện tuyệt kỹ thí Hậu nghẹt thở vào góc Vua Trắng!",
    "lesson": "Hậu Đen hi sinh dũng mãnh 1... Qg1+! buộc Xe Trắng ăn về g1 tự khóa kín Vua h1, rồi Mã Đen nhảy vào 2... Nf2# chiếu hết!"
  },
  {
    "id": "puz_36_underpromo_fork",
    "order": 36,
    "title": "Phong Mã Chĩa Đôi Bắt Hậu!",
    "tier": "master",
    "tierLabel": "🐉 Siêu Trí Tuệ (2 nước)",
    "themeTag": "🐴 Phong Mã bắt Hậu",
    "starsReward": 25,
    "fen": "4k3/q1P2ppp/8/8/8/8/5PPP/6K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "c7c8n",
      "e8d7",
      "c8a7"
    ],
    "prompt": "Nếu phong Hậu ở c8 thì Hậu Đen vẫn thoát hoặc phản công — nên phong quân gì?",
    "lesson": "Trí tuệ Phong Mã: 1. c8=N+! biến thành Mã vừa chiếu Vua e8 vừa chĩa thẳng Hậu Đen a7, Vua chạy là bắt sống Hậu ngay!"
  },
  {
    "id": "puz_37_blind_swine_3move",
    "order": 37,
    "title": "Cơn Lốc Song Xe Hàng 7 (3 Nước)",
    "tier": "master",
    "tierLabel": "🐉 Siêu Trí Tuệ (3 nước)",
    "themeTag": "🌪️ Song Xe càn quét",
    "starsReward": 30,
    "fen": "5rk1/1R3Rpp/8/8/8/8/6PP/6K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "f7g7",
      "g8h8",
      "g7h7",
      "h8g8",
      "b7g7"
    ],
    "prompt": "Hai Xe Trắng đã chiếm trọn hàng 7 — quét sạch lá chắn Tốt chiếu hết trong 3 nước!",
    "lesson": "Đòn Blind Swine kinh điển: 1. Rxg7+ Kh8 2. Rxh7+ Kg8 3. Rbg7# — hai Xe thay nhau dọn sạch Tốt g7, h7 làm Vua Đen không có đường thoát!"
  },
  {
    "id": "puz_38_greco_pin_sac",
    "order": 38,
    "title": "Thí Hậu Kết Hợp Đòn Ghim",
    "tier": "master",
    "tierLabel": "🐉 Siêu Trí Tuệ (2 nước)",
    "themeTag": "🔥 Thí Hậu + Ghim Xe",
    "starsReward": 25,
    "fen": "5rk1/ppp2ppp/8/3Q4/2B5/8/PPP2PPP/4R1K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "d5f7",
      "f8f7",
      "e1e8"
    ],
    "prompt": "Tượng c4 đang ngắm thẳng vào f7 và g8 — hãy tung đòn thí Hậu sấm sét!",
    "lesson": "Sự kết hợp hoàn hảo: 1. Qxf7+! kéo Xe Đen về f7 rơi đúng vào tia Ghim của Tượng c4, khiến Xe Đen tê liệt không thể lùi về cản 2. Re8#!"
  },
  {
    "id": "puz_39_anti_stalemate_rook",
    "order": 39,
    "title": "Phá Bẫy Hòa Bế Tắc (Phong Xe!)",
    "tier": "master",
    "tierLabel": "🐉 Siêu Trí Tuệ (2 nước)",
    "themeTag": "🧠 Phong Xe tránh Hòa Pat",
    "starsReward": 30,
    "fen": "8/k1P5/2K5/8/8/8/8/8 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "c7c8r",
      "a7a6",
      "c8a8"
    ],
    "prompt": "Cẩn thận cạm bẫy! Nếu phong Hậu ở c8 sẽ bị Hòa Pat ngay — bạn chọn quân nào để thắng?",
    "lesson": "Tuyệt kỹ Cờ Tàn: Nếu 1. c8=Q?? thì đường chéo của Hậu khóa luôn ô a6 làm Vua Đen hết nước đi (Hòa cờ)! Phải phong Xe 1. c8=R!! nhường ô Ka6 rồi 2. Ra8# chiếu hết!"
  },
  {
    "id": "puz_40_philidor_3move",
    "order": 40,
    "title": "Trùm Cuối: Liên Hoàn 3 Nước Philidor!",
    "tier": "master",
    "tierLabel": "🐉 Siêu Trí Tuệ (3 nước)",
    "themeTag": "🏆 Đại Kiện Tướng 3 nước",
    "starsReward": 35,
    "fen": "5rk1/5Npp/8/8/2Q5/8/5PPP/6K1 w - - 0 1",
    "sideToMove": "w",
    "solutionUci": [
      "f7h6",
      "g8h8",
      "c4g8",
      "f8g8",
      "h6f7"
    ],
    "prompt": "Thử thách Trùm Cuối! Thực hiện trọn vẹn chuỗi 3 nước Chiếu Đôi + Thí Hậu + Mã Nghẹt Thở!",
    "lesson": "Đỉnh cao nghệ thuật Cờ Vua: 1. Nh6+ (Chiếu Đôi ép Vua vào góc Kh8), 2. Qg8+!! (Thí Hậu ép Rxg8 tự nhốt Vua) và 3. Nf7# chiếu hết nghẹt thở!"
  }
];

export function getDailyPuzzle(epochDay = Math.floor(Date.now() / 86_400_000)): KidPuzzleDto {
  const idx = ((epochDay % KID_PUZZLES.length) + KID_PUZZLES.length) % KID_PUZZLES.length;
  return KID_PUZZLES[idx]!;
}

export interface CompactLichessPuzzleRow {
  id: string;
  r: number;
  rd: number;
  p: number;
  k: "t" | "d";
  f: string;
  s: "w" | "b";
  sm: string;
  m: string[];
  th: string[];
}

export const ELO_TEST_TOTAL_QUESTIONS = 15;
export const ELO_TEST_DECISION_INDICES: readonly number[] = [3, 7, 11, 14];
export const ELO_TEST_LICHESS_START_RATING = 780;
export const ELO_TEST_LICHESS_START_RD = 460;
export const ELO_TEST_MIN_RATING = 350;
export const ELO_TEST_MAX_RATING = 2250;

export const LICHESS_ELO_TEST_BANK: readonly CompactLichessPuzzleRow[] = [{"id":"lc_0OuiZ","r":548,"rd":84,"p":676,"k":"t","f":"rq3rk1/pb1nb1pp/1pp1Nn2/8/3P4/2P3Q1/PP1N2PP/R1B2RK1 w - - 1 14","s":"w","sm":"d8b8","m":["g3g7"],"th":["kingsideAttack","mate","mateIn1","oneMove"]},{"id":"lc_1VSxW","r":570,"rd":84,"p":1031,"k":"t","f":"3r2k1/1b3ppp/pQ6/3p1P2/3P2n1/2N3q1/PP2r1B1/R5K1 w - - 0 27","s":"w","sm":"e8e2","m":["b6d8","e2e8","d8e8"],"th":["hangingPiece","kingsideAttack","mate","mateIn2"]},{"id":"lc_0Q172","r":578,"rd":81,"p":615,"k":"t","f":"5r1k/p2RQ1pp/8/8/5q2/1P2N3/P5PP/7K b - - 6 30","s":"b","sm":"d1d7","m":["f4f1","e3f1","f8f1"],"th":["backRankMate","endgame","mate","mateIn2"]},{"id":"lc_0otm9","r":586,"rd":80,"p":652,"k":"t","f":"r2qk2r/ppp1p2p/4P1p1/3nQ3/3p4/3P4/PP1K2PP/n5NR w kq - 0 16","s":"w","sm":"f6d5","m":["e5h8"],"th":["hangingPiece","mate","mateIn1","middlegame"]},{"id":"lc_070Zi","r":630,"rd":83,"p":733,"k":"t","f":"8/6p1/3k1p1p/4qQ1P/4PKP1/8/8/8 w - - 1 64","s":"w","sm":"e7e5","m":["f5e5","f6e5","f4f5"],"th":["crushing","endgame","master","queenEndgame"]},{"id":"lc_03ZLx","r":667,"rd":85,"p":848,"k":"t","f":"8/2N1k1p1/3p3p/8/1r4P1/5K1P/8/8 w - - 1 41","s":"w","sm":"f7e7","m":["c7d5","e7e6","d5b4"],"th":["crushing","endgame","fork","short"]},{"id":"lc_06TaJ","r":674,"rd":79,"p":634,"k":"t","f":"8/R6p/8/2pB4/3b4/2k5/PR1r2PP/7K b - - 0 34","s":"b","sm":"b8b2","m":["d2d1"],"th":["backRankMate","endgame","mate","mateIn1"]},{"id":"lc_09RCH","r":698,"rd":81,"p":661,"k":"t","f":"8/pb5p/1p3p1N/2b2N2/7P/P4kP1/5P2/4R1K1 b - - 1 31","s":"b","sm":"a1e1","m":["c5f2","g1h2","f2e1"],"th":["advantage","endgame","fork","short"]},{"id":"lc_04BWh","r":705,"rd":85,"p":663,"k":"d","f":"8/1pkn3Q/2pb4/p3q3/8/8/PPB2RPP/7K b - - 0 30","s":"b","sm":"f3f2","m":["e5e1","f2f1","e1f1"],"th":["endgame","fork","mate","mateIn2"]},{"id":"lc_05xH6","r":708,"rd":80,"p":2026,"k":"t","f":"8/6kp/1r1p1r2/8/R3p3/P1Pb2P1/3R1PB1/6K1 b - - 1 33","s":"b","sm":"a5a4","m":["b6b1","g1h2","f6h6"],"th":["advantage","endgame","master","short"]},{"id":"lc_00ghH","r":708,"rd":83,"p":1117,"k":"d","f":"5r1k/6p1/1Q2pq1p/P2P1r2/8/2P1R3/6PP/4R1K1 b - - 0 39","s":"b","sm":"d4d5","m":["f5f1","e1f1","f6f1"],"th":["endgame","mate","mateIn2","short"]},{"id":"lc_0BwuV","r":716,"rd":79,"p":739,"k":"t","f":"3r1rk1/pp3ppp/2p2q1n/4p1N1/2b4P/5P2/P1QN2P1/3R2K1 w - - 0 24","s":"w","sm":"e6c4","m":["c2h7"],"th":["kingsideAttack","mate","mateIn1","middlegame"]},{"id":"lc_02QUU","r":734,"rd":77,"p":828,"k":"d","f":"4k3/4bppp/pp6/4P3/P2PP3/4K1P1/7P/2B5 b - - 4 28","s":"b","sm":"f2e3","m":["e7g5","e3e2","g5c1"],"th":["advantage","bishopEndgame","endgame","short"]},{"id":"lc_05VUp","r":744,"rd":79,"p":2325,"k":"t","f":"5R2/p1p3r1/7k/3P2qr/8/1P1Q4/P4KP1/8 w - - 7 43","s":"w","sm":"h7h6","m":["f8h8","g7h7","h8h7"],"th":["endgame","mate","mateIn2","short"]},{"id":"lc_03iwX","r":748,"rd":81,"p":1271,"k":"d","f":"8/8/8/KP6/5p1P/5k2/4bP2/8 w - - 1 50","s":"w","sm":"e4f3","m":["b5b6","e2d3","b6b7"],"th":["advancedPawn","bishopEndgame","crushing","endgame"]},{"id":"lc_0p3b3","r":865,"rd":75,"p":2151,"k":"t","f":"5rk1/p4ppp/5qb1/2p5/2npP1P1/5PN1/PPQ3KP/R4R2 b - - 7 23","s":"b","sm":"d2c2","m":["c4e3","g2g1","e3c2"],"th":["crushing","fork","master","middlegame"]},{"id":"lc_0BXOg","r":953,"rd":75,"p":2673,"k":"t","f":"3r2k1/Bpp2ppp/8/3Nb3/2P5/P4qPP/1P2rP2/1K1Q3R w - - 5 24","s":"w","sm":"d6e5","m":["d5e7","g8f8","d1d8"],"th":["discoveredAttack","kingsideAttack","mate","mateIn2"]},{"id":"lc_0ZrWS","r":964,"rd":75,"p":7337,"k":"t","f":"8/1R6/5Kpk/3p4/6PP/b4P2/8/1q2r3 w - - 0 42","s":"w","sm":"b2b1q","m":["g4g5","h6h5","b7h7"],"th":["endgame","mate","mateIn2","short"]},{"id":"lc_0Opmu","r":969,"rd":75,"p":2267,"k":"t","f":"r6k/5Q1p/p1N2pp1/1pn5/8/2P1q3/PP4PP/7K w - - 0 28","s":"w","sm":"g7f6","m":["f7f6","h8g8","c6e7","e3e7","f6e7"],"th":["advantage","endgame","long"]},{"id":"lc_084gV","r":1011,"rd":75,"p":2663,"k":"t","f":"6k1/p5p1/1n6/8/2PQ2qp/3P1NN1/P5K1/8 b - - 0 41","s":"b","sm":"c5d4","m":["g4g3","g2h1","g3f3"],"th":["crushing","deflection","endgame","master"]},{"id":"lc_04sGR","r":1049,"rd":75,"p":4015,"k":"t","f":"r1b4r/1p1p1p2/p1n1kbpp/4pN2/2P1P3/5N2/PP3PPP/2KR1B1R w - - 0 15","s":"w","sm":"g7g6","m":["d1d6"],"th":["hookMate","mate","mateIn1","middlegame"]},{"id":"lc_05Pzc","r":1065,"rd":75,"p":9946,"k":"d","f":"rnb2rk1/pp4pp/2p5/3p1p2/3Pn2q/2NBPP2/PP4PN/R1BQR1K1 b - - 0 13","s":"b","sm":"f1h2","m":["h4f2","g1h1","e4g3"],"th":["kingsideAttack","mate","mateIn2","opening"]},{"id":"lc_01pl8","r":1069,"rd":75,"p":3463,"k":"t","f":"3r4/pR4p1/2p2N1k/4p2p/2B1Pn1N/1P6/P1P2PPP/3R2K1 b - - 0 31","s":"b","sm":"d7f6","m":["d8d1","c4f1","f4e2","g1h1","d1f1"],"th":["backRankMate","deflection","hangingPiece","long"]},{"id":"lc_02HLs","r":1078,"rd":75,"p":2552,"k":"d","f":"8/6k1/8/3Bq3/2p5/2P2Rp1/1P4P1/5R1K b - - 0 43","s":"b","sm":"f7d5","m":["e5h5","h1g1","h5h2"],"th":["endgame","fork","mate","mateIn2"]},{"id":"lc_0AOVc","r":1096,"rd":75,"p":3719,"k":"t","f":"2RQ4/5pkp/6p1/8/4P3/7n/4rr1P/3R3K b - - 10 35","s":"b","sm":"g1h1","m":["f2h2"],"th":["endgame","mate","mateIn1","oneMove"]},{"id":"lc_03c5v","r":1099,"rd":75,"p":5906,"k":"d","f":"r4nk1/p4q2/2p1p1pQ/2ppP3/5r2/6R1/PPP4P/6RK w - - 2 27","s":"w","sm":"a4f4","m":["g3g6","f8g6","g1g6","f7g6","h6g6"],"th":["crushing","exposedKing","kingsideAttack","long"]},{"id":"lc_00Aas","r":1128,"rd":75,"p":8579,"k":"t","f":"3r1rk1/1p2q1pp/5p2/8/1P1n4/6Q1/PPBB1PPP/R4RK1 b - - 0 20","s":"b","sm":"d1c2","m":["d4e2","g1h1","e2g3","f2g3","d8d2"],"th":["crushing","fork","long","middlegame"]},{"id":"lc_02Zr8","r":1165,"rd":75,"p":2349,"k":"t","f":"2k5/p1p2ppp/2R5/8/8/6Pb/PPQ1qb1P/R6K b - - 1 22","s":"b","sm":"g1h1","m":["e2f3"],"th":["endgame","mate","mateIn1","oneMove"]},{"id":"lc_01mxD","r":1173,"rd":75,"p":2297,"k":"t","f":"rn3rk1/p1b2ppp/1p1qp3/1P1p2n1/3P4/PN1QPN2/5PPP/R3BRK1 b - - 0 17","s":"b","sm":"b4b5","m":["g5f3","g2f3","d6h2"],"th":["kingsideAttack","mate","mateIn2","opening"]},{"id":"lc_00ICz","r":1181,"rd":75,"p":5992,"k":"t","f":"2k3r1/1p1q3p/1p2p3/1NbpQr2/P1p2P2/6P1/6KP/R4R2 w - - 1 32","s":"w","sm":"f8f5","m":["b5a7","c8d8","e5b8","d8e7","b8g8"],"th":["crushing","long","middlegame","skewer"]},{"id":"lc_00Bul","r":1191,"rd":75,"p":2696,"k":"d","f":"rnbqk2r/pp3ppp/5n2/4N3/2p5/2P5/P1PPQPPP/R1B1K2R w KQkq - 0 9","s":"w","sm":"d5c4","m":["e5c6","c8e6","c6d8"],"th":["advantage","discoveredAttack","discoveredCheck","opening"]},{"id":"lc_014p4","r":1230,"rd":75,"p":9789,"k":"t","f":"3rn2r/pp1q1pkp/2B1b1p1/1Np1p3/8/4N1P1/PP1QPP1P/R2R2K1 b - - 0 18","s":"b","sm":"g2c6","m":["d7d2","d1d2","d8d2"],"th":["crushing","master","middlegame","short"]},{"id":"lc_00ZSd","r":1250,"rd":74,"p":3060,"k":"d","f":"2R5/5pk1/pb4p1/1p1q4/3P1P1p/P3r2P/1PQ3P1/3R3K b - - 7 45","s":"b","sm":"g1h1","m":["e3h3","h1g1","b6d4","d1d4","d5d4"],"th":["crushing","endgame","long","pin"]},{"id":"lc_015mX","r":1258,"rd":75,"p":6223,"k":"t","f":"r3k2r/1ppqb2p/p1b1N3/3pPp2/3P2Q1/2P5/PP4PP/RNB3K1 w kq - 0 15","s":"w","sm":"g6f5","m":["g4h5"],"th":["mate","mateIn1","middlegame","oneMove"]},{"id":"lc_00tB9","r":1277,"rd":75,"p":5214,"k":"d","f":"1k1r3r/1Bq1b1p1/p2p4/2n1p1P1/4P3/4BP2/1PPQN3/2KR3R b - - 0 24","s":"b","sm":"d5b7","m":["c5b3","c1b1","b3d2"],"th":["advantage","middlegame","pin","queensideAttack"]},{"id":"lc_02O8w","r":1292,"rd":74,"p":30661,"k":"t","f":"2R2rk1/5pp1/p5np/b2p4/3P4/Pq1BPN2/1P3QPP/3R2K1 b - - 0 26","s":"b","sm":"c2c8","m":["b3d1","f2f1","d1f1","g1f1","f8c8"],"th":["advantage","fork","hangingPiece","long"]},{"id":"lc_003S3","r":1319,"rd":75,"p":15522,"k":"d","f":"1r3k1r/pNqnppb1/6pn/2p3Np/7P/2P2Q2/PP3PP1/R1B1K2R w KQ - 3 16","s":"w","sm":"a8b8","m":["g5e6","f8g8","e6c7"],"th":["advantage","middlegame","pin","short"]},{"id":"lc_01VQD","r":1330,"rd":75,"p":8205,"k":"t","f":"r1b2rk1/ppp2p1p/6p1/1N1P2q1/1PPbBp2/6P1/1P2Q1P1/R1B2R1K b - - 0 18","s":"b","sm":"h2g3","m":["g5h6","e2h5","h6h5"],"th":["mate","mateIn2","middlegame","short"]},{"id":"lc_0040n","r":1331,"rd":74,"p":3186,"k":"d","f":"r7/p2k1pp1/p1p1pn2/3p4/3P4/P3PQp1/1PP2P1R/2K5 b - - 0 20","s":"b","sm":"h1h2","m":["g3h2","f3h3","f6g4"],"th":["advancedPawn","advantage","endgame","short"]},{"id":"lc_01PBg","r":1348,"rd":75,"p":5187,"k":"t","f":"5r2/2p2pbk/4p1p1/7p/1q3P1n/pP3Q2/P5P1/1BBR3K w - - 0 29","s":"w","sm":"f5h4","m":["f3h5","h7g8","h5h4"],"th":["advantage","middlegame","pin","short"]},{"id":"lc_01X6J","r":1372,"rd":75,"p":2806,"k":"t","f":"r1b1qknQ/6p1/6P1/p2p1NR1/5P2/1P2p3/P1P4P/4R2K b - - 0 32","s":"b","sm":"d4f5","m":["e8e4","h1g1","c8f5"],"th":["advantage","intermezzo","middlegame","short"]},{"id":"lc_01Gqt","r":1393,"rd":74,"p":4530,"k":"t","f":"4Q3/6bk/6pp/pp6/8/P2qBP1P/1P6/K1R5 b - - 0 37","s":"b","sm":"a2a3","m":["d3a3","a1b1","a3b2"],"th":["endgame","mate","mateIn2","pin"]},{"id":"lc_017zX","r":1418,"rd":74,"p":18119,"k":"t","f":"6qk/1p4p1/B1n2rQp/3p4/8/2P2P2/P6P/6RK w - - 1 30","s":"w","sm":"f8f6","m":["g6f6","g7f6","g1g8","h8g8","a6b7"],"th":["crushing","discoveredAttack","endgame","long"]},{"id":"lc_00ofO","r":1446,"rd":75,"p":4668,"k":"t","f":"8/6pp/2p1kp2/P1Bpn3/1P6/7P/r4PP1/4R1K1 w - - 3 32","s":"w","sm":"f7e6","m":["f2f4","e6f5","f4e5"],"th":["crushing","endgame","short"]},{"id":"lc_01Btz","r":1458,"rd":74,"p":33410,"k":"t","f":"2r1k2r/1p2bppp/1q1p4/p2Pp1P1/P4n1P/1N3P2/1PPQ4/2KR1B1R b k - 0 17","s":"b","sm":"a2a4","m":["b6b3","f1b5","e8f8"],"th":["advantage","defensiveMove","middlegame","pin"]},{"id":"lc_0000D","r":1460,"rd":75,"p":37953,"k":"d","f":"5rk1/1p3ppp/pq1Q1b2/8/8/1P3N2/P4PPP/3R2K1 b - - 3 27","s":"b","sm":"d3d6","m":["f8d8","d6d8","f6d8"],"th":["advantage","endgame","short"]},{"id":"lc_00IUT","r":1510,"rd":73,"p":29068,"k":"t","f":"1r2r1k1/ppp1q1pp/4b3/4P3/1Q1R1P2/8/P5PP/R1B3K1 b - - 0 19","s":"b","sm":"d1d4","m":["c7c5","b4a3","c5d4","a3e7","e8e7"],"th":["crushing","fork","long","middlegame"]},{"id":"lc_012wC","r":1543,"rd":75,"p":3637,"k":"t","f":"r2q1rk1/pbpn1p1n/1p1bp2Q/8/8/1B1P1NN1/PPP2PPP/R3K2R w KQ - 1 13","s":"w","sm":"f6h7","m":["g3h5","d8f6","h5f6"],"th":["advantage","kingsideAttack","middlegame","quietMove"]},{"id":"lc_00AFG","r":1560,"rd":75,"p":2704,"k":"d","f":"r4rk1/5ppp/p3bp2/2q2N1Q/Ppp5/8/1PP2PPP/R2R2K1 w - - 0 22","s":"w","sm":"c7c5","m":["f5h6","g7h6","h5c5"],"th":["advantage","discoveredAttack","middlegame","short"]},{"id":"lc_01YV3","r":1572,"rd":75,"p":10406,"k":"t","f":"1r4k1/p3R2p/3p2pQ/3q4/3b4/3p4/PP3rPP/1RB4K w - - 0 23","s":"w","sm":"f8f2","m":["h6h7","g8f8","c1h6","d4g7","h7g7"],"th":["long","mate","mateIn3","middlegame"]},{"id":"lc_01T20","r":1597,"rd":74,"p":2724,"k":"t","f":"8/5pk1/P4b2/6p1/6Pp/3R3K/R1P1r2P/8 b - - 0 45","s":"b","sm":"a5a6","m":["f6e5","d3g3","h4g3"],"th":["crushing","endgame","short"]},{"id":"lc_01Fbm","r":1621,"rd":75,"p":3951,"k":"t","f":"4r1k1/4rp1p/p2p2pP/1pqP2P1/3b1B2/PP6/2PQ1R2/1K3R2 w - - 1 30","s":"w","sm":"c4c5","m":["f4d6","c5c3","d2c3"],"th":["crushing","master","middlegame","short"]},{"id":"lc_00aG8","r":1637,"rd":74,"p":2243,"k":"t","f":"1r3k2/p4ppp/2r5/5N2/P2P4/8/2P2PPP/3Q2K1 b - - 4 23","s":"b","sm":"d6f5","m":["c6b6","g1f1","b6b1","d1b1","b8b1"],"th":["advantage","endgame","long","pin"]},{"id":"lc_00DII","r":1637,"rd":75,"p":4229,"k":"d","f":"2rr2k1/p5p1/1p5p/2pq1p1P/8/P4QR1/5PP1/4R1K1 w - - 0 32","s":"w","sm":"c4d5","m":["e1e8","g8f7","f3d5","d8d5","e8c8"],"th":["advantage","endgame","intermezzo","long"]},{"id":"lc_01ctt","r":1662,"rd":73,"p":12979,"k":"t","f":"8/ppp1kpp1/3b2np/3p3b/3P1B2/2P4P/PPBN1PP1/5K2 w - - 1 24","s":"w","sm":"e5g6","m":["f4d6","e7d6","g2g4","g6f4","g4h5"],"th":["crushing","endgame","long","trappedPiece"]},{"id":"lc_002Uy","r":1666,"rd":75,"p":7982,"k":"d","f":"8/8/1p6/k7/P7/1KR4r/8/8 b - - 27 64","s":"b","sm":"c4c3","m":["h3c3","b3c3","a5a4","c3b2","a4b4"],"th":["crushing","defensiveMove","endgame","long"]},{"id":"lc_00ZDZ","r":1702,"rd":75,"p":8502,"k":"t","f":"8/pp4k1/2p3p1/3nRr2/3P1PK1/2P5/PP6/5R2 b - - 0 36","s":"b","sm":"g3g4","m":["f5e5","d4e5","d5e3","g4f3","e3f1"],"th":["advantage","endgame","fork","long"]},{"id":"lc_00IUW","r":1708,"rd":74,"p":3567,"k":"d","f":"8/2p1r1kp/5pp1/3P3r/4P3/2N1QbPq/PPP2R1P/5RK1 b - - 4 23","s":"b","sm":"a7e3","m":["h3g3","h2g3","h5h1"],"th":["clearance","kingsideAttack","mate","mateIn2"]},{"id":"lc_01FmQ","r":1718,"rd":75,"p":11141,"k":"t","f":"3r2k1/2B1P1pp/1Q3p2/2b5/P3n3/5N2/2q2PPP/5RK1 b - - 0 32","s":"b","sm":"e6e7","m":["c2f2","f1f2","d8d1","f3e1","d1e1"],"th":["long","mate","mateIn3","middlegame"]},{"id":"lc_015JI","r":1731,"rd":74,"p":5607,"k":"t","f":"4r3/pp3kp1/5q2/3P3R/2Q5/2b3PP/P4P1K/3R4 b - - 2 34","s":"b","sm":"e2c4","m":["f6f2","h2h1","f2f3"],"th":["crushing","endgame","short"]},{"id":"lc_00gym","r":1761,"rd":74,"p":2365,"k":"t","f":"r2qkb1r/pp2pppp/3p1n2/4n3/4b1PN/2PB3P/PP3P2/RNBQK2R w KQkq - 0 12","s":"w","sm":"g6e4","m":["d3e4","f6e4","d1a4","e5c6","a4e4"],"th":["advantage","fork","long","opening"]},{"id":"lc_006om","r":1783,"rd":74,"p":9758,"k":"d","f":"1r3k2/5p1p/2p1pp2/P2n4/r3N3/P4PK1/2R2P1P/2R5 w - - 10 30","s":"w","sm":"c4a4","m":["e4c5","a4a5","c5d7","f8g7","d7b8"],"th":["crushing","endgame","fork","long"]},{"id":"lc_016rF","r":1803,"rd":75,"p":9106,"k":"t","f":"r5k1/pppb2p1/1bnp1q2/6N1/8/2NQ2B1/PP4PP/7K w - - 0 20","s":"w","sm":"f8f6","m":["d3h7","g8f8","h7h8","f8e7","c3d5"],"th":["kingsideAttack","long","mate","mateIn3"]},{"id":"lc_00dqP","r":1839,"rd":75,"p":7221,"k":"t","f":"r1b2rk1/5p1p/p3pq2/1p1p4/7n/1P5P/P1P1QPB1/1K1R2R1 w - - 0 22","s":"w","sm":"f4f6","m":["g2d5","h4g6","d5a8"],"th":["advantage","discoveredAttack","discoveredCheck","middlegame"]},{"id":"lc_007en","r":1862,"rd":75,"p":4402,"k":"t","f":"rn3rk1/4pp1p/3p2pB/2q4P/3QP1b1/Pp6/1P2B3/1K1R2NR b - - 0 20","s":"b","sm":"e3d4","m":["c5c2","b1a1","a8a3","b2a3","c2a2"],"th":["long","mate","mateIn3","middlegame"]},{"id":"lc_00IYg","r":1880,"rd":75,"p":2326,"k":"d","f":"r1b2r2/pp2n1p1/1qn1ppk1/3pP1N1/3P3P/P7/1P1Q1PP1/RN2K2R w KQ - 0 14","s":"w","sm":"f7f6","m":["h4h5","g6h6","g5e6","h6h7","e6f8"],"th":["advantage","discoveredAttack","discoveredCheck","long"]},{"id":"lc_00ttk","r":1901,"rd":75,"p":4432,"k":"d","f":"6k1/ppqn1rp1/2p3Qp/3p1N2/3P1bP1/2P2N1P/PP3P2/R5K1 b - - 5 21","s":"b","sm":"d2f3","m":["d7f8","g6h5","g7g6"],"th":["advantage","middlegame","short"]},{"id":"lc_00FF5","r":1926,"rd":75,"p":4728,"k":"t","f":"r3k3/ppp2p2/1b1p3p/4p2r/2B1P1bq/P1PP1P2/1P4PQ/RN3R1K w q - 3 19","s":"w","sm":"e7h4","m":["c4f7","e8e7","f7h5"],"th":["attackingF2F7","crushing","middlegame","short"]},{"id":"lc_00cxg","r":1948,"rd":75,"p":2632,"k":"d","f":"r2qk2r/1p2bp2/p2pp1p1/8/4b2P/4B3/PPPQB3/2K3RR w kq - 0 18","s":"w","sm":"g7g6","m":["d2d4","e4h1","d4h8","e8d7","h8d8"],"th":["advantage","fork","long","middlegame"]},{"id":"lc_00VNr","r":1954,"rd":75,"p":2709,"k":"d","f":"5rk1/npp3p1/p3Rr1p/2b5/3N4/4B2P/PPP2PP1/R5K1 b - - 0 22","s":"b","sm":"e4e6","m":["c5d4","e6f6","d4f6","e3a7","b7b6"],"th":["crushing","defensiveMove","long","middlegame"]},{"id":"lc_01Vce","r":1963,"rd":73,"p":13461,"k":"t","f":"2r4r/6b1/8/1b1pPQ2/2p2P1k/4P3/PP1B3q/2K5 w - - 8 34","s":"w","sm":"h5h4","m":["d2e1","h2g3","f5g5","h4h3","g5g3"],"th":["long","mate","mateIn3","middlegame"]},{"id":"lc_02ERf","r":1970,"rd":75,"p":2032,"k":"t","f":"r1r3k1/pp3pp1/2n1bb1p/8/1P1BB3/P4N1P/5PP1/2RR2K1 b - - 4 22","s":"b","sm":"e3d4","m":["c6d4","c1c8","a8c8","f3d4","c8d8"],"th":["advantage","long","middlegame"]},{"id":"lc_02rnG","r":1984,"rd":74,"p":9303,"k":"t","f":"r2qr1k1/p4p1p/2Q1b1pB/1BP1b3/4p3/8/P4PPP/2R2RK1 b - - 5 18","s":"b","sm":"e2b5","m":["d8h4","g2g3","h4h6"],"th":["crushing","master","middlegame","short"]},{"id":"lc_02fT9","r":2005,"rd":75,"p":10492,"k":"t","f":"r2q1rk1/p1p3pp/1pnp4/bN2pn2/P1P5/5NB1/5PPP/1R1Q1RK1 w - - 0 17","s":"w","sm":"e7f5","m":["d1d5","g8h8","d5c6","a7a6","b5a3"],"th":["advantage","defensiveMove","fork","long"]},{"id":"lc_01pSj","r":2012,"rd":75,"p":2861,"k":"t","f":"8/5k2/8/2N1p1p1/1P2Pn1p/2P2P1P/5RPK/1r6 b - - 5 37","s":"b","sm":"g1h2","m":["f4h5","g2g3","h4g3","h2g2","g3f2"],"th":["advancedPawn","crushing","endgame","fork"]},{"id":"lc_031pl","r":2078,"rd":75,"p":2957,"k":"t","f":"2rq1r1k/1p4pp/p7/2b1R3/3BQ3/7P/PP3PP1/6K1 w - - 0 25","s":"w","sm":"e7c5","m":["e5h5","h8g8","e4h7"],"th":["crushing","middlegame","short"]},{"id":"lc_01Xw1","r":2083,"rd":75,"p":2407,"k":"t","f":"r2q3r/3b1pk1/p2p1n2/npp1pPN1/4P1PQ/PBPP3P/2P5/R4RK1 w - - 3 20","s":"w","sm":"f8h8","m":["g5e6","d7e6","h4g5","g7f8","f5e6"],"th":["clearance","crushing","intermezzo","long"]},{"id":"lc_000qP","r":2087,"rd":74,"p":2318,"k":"d","f":"8/7R/8/5p2/4bk1P/8/2r5/5KR1 b - - 8 51","s":"b","sm":"f2f1","m":["f4f3","f1e1","c2c1","e1d2","c1g1"],"th":["crushing","endgame","exposedKing","long"]},{"id":"lc_00XbN","r":2117,"rd":75,"p":2175,"k":"d","f":"6k1/R4p1p/6P1/3p4/8/2b5/1r3rPP/5RK1 w - - 0 27","s":"w","sm":"e2f2","m":["g6f7","g8f8","a7a8"],"th":["advancedPawn","advantage","endgame","short"]},{"id":"lc_01R41","r":2122,"rd":74,"p":8818,"k":"t","f":"4r2k/6bp/p1bp2p1/1p2q3/1P2Pr2/2N2QP1/1BP2n1P/2K1R2R w - - 0 27","s":"w","sm":"f8f4","m":["g3f4","e5d4","c3d1"],"th":["crushing","middlegame","short"]},{"id":"lc_01oWi","r":2140,"rd":73,"p":11624,"k":"t","f":"8/p7/8/1PP1p3/4K3/2b3k1/8/8 w - - 0 49","s":"w","sm":"g4g3","m":["b5b6","a7b6","c5c6"],"th":["bishopEndgame","crushing","endgame","short"]},{"id":"lc_00ZvN","r":2166,"rd":75,"p":2344,"k":"d","f":"8/8/8/4k1pp/5p2/4KPPP/8/8 w - - 0 36","s":"w","sm":"f5f4","m":["g3f4","g5f4","e3d3","e5f6","h3h4"],"th":["crushing","defensiveMove","endgame","long"]},{"id":"lc_01kVV","r":2173,"rd":74,"p":5365,"k":"t","f":"2r5/1Qpq1k1p/1p1p2p1/4pn2/8/4N2P/P1Pr1PP1/R4RK1 w - - 12 28","s":"w","sm":"d4d2","m":["e3c4","d2c2","c4b6","c8b8","b7b8"],"th":["advantage","long","middlegame"]},{"id":"lc_0EbxV","r":2202,"rd":75,"p":2416,"k":"t","f":"1r3rk1/4qpp1/b3p2b/p2pP2P/3B2Q1/2P3R1/P4RB1/6K1 w - - 5 35","s":"w","sm":"c8b8","m":["f2f6","a6e2","g4e2"],"th":["advantage","middlegame","pin","short"]},{"id":"lc_0KM0e","r":2216,"rd":75,"p":2847,"k":"t","f":"r4rk1/pppq1ppp/3p4/2bPp1B1/4P3/P4P1P/1PP2P2/R1Q1K2R w KQ - 1 15","s":"w","sm":"e6d7","m":["g5f6","d7d8","f6d8"],"th":["crushing","middlegame","short"]},{"id":"lc_0MtiM","r":2225,"rd":75,"p":6874,"k":"t","f":"2k3r1/pppn1p1p/5p1r/5P2/P3R3/2Q3N1/1PP2qPP/4R2K b - - 2 27","s":"b","sm":"a1e1","m":["d7e5","e1f1","f2g3","c3g3","g8g3"],"th":["advantage","long","middlegame","pin"]},{"id":"lc_0ApKq","r":2253,"rd":75,"p":4472,"k":"t","f":"8/5p2/1pk2p2/p2p1P1p/2PP1KpP/PP4P1/8/8 b - - 3 41","s":"b","sm":"e3f4","m":["a5a4","b3a4","d5c4","f4e4","c6d6"],"th":["crushing","defensiveMove","deflection","endgame"]},{"id":"lc_01DT3","r":2272,"rd":75,"p":4021,"k":"d","f":"8/6bp/6p1/Nkp5/1p6/1PB3P1/P4P1P/6K1 b - - 0 28","s":"b","sm":"a1c3","m":["b4c3","a5c4","b5b4","c4e3","b4a3"],"th":["crushing","endgame","long"]},{"id":"lc_0DcfB","r":2320,"rd":75,"p":6434,"k":"d","f":"5rk1/1b5p/pq4p1/1p6/4NP2/1P1P2R1/5r1P/3R2QK w - - 2 34","s":"w","sm":"b8f8","m":["g3f3","f2f3","g1b6"],"th":["advantage","middlegame","short"]},{"id":"lc_0yzdv","r":2327,"rd":75,"p":7509,"k":"t","f":"r7/pp3p1k/5p2/5P1p/3pp3/PB1P1q2/1PP1Q3/R2K4 b - - 7 38","s":"b","sm":"e1e2","m":["a8g8","e2f3","e4f3","d1d2","g8g2"],"th":["crushing","endgame","long","quietMove"]},{"id":"lc_0cBAy","r":2338,"rd":75,"p":2009,"k":"t","f":"8/1p5p/4k1p1/p5P1/Pr1R3P/4PPK1/8/8 b - - 0 35","s":"b","sm":"f2f3","m":["b4d4","e3d4","b7b5"],"th":["crushing","endgame","rookEndgame","short"]},{"id":"lc_04g9x","r":2352,"rd":75,"p":3054,"k":"d","f":"3r3k/pp4pp/8/1Q1pN3/P2P1PPq/2r4P/4R1K1/8 w - - 5 46","s":"w","sm":"c7c3","m":["e5f3","h4f6","e2e8","f6f8","e8f8"],"th":["advantage","clearance","endgame","long"]},{"id":"lc_0bnNR","r":2378,"rd":75,"p":6965,"k":"t","f":"2k5/p5q1/4p3/1ppr1p2/3n4/4Q3/P2R1PPP/4R1K1 b - - 1 26","s":"b","sm":"e4e3","m":["d5e5","e3e5","d4f3","g1h1","f3e5"],"th":["advantage","attraction","endgame","long"]},{"id":"lc_1sjPz","r":2401,"rd":75,"p":2206,"k":"t","f":"5rk1/r1p2pp1/6np/p2Ppq2/2B5/1P3N1P/P4PK1/R2QR3 b - - 0 24","s":"b","sm":"h2g2","m":["g6f4","g2g1","f5g6"],"th":["crushing","master","middlegame","short"]},{"id":"lc_0G361","r":2401,"rd":75,"p":5044,"k":"d","f":"1R1r1bk1/5p1p/4p1p1/2p5/2Q2B2/2P2P1P/P4PK1/4q3 b - - 10 29","s":"b","sm":"b3b8","m":["d8d1","b8f8","g8f8","c4c5","f8g8"],"th":["crushing","defensiveMove","endgame","long"]},{"id":"lc_3FxtV","r":2407,"rd":75,"p":2793,"k":"t","f":"4rr1k/p4ppP/2p5/2P4b/5B2/6R1/q1P2QP1/5BK1 w - - 2 29","s":"w","sm":"g4h5","m":["f4h6","a2b2","h6g7","b2g7","g3g7"],"th":["advantage","fork","long","middlegame"]},{"id":"lc_3a6DR","r":2427,"rd":75,"p":3504,"k":"t","f":"8/8/1p2p3/p1ppP3/P2P1k2/1PPK4/8/8 b - - 0 43","s":"b","sm":"a2a4","m":["c5d4","d3d4","f4f5","b3b4","f5f4"],"th":["crushing","endgame","long","pawnEndgame"]},{"id":"lc_3cudu","r":2451,"rd":73,"p":7564,"k":"t","f":"2k5/2P5/p2K4/Bp6/1P2p1p1/P4b2/5P2/8 b - - 1 53","s":"b","sm":"e5d6","m":["e4e3","f2e3","f3e4","a5b6","g4g3"],"th":["advantage","bishopEndgame","clearance","endgame"]},{"id":"lc_02eak","r":2507,"rd":85,"p":1332,"k":"d","f":"3Q4/1N4pk/p2P3p/1b3p2/3q4/P3R2P/2P2KP1/8 b - - 1 37","s":"b","sm":"e1e3","m":["d4d2","f2f3","b5c6","f3f4","d2d4"],"th":["crushing","endgame","fork","long"]},{"id":"lc_05ZV5","r":2510,"rd":84,"p":1147,"k":"t","f":"8/8/3k4/1P2ppp1/2K4p/5PP1/7P/8 w - - 0 37","s":"w","sm":"h5h4","m":["g3g4","e5e4","g4f5","e4f3","c4d3"],"th":["crushing","defensiveMove","endgame","long"]},{"id":"lc_05UHJ","r":2515,"rd":80,"p":3245,"k":"t","f":"4r2k/3q2p1/5bbp/2p1N1n1/2P5/1Q1P2NP/P3R1P1/4R1K1 b - - 0 29","s":"b","sm":"f3e5","m":["f6e5","e2e5","e8e5","b3b8","e5e8"],"th":["advantage","long","middlegame"]},{"id":"lc_097kn","r":2538,"rd":78,"p":2588,"k":"t","f":"4r1k1/pp2n1p1/q5Np/2p5/3PQ3/2P3Pb/PP1B1K1P/4R3 b - - 2 23","s":"b","sm":"e5g6","m":["a6g6","e4g6","e8f8","f2e2","e7g6"],"th":["advantage","intermezzo","long","middlegame"]},{"id":"lc_01Bxs","r":2542,"rd":82,"p":1089,"k":"d","f":"r2q1rk1/3b1pbp/pppQ4/5P2/3B2n1/1BN5/PPP3PP/R4RK1 b - - 1 17","s":"b","sm":"c5d4","m":["d8b8","b3f7","f8f7","d6b8","a8b8"],"th":["advantage","long","middlegame"]},{"id":"lc_01uWs","r":2604,"rd":79,"p":2534,"k":"t","f":"2kr3r/bpp2pp1/2pqbn2/P6p/1N2P3/2PP3P/4BPP1/R1BQK2R b KQ - 0 14","s":"b","sm":"c2b4","m":["f6e4","d3e4","d6c5","e1g1","d8d1"],"th":["crushing","discoveredAttack","long","middlegame"]},{"id":"lc_03yEO","r":2616,"rd":82,"p":1249,"k":"t","f":"r6k/5Qp1/7p/p4N2/6n1/8/Pq3PPP/3R2K1 b - - 2 34","s":"b","sm":"e6f7","m":["b2f2","g1h1","a8g8","f5h6","g7h6"],"th":["advantage","endgame","long","quietMove"]},{"id":"lc_0Lfkj","r":2626,"rd":85,"p":2421,"k":"t","f":"7r/1b2kppp/p3p3/1p2b3/8/P3B1QP/1q4P1/1B1R2K1 w - - 2 29","s":"w","sm":"d8e7","m":["g3g5","e5f6","g5c5","e7e8","b1e4"],"th":["crushing","long","middlegame"]},{"id":"lc_01uCs","r":2642,"rd":82,"p":622,"k":"d","f":"1r5r/2p2ppp/Q5b1/5k2/4p3/2P5/P1PR1PqP/2K3NR w - - 0 18","s":"w","sm":"g5g2","m":["d2d5","f5g4","a6e2","g4h4","e2e1"],"th":["advantage","long","middlegame"]},{"id":"lc_0BuCo","r":2663,"rd":80,"p":875,"k":"t","f":"8/6k1/1p1p1pp1/3P4/2PqP1QP/2n3P1/2B3K1/8 b - - 9 41","s":"b","sm":"e2g4","m":["d4d2","g2h3","c3e2"],"th":["crushing","endgame","fork","short"]}];

function interpolateAnchors(x: number, anchors: ReadonlyArray<readonly [number, number]>): number {
  if (x <= anchors[0]![0]) return anchors[0]![1];
  const last = anchors[anchors.length - 1]!;
  if (x >= last[0]) return last[1];
  for (let i = 0; i < anchors.length - 1; i++) {
    const [x0, y0] = anchors[i]!;
    const [x1, y1] = anchors[i + 1]!;
    if (x >= x0 && x <= x1) {
      return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return last[1];
}

const PUZZLE_TO_REAL: ReadonlyArray<readonly [number, number]> = [
  [500, 350], [780, 500], [1000, 630], [1250, 780], [1500, 950],
  [1750, 1120], [2000, 1330], [2250, 1580], [2500, 1860], [2700, 2090], [2900, 2250],
];
const CC_TO_LICHESS: ReadonlyArray<readonly [number, number]> = [
  [350, 680], [500, 860], [800, 1180], [1000, 1380], [1200, 1560],
  [1500, 1800], [1800, 2030], [2100, 2260], [2250, 2380],
];
const CC_TO_FIDE: ReadonlyArray<readonly [number, number]> = [
  [800, 1020], [1000, 1180], [1200, 1350], [1500, 1580], [1800, 1820], [2100, 2080], [2250, 2210],
];

export function convertLichessPuzzleToRealElo(puzzleRating: number): number {
  return Math.min(ELO_TEST_MAX_RATING, Math.max(ELO_TEST_MIN_RATING, Math.round(interpolateAnchors(puzzleRating, PUZZLE_TO_REAL))));
}

export function convertPuzzleRdToRealMargin(puzzleRd: number): number {
  return Math.min(240, Math.max(55, Math.round(puzzleRd * 0.78)));
}

export function estimateExternalRatings(realElo: number, puzzleRating: number): {
  chessComRapid: number;
  lichessRapid: number;
  fideEstimate: number | null;
  lichessPuzzle: number;
} {
  const chessComRapid = Math.min(ELO_TEST_MAX_RATING, Math.max(ELO_TEST_MIN_RATING, Math.round(realElo)));
  return {
    chessComRapid,
    lichessRapid: Math.round(interpolateAnchors(chessComRapid, CC_TO_LICHESS)),
    fideEstimate: chessComRapid >= 800 ? Math.round(interpolateAnchors(chessComRapid, CC_TO_FIDE)) : null,
    lichessPuzzle: Math.round(puzzleRating),
  };
}

export function getEloTestBadge(elo: number): { emoji: string; titleVi: string; titleEn: string; recommendedAi: AiDifficultyKey } {
  if (elo < 650) return { emoji: "🌱", titleVi: "Mầm Non Cờ Vua", titleEn: "Chess Beginner", recommendedAi: "easy" };
  if (elo < 950) return { emoji: "🐣", titleVi: "Kỳ Thủ Nhập Môn", titleEn: "Novice Player", recommendedAi: "medium" };
  if (elo < 1250) return { emoji: "🦊", titleVi: "Trung Cấp CLB", titleEn: "Intermediate Club", recommendedAi: "medium" };
  if (elo < 1550) return { emoji: "🦁", titleVi: "Cao Thủ CLB", titleEn: "Advanced Club", recommendedAi: "hard" };
  if (elo < 1850) return { emoji: "🦉", titleVi: "Kiện Tướng", titleEn: "Tournament Expert", recommendedAi: "hard" };
  return { emoji: "🐉", titleVi: "Đại Kiện Tướng", titleEn: "Master / GM Tier", recommendedAi: "master" };
}

const GLICKO2_SCALE = 173.7178;
const GLICKO2_SIGMA = 0.06;

export function updateGlicko2EloTest(params: {
  puzzleRating: number;
  puzzleRd: number;
  itemRating: number;
  itemRd: number;
  score: number;
}): {
  newPuzzleRating: number;
  newPuzzleRd: number;
  realEloBefore: number;
  realEloAfter: number;
  realEloDelta: number;
  realMarginOfError: number;
} {
  const safeScore = Math.min(1, Math.max(0, Number.isFinite(params.score) ? params.score : 0));
  const curR = Math.min(2900, Math.max(500, params.puzzleRating));
  const curRd = Math.min(480, Math.max(65, params.puzzleRd));
  const oppR = Math.min(2900, Math.max(500, params.itemRating));
  const oppRd = Math.min(200, Math.max(45, params.itemRd));
  const mu = (curR - 1500) / GLICKO2_SCALE;
  const phi = curRd / GLICKO2_SCALE;
  const muJ = (oppR - 1500) / GLICKO2_SCALE;
  const phiJ = oppRd / GLICKO2_SCALE;
  const g = 1 / Math.sqrt(1 + (3 * phiJ * phiJ) / (Math.PI * Math.PI));
  const E = 1 / (1 + Math.exp(-g * (mu - muJ)));
  const v = 1 / Math.max(1e-6, g * g * E * (1 - E));
  const phiStar = Math.sqrt(phi * phi + GLICKO2_SIGMA * GLICKO2_SIGMA);
  const phiNew = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const muNew = mu + phiNew * phiNew * g * (safeScore - E);
  const newPuzzleRating = Math.min(2900, Math.max(500, Math.round(1500 + GLICKO2_SCALE * muNew)));
  const newPuzzleRd = Math.min(480, Math.max(65, Math.round(GLICKO2_SCALE * phiNew)));
  const realEloBefore = convertLichessPuzzleToRealElo(curR);
  const realEloAfter = convertLichessPuzzleToRealElo(newPuzzleRating);
  return {
    newPuzzleRating,
    newPuzzleRd,
    realEloBefore,
    realEloAfter,
    realEloDelta: realEloAfter - realEloBefore,
    realMarginOfError: convertPuzzleRdToRealMargin(newPuzzleRd),
  };
}

export function gradeDecisionMoveByCpLoss(cpLoss: number): { score: number; grade: EloTestMoveGrade } {
  const safe = Math.max(0, Number.isFinite(cpLoss) ? cpLoss : 999);
  if (safe <= 45) return { score: 0.85, grade: "EXCELLENT" };
  if (safe <= 115) return { score: 0.6, grade: "GOOD" };
  if (safe <= 240) return { score: 0.25, grade: "INACCURACY" };
  return { score: 0.0, grade: "BLUNDER" };
}

export function pickAdaptiveEloTestPuzzle(params: {
  bank?: readonly CompactLichessPuzzleRow[];
  currentPuzzleRating: number;
  usedPuzzleIds: ReadonlySet<string>;
  lastScore: number | null;
  winStreak?: number;
  questionIndex?: number;
}): CompactLichessPuzzleRow {
  const bank = params.bank ?? LICHESS_ELO_TEST_BANK;
  const targetKind: "t" | "d" = ELO_TEST_DECISION_INDICES.includes(params.questionIndex ?? 0) ? "d" : "t";
  const unusedByKind = bank.filter((p) => p.k === targetKind && !params.usedPuzzleIds.has(p.id));
  const unusedAny = bank.filter((p) => !params.usedPuzzleIds.has(p.id));
  const pool = unusedByKind.length > 0 ? unusedByKind : unusedAny.length > 0 ? unusedAny : bank;
  const streakBoost = Math.min(180, Math.max(0, params.winStreak ?? 0) * 45);
  const probeOffset =
    params.lastScore === null ? 0 : params.lastScore >= 0.85 ? 180 + streakBoost : params.lastScore <= 0.3 ? -140 : 0;
  const targetRating = Math.min(2660, Math.max(550, params.currentPuzzleRating + probeOffset));
  const ranked = [...pool].sort((a, b) => Math.abs(a.r - targetRating) - Math.abs(b.r - targetRating));
  return ranked[0]!;
}

export interface EloTestOpponentMatchDto {
  userId: string;
  username: string;
  displayName: string;
  clanId: string;
  bestTestElo: number;
  pvpElo: number;
  eloDiff: number;
  matchQuality: EloMatchQuality;
  isOnlineInApp: boolean;
  inSameVoiceRoom: boolean;
  activeMatchId: string | null;
}

export function classifyEloMatchQuality(eloDiff: number): EloMatchQuality {
  const abs = Math.abs(eloDiff);
  if (abs <= 150) return "perfect";
  if (abs <= 350) return "close";
  return "challenge";
}

export function rankEloTestOpponents(
  opponents: readonly EloTestOpponentMatchDto[],
  options?: { maxDiff?: number | null; onlineOnly?: boolean }
): EloTestOpponentMatchDto[] {
  const maxDiff = typeof options?.maxDiff === "number" && options.maxDiff >= 0 ? options.maxDiff : null;
  const onlineOnly = Boolean(options?.onlineOnly);
  const filtered = opponents.filter((o) => (!onlineOnly || o.isOnlineInApp) && (maxDiff === null || o.eloDiff <= maxDiff));
  const scoreOf = (o: EloTestOpponentMatchDto) =>
    (o.activeMatchId ? 10_000 : 0) + o.eloDiff - (o.isOnlineInApp ? 120 : 0) - (o.inSameVoiceRoom ? 40 : 0);
  return [...filtered].sort((a, b) => scoreOf(a) - scoreOf(b) || a.eloDiff - b.eloDiff || a.userId.localeCompare(b.userId));
}
