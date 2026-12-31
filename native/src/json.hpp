#pragma once

#include <cstdint>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace mezon::capp {

class JsonValue {
public:
    enum class Kind { Null, Bool, Int, UInt, Double, String, Array, Object };

    using ArrayType = std::vector<JsonValue>;
    using ObjectEntry = std::pair<std::string, JsonValue>;
    using ObjectType = std::vector<ObjectEntry>;

    JsonValue() : kind_(Kind::Null) {}
    explicit JsonValue(std::nullptr_t) : kind_(Kind::Null) {}
    explicit JsonValue(bool b) : kind_(Kind::Bool), bool_val_(b) {}
    explicit JsonValue(int i) : kind_(Kind::Int), int_val_(i) {}
    explicit JsonValue(int64_t i) : kind_(Kind::Int), int_val_(i) {}
    explicit JsonValue(uint32_t i) : kind_(Kind::UInt), uint_val_(static_cast<uint64_t>(i)) {}
    explicit JsonValue(uint64_t i) : kind_(Kind::UInt), uint_val_(i) {}
    explicit JsonValue(double d) : kind_(Kind::Double), double_val_(d) {}
    explicit JsonValue(const char* s) : kind_(Kind::String), str_val_(s ? s : "") {}
    explicit JsonValue(std::string s) : kind_(Kind::String), str_val_(std::move(s)) {}
    explicit JsonValue(ArrayType arr) : kind_(Kind::Array), arr_val_(std::move(arr)) {}
    explicit JsonValue(ObjectType obj) : kind_(Kind::Object), obj_val_(std::move(obj)) {}

    static JsonValue null() { return JsonValue(); }
    static JsonValue array() { return JsonValue(ArrayType{}); }
    static JsonValue object() { return JsonValue(ObjectType{}); }

    Kind kind() const { return kind_; }
    bool is_null() const { return kind_ == Kind::Null; }
    bool is_bool() const { return kind_ == Kind::Bool; }
    bool is_int() const { return kind_ == Kind::Int || kind_ == Kind::UInt; }
    bool is_number() const { return kind_ == Kind::Int || kind_ == Kind::UInt || kind_ == Kind::Double; }
    bool is_string() const { return kind_ == Kind::String; }
    bool is_array() const { return kind_ == Kind::Array; }
    bool is_object() const { return kind_ == Kind::Object; }

    bool as_bool(bool fallback = false) const {
        return kind_ == Kind::Bool ? bool_val_ : fallback;
    }
    int64_t as_i64(int64_t fallback = 0) const {
        if (kind_ == Kind::Int) return int_val_;
        if (kind_ == Kind::UInt) return uint_val_ <= static_cast<uint64_t>(INT64_MAX) ? static_cast<int64_t>(uint_val_) : fallback;
        if (kind_ == Kind::Double) return static_cast<int64_t>(double_val_);
        return fallback;
    }
    uint64_t as_u64(uint64_t fallback = 0) const {
        if (kind_ == Kind::UInt) return uint_val_;
        if (kind_ == Kind::Int && int_val_ >= 0) return static_cast<uint64_t>(int_val_);
        if (kind_ == Kind::Double && double_val_ >= 0.0) return static_cast<uint64_t>(double_val_);
        return fallback;
    }
    double as_double(double fallback = 0.0) const {
        if (kind_ == Kind::Double) return double_val_;
        if (kind_ == Kind::Int) return static_cast<double>(int_val_);
        if (kind_ == Kind::UInt) return static_cast<double>(uint_val_);
        return fallback;
    }
    const std::string& as_string() const {
        static const std::string empty;
        return kind_ == Kind::String ? str_val_ : empty;
    }
    const ArrayType& as_array() const {
        static const ArrayType empty;
        return kind_ == Kind::Array ? arr_val_ : empty;
    }
    ArrayType& as_array_mut() { return arr_val_; }
    const ObjectType& as_object() const {
        static const ObjectType empty;
        return kind_ == Kind::Object ? obj_val_ : empty;
    }

    void push_back(JsonValue v) {
        if (kind_ != Kind::Array) {
            kind_ = Kind::Array;
            arr_val_.clear();
        }
        arr_val_.push_back(std::move(v));
    }

    void set(const std::string& key, JsonValue v) {
        if (kind_ != Kind::Object) {
            kind_ = Kind::Object;
            obj_val_.clear();
        }
        for (auto& kv : obj_val_) {
            if (kv.first == key) {
                kv.second = std::move(v);
                return;
            }
        }
        obj_val_.emplace_back(key, std::move(v));
    }

    const JsonValue* get(std::string_view key) const {
        if (kind_ != Kind::Object) return nullptr;
        for (const auto& kv : obj_val_) {
            if (kv.first == key) return &kv.second;
        }
        return nullptr;
    }

    bool contains(std::string_view key) const { return get(key) != nullptr; }

    std::string dump(bool canonical_sort_keys = false) const;

private:
    Kind kind_ = Kind::Null;
    bool bool_val_ = false;
    int64_t int_val_ = 0;
    uint64_t uint_val_ = 0;
    double double_val_ = 0.0;
    std::string str_val_;
    ArrayType arr_val_;
    ObjectType obj_val_;
};

JsonValue parse_json(std::string_view input);
std::string dump_canonical_json(const JsonValue& v);

}  // namespace mezon::capp
