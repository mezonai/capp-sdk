#include "crypto.hpp"
#include "host.hpp"
#include "json.hpp"
#include "layout.hpp"
#include "policy.hpp"
#include "wire.hpp"

#include <cstdlib>
#include <fstream>
#include <iostream>
#include <map>
#include <stdexcept>
#include <string>
#include <vector>

using namespace mezon::capp;

namespace {

std::vector<uint8_t> read_file_bytes(const std::string& path) {
    std::ifstream ifs(path, std::ios::binary | std::ios::ate);
    if (!ifs.is_open()) {
        throw std::runtime_error("Failed to open file: " + path);
    }
    std::streamsize sz = ifs.tellg();
    ifs.seekg(0, std::ios::beg);
    std::vector<uint8_t> buf(static_cast<size_t>(std::max<std::streamsize>(0, sz)));
    if (sz > 0 && !ifs.read(reinterpret_cast<char*>(buf.data()), sz)) {
        throw std::runtime_error("Failed to read file: " + path);
    }
    return buf;
}

}  // namespace

int main(int argc, char** argv) {
    try {
        if (argc == 3 && std::string(argv[1]) == "--verify-surface2d-b64") {
            auto bytes = base64_decode(argv[2]);
            auto frame = decode_surface2d_frame(bytes.data(), bytes.size());
            auto reencoded = encode_surface2d_frame(frame);
            JsonValue out = JsonValue::object();
            out.set("node_id", JsonValue(frame.node_id));
            out.set("frame_seq", JsonValue(frame.frame_seq));
            out.set("command_count", JsonValue(static_cast<uint64_t>(frame.commands.size())));
            out.set("reencoded_b64", JsonValue(base64_encode(reencoded.data(), reencoded.size())));
            std::cout << out.dump(false) << "\n";
            return 0;
        }

        if (argc == 3 && std::string(argv[1]) == "--verify-remote-video") {
            auto mza_bytes = read_file_bytes(argv[2]);
            HostLaunchConfig cfg;
            cfg.instance_id = "conf-video-1";
            cfg.user_id = "user-nguyen";
            cfg.display_name = "Nguyen";
            cfg.channel_id = "chan-call";
            cfg.viewport_width = 480.0f;
            cfg.viewport_height = 700.0f;

            auto host = CappHost::from_mza_bytes(mza_bytes.data(), mza_bytes.size(), cfg);

            RemoteVideoTracksSnapshot snap_on;
            snap_on.call_active = true;
            RemoteVideoTrack t1;
            t1.track_id = "track-cam-1";
            t1.participant_scoped_id = "peer-1";
            t1.display_name = "Opponent";
            t1.source = RemoteVideoTrackSource::Camera;
            t1.enabled = true;
            t1.muted = false;
            t1.width = 1280;
            t1.height = 720;
            t1.is_speaking = false;
            snap_on.tracks.push_back(std::move(t1));
            host->set_remote_video_tracks(std::move(snap_on));
            JsonValue bindings_active = host->active_video_tile_bindings_json();

            RemoteVideoTracksSnapshot snap_off;
            snap_off.call_active = true;
            RemoteVideoTrack t2;
            t2.track_id = "track-cam-1";
            t2.participant_scoped_id = "peer-1";
            t2.display_name = "Opponent";
            t2.source = RemoteVideoTrackSource::Camera;
            t2.enabled = false;
            t2.muted = false;
            snap_off.tracks.push_back(std::move(t2));
            host->set_remote_video_tracks(std::move(snap_off));
            JsonValue bindings_disabled = host->active_video_tile_bindings_json();

            JsonValue commits_arr = JsonValue::array();
            for (const auto& c : host->applied_commits) {
                commits_arr.push_back(JsonValue(base64_encode(c.data(), c.size())));
            }

            JsonValue out = JsonValue::object();
            out.set("manifest_id", JsonValue(host->manifest.id));
            out.set("commit_seq", JsonValue(host->view_model.tree.commit_seq()));
            out.set("node_count", JsonValue(static_cast<uint64_t>(host->view_model.tree.node_count())));
            out.set("bindings_active", std::move(bindings_active));
            out.set("bindings_disabled", std::move(bindings_disabled));
            out.set("commits_b64", std::move(commits_arr));
            std::cout << out.dump(false) << "\n";
            return 0;
        }

        if (argc < 3) {
            std::cerr << "Usage: conformance_runner <mza_path> <keys_json_path>\n";
            return 1;
        }

        auto mza_bytes = read_file_bytes(argv[1]);
        auto keys_raw = read_file_bytes(argv[2]);
        JsonValue keys_val = parse_json(std::string_view(
            reinterpret_cast<const char*>(keys_raw.data()), keys_raw.size()));

        std::map<std::string, std::string> dev_keys;
        std::map<std::string, std::string> reg_keys;
        if (const auto* d = keys_val.get("developer"); d && d->is_object()) {
            for (const auto& kv : d->as_object()) {
                if (kv.second.is_string()) dev_keys[kv.first] = kv.second.as_string();
            }
        }
        if (const auto* r = keys_val.get("registry"); r && r->is_object()) {
            for (const auto& kv : r->as_object()) {
                if (kv.second.is_string()) reg_keys[kv.first] = kv.second.as_string();
            }
        }

        HostLaunchConfig cfg;
        cfg.instance_id = "conf-inst-1";
        cfg.user_id = "user-nguyen";
        cfg.display_name = "Nguyen";
        cfg.channel_id = "chan-general";
        cfg.viewport_width = 480.0f;
        cfg.viewport_height = 700.0f;
        cfg.require_developer_sig = true;
        cfg.require_registry_sig = true;
        cfg.trusted_developer_keys = &dev_keys;
        cfg.trusted_registry_keys = &reg_keys;

        auto host = CappHost::from_mza_bytes(mza_bytes.data(), mza_bytes.size(), cfg);

        auto descriptors = host->view_model.descriptors();
        std::optional<uint32_t> inc_btn_id;
        std::optional<uint32_t> share_btn_id;
        std::optional<uint32_t> input_id;

        for (const auto& d : descriptors) {
            if (d.kind == node_kind::BUTTON) {
                const HostNode* n = host->view_model.tree.get_node(d.node_id);
                if (n) {
                    auto it = n->props.find(prop_id::LABEL);
                    if (it != n->props.end() && it->second.value.kind == TlvValue::Kind::StringRef) {
                        const std::string& txt = it->second.value.text;
                        if (txt.find("Cleared Blockers") != std::string::npos) inc_btn_id = d.node_id;
                        if (txt == "Share to Chat") share_btn_id = d.node_id;
                    }
                }
            } else if (d.kind == node_kind::INPUT && !input_id.has_value()) {
                input_id = d.node_id;
            }
        }
        if (!inc_btn_id) throw std::runtime_error("Missing increment button");
        if (!share_btn_id) throw std::runtime_error("Missing share button");
        if (!input_id) throw std::runtime_error("Missing input node");

        host->press_button(*inc_btn_id);
        host->commit_input_text(*input_id, "tiee", true);
        host->commit_input_text(*input_id, "tiếng Việt", false);
        host->press_button(*share_btn_id);
        host->update_env(480.0f, 700.0f, LayoutDir::Rtl, 1, "vi-VN");

        auto kv_count = host->kv.get("count");
        JsonValue posted = JsonValue::array();
        for (const auto& c : host->posted_cards) posted.push_back(c);

        JsonValue commits_arr = JsonValue::array();
        for (const auto& c : host->applied_commits) {
            commits_arr.push_back(JsonValue(base64_encode(c.data(), c.size())));
        }

        JsonValue out = JsonValue::object();
        out.set("manifest_id", JsonValue(host->manifest.id));
        out.set("commit_seq", JsonValue(host->view_model.tree.commit_seq()));
        out.set("node_count", JsonValue(static_cast<uint64_t>(host->view_model.tree.node_count())));
        out.set("kv_count", kv_count ? JsonValue(*kv_count) : JsonValue::null());
        out.set("posted_cards", std::move(posted));
        out.set("layout_descriptors", host->view_model.descriptors_json());
        out.set("commits_b64", std::move(commits_arr));
        std::cout << out.dump(false) << "\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "conformance_runner error: " << e.what() << "\n";
        return 1;
    }
}
