#include "wasm.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <optional>
#include <unordered_map>

namespace mezon::capp {

namespace {

inline constexpr uint8_t WASM_MAGIC[4] = {0x00, 0x61, 0x73, 0x6D};
inline constexpr uint32_t MAX_WASM_MEMORY_PAGES = 256;  // 16 MiB cap
inline constexpr size_t WASM_PAGE_SIZE = 65536;
inline constexpr size_t MAX_CALL_DEPTH = 256;
inline constexpr uint32_t MAX_WASM_SECTION_ITEMS = 4096;
inline constexpr uint32_t MAX_WASM_LOCALS = 16384;
inline constexpr uint32_t MAX_WASM_TABLE_ELEMENTS = 16384;

class WasmReader {
public:
    WasmReader(const uint8_t* p, size_t len) : p_(p), len_(len), pos_(0) {}

    size_t pos() const { return pos_; }
    size_t remaining() const { return len_ - pos_; }
    bool eof() const { return pos_ >= len_; }

    void seek(size_t new_pos) {
        if (new_pos > len_) throw WasmError(WasmError::Kind::InvalidModule, "Wasm seek OOB");
        pos_ = new_pos;
    }

    uint8_t read_u8() {
        if (pos_ >= len_) throw WasmError(WasmError::Kind::InvalidModule, "Unexpected EOF in Wasm");
        return p_[pos_++];
    }

    const uint8_t* read_slice(size_t n) {
        if (n > len_ - pos_) throw WasmError(WasmError::Kind::InvalidModule, "Unexpected EOF in Wasm slice");
        const uint8_t* out = p_ + pos_;
        pos_ += n;
        return out;
    }

    uint32_t read_u32_raw() {
        const uint8_t* s = read_slice(4);
        return static_cast<uint32_t>(s[0]) | (static_cast<uint32_t>(s[1]) << 8) |
               (static_cast<uint32_t>(s[2]) << 16) | (static_cast<uint32_t>(s[3]) << 24);
    }

    uint32_t read_leb_u32() {
        uint32_t res = 0;
        uint32_t shift = 0;
        while (true) {
            uint8_t b = read_u8();
            if (shift >= 35) throw WasmError(WasmError::Kind::InvalidModule, "LEB128 u32 overflow");
            res |= static_cast<uint32_t>(b & 0x7F) << shift;
            if ((b & 0x80) == 0) break;
            shift += 7;
        }
        return res;
    }

    int32_t read_leb_i32() {
        uint32_t res = 0;
        uint32_t shift = 0;
        uint8_t b = 0;
        while (true) {
            b = read_u8();
            if (shift >= 35) throw WasmError(WasmError::Kind::InvalidModule, "LEB128 i32 overflow");
            res |= static_cast<uint32_t>(b & 0x7F) << shift;
            shift += 7;
            if ((b & 0x80) == 0) break;
        }
        if (shift < 32 && (b & 0x40) != 0) {
            res |= (~0u) << shift;
        }
        int32_t s;
        std::memcpy(&s, &res, sizeof(s));
        return s;
    }

    int64_t read_leb_i64() {
        uint64_t res = 0;
        uint32_t shift = 0;
        uint8_t b = 0;
        while (true) {
            b = read_u8();
            if (shift >= 70) throw WasmError(WasmError::Kind::InvalidModule, "LEB128 i64 overflow");
            res |= static_cast<uint64_t>(b & 0x7F) << shift;
            shift += 7;
            if ((b & 0x80) == 0) break;
        }
        if (shift < 64 && (b & 0x40) != 0) {
            res |= (~0ULL) << shift;
        }
        int64_t s;
        std::memcpy(&s, &res, sizeof(s));
        return s;
    }

    std::string read_name() {
        uint32_t n = read_leb_u32();
        const uint8_t* s = read_slice(n);
        return std::string(reinterpret_cast<const char*>(s), n);
    }

private:
    const uint8_t* p_;
    size_t len_;
    size_t pos_;
};

enum class ValType : uint8_t { I32 = 0x7F, I64 = 0x7E, F32 = 0x7D, F64 = 0x7C };

ValType parse_valtype(uint8_t b) {
    switch (b) {
        case 0x7F: return ValType::I32;
        case 0x7E: return ValType::I64;
        case 0x7D: return ValType::F32;
        case 0x7C: return ValType::F64;
        default: throw WasmError(WasmError::Kind::InvalidModule, "Unsupported Wasm valtype");
    }
}

struct WasmValue {
    ValType type = ValType::I32;
    union {
        int32_t i32;
        int64_t i64;
        float f32;
        double f64;
    } v{0};

    static WasmValue from_i32(int32_t x) {
        WasmValue w;
        w.type = ValType::I32;
        w.v.i32 = x;
        return w;
    }
    static WasmValue from_i64(int64_t x) {
        WasmValue w;
        w.type = ValType::I64;
        w.v.i64 = x;
        return w;
    }
    static WasmValue from_f32(float x) {
        WasmValue w;
        w.type = ValType::F32;
        w.v.f32 = x;
        return w;
    }
    static WasmValue from_f64(double x) {
        WasmValue w;
        w.type = ValType::F64;
        w.v.f64 = x;
        return w;
    }
};

struct FuncType {
    std::vector<ValType> params;
    std::vector<ValType> results;
};

struct GlobalDef {
    ValType type = ValType::I32;
    bool is_mut = false;
    WasmValue init;
};

struct ExportDef {
    std::string name;
    uint8_t kind = 0;  // 0=func, 1=table, 2=mem, 3=global
    uint32_t index = 0;
};

struct ElemSegment {
    uint32_t offset = 0;
    std::vector<uint32_t> func_indices;
};

struct DataSegment {
    uint32_t offset = 0;
    std::vector<uint8_t> bytes;
};

struct CtrlTarget {
    size_t match_else = SIZE_MAX;  // for if
    size_t match_end = SIZE_MAX;   // for block / loop / if / else
};

struct FuncBody {
    std::vector<ValType> locals;
    std::vector<uint8_t> code;
    std::unordered_map<size_t, CtrlTarget> ctrl_targets;
};

WasmValue eval_const_expr(WasmReader& r) {
    uint8_t op = r.read_u8();
    WasmValue res;
    switch (op) {
        case 0x41: res = WasmValue::from_i32(r.read_leb_i32()); break;
        case 0x42: res = WasmValue::from_i64(r.read_leb_i64()); break;
        case 0x43: {
            uint32_t u = r.read_u32_raw();
            float f;
            std::memcpy(&f, &u, 4);
            res = WasmValue::from_f32(f);
            break;
        }
        case 0x44: {
            const uint8_t* s = r.read_slice(8);
            double d;
            std::memcpy(&d, s, 8);
            res = WasmValue::from_f64(d);
            break;
        }
        default:
            throw WasmError(WasmError::Kind::InvalidModule, "Unsupported const init expr");
    }
    if (r.read_u8() != 0x0B) {
        throw WasmError(WasmError::Kind::InvalidModule, "Expected 0x0B end in const expr");
    }
    return res;
}

size_t blocktype_arity(WasmReader& r, const std::vector<FuncType>& types) {
    uint8_t peek_b = r.read_u8();
    if (peek_b == 0x40) return 0;
    if (peek_b == 0x7F || peek_b == 0x7E || peek_b == 0x7D || peek_b == 0x7C) return 1;
    // Signed s33 type index
    r.seek(r.pos() - 1);
    int64_t tidx = r.read_leb_i64();
    if (tidx < 0 || static_cast<size_t>(tidx) >= types.size()) {
        throw WasmError(WasmError::Kind::InvalidModule, "Invalid block type index");
    }
    return types[static_cast<size_t>(tidx)].results.size();
}

void skip_memarg(WasmReader& r) {
    (void)r.read_leb_u32();
    (void)r.read_leb_u32();
}

void build_ctrl_targets(FuncBody& body, const std::vector<FuncType>& types) {
    struct Entry {
        uint8_t op;
        size_t pc;
        size_t else_pc = SIZE_MAX;
    };
    std::vector<Entry> stack;
    WasmReader r(body.code.data(), body.code.size());

    while (!r.eof()) {
        size_t pc = r.pos();
        uint8_t op = r.read_u8();
        switch (op) {
            case 0x02:  // block
            case 0x03:  // loop
            case 0x04:  // if
                blocktype_arity(r, types);
                stack.push_back(Entry{op, pc, SIZE_MAX});
                break;
            case 0x05:  // else
                if (stack.empty() || stack.back().op != 0x04) {
                    throw WasmError(WasmError::Kind::InvalidModule, "Unexpected else opcode");
                }
                stack.back().else_pc = pc;
                break;
            case 0x0B:  // end
                if (!stack.empty()) {
                    Entry e = stack.back();
                    stack.pop_back();
                    body.ctrl_targets[e.pc] = CtrlTarget{e.else_pc, pc};
                    if (e.else_pc != SIZE_MAX) {
                        body.ctrl_targets[e.else_pc] = CtrlTarget{SIZE_MAX, pc};
                    }
                } else {
                    if (r.pos() != body.code.size()) {
                        throw WasmError(WasmError::Kind::InvalidModule, "Trailing bytes after function end");
                    }
                }
                break;
            case 0x0C:  // br
            case 0x0D:  // br_if
            case 0x10:  // call
            case 0x20:  // local.get
            case 0x21:  // local.set
            case 0x22:  // local.tee
            case 0x23:  // global.get
            case 0x24:  // global.set
                (void)r.read_leb_u32();
                break;
            case 0x0E: {  // br_table
                uint32_t cnt = r.read_leb_u32();
                if (cnt > MAX_WASM_SECTION_ITEMS) {
                    throw WasmError(WasmError::Kind::InvalidModule, "br_table exceeds cap");
                }
                for (uint32_t i = 0; i <= cnt; ++i) (void)r.read_leb_u32();
                break;
            }
            case 0x11:  // call_indirect
                (void)r.read_leb_u32();
                (void)r.read_u8();
                break;
            case 0x28 ... 0x3E:  // loads/stores
                skip_memarg(r);
                break;
            case 0x3F:  // memory.size
            case 0x40:  // memory.grow
                (void)r.read_u8();
                break;
            case 0x41: (void)r.read_leb_i32(); break;
            case 0x42: (void)r.read_leb_i64(); break;
            case 0x43: (void)r.read_slice(4); break;
            case 0x44: (void)r.read_slice(8); break;
            default:
                break;
        }
    }
    if (!stack.empty()) {
        throw WasmError(WasmError::Kind::InvalidModule, "Unclosed control block in Wasm function");
    }
}

}  // namespace

struct CompiledWasmModule {
    std::vector<FuncType> types;
    std::vector<uint32_t> func_type_indices;
    bool has_memory = false;
    uint32_t mem_initial_pages = 0;
    uint32_t mem_max_pages = MAX_WASM_MEMORY_PAGES;
    uint32_t table_initial = 0;
    std::vector<GlobalDef> globals;
    std::unordered_map<std::string, ExportDef> exports;
    std::optional<uint32_t> start_func;
    std::vector<ElemSegment> elems;
    std::vector<FuncBody> bodies;
    std::vector<DataSegment> data_segments;
};

namespace {

CompiledWasmModule compile_module(const uint8_t* bytes, size_t len, size_t max_bytes) {
    if (!bytes || len < 8 || len > max_bytes) {
        throw WasmError(WasmError::Kind::InvalidModule, "Invalid Wasm module byte length");
    }
    if (std::memcmp(bytes, WASM_MAGIC, 4) != 0) {
        throw WasmError(WasmError::Kind::InvalidModule, "Missing Core Wasm \\0asm magic header");
    }
    WasmReader r(bytes + 4, len - 4);
    if (r.read_u32_raw() != 1) {
        throw WasmError(WasmError::Kind::InvalidModule, "Unsupported Wasm version (expected 1)");
    }

    CompiledWasmModule mod;
    while (!r.eof()) {
        uint8_t sec_id = r.read_u8();
        uint32_t sec_len = r.read_leb_u32();
        const uint8_t* sec_ptr = r.read_slice(sec_len);
        WasmReader sr(sec_ptr, sec_len);

        switch (sec_id) {
            case 0:  // Custom section
                break;
            case 1: {  // Type
                uint32_t cnt = sr.read_leb_u32();
                if (cnt > MAX_WASM_SECTION_ITEMS) {
                    throw WasmError(WasmError::Kind::InvalidModule, "Wasm type count exceeds cap");
                }
                mod.types.reserve(cnt);
                for (uint32_t i = 0; i < cnt; ++i) {
                    if (sr.read_u8() != 0x60) {
                        throw WasmError(WasmError::Kind::InvalidModule, "Invalid functype form");
                    }
                    FuncType ft;
                    uint32_t pc = sr.read_leb_u32();
                    if (pc > MAX_WASM_SECTION_ITEMS) {
                        throw WasmError(WasmError::Kind::InvalidModule, "Wasm param count exceeds cap");
                    }
                    ft.params.reserve(pc);
                    for (uint32_t j = 0; j < pc; ++j) ft.params.push_back(parse_valtype(sr.read_u8()));
                    uint32_t rc = sr.read_leb_u32();
                    if (rc > MAX_WASM_SECTION_ITEMS) {
                        throw WasmError(WasmError::Kind::InvalidModule, "Wasm result count exceeds cap");
                    }
                    ft.results.reserve(rc);
                    for (uint32_t j = 0; j < rc; ++j) ft.results.push_back(parse_valtype(sr.read_u8()));
                    mod.types.push_back(std::move(ft));
                }
                break;
            }
            case 2: {  // Import
                uint32_t cnt = sr.read_leb_u32();
                if (cnt > 0) {
                    throw WasmError(WasmError::Kind::InvalidModule, "Ambient Wasm imports are forbidden");
                }
                break;
            }
            case 3: {  // Function
                uint32_t cnt = sr.read_leb_u32();
                if (cnt > MAX_WASM_SECTION_ITEMS) {
                    throw WasmError(WasmError::Kind::InvalidModule, "Wasm func count exceeds cap");
                }
                mod.func_type_indices.reserve(cnt);
                for (uint32_t i = 0; i < cnt; ++i) {
                    uint32_t tid = sr.read_leb_u32();
                    if (tid >= mod.types.size()) {
                        throw WasmError(WasmError::Kind::InvalidModule, "Function type index OOB");
                    }
                    mod.func_type_indices.push_back(tid);
                }
                break;
            }
            case 4: {  // Table
                uint32_t cnt = sr.read_leb_u32();
                if (cnt > 1) throw WasmError(WasmError::Kind::InvalidModule, "Multiple tables unsupported");
                for (uint32_t i = 0; i < cnt; ++i) {
                    (void)sr.read_u8();  // funcref 0x70
                    uint8_t flags = sr.read_u8();
                    uint32_t init = sr.read_leb_u32();
                    uint32_t max_tbl = MAX_WASM_TABLE_ELEMENTS;
                    if (flags & 0x01) {
                        max_tbl = sr.read_leb_u32();
                        if (max_tbl < init) {
                            throw WasmError(WasmError::Kind::InvalidModule, "Table max < initial");
                        }
                    }
                    if (init > MAX_WASM_TABLE_ELEMENTS) {
                        throw WasmError(WasmError::Kind::InvalidModule, "Initial table size exceeds cap");
                    }
                    mod.table_initial = init;
                }
                break;
            }
            case 5: {  // Memory
                uint32_t cnt = sr.read_leb_u32();
                if (cnt > 1) throw WasmError(WasmError::Kind::InvalidModule, "Multiple memories unsupported");
                if (cnt == 1) {
                    mod.has_memory = true;
                    uint8_t flags = sr.read_u8();
                    mod.mem_initial_pages = sr.read_leb_u32();
                    if (flags & 0x01) {
                        uint32_t raw_max = sr.read_leb_u32();
                        if (raw_max < mod.mem_initial_pages) {
                            throw WasmError(WasmError::Kind::InvalidModule, "Memory max < initial");
                        }
                        mod.mem_max_pages = std::min(raw_max, MAX_WASM_MEMORY_PAGES);
                    }
                    if (mod.mem_initial_pages > MAX_WASM_MEMORY_PAGES ||
                        mod.mem_initial_pages > mod.mem_max_pages) {
                        throw WasmError(WasmError::Kind::InvalidModule, "Initial memory exceeds cap");
                    }
                }
                break;
            }
            case 6: {  // Global
                uint32_t cnt = sr.read_leb_u32();
                if (cnt > MAX_WASM_SECTION_ITEMS) {
                    throw WasmError(WasmError::Kind::InvalidModule, "Wasm global count exceeds cap");
                }
                mod.globals.reserve(cnt);
                for (uint32_t i = 0; i < cnt; ++i) {
                    ValType vt = parse_valtype(sr.read_u8());
                    bool mut = (sr.read_u8() != 0);
                    WasmValue init = eval_const_expr(sr);
                    if (init.type != vt) {
                        throw WasmError(WasmError::Kind::InvalidModule, "Global init type mismatch");
                    }
                    mod.globals.push_back(GlobalDef{vt, mut, init});
                }
                break;
            }
            case 7: {  // Export
                uint32_t cnt = sr.read_leb_u32();
                if (cnt > MAX_WASM_SECTION_ITEMS) {
                    throw WasmError(WasmError::Kind::InvalidModule, "Wasm export count exceeds cap");
                }
                for (uint32_t i = 0; i < cnt; ++i) {
                    std::string name = sr.read_name();
                    uint8_t kind = sr.read_u8();
                    uint32_t idx = sr.read_leb_u32();
                    std::string key = name;
                    mod.exports.emplace(std::move(key), ExportDef{std::move(name), kind, idx});
                }
                break;
            }
            case 8: {  // Start
                mod.start_func = sr.read_leb_u32();
                break;
            }
            case 9: {  // Element
                uint32_t cnt = sr.read_leb_u32();
                if (cnt > MAX_WASM_SECTION_ITEMS) {
                    throw WasmError(WasmError::Kind::InvalidModule, "Wasm elem count exceeds cap");
                }
                for (uint32_t i = 0; i < cnt; ++i) {
                    (void)sr.read_leb_u32();  // table idx
                    WasmValue off = eval_const_expr(sr);
                    if (off.type != ValType::I32 || off.v.i32 < 0) {
                        throw WasmError(WasmError::Kind::InvalidModule, "Invalid elem offset type");
                    }
                    uint32_t n = sr.read_leb_u32();
                    if (n > MAX_WASM_TABLE_ELEMENTS ||
                        static_cast<uint64_t>(static_cast<uint32_t>(off.v.i32)) + n > MAX_WASM_TABLE_ELEMENTS) {
                        throw WasmError(WasmError::Kind::InvalidModule, "Wasm element segment exceeds table cap");
                    }
                    ElemSegment seg{static_cast<uint32_t>(off.v.i32), {}};
                    seg.func_indices.reserve(n);
                    for (uint32_t j = 0; j < n; ++j) seg.func_indices.push_back(sr.read_leb_u32());
                    mod.elems.push_back(std::move(seg));
                }
                break;
            }
            case 10: {  // Code
                uint32_t cnt = sr.read_leb_u32();
                if (cnt > MAX_WASM_SECTION_ITEMS || cnt != mod.func_type_indices.size()) {
                    throw WasmError(WasmError::Kind::InvalidModule, "Code/Function section count mismatch");
                }
                mod.bodies.reserve(cnt);
                for (uint32_t i = 0; i < cnt; ++i) {
                    uint32_t bsz = sr.read_leb_u32();
                    const uint8_t* bp = sr.read_slice(bsz);
                    WasmReader br(bp, bsz);
                    FuncBody body;
                    uint32_t decl_cnt = br.read_leb_u32();
                    if (decl_cnt > MAX_WASM_LOCALS) {
                        throw WasmError(WasmError::Kind::InvalidModule, "Wasm local decl count exceeds cap");
                    }
                    uint64_t total_locals = mod.types[mod.func_type_indices[i]].params.size();
                    for (uint32_t d = 0; d < decl_cnt; ++d) {
                        uint32_t n = br.read_leb_u32();
                        ValType vt = parse_valtype(br.read_u8());
                        total_locals += n;
                        if (total_locals > MAX_WASM_LOCALS) {
                            throw WasmError(WasmError::Kind::InvalidModule, "Wasm total locals exceed cap");
                        }
                        for (uint32_t k = 0; k < n; ++k) body.locals.push_back(vt);
                    }
                    const uint8_t* cp = br.read_slice(br.remaining());
                    body.code.assign(cp, cp + (bsz - (cp - bp)));
                    build_ctrl_targets(body, mod.types);
                    mod.bodies.push_back(std::move(body));
                }
                break;
            }
            case 11: {  // Data
                uint32_t cnt = sr.read_leb_u32();
                if (cnt > MAX_WASM_SECTION_ITEMS) {
                    throw WasmError(WasmError::Kind::InvalidModule, "Wasm data segment count exceeds cap");
                }
                for (uint32_t i = 0; i < cnt; ++i) {
                    (void)sr.read_leb_u32();  // mem idx
                    WasmValue off = eval_const_expr(sr);
                    if (off.type != ValType::I32 || off.v.i32 < 0) {
                        throw WasmError(WasmError::Kind::InvalidModule, "Invalid data offset type");
                    }
                    uint32_t dlen = sr.read_leb_u32();
                    const uint8_t* dp = sr.read_slice(dlen);
                    mod.data_segments.push_back(DataSegment{
                        static_cast<uint32_t>(off.v.i32),
                        std::vector<uint8_t>(dp, dp + dlen),
                    });
                }
                break;
            }
            default:
                throw WasmError(WasmError::Kind::InvalidModule, "Unknown Wasm section id");
        }
    }
    return mod;
}

class WasmInstance {
public:
    WasmInstance(const CompiledWasmModule& mod, uint64_t fuel_limit)
        : mod_(mod), fuel_(fuel_limit) {
        if (mod_.has_memory) {
            memory_.resize(static_cast<size_t>(mod_.mem_initial_pages) * WASM_PAGE_SIZE, 0);
        }
        table_.resize(mod_.table_initial, UINT32_MAX);
        for (const auto& elem : mod_.elems) {
            uint64_t end_elem = static_cast<uint64_t>(elem.offset) + elem.func_indices.size();
            if (end_elem > MAX_WASM_TABLE_ELEMENTS) {
                throw WasmError(WasmError::Kind::InvalidModule, "Table element segment exceeds cap");
            }
            if (end_elem > table_.size()) {
                table_.resize(static_cast<size_t>(end_elem), UINT32_MAX);
            }
            for (size_t i = 0; i < elem.func_indices.size(); ++i) {
                table_[elem.offset + i] = elem.func_indices[i];
            }
        }
        for (const auto& g : mod_.globals) globals_.push_back(g.init);
        for (const auto& seg : mod_.data_segments) {
            uint64_t seg_end = static_cast<uint64_t>(seg.offset) + seg.bytes.size();
            if (!mod_.has_memory || seg_end > memory_.size()) {
                throw WasmError(WasmError::Kind::InvalidModule, "Data segment OOB");
            }
            if (!seg.bytes.empty()) {
                std::memcpy(memory_.data() + seg.offset, seg.bytes.data(), seg.bytes.size());
            }
        }
        if (mod_.start_func.has_value()) {
            call_func(*mod_.start_func, {}, 0);
        }
    }

    std::vector<uint8_t>& memory() { return memory_; }

    std::vector<WasmValue> call_func(uint32_t func_idx, const std::vector<WasmValue>& args, size_t depth) {
        if (depth >= MAX_CALL_DEPTH) {
            throw WasmError(WasmError::Kind::Runtime, "Wasm call stack depth exceeded");
        }
        if (func_idx >= mod_.bodies.size()) {
            throw WasmError(WasmError::Kind::Runtime, "Wasm func index OOB");
        }
        const FuncType& ftype = mod_.types[mod_.func_type_indices[func_idx]];
        const FuncBody& body = mod_.bodies[func_idx];
        if (args.size() != ftype.params.size()) {
            throw WasmError(WasmError::Kind::Runtime, "Wasm argument count mismatch");
        }

        std::vector<WasmValue> locals = args;
        for (ValType lt : body.locals) {
            switch (lt) {
                case ValType::I32: locals.push_back(WasmValue::from_i32(0)); break;
                case ValType::I64: locals.push_back(WasmValue::from_i64(0)); break;
                case ValType::F32: locals.push_back(WasmValue::from_f32(0.0f)); break;
                case ValType::F64: locals.push_back(WasmValue::from_f64(0.0)); break;
            }
        }

        struct Label {
            bool is_loop;
            size_t branch_pc;     // loop start for loop, end_pc + 1 for block/if
            size_t else_pc;
            size_t stack_height;
            size_t arity;
        };

        std::vector<WasmValue> stack;
        std::vector<Label> labels;
        labels.push_back(Label{false, body.code.size(), SIZE_MAX, 0, ftype.results.size()});

        auto pop = [&]() -> WasmValue {
            if (stack.empty()) throw WasmError(WasmError::Kind::Runtime, "Wasm value stack underflow");
            WasmValue v = stack.back();
            stack.pop_back();
            return v;
        };
        auto pop_i32 = [&]() -> int32_t { return pop().v.i32; };
        auto pop_i64 = [&]() -> int64_t { return pop().v.i64; };
        auto collect_returns = [&]() -> std::vector<WasmValue> {
            size_t needed = ftype.results.size();
            if (stack.size() < needed) {
                throw WasmError(WasmError::Kind::Runtime, "Wasm return stack underflow");
            }
            std::vector<WasmValue> ret;
            ret.reserve(needed);
            for (size_t i = 0; i < needed; ++i) {
                ret.push_back(stack[stack.size() - needed + i]);
            }
            return ret;
        };
        auto read_mem_addr = [&](uint32_t offset) -> uint64_t {
            uint64_t base = static_cast<uint32_t>(pop_i32());
            return base + static_cast<uint64_t>(offset);
        };
        auto check_mem = [&](uint64_t addr, size_t size) -> size_t {
            if (!mod_.has_memory || addr > memory_.size() ||
                static_cast<uint64_t>(size) > static_cast<uint64_t>(memory_.size()) - addr) {
                throw WasmError(WasmError::Kind::Runtime, "Wasm linear memory out of bounds");
            }
            return static_cast<size_t>(addr);
        };

        WasmReader r(body.code.data(), body.code.size());

        auto do_branch = [&](uint32_t depth_idx) {
            if (depth_idx >= labels.size()) {
                throw WasmError(WasmError::Kind::Runtime, "Branch label index OOB");
            }
            size_t target_idx = labels.size() - 1 - depth_idx;
            Label lbl = labels[target_idx];
            size_t keep_arity = lbl.arity;
            std::vector<WasmValue> kept;
            if (keep_arity > 0) {
                if (stack.size() < keep_arity) {
                    throw WasmError(WasmError::Kind::Runtime, "Insufficient values for branch");
                }
                kept.assign(stack.end() - static_cast<ptrdiff_t>(keep_arity), stack.end());
            }
            stack.resize(lbl.stack_height);
            for (const auto& kv : kept) stack.push_back(kv);

            if (lbl.is_loop) {
                labels.resize(target_idx + 1);
            } else {
                labels.resize(target_idx);
            }
            r.seek(lbl.branch_pc);
        };

        while (!r.eof()) {
            if (fuel_ == 0) {
                throw WasmError(WasmError::Kind::FuelExhausted, "Core Wasm fuel budget exhausted");
            }
            --fuel_;

            size_t pc = r.pos();
            uint8_t op = r.read_u8();

            switch (op) {
                case 0x00:  // unreachable
                    throw WasmError(WasmError::Kind::Runtime, "Wasm unreachable trap");
                case 0x01:  // nop
                    break;
                case 0x02: {  // block
                    size_t arity = blocktype_arity(r, mod_.types);
                    size_t end_pc = body.ctrl_targets.at(pc).match_end;
                    labels.push_back(Label{false, end_pc + 1, SIZE_MAX, stack.size(), arity});
                    break;
                }
                case 0x03: {  // loop
                    (void)blocktype_arity(r, mod_.types);
                    size_t loop_body_pc = r.pos();
                    size_t end_pc = body.ctrl_targets.at(pc).match_end;
                    labels.push_back(Label{true, loop_body_pc, end_pc, stack.size(), 0});
                    break;
                }
                case 0x04: {  // if
                    size_t arity = blocktype_arity(r, mod_.types);
                    const auto& tgt = body.ctrl_targets.at(pc);
                    int32_t cond = pop_i32();
                    if (cond != 0) {
                        labels.push_back(Label{false, tgt.match_end + 1, tgt.match_else, stack.size(), arity});
                    } else if (tgt.match_else != SIZE_MAX) {
                        labels.push_back(Label{false, tgt.match_end + 1, SIZE_MAX, stack.size(), arity});
                        r.seek(tgt.match_else + 1);
                    } else {
                        r.seek(tgt.match_end + 1);
                    }
                    break;
                }
                case 0x05: {  // else (reached only when finishing 'then' branch)
                    if (labels.empty()) {
                        throw WasmError(WasmError::Kind::Runtime, "Wasm label underflow at else");
                    }
                    size_t end_pc = body.ctrl_targets.at(pc).match_end;
                    labels.pop_back();
                    r.seek(end_pc + 1);
                    break;
                }
                case 0x0B: {  // end
                    if (labels.empty()) {
                        throw WasmError(WasmError::Kind::Runtime, "Wasm label underflow at end");
                    }
                    labels.pop_back();
                    if (labels.empty()) {
                        return collect_returns();
                    }
                    break;
                }
                case 0x0C: {  // br
                    uint32_t l = r.read_leb_u32();
                    do_branch(l);
                    if (labels.empty()) {
                        return collect_returns();
                    }
                    break;
                }
                case 0x0D: {  // br_if
                    uint32_t l = r.read_leb_u32();
                    if (pop_i32() != 0) {
                        do_branch(l);
                        if (labels.empty()) {
                            return collect_returns();
                        }
                    }
                    break;
                }
                case 0x0E: {  // br_table
                    uint32_t cnt = r.read_leb_u32();
                    if (cnt > MAX_WASM_SECTION_ITEMS) {
                        throw WasmError(WasmError::Kind::InvalidModule, "br_table exceeds cap");
                    }
                    std::vector<uint32_t> tbl(cnt + 1);
                    for (uint32_t i = 0; i <= cnt; ++i) tbl[i] = r.read_leb_u32();
                    uint32_t idx = static_cast<uint32_t>(pop_i32());
                    uint32_t l = tbl[idx < cnt ? idx : cnt];
                    do_branch(l);
                    if (labels.empty()) {
                        return collect_returns();
                    }
                    break;
                }
                case 0x0F: {  // return
                    return collect_returns();
                }
                case 0x10: {  // call
                    uint32_t target = r.read_leb_u32();
                    const FuncType& ct = mod_.types[mod_.func_type_indices.at(target)];
                    std::vector<WasmValue> cargs(ct.params.size());
                    for (size_t i = ct.params.size(); i > 0; --i) cargs[i - 1] = pop();
                    auto cres = call_func(target, cargs, depth + 1);
                    for (auto& v : cres) stack.push_back(v);
                    break;
                }
                case 0x11: {  // call_indirect
                    uint32_t type_idx = r.read_leb_u32();
                    (void)r.read_u8();
                    uint32_t tbl_idx = static_cast<uint32_t>(pop_i32());
                    if (tbl_idx >= table_.size() || table_[tbl_idx] == UINT32_MAX) {
                        throw WasmError(WasmError::Kind::Runtime, "call_indirect OOB");
                    }
                    uint32_t target = table_[tbl_idx];
                    if (mod_.func_type_indices.at(target) != type_idx) {
                        throw WasmError(WasmError::Kind::Runtime, "call_indirect signature mismatch");
                    }
                    const FuncType& ct = mod_.types[type_idx];
                    std::vector<WasmValue> cargs(ct.params.size());
                    for (size_t i = ct.params.size(); i > 0; --i) cargs[i - 1] = pop();
                    auto cres = call_func(target, cargs, depth + 1);
                    for (auto& v : cres) stack.push_back(v);
                    break;
                }
                case 0x1A: (void)pop(); break;  // drop
                case 0x1B: {  // select
                    int32_t c = pop_i32();
                    WasmValue v2 = pop();
                    WasmValue v1 = pop();
                    stack.push_back(c != 0 ? v1 : v2);
                    break;
                }
                case 0x20: stack.push_back(locals.at(r.read_leb_u32())); break;  // local.get
                case 0x21: locals.at(r.read_leb_u32()) = pop(); break;         // local.set
                case 0x22: {  // local.tee
                    uint32_t idx = r.read_leb_u32();
                    if (stack.empty()) throw WasmError(WasmError::Kind::Runtime, "Wasm stack underflow at local.tee");
                    locals.at(idx) = stack.back();
                    break;
                }
                case 0x23: stack.push_back(globals_.at(r.read_leb_u32())); break;  // global.get
                case 0x24: {  // global.set
                    uint32_t gidx = r.read_leb_u32();
                    if (gidx >= mod_.globals.size()) throw WasmError(WasmError::Kind::Runtime, "Global index OOB");
                    if (!mod_.globals[gidx].is_mut) {
                        throw WasmError(WasmError::Kind::InvalidModule, "Cannot mutate immutable Wasm global");
                    }
                    globals_.at(gidx) = pop();
                    break;
                }

                // Loads
                case 0x28: {  // i32.load
                    (void)r.read_leb_u32(); uint32_t off = r.read_leb_u32();
                    size_t a = check_mem(read_mem_addr(off), 4);
                    int32_t v; std::memcpy(&v, memory_.data() + a, 4);
                    stack.push_back(WasmValue::from_i32(v));
                    break;
                }
                case 0x2C: {  // i32.load8_s
                    (void)r.read_leb_u32(); uint32_t off = r.read_leb_u32();
                    size_t a = check_mem(read_mem_addr(off), 1);
                    stack.push_back(WasmValue::from_i32(static_cast<int8_t>(memory_[a])));
                    break;
                }
                case 0x2D: {  // i32.load8_u
                    (void)r.read_leb_u32(); uint32_t off = r.read_leb_u32();
                    size_t a = check_mem(read_mem_addr(off), 1);
                    stack.push_back(WasmValue::from_i32(static_cast<int32_t>(memory_[a])));
                    break;
                }
                case 0x2E: {  // i32.load16_s
                    (void)r.read_leb_u32(); uint32_t off = r.read_leb_u32();
                    size_t a = check_mem(read_mem_addr(off), 2);
                    int16_t v; std::memcpy(&v, memory_.data() + a, 2);
                    stack.push_back(WasmValue::from_i32(v));
                    break;
                }
                case 0x2F: {  // i32.load16_u
                    (void)r.read_leb_u32(); uint32_t off = r.read_leb_u32();
                    size_t a = check_mem(read_mem_addr(off), 2);
                    uint16_t v; std::memcpy(&v, memory_.data() + a, 2);
                    stack.push_back(WasmValue::from_i32(static_cast<int32_t>(v)));
                    break;
                }
                case 0x29: {  // i64.load
                    (void)r.read_leb_u32(); uint32_t off = r.read_leb_u32();
                    size_t a = check_mem(read_mem_addr(off), 8);
                    int64_t v; std::memcpy(&v, memory_.data() + a, 8);
                    stack.push_back(WasmValue::from_i64(v));
                    break;
                }
                case 0x36: {  // i32.store
                    int32_t v = pop_i32();
                    (void)r.read_leb_u32(); uint32_t off = r.read_leb_u32();
                    size_t a = check_mem(read_mem_addr(off), 4);
                    std::memcpy(memory_.data() + a, &v, 4);
                    break;
                }
                case 0x37: {  // i64.store
                    int64_t v = pop_i64();
                    (void)r.read_leb_u32(); uint32_t off = r.read_leb_u32();
                    size_t a = check_mem(read_mem_addr(off), 8);
                    std::memcpy(memory_.data() + a, &v, 8);
                    break;
                }
                case 0x3A: {  // i32.store8
                    int32_t v = pop_i32();
                    (void)r.read_leb_u32(); uint32_t off = r.read_leb_u32();
                    size_t a = check_mem(read_mem_addr(off), 1);
                    memory_[a] = static_cast<uint8_t>(v & 0xFF);
                    break;
                }
                case 0x3B: {  // i32.store16
                    uint16_t v = static_cast<uint16_t>(pop_i32());
                    (void)r.read_leb_u32(); uint32_t off = r.read_leb_u32();
                    size_t a = check_mem(read_mem_addr(off), 2);
                    std::memcpy(memory_.data() + a, &v, 2);
                    break;
                }
                case 0x3F: {  // memory.size
                    if (!mod_.has_memory) throw WasmError(WasmError::Kind::InvalidModule, "memory.size without memory");
                    (void)r.read_u8();
                    stack.push_back(WasmValue::from_i32(static_cast<int32_t>(memory_.size() / WASM_PAGE_SIZE)));
                    break;
                }
                case 0x40: {  // memory.grow
                    if (!mod_.has_memory) throw WasmError(WasmError::Kind::InvalidModule, "memory.grow without memory");
                    (void)r.read_u8();
                    uint32_t delta = static_cast<uint32_t>(pop_i32());
                    uint32_t cur_pages = static_cast<uint32_t>(memory_.size() / WASM_PAGE_SIZE);
                    if (cur_pages > mod_.mem_max_pages || delta > mod_.mem_max_pages - cur_pages) {
                        stack.push_back(WasmValue::from_i32(-1));
                    } else {
                        memory_.resize(static_cast<size_t>(cur_pages + delta) * WASM_PAGE_SIZE, 0);
                        stack.push_back(WasmValue::from_i32(static_cast<int32_t>(cur_pages)));
                    }
                    break;
                }

                // Constants
                case 0x41: stack.push_back(WasmValue::from_i32(r.read_leb_i32())); break;
                case 0x42: stack.push_back(WasmValue::from_i64(r.read_leb_i64())); break;
                case 0x43: {
                    uint32_t u = r.read_u32_raw(); float f; std::memcpy(&f, &u, 4);
                    stack.push_back(WasmValue::from_f32(f));
                    break;
                }
                case 0x44: {
                    const uint8_t* s = r.read_slice(8); double d; std::memcpy(&d, s, 8);
                    stack.push_back(WasmValue::from_f64(d));
                    break;
                }

                // i32 comparisons
                case 0x45: stack.push_back(WasmValue::from_i32(pop_i32() == 0 ? 1 : 0)); break;
                case 0x46: { int32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(a == b)); break; }
                case 0x47: { int32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(a != b)); break; }
                case 0x48: { int32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(a < b)); break; }
                case 0x49: { uint32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(a < b)); break; }
                case 0x4A: { int32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(a > b)); break; }
                case 0x4B: { uint32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(a > b)); break; }
                case 0x4C: { int32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(a <= b)); break; }
                case 0x4D: { uint32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(a <= b)); break; }
                case 0x4E: { int32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(a >= b)); break; }
                case 0x4F: { uint32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(a >= b)); break; }

                // i32 arithmetic & bitwise
                case 0x6A: { uint32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(static_cast<int32_t>(a + b))); break; }
                case 0x6B: { uint32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(static_cast<int32_t>(a - b))); break; }
                case 0x6C: { uint32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(static_cast<int32_t>(a * b))); break; }
                case 0x6D: {
                    int32_t b = pop_i32(), a = pop_i32();
                    if (b == 0) throw WasmError(WasmError::Kind::Runtime, "i32 div by zero");
                    if (a == INT32_MIN && b == -1) throw WasmError(WasmError::Kind::Runtime, "i32 div overflow");
                    stack.push_back(WasmValue::from_i32(a / b));
                    break;
                }
                case 0x6E: {
                    uint32_t b = pop_i32(), a = pop_i32();
                    if (b == 0) throw WasmError(WasmError::Kind::Runtime, "i32.div_u by zero");
                    stack.push_back(WasmValue::from_i32(static_cast<int32_t>(a / b)));
                    break;
                }
                case 0x6F: {
                    int32_t b = pop_i32(), a = pop_i32();
                    if (b == 0) throw WasmError(WasmError::Kind::Runtime, "i32.rem_s by zero");
                    stack.push_back(WasmValue::from_i32((a == INT32_MIN && b == -1) ? 0 : (a % b)));
                    break;
                }
                case 0x70: {
                    uint32_t b = pop_i32(), a = pop_i32();
                    if (b == 0) throw WasmError(WasmError::Kind::Runtime, "i32.rem_u by zero");
                    stack.push_back(WasmValue::from_i32(static_cast<int32_t>(a % b)));
                    break;
                }
                case 0x71: { uint32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(static_cast<int32_t>(a & b))); break; }
                case 0x72: { uint32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(static_cast<int32_t>(a | b))); break; }
                case 0x73: { uint32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(static_cast<int32_t>(a ^ b))); break; }
                case 0x74: { uint32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(static_cast<int32_t>(a << (b & 31)))); break; }
                case 0x75: { int32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(a >> (b & 31))); break; }
                case 0x76: { uint32_t b = pop_i32(), a = pop_i32(); stack.push_back(WasmValue::from_i32(static_cast<int32_t>(a >> (b & 31)))); break; }

                // i64 common ops
                case 0x7C: { uint64_t b = pop_i64(), a = pop_i64(); stack.push_back(WasmValue::from_i64(static_cast<int64_t>(a + b))); break; }
                case 0x7D: { uint64_t b = pop_i64(), a = pop_i64(); stack.push_back(WasmValue::from_i64(static_cast<int64_t>(a - b))); break; }
                case 0x7E: { uint64_t b = pop_i64(), a = pop_i64(); stack.push_back(WasmValue::from_i64(static_cast<int64_t>(a * b))); break; }
                case 0x83: { uint64_t b = pop_i64(), a = pop_i64(); stack.push_back(WasmValue::from_i64(static_cast<int64_t>(a & b))); break; }
                case 0x84: { uint64_t b = pop_i64(), a = pop_i64(); stack.push_back(WasmValue::from_i64(static_cast<int64_t>(a | b))); break; }
                case 0x85: { uint64_t b = pop_i64(), a = pop_i64(); stack.push_back(WasmValue::from_i64(static_cast<int64_t>(a ^ b))); break; }
                case 0xA7: stack.push_back(WasmValue::from_i32(static_cast<int32_t>(pop_i64()))); break;  // i32.wrap_i64
                case 0xAC: stack.push_back(WasmValue::from_i64(static_cast<int64_t>(pop_i32()))); break;  // i64.extend_i32_s
                case 0xAD: stack.push_back(WasmValue::from_i64(static_cast<int64_t>(static_cast<uint32_t>(pop_i32())))); break;  // i64.extend_i32_u

                default:
                    throw WasmError(WasmError::Kind::InvalidModule, "Unsupported Wasm opcode");
            }
        }
        return {};
    }

private:
    const CompiledWasmModule& mod_;
    uint64_t fuel_;
    std::vector<uint8_t> memory_;
    std::vector<uint32_t> table_;
    std::vector<WasmValue> globals_;
};

}  // namespace

WasmComputeEngine::WasmComputeEngine(
    std::vector<uint8_t> raw_bytes, size_t max_bytes, uint64_t fuel_limit)
    : raw_bytes_(std::move(raw_bytes)),
      max_bytes_(max_bytes == 0 ? DEFAULT_WASM_MAX_BYTES : max_bytes),
      fuel_limit_(fuel_limit == 0 ? DEFAULT_WASM_FUEL : fuel_limit) {}

WasmComputeEngine::WasmComputeEngine(WasmComputeEngine&& o) noexcept
    : raw_bytes_(std::move(o.raw_bytes_)),
      max_bytes_(o.max_bytes_),
      fuel_limit_(o.fuel_limit_) {
    std::lock_guard<std::mutex> lock(o.mu_);
    compiled_ = std::move(o.compiled_);
}

WasmComputeEngine& WasmComputeEngine::operator=(WasmComputeEngine&& o) noexcept {
    if (this != &o) {
        std::scoped_lock lock(mu_, o.mu_);
        raw_bytes_ = std::move(o.raw_bytes_);
        max_bytes_ = o.max_bytes_;
        fuel_limit_ = o.fuel_limit_;
        compiled_ = std::move(o.compiled_);
    }
    return *this;
}

WasmComputeEngine::~WasmComputeEngine() = default;

bool WasmComputeEngine::is_loaded() const {
    std::lock_guard<std::mutex> lock(mu_);
    return compiled_ != nullptr;
}

std::shared_ptr<const CompiledWasmModule> WasmComputeEngine::ensure_compiled() const {
    std::lock_guard<std::mutex> lock(mu_);
    if (!compiled_) {
        compiled_ = std::make_shared<CompiledWasmModule>(
            compile_module(raw_bytes_.data(), raw_bytes_.size(), max_bytes_));
    }
    return compiled_;
}

std::vector<uint8_t> WasmComputeEngine::invoke(
    std::string_view fn_name, const uint8_t* input, size_t input_len) const {
    auto mod = ensure_compiled();
    auto exp_it_mem = mod->exports.find("memory");
    if (exp_it_mem == mod->exports.end() || exp_it_mem->second.kind != 2 || !mod->has_memory) {
        throw WasmError(WasmError::Kind::InvalidModule, "Wasm module missing 'memory' export");
    }
    auto exp_alloc = mod->exports.find("alloc");
    if (exp_alloc == mod->exports.end() || exp_alloc->second.kind != 0) {
        throw WasmError(WasmError::Kind::InvalidModule, "Missing alloc(i32)->i32");
    }
    auto exp_fn = mod->exports.find(std::string(fn_name));
    if (exp_fn == mod->exports.end() || exp_fn->second.kind != 0) {
        throw WasmError(WasmError::Kind::Runtime, "Missing compute fn '" + std::string(fn_name) + "'");
    }

    WasmInstance inst(*mod, fuel_limit_);
    int32_t in_len = static_cast<int32_t>(input_len);
    int32_t out_cap = static_cast<int32_t>(
        std::min<size_t>(std::max<size_t>(input_len * 2, 65536), 1024 * 1024));

    int32_t in_ptr = 0;
    if (in_len > 0) {
        auto r = inst.call_func(exp_alloc->second.index, {WasmValue::from_i32(in_len)}, 0);
        if (r.size() != 1) throw WasmError(WasmError::Kind::Runtime, "Invalid alloc return");
        in_ptr = r[0].v.i32;
    }
    int32_t out_ptr = 0;
    {
        auto r = inst.call_func(exp_alloc->second.index, {WasmValue::from_i32(out_cap)}, 0);
        if (r.size() != 1) throw WasmError(WasmError::Kind::Runtime, "Invalid alloc return");
        out_ptr = r[0].v.i32;
    }

    if (in_len > 0) {
        if (in_ptr < 0 || static_cast<size_t>(in_ptr) + input_len > inst.memory().size()) {
            throw WasmError(WasmError::Kind::Runtime, "alloc_in returned OOB pointer");
        }
        std::memcpy(inst.memory().data() + in_ptr, input, input_len);
    }

    auto res = inst.call_func(
        exp_fn->second.index,
        {
            WasmValue::from_i32(in_ptr),
            WasmValue::from_i32(in_len),
            WasmValue::from_i32(out_ptr),
            WasmValue::from_i32(out_cap),
        },
        0);
    if (res.size() != 1) throw WasmError(WasmError::Kind::Runtime, "Compute fn did not return i32");
    int32_t written = res[0].v.i32;
    if (written < 0 || written > out_cap ||
        out_ptr < 0 || static_cast<size_t>(out_ptr) + static_cast<size_t>(written) > inst.memory().size()) {
        throw WasmError(WasmError::Kind::Runtime, "Compute function returned invalid output length");
    }

    std::vector<uint8_t> out_buf(
        inst.memory().data() + out_ptr,
        inst.memory().data() + out_ptr + written);

    auto exp_dealloc = mod->exports.find("dealloc");
    if (exp_dealloc != mod->exports.end() && exp_dealloc->second.kind == 0) {
        try {
            if (in_len > 0) {
                (void)inst.call_func(exp_dealloc->second.index,
                                     {WasmValue::from_i32(in_ptr), WasmValue::from_i32(in_len)}, 0);
            }
            (void)inst.call_func(exp_dealloc->second.index,
                                 {WasmValue::from_i32(out_ptr), WasmValue::from_i32(out_cap)}, 0);
        } catch (...) {
        }
    }
    return out_buf;
}

}  // namespace mezon::capp
