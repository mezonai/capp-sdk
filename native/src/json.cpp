#include "json.hpp"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <unordered_map>

namespace mezon::capp {

namespace {

void append_utf8(std::string& out, uint32_t cp) {
    if (cp <= 0x7F) {
        out.push_back(static_cast<char>(cp));
    } else if (cp <= 0x7FF) {
        out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else if (cp <= 0xFFFF) {
        out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else if (cp <= 0x10FFFF) {
        out.push_back(static_cast<char>(0xF0 | (cp >> 18)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else {
        throw std::runtime_error("Invalid Unicode codepoint in JSON");
    }
}

void escape_json_string(std::string& out, const std::string& s) {
    out.push_back('"');
    for (unsigned char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned>(c));
                    out += buf;
                } else {
                    out.push_back(static_cast<char>(c));
                }
                break;
        }
    }
    out.push_back('"');
}

void dump_impl(std::string& out, const JsonValue& v, bool canonical) {
    switch (v.kind()) {
        case JsonValue::Kind::Null:
            out += "null";
            break;
        case JsonValue::Kind::Bool:
            out += (v.as_bool() ? "true" : "false");
            break;
        case JsonValue::Kind::Int: {
            char buf[32];
            std::snprintf(buf, sizeof(buf), "%lld", static_cast<long long>(v.as_i64()));
            out += buf;
            break;
        }
        case JsonValue::Kind::UInt: {
            char buf[32];
            std::snprintf(buf, sizeof(buf), "%llu", static_cast<unsigned long long>(v.as_u64()));
            out += buf;
            break;
        }
        case JsonValue::Kind::Double: {
            double d = v.as_double();
            if (!std::isfinite(d)) {
                out += "null";
            } else {
                char buf[64];
                std::snprintf(buf, sizeof(buf), "%.17g", d);
                out += buf;
            }
            break;
        }
        case JsonValue::Kind::String:
            escape_json_string(out, v.as_string());
            break;
        case JsonValue::Kind::Array: {
            out.push_back('[');
            const auto& arr = v.as_array();
            for (size_t i = 0; i < arr.size(); ++i) {
                if (i > 0) out.push_back(',');
                dump_impl(out, arr[i], canonical);
            }
            out.push_back(']');
            break;
        }
        case JsonValue::Kind::Object: {
            out.push_back('{');
            const auto& obj = v.as_object();
            if (canonical) {
                std::vector<const JsonValue::ObjectEntry*> ptrs;
                ptrs.reserve(obj.size());
                for (const auto& kv : obj) ptrs.push_back(&kv);
                std::sort(ptrs.begin(), ptrs.end(), [](const auto* a, const auto* b) {
                    return a->first < b->first;
                });
                for (size_t i = 0; i < ptrs.size(); ++i) {
                    if (i > 0) out.push_back(',');
                    escape_json_string(out, ptrs[i]->first);
                    out.push_back(':');
                    dump_impl(out, ptrs[i]->second, true);
                }
            } else {
                for (size_t i = 0; i < obj.size(); ++i) {
                    if (i > 0) out.push_back(',');
                    escape_json_string(out, obj[i].first);
                    out.push_back(':');
                    dump_impl(out, obj[i].second, false);
                }
            }
            out.push_back('}');
            break;
        }
    }
}

class Parser {
public:
    explicit Parser(std::string_view src) : s_(src) {}

    JsonValue parse() {
        skip_ws();
        JsonValue v = parse_value(0);
        skip_ws();
        if (pos_ != s_.size()) {
            throw std::runtime_error("Trailing characters in JSON");
        }
        return v;
    }

private:
    std::string_view s_;
    size_t pos_ = 0;

    void skip_ws() {
        while (pos_ < s_.size()) {
            char c = s_[pos_];
            if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
                ++pos_;
            } else {
                break;
            }
        }
    }

    char peek() const {
        if (pos_ >= s_.size()) throw std::runtime_error("Unexpected EOF in JSON");
        return s_[pos_];
    }

    char next() {
        char c = peek();
        ++pos_;
        return c;
    }

    uint32_t parse_hex4() {
        if (pos_ + 4 > s_.size()) throw std::runtime_error("Truncated \\u escape in JSON");
        uint32_t val = 0;
        for (int i = 0; i < 4; ++i) {
            char c = s_[pos_++];
            val <<= 4;
            if (c >= '0' && c <= '9') val |= (c - '0');
            else if (c >= 'a' && c <= 'f') val |= (c - 'a' + 10);
            else if (c >= 'A' && c <= 'F') val |= (c - 'A' + 10);
            else throw std::runtime_error("Invalid hex in \\u escape");
        }
        return val;
    }

    std::string parse_string() {
        if (next() != '"') throw std::runtime_error("Expected '\"' in JSON");
        std::string out;
        while (true) {
            char c = next();
            if (c == '"') break;
            if (static_cast<unsigned char>(c) < 0x20) {
                throw std::runtime_error("Control char in JSON string");
            }
            if (c == '\\') {
                char esc = next();
                switch (esc) {
                    case '"': out.push_back('"'); break;
                    case '\\': out.push_back('\\'); break;
                    case '/': out.push_back('/'); break;
                    case 'b': out.push_back('\b'); break;
                    case 'f': out.push_back('\f'); break;
                    case 'n': out.push_back('\n'); break;
                    case 'r': out.push_back('\r'); break;
                    case 't': out.push_back('\t'); break;
                    case 'u': {
                        uint32_t cp = parse_hex4();
                        if (cp >= 0xD800 && cp <= 0xDBFF) {
                            if (pos_ + 2 <= s_.size() && s_[pos_] == '\\' && s_[pos_ + 1] == 'u') {
                                pos_ += 2;
                                uint32_t low = parse_hex4();
                                if (low < 0xDC00 || low > 0xDFFF) {
                                    throw std::runtime_error("Invalid UTF-16 low surrogate in JSON");
                                }
                                cp = 0x10000 + (((cp - 0xD800) << 10) | (low - 0xDC00));
                            } else {
                                throw std::runtime_error("Unpaired UTF-16 high surrogate in JSON");
                            }
                        } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
                            throw std::runtime_error("Unpaired UTF-16 low surrogate in JSON");
                        }
                        append_utf8(out, cp);
                        break;
                    }
                    default:
                        throw std::runtime_error("Invalid escape sequence in JSON");
                }
            } else {
                out.push_back(c);
            }
        }
        return out;
    }

    JsonValue parse_number() {
        size_t start = pos_;
        bool is_float = false;
        if (s_[pos_] == '-') ++pos_;
        if (pos_ >= s_.size() || !std::isdigit(static_cast<unsigned char>(s_[pos_]))) {
            throw std::runtime_error("Invalid number in JSON");
        }
        if (s_[pos_] == '0') {
            ++pos_;
        } else {
            while (pos_ < s_.size() && std::isdigit(static_cast<unsigned char>(s_[pos_]))) ++pos_;
        }
        if (pos_ < s_.size() && s_[pos_] == '.') {
            is_float = true;
            ++pos_;
            if (pos_ >= s_.size() || !std::isdigit(static_cast<unsigned char>(s_[pos_]))) {
                throw std::runtime_error("Invalid fraction in JSON number");
            }
            while (pos_ < s_.size() && std::isdigit(static_cast<unsigned char>(s_[pos_]))) ++pos_;
        }
        if (pos_ < s_.size() && (s_[pos_] == 'e' || s_[pos_] == 'E')) {
            is_float = true;
            ++pos_;
            if (pos_ < s_.size() && (s_[pos_] == '+' || s_[pos_] == '-')) ++pos_;
            if (pos_ >= s_.size() || !std::isdigit(static_cast<unsigned char>(s_[pos_]))) {
                throw std::runtime_error("Invalid exponent in JSON number");
            }
            while (pos_ < s_.size() && std::isdigit(static_cast<unsigned char>(s_[pos_]))) ++pos_;
        }
        std::string num_str(s_.substr(start, pos_ - start));
        if (!is_float) {
            if (!num_str.empty() && num_str.front() == '-') {
                char* endp = nullptr;
                errno = 0;
                long long val = std::strtoll(num_str.c_str(), &endp, 10);
                if (errno == 0 && endp == num_str.c_str() + num_str.size()) {
                    return JsonValue(static_cast<int64_t>(val));
                }
            } else {
                char* endp = nullptr;
                errno = 0;
                unsigned long long uval = std::strtoull(num_str.c_str(), &endp, 10);
                if (errno == 0 && endp == num_str.c_str() + num_str.size()) {
                    if (uval <= static_cast<unsigned long long>(INT64_MAX)) {
                        return JsonValue(static_cast<int64_t>(uval));
                    }
                    return JsonValue(static_cast<uint64_t>(uval));
                }
            }
        }
        char* endp = nullptr;
        double d = std::strtod(num_str.c_str(), &endp);
        if (endp != num_str.c_str() + num_str.size() || !std::isfinite(d)) {
            throw std::runtime_error("Invalid double in JSON");
        }
        return JsonValue(d);
    }

    JsonValue parse_value(int depth) {
        if (depth > 256) throw std::runtime_error("JSON nesting depth exceeded");
        skip_ws();
        char c = peek();
        if (c == 'n') {
            if (s_.substr(pos_, 4) == "null") {
                pos_ += 4;
                return JsonValue::null();
            }
            throw std::runtime_error("Invalid literal in JSON");
        }
        if (c == 't') {
            if (s_.substr(pos_, 4) == "true") {
                pos_ += 4;
                return JsonValue(true);
            }
            throw std::runtime_error("Invalid literal in JSON");
        }
        if (c == 'f') {
            if (s_.substr(pos_, 5) == "false") {
                pos_ += 5;
                return JsonValue(false);
            }
            throw std::runtime_error("Invalid literal in JSON");
        }
        if (c == '"') return JsonValue(parse_string());
        if (c == '-' || std::isdigit(static_cast<unsigned char>(c))) return parse_number();
        if (c == '[') {
            ++pos_;
            JsonValue::ArrayType arr;
            skip_ws();
            if (peek() == ']') {
                ++pos_;
                return JsonValue(std::move(arr));
            }
            while (true) {
                arr.push_back(parse_value(depth + 1));
                skip_ws();
                char sep = next();
                if (sep == ']') break;
                if (sep != ',') throw std::runtime_error("Expected ',' or ']' in JSON array");
            }
            return JsonValue(std::move(arr));
        }
        if (c == '{') {
            ++pos_;
            JsonValue::ObjectType obj;
            std::unordered_map<std::string, size_t> key_index;
            skip_ws();
            if (peek() == '}') {
                ++pos_;
                return JsonValue(std::move(obj));
            }
            while (true) {
                skip_ws();
                std::string k = parse_string();
                skip_ws();
                if (next() != ':') throw std::runtime_error("Expected ':' in JSON object");
                JsonValue v = parse_value(depth + 1);
                auto it = key_index.find(k);
                if (it != key_index.end()) {
                    obj[it->second].second = std::move(v);
                } else {
                    size_t idx = obj.size();
                    obj.emplace_back(k, std::move(v));
                    key_index.emplace(std::move(k), idx);
                }
                skip_ws();
                char sep = next();
                if (sep == '}') break;
                if (sep != ',') throw std::runtime_error("Expected ',' or '}' in JSON object");
            }
            return JsonValue(std::move(obj));
        }
        throw std::runtime_error("Unexpected character in JSON");
    }
};

}  // namespace

std::string JsonValue::dump(bool canonical_sort_keys) const {
    std::string out;
    dump_impl(out, *this, canonical_sort_keys);
    return out;
}

JsonValue parse_json(std::string_view input) {
    Parser p(input);
    return p.parse();
}

std::string dump_canonical_json(const JsonValue& v) {
    return v.dump(true);
}

}  // namespace mezon::capp
